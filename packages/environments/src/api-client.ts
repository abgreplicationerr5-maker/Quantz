import { relayUrl, WebSocketTransport } from './transport';

export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly code: string,
    public readonly body?: unknown,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export interface ApiUser {
  id: string;
  email: string;
  name?: string | null;
  avatarUrl?: string | null;
  emailVerified?: boolean;
  createdAt?: string;
}

export interface ApiWorkspace {
  id: string;
  name: string;
  ownerId?: string;
  environmentId?: string | null;
  kind?: string;
  role?: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface ApiWorkerDevice {
  id: string;
  name: string;
  workspaceId: string;
  userId?: string;
  online?: boolean;
  info?: Record<string, unknown>;
  lastSeenAt?: number | null;
  createdAt?: number;
  revokedAt?: number | null;
  [key: string]: unknown;
}

export interface ApiSecret {
  id: string;
  name: string;
  scope: string;
  environment: string;
  kind?: 'secret' | 'variable';
  masked?: boolean;
  value?: string;
  expiresAt?: number | null;
  createdAt?: number;
  updatedAt?: number;
  [key: string]: unknown;
}

export interface FetchLike {
  (input: string, init?: RequestInit): Promise<Response>;
}

/**
 * Client for a self-hosted Quantz API (apps/api). Handles session auth, cloud data,
 * the encrypted BYOK vault, the secrets manager, worker pairing and the relay.
 */
export class QuantzApiClient {
  token: string | null = null;

  constructor(
    public baseUrl: string,
    private readonly fetchImpl: FetchLike = (input, init) => fetch(input, init),
  ) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
  }

  setToken(token: string | null) {
    this.token = token;
  }

