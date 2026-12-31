import type { IncomingMessage, Server as HttpServer } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocket, WebSocketServer } from 'ws';
import { get, run, type Db } from './db';
import { hashToken } from './crypto';
import type { PublicUser } from './http';

interface RelayOptions {
  db: Db;
  getUserByToken: (token: string) => PublicUser | null;
  quiet?: boolean;
}

interface DeviceRow {
  id: string;
  user_id: string;
  workspace_id: string | null;
  name: string;
  token_hash: string;
  revoked_at: number | null;
}

/**
 * Forwards worker RPC frames between workers (outbound connections) and editor clients.
 * The relay never inspects or stores payloads beyond the routing fields.
 */
export class RelayHub {
  private readonly wss = new WebSocketServer({ noServer: true, maxPayload: 32 * 1024 * 1024 });
  private readonly workers = new Map<string, WebSocket>();
  private readonly clients = new Map<string, Set<WebSocket>>();
  private readonly alive = new WeakMap<WebSocket, boolean>();
  private heartbeatTimer: NodeJS.Timeout;

  constructor(private readonly options: RelayOptions) {
    this.heartbeatTimer = setInterval(() => this.heartbeat(), 30_000);
    this.heartbeatTimer.unref?.();
    this.wss.on('error', () => {
      // Server-level errors are non-fatal for the HTTP API.
    });
  }

