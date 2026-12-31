import { create } from 'zustand';
import {
  McpClient,
  buildMcpTools,
  filterEnabledMcpTools,
  parseMcpHeaderLines,
  validateMcpUrl,
  type McpServerConfig,
  type McpTool,
  type McpTransport,
} from '@quantz/agent';
import type { ToolExecutionResult } from '@quantz/agent';
import { lsGet, lsSet } from '../lib/storage';

const STORAGE_KEY = 'quantz.mcp.v1';

export type McpStatus = 'idle' | 'connecting' | 'ready' | 'error';

export interface McpServerStatus {
  status: McpStatus;
  error?: string;
  tools: McpTool[];
  transport?: 'http' | 'sse';
  updatedAt?: number;
}

export interface AddMcpServerInput {
  name?: string;
  url: string;
  headers?: string;
  transport?: McpTransport;
}

interface McpState {
  servers: McpServerConfig[];
  statuses: Record<string, McpServerStatus>;
  addServer(input: AddMcpServerInput): string;
  removeServer(id: string): void;
  setEnabled(id: string, enabled: boolean): void;
  setToolEnabled(id: string, toolName: string, enabled: boolean): void;
  refreshServer(id: string): Promise<void>;
  refreshAll(): Promise<void>;
  ensureReady(): Promise<void>;
  callTool(qualifiedName: string, args: string | Record<string, unknown>, signal?: AbortSignal): Promise<ToolExecutionResult>;
}

interface Connection {
  key: string;
  client: McpClient;
  tools: McpTool[];
}

const clients = new Map<string, Connection>();
const inflight = new Map<string, Promise<void>>();

function textError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function headerRecord(headers: string | Record<string, string> | undefined | null): Record<string, string> {
  if (!headers) return {};
  if (typeof headers === 'string') return parseMcpHeaderLines(headers);
  return parseMcpHeaderLines(
    Object.entries(headers)
      .map(([key, value]) => `${key}: ${value}`)
      .join('\n'),
  );
}

function configKey(config: Pick<McpServerConfig, 'url' | 'headers' | 'transport'>): string {
  return JSON.stringify({ url: config.url, headers: config.headers ?? {}, transport: config.transport ?? 'auto' });
}

function defaultName(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return 'MCP server';
  }
}

function normalizeStoredServers(raw: unknown): McpServerConfig[] {
  if (!Array.isArray(raw)) return [];
  const out: McpServerConfig[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const value = item as Record<string, unknown>;
    if (typeof value.id !== 'string' || !value.id) continue;
    if (typeof value.url !== 'string' || !value.url) continue;
    const transport = value.transport === 'http' || value.transport === 'sse' ? value.transport : 'auto';
    const enabledTools = Array.isArray(value.enabledTools)
      ? value.enabledTools.filter((name): name is string => typeof name === 'string')
      : null;
    try {
      const url = validateMcpUrl(value.url);
      out.push({
        id: value.id,
        name: typeof value.name === 'string' && value.name.trim() ? value.name.trim() : defaultName(url),
        url,
        transport,
        headers: headerRecord(value.headers as Record<string, string> | undefined),
        enabled: value.enabled !== false,
        enabledTools,
      });
    } catch {
      // Drop invalid entries instead of breaking the whole list.
    }
  }
  return out;
}

function persist(servers: McpServerConfig[]): void {
  try {
    lsSet(STORAGE_KEY, servers);
  } catch {
    // Local storage can be full or disabled; the in-memory list still works for this session.
  }
}

function disconnect(id: string): void {
  const existing = clients.get(id);
  if (!existing) return;
  existing.client.close();
  clients.delete(id);
}

async function connectServer(config: McpServerConfig): Promise<McpTool[]> {
  const key = configKey(config);
  const existing = clients.get(config.id);
  if (existing && existing.key === key && existing.client.isConnected) return existing.tools;
  disconnect(config.id);
  const client = new McpClient(config, { timeoutMs: 30_000 });
  try {
    const raw = await client.listTools();
    const used = new Set<string>();
    for (const entry of clients.values()) for (const tool of entry.tools) used.add(tool.qualifiedName);
    const tools = buildMcpTools({ id: config.id, name: config.name || defaultName(client.url) }, raw, used);
    clients.set(config.id, { key, client, tools });
    return tools;
  } catch (error) {
    client.close();
    throw error;
  }
}

