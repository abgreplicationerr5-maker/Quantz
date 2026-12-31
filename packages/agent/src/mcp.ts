import type { ToolDefinition } from '@quantz/shared';
import type { ToolExecutionResult } from './types';

/**
 * Model Context Protocol (MCP) client.
 *
 * Speaks JSON-RPC 2.0 to remote MCP servers over Streamable HTTP (with SSE responses) and
 * falls back to the legacy HTTP+SSE transport. Works in browsers, the desktop app and Node.
 */

export const MCP_PROTOCOL_VERSION = '2025-06-18';
const DEFAULT_TIMEOUT_MS = 30_000;
const SSE_ENDPOINT_TIMEOUT_MS = 20_000;
const MAX_TOOL_PAGES = 20;
const MAX_HEADER_VALUE = 8_192;

export class McpError extends Error {
  code?: string | number;
  status?: number;

  constructor(message: string, opts: { code?: string | number; status?: number } = {}) {
    super(message);
    this.name = 'McpError';
    this.code = opts.code;
    this.status = opts.status;
  }
}

export type McpTransport = 'auto' | 'http' | 'sse';

export interface McpServerConfig {
  id: string;
  name: string;
  url: string;
  transport?: McpTransport;
  headers?: Record<string, string>;
  enabled: boolean;
  /** Tool names exposed to the model. null or undefined exposes every tool on the server. */
  enabledTools?: string[] | null;
}

export interface McpTool {
  /** Qualified name exposed to the model, for example mcp__deepwiki__ask_wiki_question. */
  qualifiedName: string;
  /** Tool name on the MCP server. */
  name: string;
  serverId: string;
  serverName: string;
  title?: string;
  description: string;
  inputSchema: Record<string, unknown>;
  /** True only when the server marks the tool read-only and not destructive. */
  readOnly: boolean;
  destructive: boolean;
}

export interface McpClientOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  clientInfo?: { name: string; version: string };
  signal?: AbortSignal;
}

interface JsonRpcMessage {
  jsonrpc?: string;
  id?: number | string | null;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { code?: number; message?: string; data?: unknown };
}

interface RawMcpTool {
  name?: unknown;
  title?: unknown;
  description?: unknown;
  inputSchema?: unknown;
  annotations?: { readOnlyHint?: unknown; destructiveHint?: unknown; idempotentHint?: unknown } | null;
}

export interface McpToolResult {
  ok: boolean;
  output: string;
  error?: string;
}

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

export function validateMcpUrl(raw: string): string {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) throw new McpError('Enter the MCP server URL.', { code: 'invalid_url' });
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new McpError('The MCP server URL is not valid. Example: https://mcp.example.com/mcp', { code: 'invalid_url' });
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new McpError('The MCP server URL must start with https:// or http://.', { code: 'invalid_url' });
  }
  if (url.username || url.password) {
    throw new McpError('Remove the user name and password from the URL. Put credentials in the headers instead.', { code: 'invalid_url' });
  }
  return url.toString();
}

/** Clean header maps from user input. Drops invalid names, newlines and oversized values. */
export function sanitizeMcpHeaders(input: Record<string, string> | undefined | null): Record<string, string> {
  const out: Record<string, string> = {};
  if (!input || typeof input !== 'object') return out;
  for (const [rawKey, rawValue] of Object.entries(input)) {
    if (typeof rawValue !== 'string') continue;
    const key = rawKey.trim();
    const value = rawValue.trim();
    if (!key || !value) continue;
    if (!/^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/.test(key) || key.length > 100) continue;
    if (/[\r\n]/.test(value) || value.length > MAX_HEADER_VALUE) continue;
    const lower = key.toLowerCase();
    if (['host', 'content-length', 'connection', 'transfer-encoding', 'upgrade', 'accept-encoding'].includes(lower)) continue;
    out[key] = value;
  }
  return out;
}

/** Parse a "Name: Value" per line block (the format used in Settings → MCP servers). */
export function parseMcpHeaderLines(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const idx = trimmed.indexOf(':');
    if (idx <= 0) continue;
    const key = trimmed.slice(0, idx).trim();
    const value = trimmed.slice(idx + 1).trim();
    if (key && value) out[key] = value;
  }
  return sanitizeMcpHeaders(out);
}

export function formatMcpHeaders(headers: Record<string, string> | undefined | null): string {
  return Object.entries(headers ?? {})
    .map(([key, value]) => `${key}: ${value}`)
    .join('\n');
}