  attach(server: HttpServer): void {
    server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
      let url: URL;
      try {
        url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
      } catch {
        socket.destroy();
        return;
      }
      if (url.pathname !== '/relay') {
        socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }
      this.wss.handleUpgrade(req, socket, head, (ws) => {
        this.handleConnection(ws, url);
      });
    });
  }

  isOnline(deviceId: string): boolean {
    const ws = this.workers.get(deviceId);
    return Boolean(ws && ws.readyState === WebSocket.OPEN);
  }

  onlineDeviceIds(): string[] {
    return [...this.workers.keys()].filter((id) => this.isOnline(id));
  }

  clientCount(deviceId: string): number {
    return this.clients.get(deviceId)?.size ?? 0;
  }

  disconnectDevice(deviceId: string, code = 4000, reason = 'revoked'): void {
    const ws = this.workers.get(deviceId);
    if (ws) {
      try {
        ws.close(code, reason);
      } catch {
        // ignore
      }
      this.workers.delete(deviceId);
    }
    this.broadcastEvent(deviceId, 'relay.worker_offline', { deviceId, reason });
  }

  close(): void {
    clearInterval(this.heartbeatTimer);
    for (const ws of this.wss.clients) {
      try {
        ws.terminate();
      } catch {
        // ignore
      }
    }
    this.workers.clear();
    this.clients.clear();
    this.wss.close();
  }

  private handleConnection(ws: WebSocket, url: URL): void {
    const role = url.searchParams.get('role');
    const deviceId = url.searchParams.get('deviceId') ?? '';
    const token = url.searchParams.get('token') ?? '';
    this.alive.set(ws, true);
    ws.on('pong', () => this.alive.set(ws, true));

    if (!deviceId || !token) {
      this.reject(ws, 4001, 'missing_credentials');
      return;
    }

    const device = get<DeviceRow>(this.options.db, 'SELECT * FROM devices WHERE id = ?', deviceId);
    if (!device || device.revoked_at) {
      this.reject(ws, 4003, 'device_not_found_or_revoked');
      return;
    }

    if (role === 'worker') {
      if (hashToken(token) !== device.token_hash) {
        this.reject(ws, 4003, 'invalid_device_token');
        return;
      }
      this.handleWorker(ws, device);
      return;
    }

    if (role === 'client') {
      const user = this.options.getUserByToken(token);
      if (!user) {
        this.reject(ws, 4003, 'invalid_session');
        return;
      }
      let allowed = device.user_id === user.id;
      if (!allowed && device.workspace_id) {
        const member = get<{ role: string }>(
          this.options.db,
          'SELECT role FROM workspace_members WHERE workspace_id = ? AND user_id = ?',
          device.workspace_id,
          user.id,
        );
        allowed = Boolean(member);
      }
      if (!allowed) {
        this.reject(ws, 4003, 'forbidden');
        return;
      }
      this.handleClient(ws, device);
      return;
    }

    this.reject(ws, 4000, 'invalid_role');
  }

  private reject(ws: WebSocket, code: number, reason: string): void {
    try {
      ws.send(JSON.stringify({ type: 'event', event: 'relay.error', payload: { code: reason } }));
    } catch {
      // ignore
    }
    try {
      ws.close(code, reason);
    } catch {
      ws.close();
    }
  }

  private handleWorker(ws: WebSocket, device: DeviceRow): void {
    const previous = this.workers.get(device.id);
    if (previous && previous !== ws) {
      try {
        this.workers.delete(device.id);
        previous.close(4001, 'replaced_by_new_connection');
      } catch {
        // ignore
      }
    }
    this.workers.set(device.id, ws);
    const now = Date.now();
    run(this.options.db, 'UPDATE devices SET last_seen_at = ? WHERE id = ?', now, device.id);
    this.broadcastEvent(device.id, 'relay.worker_online', { deviceId: device.id });

    ws.on('message', (data, isBinary) => {
      // Forward raw frames to every connected editor client for this device.
      const set = this.clients.get(device.id);
      if (!set || set.size === 0) return;
      const payload = typeof data === 'string' ? data : isBinary ? undefined : data.toString('utf8');
      if (payload === undefined) return;
      for (const client of set) {
        if (client.readyState === WebSocket.OPEN) client.send(payload);
      }
    });

    ws.on('close', () => {
      if (this.workers.get(device.id) === ws) {
        this.workers.delete(device.id);
        run(this.options.db, 'UPDATE devices SET last_seen_at = ? WHERE id = ?', Date.now(), device.id);
        this.broadcastEvent(device.id, 'relay.worker_offline', { deviceId: device.id });
      }
    });

    ws.on('error', () => {
      // 'close' follows; nothing else to clean up here.
    });
  }

  private handleClient(ws: WebSocket, device: DeviceRow): void {
    let set = this.clients.get(device.id);
    if (!set) {
      set = new Set();
      this.clients.set(device.id, set);
    }
    set.add(ws);
    // Tell the client whether the worker is currently connected.
    try {
      ws.send(JSON.stringify({ type: 'event', event: 'relay.status', payload: { deviceId: device.id, online: this.isOnline(device.id) } }));
    } catch {
      // ignore
    }

    ws.on('message', (data) => {
      let frame: { type?: string; id?: string; [key: string]: unknown };
      let raw: string;
      try {
        raw = typeof data === 'string' ? data : data.toString('utf8');
        frame = JSON.parse(raw);
      } catch {
        return;
      }
      if (frame.type === 'ping') {
        this.send(ws, { type: 'pong', time: Date.now() });
        return;
      }
      const worker = this.workers.get(device.id);
      if (worker && worker.readyState === WebSocket.OPEN) {
        worker.send(raw);
        return;
      }
      if (frame.type === 'req' && typeof frame.id === 'string') {
        this.send(ws, {
          type: 'res',
          id: frame.id,
          ok: false,
          error: { code: 'worker_offline', message: 'The environment is offline. Start its Quantz worker and try again.' },
        });
      }
    });

    ws.on('close', () => {
      const current = this.clients.get(device.id);
      if (!current) return;
      current.delete(ws);
      if (current.size === 0) this.clients.delete(device.id);
    });
    ws.on('error', () => {
      // 'close' follows.
    });
  }

  private send(ws: WebSocket, payload: unknown): void {
    if (ws.readyState === WebSocket.OPEN) {
      try {
        ws.send(JSON.stringify(payload));
      } catch {
        // ignore
      }
    }
  }

  private broadcastEvent(deviceId: string, event: string, payload: unknown): void {
    const set = this.clients.get(deviceId);
    if (!set) return;
    const frame = JSON.stringify({ type: 'event', event, payload });
    for (const client of set) {
      if (client.readyState === WebSocket.OPEN) {
        try {
          client.send(frame);
        } catch {
          // ignore
        }
      }
    }
  }

  private heartbeat(): void {
    for (const ws of this.wss.clients) {
      if (this.alive.get(ws) === false) {
        try {
          ws.terminate();
        } catch {
          // ignore
        }
        continue;
      }
      this.alive.set(ws, false);
      try {
        ws.ping();
      } catch {
        // ignore
      }
    }
  }
}