function newId(): string {
  return `mcp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

export const useMcpStore = create<McpState>((set, get) => ({
  servers: normalizeStoredServers(typeof localStorage !== 'undefined' ? lsGet<unknown>(STORAGE_KEY, []) : []),
  statuses: {},

  addServer(input) {
    const url = validateMcpUrl(input.url);
    const existing = get().servers.find((server) => server.url === url);
    if (existing) throw new Error(`${existing.name} already uses this URL.`);
    const headers = headerRecord(input.headers);
    const server: McpServerConfig = {
      id: newId(),
      name: input.name?.trim() || defaultName(url),
      url,
      transport: input.transport === 'http' || input.transport === 'sse' ? input.transport : 'auto',
      headers,
      enabled: true,
      enabledTools: null,
    };
    const servers = [...get().servers, server];
    persist(servers);
    set((s) => ({
      servers,
      statuses: { ...s.statuses, [server.id]: { status: 'idle', tools: [] } },
    }));
    return server.id;
  },

  removeServer(id) {
    disconnect(id);
    inflight.delete(id);
    const servers = get().servers.filter((server) => server.id !== id);
    persist(servers);
    set((s) => {
      const statuses = { ...s.statuses };
      delete statuses[id];
      return { servers, statuses };
    });
  },

  setEnabled(id, enabled) {
    const servers = get().servers.map((server) => (server.id === id ? { ...server, enabled } : server));
    persist(servers);
    if (!enabled) {
      disconnect(id);
      inflight.delete(id);
      set((s) => ({
        servers,
        statuses: { ...s.statuses, [id]: { status: 'idle', tools: [] } },
      }));
      return;
    }
    set({ servers });
  },

  setToolEnabled(id, toolName, enabled) {
    const state = get();
    const server = state.servers.find((item) => item.id === id);
    if (!server) return;
    const allNames = (state.statuses[id]?.tools ?? []).map((tool) => tool.name);
    const current = server.enabledTools == null ? [...allNames] : [...server.enabledTools];
    let next: string[];
    if (enabled) next = current.includes(toolName) ? current : [...current, toolName];
    else next = current.filter((name) => name !== toolName);
    // Keep the "all tools" shortcut when every listed tool is still enabled.
    const enabledTools = allNames.length > 0 && allNames.every((name) => next.includes(name)) ? null : next;
    const servers = state.servers.map((item) => (item.id === id ? { ...item, enabledTools } : item));
    persist(servers);
    set({ servers });
  },

  async refreshServer(id) {
    const server = get().servers.find((item) => item.id === id);
    if (!server) return;
    if (!server.enabled) {
      disconnect(id);
      set((s) => ({ statuses: { ...s.statuses, [id]: { status: 'idle', tools: [] } } }));
      return;
    }
    const existing = inflight.get(id);
    if (existing) return existing;
    set((s) => ({
      statuses: {
        ...s.statuses,
        [id]: { ...(s.statuses[id] ?? { tools: [] }), status: 'connecting', error: undefined },
      },
    }));
    const key = configKey(server);
    const task = (async () => {
      try {
        const tools = await connectServer(server);
        const entry = clients.get(id);
        const current = get().servers.find((item) => item.id === id);
        if (!current || !current.enabled || configKey(current) !== key) {
          disconnect(id);
          return;
        }
        set((s) => ({
          statuses: {
            ...s.statuses,
            [id]: {
              status: 'ready',
              tools,
              transport: entry?.client.transport,
              updatedAt: Date.now(),
            },
          },
        }));
      } catch (error) {
        disconnect(id);
        const current = get().servers.find((item) => item.id === id);
        if (!current || !current.enabled) return;
        set((s) => ({
          statuses: {
            ...s.statuses,
            [id]: { status: 'error', tools: [], error: textError(error), updatedAt: Date.now() },
          },
        }));
      } finally {
        inflight.delete(id);
      }
    })();
    inflight.set(id, task);
    return task;
  },

  async refreshAll() {
    const servers = get().servers;
    await Promise.all(servers.map((server) => get().refreshServer(server.id)));
  },

  async ensureReady() {
    const state = get();
    await Promise.all(
      state.servers
        .filter((server) => server.enabled)
        .map(async (server) => {
          const status = get().statuses[server.id];
          const entry = clients.get(server.id);
          const fresh = Boolean(entry && entry.key === configKey(server) && entry.client.isConnected && status?.status === 'ready');
          if (!fresh) await get().refreshServer(server.id);
        }),
    );
  },

  async callTool(qualifiedName, args, signal) {
    const { servers, statuses } = get();
    let target: { server: McpServerConfig; tool: McpTool; client: McpClient } | null = null;
    for (const server of servers) {
      if (!server.enabled) continue;
      const status = statuses[server.id];
      const entry = clients.get(server.id);
      if (!status || status.status !== 'ready' || !entry) continue;
      const tool = status.tools.find((item) => item.qualifiedName === qualifiedName);
      if (tool && filterEnabledMcpTools(server, [tool]).length) {
        target = { server, tool, client: entry.client };
        break;
      }
    }
    if (!target) {
      const message = `MCP tool "${qualifiedName}" is not connected or is disabled. Check Settings → MCP servers and try again.`;
      return { ok: false, output: `Error: ${message}`, error: message };
    }
    let parsed: Record<string, unknown> = {};
    if (typeof args === 'string') {
      const trimmed = args.trim();
      if (trimmed) {
        try {
          const value = JSON.parse(trimmed);
          if (value && typeof value === 'object' && !Array.isArray(value)) parsed = value as Record<string, unknown>;
          else {
            const message = `Arguments for ${qualifiedName} must be a JSON object.`;
            return { ok: false, output: `Error: ${message}`, error: message };
          }
        } catch (error) {
          const message = `Arguments for ${qualifiedName} are not valid JSON: ${textError(error)}`;
          return { ok: false, output: `Error: ${message}`, error: message };
        }
      }
    } else if (args && typeof args === 'object' && !Array.isArray(args)) {
      parsed = args;
    }
    try {
      const result = await target.client.callTool(target.tool.name, parsed, signal);
      return { ok: result.ok, output: result.output, error: result.error };
    } catch (error) {
      const message = textError(error);
      return { ok: false, output: `Error: ${message}`, error: message };
    }
  },
}));

/** All enabled tools whose server is connected. */
export function getEnabledMcpTools(): McpTool[] {
  const { servers, statuses } = useMcpStore.getState();
  const out: McpTool[] = [];
  for (const server of servers) {
    if (!server.enabled) continue;
    const status = statuses[server.id];
    if (!status || status.status !== 'ready') continue;
    out.push(...filterEnabledMcpTools(server, status.tools));
  }
  return out;
}

export function findEnabledMcpTool(qualifiedName: string): McpTool | null {
  return getEnabledMcpTools().find((tool) => tool.qualifiedName === qualifiedName) ?? null;
}

/** Close all open MCP connections (used by tests and when the workspace resets). */
export function closeAllMcpClients(): void {
  for (const id of [...clients.keys()]) disconnect(id);
  inflight.clear();
}