function slugPart(value: string, fallback: string, max: number): string {
  const slug = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, max)
    .replace(/_+$/g, '');
  return slug || fallback;
}

/** Build a provider-safe tool name (letters, digits, underscore and dash, at most 64 chars). */
export function qualifiedMcpToolName(serverName: string, toolName: string, used?: Set<string>): string {
  const server = slugPart(serverName, 'server', 20);
  const tool = slugPart(toolName, 'tool', 32);
  const base = `mcp__${server}__${tool}`.slice(0, 64).replace(/_+$/g, '');
  if (!used || !used.has(base)) return base;
  for (let i = 2; i < 1000; i++) {
    const suffix = `_${i}`;
    const candidate = `${base.slice(0, 64 - suffix.length)}${suffix}`;
    if (!used.has(candidate)) return candidate;
  }
  return `${base.slice(0, 58)}_${Date.now().toString(36).slice(-4)}`;
}

function normalizeInputSchema(schema: unknown): Record<string, unknown> {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) {
    return { type: 'object', properties: {} };
  }
  const raw = schema as Record<string, unknown>;
  const out: Record<string, unknown> = { ...raw };
  if (out.type !== 'object') {
    // Some servers omit type on object schemas, or send a union. Providers need an object schema.
    out.type = 'object';
  }
  if (!out.properties || typeof out.properties !== 'object' || Array.isArray(out.properties)) out.properties = {};
  return out;
}

function normalizeTool(raw: RawMcpTool): Omit<McpTool, 'qualifiedName' | 'serverId' | 'serverName'> | null {
  if (!raw || typeof raw.name !== 'string' || !raw.name.trim()) return null;
  const annotations = raw.annotations && typeof raw.annotations === 'object' ? raw.annotations : null;
  const readOnlyHint = annotations?.readOnlyHint === true;
  const destructiveHint = annotations?.destructiveHint === true;
  const readOnly = readOnlyHint && !destructiveHint;
  const title = typeof raw.title === 'string' && raw.title.trim() ? raw.title.trim() : undefined;
  const description =
    typeof raw.description === 'string' && raw.description.trim()
      ? raw.description.trim()
      : title || `MCP tool ${raw.name}`;
  return {
    name: raw.name.trim(),
    title,
    description,
    inputSchema: normalizeInputSchema(raw.inputSchema),
    readOnly,
    destructive: !readOnly,
  };
}

/** Attach qualified names and server metadata to the tools returned by a client. */
export function buildMcpTools(
  server: { id: string; name: string },
  rawTools: Array<Omit<McpTool, 'qualifiedName' | 'serverId' | 'serverName'>>,
  used?: Set<string>,
): McpTool[] {
  const names = used ?? new Set<string>();
  return rawTools.map((tool) => {
    const qualifiedName = qualifiedMcpToolName(server.name, tool.name, names);
    names.add(qualifiedName);
    return { ...tool, inputSchema: normalizeInputSchema(tool.inputSchema), qualifiedName, serverId: server.id, serverName: server.name };
  });
}

export function filterEnabledMcpTools(config: McpServerConfig, tools: McpTool[]): McpTool[] {
  if (config.enabledTools == null) return tools;
  const enabled = new Set(config.enabledTools);
  return tools.filter((tool) => enabled.has(tool.name));
}

export function mcpToToolDefinition(tool: McpTool): ToolDefinition {
  const prefix = `[MCP server: ${tool.serverName}] `;
  return {
    name: tool.qualifiedName,
    description: `${prefix}${tool.description}`.slice(0, 1024),
    parameters: normalizeInputSchema(tool.inputSchema),
  };
}

