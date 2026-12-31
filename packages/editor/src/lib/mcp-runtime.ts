import { mcpToToolDefinition, type AgentMcpBridge } from '@quantz/agent';
import { findEnabledMcpTool, getEnabledMcpTools, useMcpStore } from '../state/mcp-store';

/** Connect enabled MCP servers that are not ready yet. Failures stay in the server status list. */
export async function ensureMcpReady(): Promise<void> {
  const state = useMcpStore.getState();
  if (!state.servers.some((server) => server.enabled)) return;
  await state.ensureReady().catch(() => undefined);
}

/** Bridge that exposes enabled MCP tools to the agent loop. */
export function createMcpBridge(): AgentMcpBridge {
  return {
    tools: () => getEnabledMcpTools().map(mcpToToolDefinition),
    isDestructive: (name) => {
      const tool = findEnabledMcpTool(name);
      return tool ? tool.destructive : true;
    },
    title: (name, args) => {
      const tool = findEnabledMcpTool(name);
      if (!tool) return name;
      const label = tool.title || tool.name;
      const hint = args && typeof args === 'object' ? Object.values(args).find((value) => typeof value === 'string') : undefined;
      return hint ? `${tool.serverName} · ${label} (${String(hint).slice(0, 40)})` : `${tool.serverName} · ${label}`;
    },
    call: (name, args, signal) => useMcpStore.getState().callTool(name, args, signal),
  };
}
