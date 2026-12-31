import { describe, expect, it, vi } from 'vitest';
import { WorkerClient, WorkerRpcError } from '../worker-client';
import { relayUrl, type Transport, type TransportCloseInfo } from '../transport';
import { QuantzApiClient, ApiError } from '../api-client';
import type { WorkerFrame } from '@quantz/shared';

class FakeTransport implements Transport {
  kind = 'fake';
  label = 'fake';
  open = false;
  sent: unknown[] = [];
  private frameCbs = new Set<(f: WorkerFrame) => void>();
  private closeCbs = new Set<(i: TransportCloseInfo) => void>();
  async connect() {
    this.open = true;
  }
  send(frame: unknown) {
    this.sent.push(frame);
  }
  close() {
    this.open = false;
    for (const cb of this.closeCbs) cb({ code: 1000, wasClean: true });
  }
  onFrame(cb: (f: WorkerFrame) => void) {
    this.frameCbs.add(cb);
    return () => this.frameCbs.delete(cb);
  }
  onClose(cb: (i: TransportCloseInfo) => void) {
    this.closeCbs.add(cb);
    return () => this.closeCbs.delete(cb);
  }
  isOpen() {
    return this.open;
  }
  emit(frame: WorkerFrame) {
    for (const cb of this.frameCbs) cb(frame);
  }
}

describe('relayUrl', () => {
  it('converts https to wss and keeps the device and token', () => {
    const url = relayUrl('https://api.example.com/', { role: 'client', deviceId: 'dev_1', token: 'abc' });
    expect(url).toBe('wss://api.example.com/relay?role=client&deviceId=dev_1&token=abc');
  });
  it('keeps ws for http', () => {
    expect(relayUrl('http://localhost:8787', { role: 'worker', deviceId: 'd', token: 't' })).toBe('ws://localhost:8787/relay?role=worker&deviceId=d&token=t');
  });
});

describe('WorkerClient', () => {
  it('completes the hello handshake and routes RPC responses', async () => {
    const transport = new FakeTransport();
    const client = new WorkerClient(transport);
    await client.connect();
    transport.emit({
      type: 'hello',
      workerId: 'w1',
      name: 'Test box',
      version: '0.1.0',
      protocol: '1.0',
      info: { workerId: 'w1', name: 'Test box', version: '0.1.0', protocol: '1.0', os: 'linux', osVersion: '1', arch: 'amd64', hostname: 'h', cpuModel: 'cpu', cpuCount: 4, totalMemMb: 8192, freeMemMb: 4096, storageFreeMb: 100000, storageTotalMb: 200000, workspaceRoot: '/w', tools: {} },
    });
    expect(client.status).toBe('ready');
    expect(client.info?.cpuCount).toBe(4);
    const hello = await client.waitForHello(100);
    expect(hello.name).toBe('Test box');

    const promise = client.request('ping', {});
    const req = transport.sent[0] as { id: string; method: string };
    expect(req.method).toBe('ping');
    transport.emit({ type: 'res', id: req.id, ok: true, result: { pong: true, time: 42 } });
    await expect(promise).resolves.toEqual({ pong: true, time: 42 });
  });

  it('rejects with WorkerRpcError on worker errors and timeouts', async () => {
    const transport = new FakeTransport();
    const client = new WorkerClient(transport);
    await client.connect();
    const p1 = client.request('fs.read', { path: '../etc/passwd' });
    const req = transport.sent[0] as { id: string };
    transport.emit({ type: 'res', id: req.id, ok: false, error: { code: 'forbidden', message: 'Path escapes workspace' } });
    await expect(p1).rejects.toBeInstanceOf(WorkerRpcError);
    await expect(p1).rejects.toMatchObject({ code: 'forbidden' });

    const p2 = client.request('ping', {}, { timeoutMs: 15 });
    await expect(p2).rejects.toMatchObject({ code: 'timeout' });
  });

  it('delivers typed events and rejects pending requests when the transport closes', async () => {
    const transport = new FakeTransport();
    const client = new WorkerClient(transport);
    await client.connect();
    const deltas: string[] = [];
    client.on('infer.delta', (p) => deltas.push(p.delta));
    transport.emit({ type: 'event', event: 'infer.delta', payload: { requestId: 'a', delta: 'Hi' } });
    transport.emit({ type: 'event', event: 'infer.delta', payload: { requestId: 'a', delta: ' there' } });
    expect(deltas.join('')).toBe('Hi there');

    const pending = client.request('ping', {});
    transport.close();
    await expect(pending).rejects.toMatchObject({ code: 'connection_closed' });
    expect(client.status).toBe('disconnected');
  });

  it('rejects immediately when disconnected', async () => {
    const client = new WorkerClient(new FakeTransport());
    await expect(client.request('ping', {})).rejects.toMatchObject({ code: 'not_connected' });
  });
});

describe('QuantzApiClient', () => {
  it('sends auth tokens and maps API errors', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fakeFetch = vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      if (url.endsWith('/v1/workspaces') && init?.method === 'GET') {
        return new Response(JSON.stringify({ workspaces: [{ id: 'ws1', name: 'Main' }] }), { status: 200 });
      }
      return new Response(JSON.stringify({ error: { message: 'Invalid credentials', code: 'invalid_credentials' } }), { status: 401 });
    });
    const api = new QuantzApiClient('https://api.example.com/', fakeFetch);
    api.setToken('tok');
    const list = await api.listWorkspaces();
    expect(list).toHaveLength(1);
    expect((calls[0].init?.headers as Record<string, string>).authorization).toBe('Bearer tok');

    await expect(api.login('a@b.c', 'nope')).rejects.toMatchObject({ code: 'invalid_credentials', status: 401 });
    await expect(api.login('a@b.c', 'nope')).rejects.toBeInstanceOf(ApiError);
    expect(calls[1].url).toBe('https://api.example.com/v1/auth/login');
  });
});