/** Convert an MCP tools/call result into plain text for the model. */
export function formatMcpToolResult(result: unknown): string {
  if (!result || typeof result !== 'object') return '';
  const value = result as { content?: unknown; structuredContent?: unknown; isError?: unknown };
  const parts: string[] = [];
  if (Array.isArray(value.content)) {
    for (const raw of value.content) {
      if (!raw || typeof raw !== 'object') continue;
      const item = raw as Record<string, unknown>;
      switch (item.type) {
        case 'text':
          if (typeof item.text === 'string') parts.push(item.text);
          break;
        case 'image':
        case 'audio': {
          const mime = typeof item.mimeType === 'string' ? item.mimeType : item.type;
          const size = typeof item.data === 'string' ? Math.round((item.data.length * 3) / 4) : 0;
          parts.push(`[${item.type}: ${mime}${size ? `, ${size} bytes` : ''}]`);
          break;
        }
        case 'resource': {
          const resource = (item.resource ?? {}) as Record<string, unknown>;
          if (typeof resource.text === 'string') parts.push(resource.text);
          else parts.push(`[resource: ${typeof resource.uri === 'string' ? resource.uri : 'embedded'}]`);
          break;
        }
        case 'resource_link': {
          const label = typeof item.name === 'string' ? item.name : 'resource';
          const uri = typeof item.uri === 'string' ? item.uri : '';
          parts.push(`[resource link: ${label}${uri ? ` (${uri})` : ''}]`);
          break;
        }
        default:
          parts.push(JSON.stringify(item).slice(0, 2000));
      }
    }
  }
  let text = parts.join('\n').trim();
  if (!text && value.structuredContent !== undefined) {
    try {
      text = JSON.stringify(value.structuredContent, null, 2);
    } catch {
      text = String(value.structuredContent);
    }
  }
  if (!text && value.isError === true) text = 'The MCP tool reported an error.';
  return text;
}

function extractServerErrorMessage(text: string): string | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  try {
    const parsed = JSON.parse(trimmed) as Record<string, unknown>;
    const err = parsed.error;
    if (typeof err === 'string') {
      const desc = typeof parsed.error_description === 'string' ? parsed.error_description : '';
      return desc ? `${err}: ${desc}` : err;
    }
    if (err && typeof err === 'object') {
      const message = (err as { message?: unknown }).message;
      if (typeof message === 'string' && message.trim()) return message.trim();
    }
    if (typeof parsed.message === 'string' && parsed.message.trim()) return parsed.message.trim();
  } catch {
    // Not JSON.
  }
  return trimmed.length <= 240 ? trimmed : `${trimmed.slice(0, 240)}…`;
}

function httpErrorMessage(status: number, body: string): string {
  const detail = extractServerErrorMessage(body);
  if (status === 401 || status === 403) {
    return `The MCP server rejected the request (HTTP ${status}). Check the URL and the request headers.${detail ? ` ${detail}` : ''}`;
  }
  if (status === 404) return `The MCP server endpoint was not found (HTTP 404). Check the server URL.${detail ? ` ${detail}` : ''}`;
  if (status === 405) return `The MCP server does not accept POST requests at this URL (HTTP 405).${detail ? ` ${detail}` : ''}`;
  if (status === 429) return `The MCP server is rate-limiting requests (HTTP 429). Try again shortly.${detail ? ` ${detail}` : ''}`;
  return `The MCP server returned HTTP ${status}.${detail ? ` ${detail}` : ''}`;
}

function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError' || (error instanceof Error && error.name === 'AbortError');
}

function linkedSignal(external: AbortSignal | undefined, timeoutMs: number): { signal: AbortSignal; cleanup: () => void; timedOut: () => boolean } {
  const ctrl = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    ctrl.abort();
  }, Math.max(1000, timeoutMs));
  const onAbort = () => ctrl.abort();
  if (external) {
    if (external.aborted) ctrl.abort();
    else external.addEventListener('abort', onAbort, { once: true });
  }
  return {
    signal: ctrl.signal,
    cleanup: () => {
      clearTimeout(timer);
      external?.removeEventListener('abort', onAbort);
    },
    timedOut: () => timedOut,
  };
}

/** Read a text/event-stream response and call onEvent for each complete event. Stops when onEvent returns true. */
async function readSseEvents(res: Response, onEvent: (event: string, data: string) => boolean | void): Promise<void> {
  const body = res.body;
  if (!body) return;
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let eventName = 'message';
  let dataLines: string[] = [];
  let stopped = false;

  const dispatch = (): boolean => {
    if (!dataLines.length) {
      eventName = 'message';
      return false;
    }
    const data = dataLines.join('\n');
    const name = eventName || 'message';
    eventName = 'message';
    dataLines = [];
    return onEvent(name, data) === true;
  };

  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let nl: number;
      while ((nl = buffer.indexOf('\n')) >= 0) {
        const rawLine = buffer.slice(0, nl);
        buffer = buffer.slice(nl + 1);
        const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
        if (line === '') {
          if (dispatch()) {
            stopped = true;
            break;
          }
          continue;
        }
        if (line.startsWith(':')) continue;
        if (line.startsWith('event:')) eventName = line.slice(6).trim() || 'message';
        else if (line.startsWith('data:')) dataLines.push(line.slice(5).replace(/^ /, ''));
      }
      if (stopped) break;
    }
    if (!stopped) {
      buffer += decoder.decode();
      if (buffer.trim()) {
        const line = buffer.replace(/\r$/, '');
        if (line.startsWith('data:')) dataLines.push(line.slice(5).replace(/^ /, ''));
        dispatch();
      } else {
        dispatch();
      }
    }
  } finally {
    if (stopped) {
      try {
        await reader.cancel();
      } catch {
        // The stream may already be closed.
      }
    }
    try {
      reader.releaseLock();
    } catch {
      // ignore
    }
  }
}

