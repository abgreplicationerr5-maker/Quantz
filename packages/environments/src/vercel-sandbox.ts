/**
 * Minimal client for the Vercel Sandbox REST API.
 *
 * Docs: https://vercel.com/docs/vercel-sandbox and https://vercel.com/docs/rest-api (Sandboxes).
 * The Sandbox API lives under https://vercel.com/api and requires a Vercel access token
 * plus teamId/projectId. Nothing is provisioned unless the user explicitly creates a sandbox.
 */

export interface VercelSandboxCredentials {
  token: string;
  teamId?: string;
  projectId?: string;
  baseUrl?: string;
  fetch?: typeof fetch;
}

export interface VercelSandbox {
  id?: string;
  name: string;
  sessionId?: string;
  status?: string;
  createdAt?: number;
  expiresAt?: number;
  routes?: Array<{ port: number; subdomain?: string; url?: string }>;
  [key: string]: unknown;
}

export interface VercelCommandResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  cmdId?: string;
  durationMs?: number;
}

export class VercelSandboxError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly code?: string,
  ) {
    super(message);
    this.name = 'VercelSandboxError';
  }
}

export class VercelSandboxClient {
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly creds: VercelSandboxCredentials) {
    this.baseUrl = (creds.baseUrl || 'https://vercel.com/api').replace(/\/+$/, '');
    this.fetchImpl = creds.fetch || ((input, init) => fetch(input, init));
  }

  get configured(): boolean {
    return Boolean(this.creds.token);
  }

  private url(path: string, extra: Record<string, string> = {}): string {
    const params = new URLSearchParams(extra);
    if (this.creds.teamId) params.set('teamId', this.creds.teamId);
    const q = params.toString();
    return `${this.baseUrl}${path}${q ? `?${q}` : ''}`;
  }

  private async request<T>(method: string, path: string, body?: unknown, extraQuery: Record<string, string> = {}): Promise<T> {
    if (!this.creds.token) throw new VercelSandboxError('A Vercel access token is required for Vercel Sandbox', 401, 'not_configured');
    let res: Response;
    try {
      res = await this.fetchImpl(this.url(path, extraQuery), {
        method,
        headers: {
          authorization: `Bearer ${this.creds.token}`,
          ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
          accept: 'application/json',
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch (error) {
      throw new VercelSandboxError(error instanceof Error ? error.message : 'Network error', 0, 'network_error');
    }
    const text = await res.text();
    let json: unknown = null;
    if (text) {
      try {
        json = JSON.parse(text);
      } catch {
        json = null;
      }
    }
    if (!res.ok) {
      const err = json as { error?: { message?: string; code?: string } | string; message?: string } | null;
      const message =
        (typeof err?.error === 'object' ? err?.error?.message : typeof err?.error === 'string' ? err.error : undefined) ||
        err?.message ||
        `Vercel Sandbox request failed (${res.status})`;
      const code = typeof err?.error === 'object' ? err?.error?.code : undefined;
      throw new VercelSandboxError(message, res.status, code);
    }
    return json as T;
  }

  /** Create a sandbox. Uses v2 when a runtime is selected, v3 otherwise (matches the official SDK). */
  async create(input: {
    name?: string;
    runtime?: string;
    image?: string;
    timeoutMs?: number;
    resources?: { vcpus?: number };
    ports?: number[];
    env?: Record<string, string>;
  }): Promise<VercelSandbox> {
    const payload: Record<string, unknown> = {
      projectId: this.creds.projectId,
      name: input.name,
      timeout: input.timeoutMs,
      resources: input.resources,
      ports: input.ports,
      env: input.env,
      image: input.image,
    };
    if (input.runtime) payload.runtime = input.runtime;
    const path = input.runtime ? '/v2/sandboxes' : '/v3/sandboxes';
    const res = await this.request<{ sandbox?: VercelSandbox } & VercelSandbox>('POST', path, payload);
    const sb = (res.sandbox ?? res) as VercelSandbox;
    if (sb.sessionId && sb.id && !sb.name) sb.name = sb.id;
    return sb;
  }

  async get(name: string): Promise<VercelSandbox> {
    const res = await this.request<{ sandbox?: VercelSandbox } & VercelSandbox>('GET', `/v2/sandboxes/${encodeURIComponent(name)}`);
    return res.sandbox ?? res;
  }

  async list(): Promise<VercelSandbox[]> {
    const res = await this.request<{ sandboxes?: VercelSandbox[] }>('GET', '/v2/sandboxes');
    return res.sandboxes ?? [];
  }

  async delete(name: string): Promise<void> {
    await this.request('DELETE', `/v2/sandboxes/${encodeURIComponent(name)}`);
  }

  /** Execute a command in a running session and wait for completion. */
  async runCommand(
    sessionId: string,
    input: { command: string; args?: string[]; cwd?: string; env?: Record<string, string>; timeoutMs?: number },
  ): Promise<VercelCommandResult> {
    const started = Date.now();
    const res = await this.fetchImpl(this.url(`/v2/sandboxes/sessions/${encodeURIComponent(sessionId)}/cmd`, { wait: 'true' }), {
      method: 'POST',
      headers: {
        authorization: `Bearer ${this.creds.token}`,
        'content-type': 'application/json',
        accept: 'application/json',
      },
      body: JSON.stringify({
        command: input.command,
        args: input.args ?? [],
        cwd: input.cwd,
        env: input.env,
        timeout: input.timeoutMs,
      }),
    });
    const text = await res.text();
    if (!res.ok) throw new VercelSandboxError(`Command failed to start (${res.status})`, res.status);
    // The wait=true variant streams NDJSON: command metadata, log lines, finished frame.
    let exitCode = 0;
    let stdout = '';
    let stderr = '';
    let cmdId: string | undefined;
    for (const line of text.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed.startsWith('{')) continue;
      let frame: Record<string, unknown>;
      try {
        frame = JSON.parse(trimmed) as Record<string, unknown>;
      } catch {
        continue;
      }
      if (typeof frame.cmdId === 'string') cmdId = frame.cmdId;
      if (typeof frame.exitCode === 'number') exitCode = frame.exitCode;
      const stream = frame.stream as string | undefined;
      const data = typeof frame.data === 'string' ? frame.data : undefined;
      if (stream === 'stdout' && data) stdout += data;
      else if (stream === 'stderr' && data) stderr += data;
    }
    return { exitCode, stdout, stderr, cmdId, durationMs: Date.now() - started };
  }

  /** Stop a running session. */
  async stopSession(sessionId: string): Promise<void> {
    await this.request('POST', `/v2/sandboxes/sessions/${encodeURIComponent(sessionId)}/stop`, {});
  }
}