  private async request<T>(method: string, path: string, body?: unknown, opts: { auth?: boolean; signal?: AbortSignal; timeoutMs?: number } = {}): Promise<T> {
    const headers: Record<string, string> = { accept: 'application/json' };
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (opts.auth !== false && this.token) headers.authorization = `Bearer ${this.token}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 30_000);
    const onAbort = () => controller.abort();
    opts.signal?.addEventListener('abort', onAbort, { once: true });
    try {
      const res = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller.signal,
      });
      const text = await res.text();
      let json: unknown = null;
      if (text) {
        try {
          json = JSON.parse(text);
        } catch {
          json = { message: text };
        }
      }
      if (!res.ok) {
        const obj = (json ?? {}) as { error?: { message?: string; code?: string } | string; message?: string; code?: string };
        const errorObj = typeof obj.error === 'object' ? obj.error : undefined;
        const message = errorObj?.message || (typeof obj.error === 'string' ? obj.error : undefined) || obj.message || `Request failed with status ${res.status}`;
        const code = errorObj?.code || obj.code || `http_${res.status}`;
        throw new ApiError(message, res.status, code, json);
      }
      return json as T;
    } catch (error) {
      if (error instanceof ApiError) throw error;
      if ((error as { name?: string })?.name === 'AbortError') {
        if (opts.signal?.aborted) throw error;
        throw new ApiError(`Request to ${this.baseUrl} timed out`, 0, 'timeout');
      }
      throw new ApiError(error instanceof Error ? error.message : 'Network error', 0, 'network_error');
    } finally {
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', onAbort);
    }
  }

  /* ---------- Health & auth ---------- */

  health(): Promise<{ ok: boolean; version?: string; time?: number }> {
    return this.request('GET', '/health', undefined, { auth: false });
  }

  register(email: string, password: string, name?: string) {
    return this.request<{ user: ApiUser; token: string; verification?: { required: boolean; sent: boolean; devToken?: string } }>(
      'POST',
      '/v1/auth/register',
      { email, password, name },
      { auth: false },
    );
  }

  login(email: string, password: string) {
    return this.request<{ user: ApiUser; token: string; expiresAt?: number }>('POST', '/v1/auth/login', { email, password }, { auth: false });
  }

  logout() {
    return this.request<{ ok: true }>('POST', '/v1/auth/logout');
  }

  me() {
    return this.request<{ user: ApiUser }>('GET', '/v1/auth/me');
  }

  verifyEmail(token: string) {
    return this.request<{ ok: true; user: ApiUser }>('POST', '/v1/auth/verify', { token }, { auth: false });
  }

  forgotPassword(email: string) {
    return this.request<{ ok: true; devToken?: string }>('POST', '/v1/auth/password/forgot', { email }, { auth: false });
  }

  resetPassword(token: string, password: string) {
    return this.request<{ ok: true }>('POST', '/v1/auth/password/reset', { token, password }, { auth: false });
  }

  updateProfile(patch: { name?: string; avatarUrl?: string }) {
    return this.request<{ user: ApiUser }>('PATCH', '/v1/auth/profile', patch);
  }

  deleteAccount() {
    return this.request<{ ok: true }>('DELETE', '/v1/auth/account');
  }

  exportData() {
    return this.request<Record<string, unknown>>('GET', '/v1/auth/export');
  }

  githubOAuthUrl(redirect: string): string {
    return `${this.baseUrl}/v1/auth/github/start?redirect=${encodeURIComponent(redirect)}`;
  }

  /* ---------- Workspaces, projects, conversations ---------- */

  async listWorkspaces(): Promise<ApiWorkspace[]> {
    const res = await this.request<{ workspaces: ApiWorkspace[] }>('GET', '/v1/workspaces');
    return res.workspaces ?? [];
  }

  async createWorkspace(input: { name: string; kind?: string; environmentId?: string | null }): Promise<ApiWorkspace> {
    const res = await this.request<{ workspace: ApiWorkspace }>('POST', '/v1/workspaces', input);
    return res.workspace;
  }

  async updateWorkspace(id: string, patch: Partial<ApiWorkspace>): Promise<ApiWorkspace> {
    const res = await this.request<{ workspace: ApiWorkspace }>('PATCH', `/v1/workspaces/${encodeURIComponent(id)}`, patch);
    return res.workspace;
  }

  deleteWorkspace(id: string) {
    return this.request<{ ok: true }>('DELETE', `/v1/workspaces/${encodeURIComponent(id)}`);
  }

  listProjects(workspaceId: string): Promise<{ projects: Array<Record<string, unknown>> }> {
    return this.request('GET', `/v1/workspaces/${encodeURIComponent(workspaceId)}/projects`);
  }

  listConversations(): Promise<{ conversations: Array<Record<string, unknown>> }> {
    return this.request('GET', '/v1/conversations');
  }

  getConversation(id: string): Promise<{ conversation: Record<string, unknown> }> {
    return this.request('GET', `/v1/conversations/${encodeURIComponent(id)}`);
  }

  saveConversation(conv: { id: string; title: string; messages: unknown[]; pinned?: boolean; parentId?: string; workspaceId?: string | null }) {
    return this.request<{ conversation: Record<string, unknown> }>('PUT', `/v1/conversations/${encodeURIComponent(conv.id)}`, conv);
  }

  deleteConversation(id: string) {
    return this.request<{ ok: true }>('DELETE', `/v1/conversations/${encodeURIComponent(id)}`);
  }

  /* ---------- Settings, vault, usage, checkpoints ---------- */

  getSettings<T = Record<string, unknown>>(): Promise<{ data: T; updatedAt: number | null }> {
    return this.request('GET', '/v1/settings');
  }

  putSettings(data: unknown) {
    return this.request<{ ok: true; updatedAt: number }>('PUT', '/v1/settings', { data });
  }

  getVault<T = Array<{ id: string; ciphertext: string; updatedAt: number }>>(): Promise<{ items: T }> {
    return this.request('GET', '/v1/vault');
  }

  putVault(items: Array<{ id: string; ciphertext: string }>) {
    return this.request<{ ok: true; count: number }>('PUT', '/v1/vault', { items });
  }

  recordUsage(record: Record<string, unknown>) {
    return this.request<{ ok: true; id: string }>('POST', '/v1/usage', record);
  }

  getUsage(): Promise<Record<string, unknown>> {
    return this.request('GET', '/v1/usage');
  }

  saveCheckpoint(checkpoint: { id: string; workspaceId?: string | null; label: string; files: unknown[] }) {
    return this.request<{ checkpoint: Record<string, unknown> }>('POST', '/v1/checkpoints', checkpoint);
  }

  listCheckpoints(): Promise<{ checkpoints: Array<Record<string, unknown>> }> {
    return this.request('GET', '/v1/checkpoints');
  }

  deleteCheckpoint(id: string) {
    return this.request<{ ok: true }>('DELETE', `/v1/checkpoints/${encodeURIComponent(id)}`);
  }

  /* ---------- Secrets ---------- */

  async listSecrets(workspaceId: string): Promise<ApiSecret[]> {
    const res = await this.request<{ secrets: ApiSecret[] }>('GET', `/v1/workspaces/${encodeURIComponent(workspaceId)}/secrets`);
    return res.secrets ?? [];
  }

  createSecret(workspaceId: string, input: { name: string; value: string; scope?: string; environment?: string; kind?: string; expiresAt?: number | null }) {
    return this.request<{ secret: ApiSecret }>('POST', `/v1/workspaces/${encodeURIComponent(workspaceId)}/secrets`, input);
  }

  revealSecret(id: string) {
    return this.request<{ id: string; name: string; value: string }>('POST', `/v1/secrets/${encodeURIComponent(id)}/reveal`);
  }

  updateSecret(id: string, patch: { name?: string; value?: string; scope?: string; environment?: string; kind?: string; expiresAt?: number | null }) {
    return this.request<{ ok: true; rotated?: boolean }>('PATCH', `/v1/secrets/${encodeURIComponent(id)}`, patch);
  }

  deleteSecret(id: string) {
    return this.request<{ ok: true }>('DELETE', `/v1/secrets/${encodeURIComponent(id)}`);
  }

  secretAudit(workspaceId: string) {
    return this.request<{ events: Array<Record<string, unknown>> }>('GET', `/v1/workspaces/${encodeURIComponent(workspaceId)}/secrets/audit`);
  }

  /* ---------- Workers ---------- */

  createPairing(workspaceId: string | null, name?: string) {
    return this.request<{ code: string; expiresAt: number; workspaceId: string; expiresInSeconds: number }>('POST', '/v1/workers/pairing', {
      workspaceId,
      name,
    });
  }

  enrollWorker(input: { code: string; name: string; info?: Record<string, unknown> }) {
    return this.request<{ deviceId: string; token: string; workspaceId: string; userId?: string; device?: ApiWorkerDevice }>(
      'POST',
      '/v1/workers/enroll',
      input,
      { auth: false },
    );
  }

  async listWorkers(): Promise<ApiWorkerDevice[]> {
    const res = await this.request<{ workers: ApiWorkerDevice[] }>('GET', '/v1/workers');
    return res.workers ?? [];
  }

  renameWorker(id: string, name: string) {
    return this.request<{ worker: ApiWorkerDevice }>('PATCH', `/v1/workers/${encodeURIComponent(id)}`, { name });
  }

  revokeWorker(id: string) {
    return this.request<{ ok: true }>('DELETE', `/v1/workers/${encodeURIComponent(id)}`);
  }

  workerHeartbeat(id: string, deviceToken: string) {
    return this.request<{ ok: true; time: number }>('POST', `/v1/workers/${encodeURIComponent(id)}/heartbeat`, {}, { auth: false, timeoutMs: 10_000 }).catch(() => null);
  }

  /** Open a relay WebSocket to a paired worker. Requires a valid session token. */
  openRelay(deviceId: string): WebSocketTransport {
    if (!this.token) throw new ApiError('Sign in to the Quantz API before connecting to a paired worker', 401, 'unauthorized');
    return new WebSocketTransport(relayUrl(this.baseUrl, { role: 'client', deviceId, token: this.token }));
  }
}