function parseSseResponse(res: Response, id: number): Promise<JsonRpcMessage> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      fn();
    };
    readSseEvents(res, (_event, data) => {
      let msg: JsonRpcMessage;
      try {
        msg = JSON.parse(data) as JsonRpcMessage;
      } catch {
        return false;
      }
      if (msg && msg.id === id) {
        finish(() => resolve(msg));
        return true;
      }
      return false;
    })
      .then(() => {
        finish(() => reject(new McpError('The MCP server closed the stream without sending a response.', { code: 'no_response' })));
      })
      .catch((error) => {
        finish(() => reject(error instanceof Error ? error : new McpError(String(error), { code: 'stream_error' })));
      });
  });
}

/* ------------------------------------------------------------------ */
/* Client                                                              */
/* ------------------------------------------------------------------ */

export class McpClient {
  readonly config: McpServerConfig;
  readonly url: string;
  private fetchImpl: typeof fetch;
  private timeoutMs: number;
  private clientInfo: { name: string; version: string };
  private headers: Record<string, string>;
  private nextId = 1;
  private sessionId: string | null = null;
  private protocolVersion = MCP_PROTOCOL_VERSION;
  private initialized = false;
  private mode: 'http' | 'sse' = 'http';
  private sseEndpoint: string | null = null;
  private sseAbort: AbortController | null = null;
  private sseEndpointWaiter: { resolve: () => void; reject: (error: Error) => void } | null = null;
  private sseClosed = false;
  private pending = new Map<number, { resolve: (msg: JsonRpcMessage) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  serverInfo?: { name?: string; version?: string };

  constructor(config: McpServerConfig, opts: McpClientOptions = {}) {
    this.config = config;
    this.url = validateMcpUrl(config.url);
    const globalFetch = typeof fetch === 'function' ? fetch.bind(globalThis) : null;
    if (!opts.fetchImpl && !globalFetch) throw new McpError('This environment has no fetch implementation.', { code: 'no_fetch' });
    this.fetchImpl = opts.fetchImpl ?? (globalFetch as typeof fetch);
    this.timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.clientInfo = opts.clientInfo ?? { name: 'Quantz', version: '0.1.0' };
    this.headers = sanitizeMcpHeaders(config.headers);
  }

  get isConnected(): boolean {
    return this.initialized;
  }

  get transport(): 'http' | 'sse' {
    return this.mode;
  }

  async connect(signal?: AbortSignal): Promise<void> {
    if (this.initialized) return;
    const preferred = this.config.transport ?? 'auto';
    if (preferred === 'sse') {
      await this.connectSse(signal);
      return;
    }
    try {
      await this.initializeHttp(signal);
    } catch (error) {
      if (preferred === 'auto' && this.shouldFallbackToSse(error)) {
        this.reset();
        await this.connectSse(signal);
        return;
      }
      throw error;
    }
  }

  private shouldFallbackToSse(error: unknown): boolean {
    if (!(error instanceof McpError)) return false;
    if (error.code === 'not_mcp' || error.code === 'not_streamable') return true;
    return error.status === 400 || error.status === 404 || error.status === 405 || error.status === 406 || error.status === 415;
  }

  private reset(): void {
    this.initialized = false;
    this.sessionId = null;
    this.mode = 'http';
    this.sseEndpoint = null;
    this.closeSse();
  }

  close(): void {
    this.initialized = false;
    this.sessionId = null;
    this.closeSse();
    this.rejectPending(new McpError('The MCP connection was closed.', { code: 'closed' }));
  }

  private closeSse(): void {
    this.sseAbort?.abort();
    this.sseAbort = null;
    this.sseEndpoint = null;
    this.sseClosed = true;
    if (this.sseEndpointWaiter) {
      this.sseEndpointWaiter.reject(new McpError('The MCP event stream closed before it sent an endpoint.', { code: 'sse_closed' }));
      this.sseEndpointWaiter = null;
    }
    this.rejectPending(new McpError('The MCP event stream closed.', { code: 'sse_closed' }));
  }

  private rejectPending(error: Error): void {
    for (const [, pending] of this.pending) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
  }

  /* ----------------------------- Streamable HTTP ----------------------------- */

  private async initializeHttp(signal?: AbortSignal): Promise<void> {
    this.mode = 'http';
    this.initialized = false;
    this.sessionId = null;
    const result = await this.request('initialize', {
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: this.clientInfo,
    }, { signal, forceHttp: true });
    const info = (result ?? {}) as { protocolVersion?: unknown; serverInfo?: { name?: unknown; version?: unknown } };
    if (typeof info.protocolVersion === 'string' && info.protocolVersion.trim()) this.protocolVersion = info.protocolVersion.trim();
    if (info.serverInfo && typeof info.serverInfo === 'object') {
      this.serverInfo = {
        name: typeof info.serverInfo.name === 'string' ? info.serverInfo.name : undefined,
        version: typeof info.serverInfo.version === 'string' ? info.serverInfo.version : undefined,
      };
    }
    this.initialized = true;
    await this.notify('notifications/initialized', undefined, signal);
  }

  async listTools(signal?: AbortSignal): Promise<Array<Omit<McpTool, 'qualifiedName' | 'serverId' | 'serverName'>>> {
    await this.connect(signal);
    const tools: Array<Omit<McpTool, 'qualifiedName' | 'serverId' | 'serverName'>> = [];
    let cursor: string | undefined;
    for (let page = 0; page < MAX_TOOL_PAGES; page++) {
      const result = (await this.request('tools/list', cursor ? { cursor } : {}, { signal })) as { tools?: RawMcpTool[]; nextCursor?: unknown } | null;
      if (result && Array.isArray(result.tools)) {
        for (const raw of result.tools) {
          const tool = normalizeTool(raw);
          if (tool) tools.push(tool);
        }
      }
      const next = result && typeof result.nextCursor === 'string' ? result.nextCursor : '';
      if (!next || next === cursor) break;
      cursor = next;
    }
    return tools;
  }

  async callTool(name: string, args: Record<string, unknown> = {}, signal?: AbortSignal): Promise<McpToolResult> {
    await this.connect(signal);
    const result = await this.request('tools/call', { name, arguments: args }, { signal, timeoutMs: Math.max(this.timeoutMs, 120_000) });
    const value = (result ?? {}) as { isError?: unknown; content?: unknown; structuredContent?: unknown };
    const isError = value.isError === true;
    const output = formatMcpToolResult(result);
    return {
      ok: !isError,
      output: output || (isError ? 'The MCP tool reported an error.' : '(no output)'),
      error: isError ? output || 'The MCP tool reported an error.' : undefined,
    };
  }

  private async request(
    method: string,
    params: unknown,
    opts: { signal?: AbortSignal; timeoutMs?: number; forceHttp?: boolean } = {},
  ): Promise<unknown> {
    if (this.mode === 'sse' && !opts.forceHttp) return this.sseRequest(method, params, opts);
    const id = this.nextId++;
    const message: JsonRpcMessage = { jsonrpc: '2.0', id, method };
    if (params !== undefined) message.params = params;
    const response = await this.httpPost(message, id, opts, false);
    if (response.error) {
      throw new McpError(response.error.message || `The MCP server rejected ${method}.`, { code: response.error.code });
    }
    return response.result;
  }

  private async httpPost(
    message: JsonRpcMessage,
    id: number,
    opts: { signal?: AbortSignal; timeoutMs?: number },
    retried: boolean,
  ): Promise<JsonRpcMessage> {
    const timeoutMs = opts.timeoutMs ?? this.timeoutMs;
    const linked = linkedSignal(opts.signal, timeoutMs);
    try {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        ...this.headers,
      };
      if (this.sessionId) headers['Mcp-Session-Id'] = this.sessionId;
      if (this.initialized) headers['MCP-Protocol-Version'] = this.protocolVersion;
      let res: Response;
      try {
        res = await this.fetchImpl(this.url, {
          method: 'POST',
          headers,
          body: JSON.stringify(message),
          signal: linked.signal,
          redirect: 'follow',
        });
      } catch (error) {
        if (linked.timedOut()) throw new McpError(`The MCP server did not respond within ${Math.round(timeoutMs / 1000)} seconds.`, { code: 'timeout' });
        if (isAbortError(error) || opts.signal?.aborted) throw error;
        throw new McpError('Could not reach the MCP server. Check the URL, your connection, and whether the server allows browser requests (CORS).', { code: 'network_error' });
      }
      const sid = res.headers.get('mcp-session-id');
      if (sid) this.sessionId = sid;
      if (res.status === 404 && this.sessionId && this.initialized && !retried && message.method !== 'initialize') {
        await res.body?.cancel().catch(() => undefined);
        this.sessionId = null;
        this.initialized = false;
        await this.initializeHttp(opts.signal);
        return this.httpPost(message, id, opts, true);
      }
      if (res.status === 202 || res.status === 204) {
        await res.body?.cancel().catch(() => undefined);
        throw new McpError(`The MCP server did not return a response for ${message.method}.`, { code: 'no_response' });
      }
      const contentType = (res.headers.get('content-type') ?? '').toLowerCase();
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        throw new McpError(httpErrorMessage(res.status, text), { status: res.status, code: 'http_error' });
      }
      if (contentType.includes('text/event-stream')) {
        try {
          return await parseSseResponse(res, id);
        } catch (error) {
          if (linked.timedOut()) {
            throw new McpError(`The MCP server did not finish its response within ${Math.round(timeoutMs / 1000)} seconds.`, { code: 'timeout' });
          }
          throw error;
        }
      }
      if (contentType.includes('json')) {
        const text = await res.text().catch(() => '');
        let parsed: JsonRpcMessage | JsonRpcMessage[];
        try {
          parsed = JSON.parse(text) as JsonRpcMessage | JsonRpcMessage[];
        } catch {
          throw new McpError('The MCP server returned invalid JSON.', { code: 'bad_response' });
        }
        const msg = Array.isArray(parsed) ? parsed.find((m) => m && m.id === id) : parsed;
        if (!msg) throw new McpError('The MCP server returned an unexpected response.', { code: 'bad_response' });
        return msg;
      }
      if (res.status === 200) {
        // Some simple servers respond with JSON but omit the content type.
        const text = await res.text().catch(() => '');
        try {
          const parsed = JSON.parse(text) as JsonRpcMessage;
          if (parsed && typeof parsed === 'object') return parsed;
        } catch {
          // fall through
        }
        if (contentType.includes('text/html')) {
          throw new McpError('The URL returned a web page, not an MCP endpoint. Use the server URL that ends in /mcp or /sse.', { code: 'not_mcp', status: res.status });
        }
      }
      throw new McpError('The endpoint did not return an MCP response. Check the server URL and transport.', { code: 'not_mcp', status: res.status });
    } finally {
      linked.cleanup();
    }
  }

  private async notify(method: string, params?: unknown, signal?: AbortSignal): Promise<void> {
    const message: JsonRpcMessage = { jsonrpc: '2.0', method };
    if (params !== undefined) message.params = params;
    if (this.mode === 'sse') {
      await this.ssePost(message, signal);
      return;
    }
    const linked = linkedSignal(signal, this.timeoutMs);
    try {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        ...this.headers,
      };
      if (this.sessionId) headers['Mcp-Session-Id'] = this.sessionId;
      if (this.initialized) headers['MCP-Protocol-Version'] = this.protocolVersion;
      let res: Response;
      try {
        res = await this.fetchImpl(this.url, { method: 'POST', headers, body: JSON.stringify(message), signal: linked.signal, redirect: 'follow' });
      } catch (error) {
        if (linked.timedOut()) throw new McpError('The MCP server did not respond in time.', { code: 'timeout' });
        if (isAbortError(error) || signal?.aborted) throw error;
        throw new McpError('Could not reach the MCP server. Check the URL, your connection, and whether the server allows browser requests (CORS).', { code: 'network_error' });
      }
      const sid = res.headers.get('mcp-session-id');
      if (sid) this.sessionId = sid;
      const text = await res.text().catch(() => '');
      if (!res.ok && res.status !== 202 && res.status !== 204) {
        throw new McpError(httpErrorMessage(res.status, text), { status: res.status, code: 'http_error' });
      }
    } finally {
      linked.cleanup();
    }
  }

  /* ----------------------------- Legacy HTTP+SSE ----------------------------- */

  private async connectSse(signal?: AbortSignal): Promise<void> {
    this.closeSse();
    this.mode = 'sse';
    this.initialized = false;
    this.sessionId = null;
    this.sseClosed = false;
    const ctrl = new AbortController();
    this.sseAbort = ctrl;
    const onAbort = () => ctrl.abort();
    if (signal) {
      if (signal.aborted) ctrl.abort();
      else signal.addEventListener('abort', onAbort, { once: true });
    }
    const linked = linkedSignal(ctrl.signal, this.timeoutMs);
    let res: Response;
    try {
      res = await this.fetchImpl(this.url, {
        method: 'GET',
        headers: { ...this.headers, Accept: 'text/event-stream', 'Cache-Control': 'no-cache' },
        signal: linked.signal,
        redirect: 'follow',
      });
    } catch (error) {
      linked.cleanup();
      if (this.sseAbort === ctrl) this.sseAbort = null;
      if (isAbortError(error) || signal?.aborted) throw error;
      throw new McpError('Could not reach the MCP server. Check the URL, your connection, and whether the server allows browser requests (CORS).', { code: 'network_error' });
    }
    linked.cleanup();
    if (signal) signal.removeEventListener('abort', onAbort);
    if (this.sseAbort !== ctrl) {
      // The caller cancelled while the stream was opening.
      ctrl.abort();
      throw new McpError('The request was cancelled.', { code: 'aborted' });
    }
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      ctrl.abort();
      throw new McpError(httpErrorMessage(res.status, text), { status: res.status, code: 'http_error' });
    }
    const contentType = (res.headers.get('content-type') ?? '').toLowerCase();
    if (!contentType.includes('text/event-stream') || !res.body) {
      await res.body?.cancel().catch(() => undefined);
      ctrl.abort();
      throw new McpError('The server did not open an MCP event stream. Check the URL and transport.', { code: 'not_sse', status: res.status });
    }
    const endpointReady = new Promise<void>((resolve, reject) => {
      this.sseEndpointWaiter = { resolve, reject };
    });
    void readSseEvents(res, (event, data) => {
      if (event === 'endpoint') {
        try {
          const endpoint = new URL(data.trim(), this.url).toString();
          this.sseEndpoint = endpoint;
          const waiter = this.sseEndpointWaiter;
          this.sseEndpointWaiter = null;
          waiter?.resolve();
        } catch {
          const waiter = this.sseEndpointWaiter;
          this.sseEndpointWaiter = null;
          waiter?.reject(new McpError('The MCP server sent an invalid endpoint event.', { code: 'bad_endpoint' }));
        }
        return;
      }
      if (event === 'message' || event === '') {
        try {
          const msg = JSON.parse(data) as JsonRpcMessage;
          if (msg && typeof msg.id === 'number') this.settlePending(msg);
        } catch {
          // Ignore non-JSON events.
        }
      }
    })
      .catch((error) => {
        const err = error instanceof Error ? error : new McpError(String(error), { code: 'stream_error' });
        const waiter = this.sseEndpointWaiter;
        this.sseEndpointWaiter = null;
        waiter?.reject(err);
        if (!ctrl.signal.aborted) this.rejectPending(new McpError('The MCP event stream closed.', { code: 'sse_closed' }));
      })
      .finally(() => {
        if (this.sseAbort === ctrl) {
          this.sseClosed = true;
          this.sseAbort = null;
          this.rejectPending(new McpError('The MCP event stream closed.', { code: 'sse_closed' }));
        }
      });
    let timer: ReturnType<typeof setTimeout> | null = null;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        reject(new McpError('The MCP server did not send an endpoint event. Check the URL and transport.', { code: 'timeout' }));
      }, Math.min(this.timeoutMs, SSE_ENDPOINT_TIMEOUT_MS));
    });
    try {
      await Promise.race([endpointReady, timeout]);
    } catch (error) {
      ctrl.abort();
      this.closeSse();
      throw error;
    } finally {
      if (timer) clearTimeout(timer);
    }
    const result = await this.sseRequest('initialize', {
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: this.clientInfo,
    }, { signal });
    const info = (result ?? {}) as { protocolVersion?: unknown; serverInfo?: { name?: unknown; version?: unknown } };
    if (typeof info.protocolVersion === 'string' && info.protocolVersion.trim()) this.protocolVersion = info.protocolVersion.trim();
    if (info.serverInfo && typeof info.serverInfo === 'object') {
      this.serverInfo = {
        name: typeof info.serverInfo.name === 'string' ? info.serverInfo.name : undefined,
        version: typeof info.serverInfo.version === 'string' ? info.serverInfo.version : undefined,
      };
    }
    this.initialized = true;
    await this.notify('notifications/initialized');
  }

  private settlePending(msg: JsonRpcMessage): void {
    if (typeof msg.id !== 'number') return;
    const pending = this.pending.get(msg.id);
    if (!pending) return;
    clearTimeout(pending.timer);
    this.pending.delete(msg.id);
    if (msg.error) pending.reject(new McpError(msg.error.message || 'MCP request failed', { code: msg.error.code }));
    else pending.resolve(msg);
  }

  private async ssePost(message: JsonRpcMessage, signal?: AbortSignal): Promise<Response> {
    if (!this.sseEndpoint) throw new McpError('The MCP event stream is not ready.', { code: 'sse_closed' });
    const linked = linkedSignal(signal, this.timeoutMs);
    try {
      let res: Response;
      try {
        res = await this.fetchImpl(this.sseEndpoint, {
          method: 'POST',
          headers: { ...this.headers, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
          body: JSON.stringify(message),
          signal: linked.signal,
          redirect: 'follow',
        });
      } catch (error) {
        if (linked.timedOut()) throw new McpError('The MCP server did not respond in time.', { code: 'timeout' });
        if (isAbortError(error) || signal?.aborted) throw error;
        throw new McpError('Could not send the request to the MCP server.', { code: 'network_error' });
      }
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        throw new McpError(httpErrorMessage(res.status, text), { status: res.status, code: 'http_error' });
      }
      return res;
    } finally {
      linked.cleanup();
    }
  }

  private async sseRequest(
    method: string,
    params: unknown,
    opts: { signal?: AbortSignal; timeoutMs?: number } = {},
  ): Promise<unknown> {
    if (!this.sseEndpoint) {
      if (this.sseClosed) throw new McpError('The MCP event stream is closed.', { code: 'sse_closed' });
      throw new McpError('The MCP event stream is not ready.', { code: 'sse_closed' });
    }
    const id = this.nextId++;
    const message: JsonRpcMessage = { jsonrpc: '2.0', id, method };
    if (params !== undefined) message.params = params;
    const timeoutMs = opts.timeoutMs ?? this.timeoutMs;
    const responsePromise = new Promise<JsonRpcMessage>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new McpError(`The MCP server did not respond within ${Math.round(timeoutMs / 1000)} seconds.`, { code: 'timeout' }));
      }, Math.max(1000, timeoutMs));
      if (opts.signal) {
        if (opts.signal.aborted) {
          clearTimeout(timer);
          reject(new McpError('The request was cancelled.', { code: 'aborted' }));
          return;
        }
        opts.signal.addEventListener(
          'abort',
          () => {
            clearTimeout(timer);
            this.pending.delete(id);
            reject(new McpError('The request was cancelled.', { code: 'aborted' }));
          },
          { once: true },
        );
      }
      this.pending.set(id, { resolve, reject, timer });
    });
    // Avoid unhandled rejection while the POST is in flight.
    responsePromise.catch(() => undefined);
    try {
      const res = await this.ssePost(message, opts.signal);
      const contentType = (res.headers.get('content-type') ?? '').toLowerCase();
      if (contentType.includes('text/event-stream')) {
        void readSseEvents(res, (event, data) => {
          if (event === 'message' || event === '') {
            try {
              const msg = JSON.parse(data) as JsonRpcMessage;
              if (msg && typeof msg.id === 'number') this.settlePending(msg);
            } catch {
              // ignore
            }
          }
        }).catch(() => undefined);
      } else {
        const text = await res.text().catch(() => '');
        if (text.trim()) {
          try {
            const msg = JSON.parse(text) as JsonRpcMessage;
            if (msg && msg.id === id) this.settlePending(msg);
          } catch {
            // The response is expected on the event stream.
          }
        }
      }
    } catch (error) {
      const pending = this.pending.get(id);
      if (pending) {
        clearTimeout(pending.timer);
        this.pending.delete(id);
      }
      throw error;
    }
    const msg = await responsePromise;
    if (msg.error) throw new McpError(msg.error.message || `The MCP server rejected ${method}.`, { code: msg.error.code });
    return msg.result;
  }
}

/** Small convenience wrapper used by tests and embedders. */
export async function fetchMcpTools(config: McpServerConfig, opts: McpClientOptions = {}): Promise<McpTool[]> {
  const client = new McpClient(config, opts);
  try {
    const raw = await client.listTools(opts.signal);
    return buildMcpTools({ id: config.id, name: config.name || new URL(client.url).hostname }, raw);
  } finally {
    client.close();
  }
}

export type { ToolExecutionResult };
