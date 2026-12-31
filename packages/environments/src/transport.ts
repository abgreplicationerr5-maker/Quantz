import type { WorkerFrame } from '@quantz/shared';

export interface TransportCloseInfo {
  code?: number;
  reason?: string;
  wasClean?: boolean;
}

/**
 * A bidirectional stream of worker protocol frames.
 * Implementations: direct WebSocket, Quantz API relay WebSocket.
 */
export interface Transport {
  readonly kind: string;
  readonly label: string;
  connect(): Promise<void>;
  send(frame: unknown): void;
  close(code?: number, reason?: string): void;
  onFrame(cb: (frame: WorkerFrame) => void): () => void;
  onClose(cb: (info: TransportCloseInfo) => void): () => void;
  isOpen(): boolean;
}

/** Direct WebSocket transport. Works in browsers and in Node 22+ (global WebSocket). */
export class WebSocketTransport implements Transport {
  readonly kind = 'websocket';
  readonly label: string;
  private ws: WebSocket | null = null;
  private frameHandlers = new Set<(frame: WorkerFrame) => void>();
  private closeHandlers = new Set<(info: TransportCloseInfo) => void>();
  private openPromise: Promise<void> | null = null;

  constructor(private readonly url: string) {
    this.label = url;
  }

  isOpen(): boolean {
    return this.ws?.readyState === 1;
  }

  connect(): Promise<void> {
    if (this.ws && this.ws.readyState === 1) return Promise.resolve();
    if (this.openPromise) return this.openPromise;
    this.openPromise = new Promise<void>((resolve, reject) => {
      let settled = false;
      let ws: WebSocket;
      try {
        ws = new WebSocket(this.url);
      } catch (error) {
        this.openPromise = null;
        reject(error instanceof Error ? error : new Error('Could not open WebSocket'));
        return;
      }
      this.ws = ws;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        try {
          ws.close();
        } catch {
          // ignore
        }
        this.openPromise = null;
        reject(new Error('Connection timed out'));
      }, 12_000);

      ws.addEventListener('open', () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve();
      });
      ws.addEventListener('message', (event) => {
        const data = typeof event.data === 'string' ? event.data : '';
        if (!data) return;
        try {
          const frame = JSON.parse(data) as WorkerFrame;
          for (const handler of this.frameHandlers) handler(frame);
        } catch {
          // Ignore malformed frames from non-Quantz servers.
        }
      });
      ws.addEventListener('error', () => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          this.openPromise = null;
          reject(new Error('Connection failed. Check the address and that the worker is running.'));
        }
      });
      ws.addEventListener('close', (event) => {
        clearTimeout(timer);
        if (!settled) {
          settled = true;
          this.openPromise = null;
          reject(new Error('Connection closed before the worker answered'));
        }
        if (this.ws === ws) this.ws = null;
        this.openPromise = null;
        const info: TransportCloseInfo = { code: event.code, reason: event.reason, wasClean: event.wasClean };
        for (const handler of this.closeHandlers) handler(info);
      });
    });
    return this.openPromise;
  }

  send(frame: unknown): void {
    if (!this.ws || this.ws.readyState !== 1) throw new Error('Transport is not connected');
    this.ws.send(JSON.stringify(frame));
  }

  close(code = 1000, reason = 'client closed'): void {
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      try {
        ws.close(code, reason);
      } catch {
        // ignore
      }
    }
  }

  onFrame(cb: (frame: WorkerFrame) => void): () => void {
    this.frameHandlers.add(cb);
    return () => this.frameHandlers.delete(cb);
  }

  onClose(cb: (info: TransportCloseInfo) => void): () => void {
    this.closeHandlers.add(cb);
    return () => this.closeHandlers.delete(cb);
  }
}

/** Normalize an API base URL (http/https) into the relay WebSocket URL. */
export function relayUrl(apiBase: string, opts: { role: 'client' | 'worker'; deviceId: string; token: string }): string {
  const base = apiBase.replace(/\/+$/, '');
  const wsBase = base.replace(/^http:/i, 'ws:').replace(/^https:/i, 'wss:');
  const params = new URLSearchParams({ role: opts.role, deviceId: opts.deviceId, token: opts.token });
  return `${wsBase}/relay?${params.toString()}`;
}

/** Relay transport: talks to a worker through the Quantz API WebSocket relay. */
export function createRelayTransport(apiBase: string, deviceId: string, sessionToken: string): WebSocketTransport {
  return new WebSocketTransport(relayUrl(apiBase, { role: 'client', deviceId, token: sessionToken }));
}
