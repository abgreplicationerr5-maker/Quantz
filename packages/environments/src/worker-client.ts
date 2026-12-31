import type {
  RpcRequest,
  RpcResponse,
  WorkerEventMap,
  WorkerFrame,
  WorkerHello,
  WorkerMethod,
  WorkerRpcMap,
  SystemInfo,
} from '@quantz/shared';
import { uid } from '@quantz/shared';
import type { Transport, TransportCloseInfo } from './transport';

export type WorkerStatus = 'disconnected' | 'connecting' | 'connected' | 'ready' | 'error';

export class WorkerRpcError extends Error {
  constructor(
    message: string,
    public readonly code: string,
    public readonly method?: string,
  ) {
    super(message);
    this.name = 'WorkerRpcError';
  }
}

export interface RequestOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
}

interface Pending {
  method: string;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
  cleanup?: () => void;
}

/**
 * Typed JSON-RPC client for a Quantz worker over any Transport.
 * Handles the hello handshake, request timeouts, cancellation and typed events.
 */
export class WorkerClient {
  hello: WorkerHello | null = null;
  info: SystemInfo | null = null;
  status: WorkerStatus = 'disconnected';
  lastError: string | null = null;
  connectedAt: number | null = null;

  private pending = new Map<string, Pending>();
  private eventHandlers = new Map<string, Set<(payload: unknown) => void>>();
  private statusHandlers = new Set<(status: WorkerStatus) => void>();
  private anyHandlers = new Set<(frame: WorkerFrame) => void>();
  private unsubFrame: (() => void) | null = null;
  private unsubClose: (() => void) | null = null;
  private helloWaiters: Array<(hello: WorkerHello) => void> = [];
  private closedIntentionally = false;

  constructor(readonly transport: Transport) {}

  onStatus(cb: (status: WorkerStatus) => void): () => void {
    this.statusHandlers.add(cb);
    return () => this.statusHandlers.delete(cb);
  }

  onAny(cb: (frame: WorkerFrame) => void): () => void {
    this.anyHandlers.add(cb);
    return () => this.anyHandlers.delete(cb);
  }

  on<E extends keyof WorkerEventMap>(event: E, cb: (payload: WorkerEventMap[E]) => void): () => void {
    let set = this.eventHandlers.get(event);
    if (!set) {
      set = new Set();
      this.eventHandlers.set(event, set);
    }
    const wrapped = cb as (payload: unknown) => void;
    set.add(wrapped);
    return () => set!.delete(wrapped);
  }

  private setStatus(status: WorkerStatus, error?: string) {
    this.status = status;
    if (error !== undefined) this.lastError = error;
    for (const cb of this.statusHandlers) cb(status);
  }

  /** Connect the transport. Resolves when the socket is open; the worker hello may arrive slightly later. */
  async connect(): Promise<void> {
    if (this.transport.isOpen()) return;
    this.closedIntentionally = false;
    this.hello = null;
    this.info = null;
    this.setStatus('connecting', '');
    this.unsubFrame?.();
    this.unsubClose?.();
    this.unsubFrame = this.transport.onFrame((frame) => this.handleFrame(frame));
    this.unsubClose = this.transport.onClose((info) => this.handleClose(info));
    try {
      await this.transport.connect();
      if (this.status === 'connecting') this.setStatus('connected');
      this.connectedAt = Date.now();
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Connection failed';
      this.setStatus('error', message);
      throw error;
    }
  }

  /** Wait until the worker hello has arrived (or reject after timeout). */
  waitForHello(timeoutMs = 8000): Promise<WorkerHello> {
    if (this.hello) return Promise.resolve(this.hello);
    return new Promise<WorkerHello>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.helloWaiters = this.helloWaiters.filter((w) => w !== onHello);
        reject(new Error('The worker did not identify itself in time'));
      }, timeoutMs);
      const onHello = (hello: WorkerHello) => {
        clearTimeout(timer);
        resolve(hello);
      };
      this.helloWaiters.push(onHello);
    });
  }

  private handleFrame(frame: WorkerFrame) {
    for (const cb of this.anyHandlers) cb(frame);
    if (frame.type === 'hello') {
      this.hello = frame;
      this.info = frame.info;
      this.setStatus('ready', '');
      const waiters = this.helloWaiters;
      this.helloWaiters = [];
      for (const w of waiters) w(frame);
      return;
    }
    if (frame.type === 'res') {
      const res = frame as RpcResponse;
      const pending = this.pending.get(res.id);
      if (!pending) return;
      this.pending.delete(res.id);
      clearTimeout(pending.timer);
      pending.cleanup?.();
      if (res.ok) pending.resolve(res.result);
      else pending.reject(new WorkerRpcError(res.error?.message || 'Worker request failed', res.error?.code || 'worker_error', pending.method));
      return;
    }
    if (frame.type === 'event') {
      const set = this.eventHandlers.get(frame.event);
      if (set) {
        for (const cb of set) {
          try {
            cb(frame.payload);
          } catch {
            // A broken listener must not break the frame loop.
          }
        }
      }
    }
  }

  private handleClose(info: TransportCloseInfo) {
    const wasReady = this.status === 'ready' || this.status === 'connected';
    for (const [, pending] of this.pending) {
      clearTimeout(pending.timer);
      pending.cleanup?.();
      pending.reject(new WorkerRpcError('Connection to the environment was closed', 'connection_closed', pending.method));
    }
    this.pending.clear();
    if (!this.closedIntentionally && wasReady) {
      this.setStatus('disconnected', info.reason || 'The environment disconnected');
    } else if (this.closedIntentionally) {
      this.setStatus('disconnected', '');
    }
  }

  /** Send a request and await the worker's response. */
  request<M extends WorkerMethod>(
    method: M,
    params: WorkerRpcMap[M]['params'],
    opts: RequestOptions = {},
  ): Promise<WorkerRpcMap[M]['result']> {
    return this.requestRaw(method, params, opts) as Promise<WorkerRpcMap[M]['result']>;
  }

  requestRaw(method: string, params: unknown, opts: RequestOptions = {}): Promise<unknown> {
    if (!this.transport.isOpen()) {
      return Promise.reject(new WorkerRpcError('The environment is not connected', 'not_connected', method));
    }
    if (opts.signal?.aborted) {
      return Promise.reject(new DOMException('Aborted', 'AbortError'));
    }
    const id = uid('r');
    const timeoutMs = opts.timeoutMs ?? 30_000;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        cleanup?.();
        reject(new WorkerRpcError(`Request timed out after ${Math.round(timeoutMs / 1000)}s (${method})`, 'timeout', method));
      }, timeoutMs);
      let cleanup: (() => void) | undefined;
      if (opts.signal) {
        const onAbort = () => {
          const entry = this.pending.get(id);
          if (!entry) return;
          this.pending.delete(id);
          clearTimeout(entry.timer);
          reject(new DOMException('Aborted', 'AbortError'));
        };
        opts.signal.addEventListener('abort', onAbort, { once: true });
        cleanup = () => opts.signal?.removeEventListener('abort', onAbort);
      }
      this.pending.set(id, { method, resolve, reject, timer, cleanup });
      const req: RpcRequest = { type: 'req', id, method, params };
      try {
        this.transport.send(req);
      } catch (error) {
        this.pending.delete(id);
        clearTimeout(timer);
        cleanup?.();
        reject(error instanceof Error ? error : new Error('Could not send request'));
      }
    });
  }

  close(): void {
    this.closedIntentionally = true;
    this.unsubFrame?.();
    this.unsubClose?.();
    this.transport.close();
    this.setStatus('disconnected', '');
    this.hello = null;
  }
}
