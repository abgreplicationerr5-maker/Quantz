import { useEffect, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  ChevronDown,
  ChevronRight,
  Loader2,
  Plug,
  Plus,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import { Badge, Button, Field, IconButton, Input, SectionTitle, Select, Switch, Textarea, cn } from '@quantz/ui';
import type { McpTool, McpTransport } from '@quantz/agent';
import { useMcpStore, type McpServerStatus } from '../state/mcp-store';

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function statusBadge(status: McpServerStatus | undefined, enabled: boolean) {
  if (!enabled) return <Badge tone="neutral">Off</Badge>;
  if (!status || status.status === 'idle') return <Badge tone="neutral">Not connected</Badge>;
  if (status.status === 'connecting') {
    return (
      <Badge tone="info">
        <Loader2 size={10} className="animate-spin" /> Connecting
      </Badge>
    );
  }
  if (status.status === 'error') return <Badge tone="danger">Error</Badge>;
  return (
    <Badge tone="accent">
      {status.tools.length} tool{status.tools.length === 1 ? '' : 's'}
    </Badge>
  );
}

function ToolRow({ serverId, tool, enabled }: { serverId: string; tool: McpTool; enabled: boolean }) {
  return (
    <label className="flex cursor-pointer items-start gap-2 rounded px-1.5 py-1 hover:bg-hover">
      <input
        type="checkbox"
        checked={enabled}
        onChange={(e) => useMcpStore.getState().setToolEnabled(serverId, tool.name, e.target.checked)}
        className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-[rgb(var(--qz-accent))]"
        aria-label={`Use ${tool.name}`}
      />
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-center gap-1.5">
          <span className="break-all font-code text-[11.5px] text-ink">{tool.name}</span>
          {tool.readOnly ? <Badge tone="outline">read-only</Badge> : <Badge tone="warn">acts outside</Badge>}
        </span>
        {tool.description && <span className="mt-0.5 block whitespace-pre-line break-words text-[11px] leading-4 text-faint">{tool.description}</span>}
        <span className="mt-0.5 block break-all font-mono text-[10px] text-faint">Model tool: {tool.qualifiedName}</span>
      </span>
    </label>
  );
}

/** Settings section for remote Model Context Protocol servers. */
export function McpSettings() {
  const servers = useMcpStore((s) => s.servers);
  const statuses = useMcpStore((s) => s.statuses);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [headers, setHeaders] = useState('');
  const [transport, setTransport] = useState<McpTransport>('auto');
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});

  useEffect(() => {
    const state = useMcpStore.getState();
    for (const server of state.servers) {
      if (server.enabled && !state.statuses[server.id]) void state.refreshServer(server.id);
    }
  }, []);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setFormError(null);
    setBusy(true);
    try {
      const id = useMcpStore.getState().addServer({ name, url, headers, transport });
      setAdding(false);
      setName('');
      setUrl('');
      setHeaders('');
      setTransport('auto');
      setExpanded((state) => ({ ...state, [id]: true }));
      await useMcpStore.getState().refreshServer(id);
    } catch (error) {
      setFormError(errorText(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="border-b border-line-soft pb-3 pt-1" data-mcp-settings>
      <SectionTitle
        actions={
          <IconButton
            label="Refresh all MCP servers"
            size="sm"
            disabled={!servers.some((server) => server.enabled)}
            onClick={() => void useMcpStore.getState().refreshAll()}
          >
            <RefreshCw size={12} />
          </IconButton>
        }
      >
        MCP servers
      </SectionTitle>
      <div className="space-y-2.5 px-3">
        <p className="text-[11px] leading-4 text-faint">
          Connect Model Context Protocol servers to give the agent their tools. Quantz supports Streamable HTTP and legacy SSE
          servers. Server URLs and headers stay on this device. Read-only tools can run in every agent mode; other MCP tools ask for
          approval unless you allow them or use Full auto.
        </p>

        {servers.length === 0 && !adding && (
          <div className="rounded border border-dashed border-line px-2.5 py-3 text-[11.5px] leading-4 text-muted">
            <div className="flex items-center gap-1.5 font-medium text-ink">
              <Plug size={12} /> No MCP servers yet
            </div>
            <div className="mt-1">
              Try DeepWiki at <span className="break-all font-code text-ink">https://mcp.deepwiki.com/mcp</span> or Microsoft Learn at{' '}
              <span className="break-all font-code text-ink">https://learn.microsoft.com/api/mcp</span>. Servers that require a token
              accept it through an Authorization header. Remote servers must allow requests from this app origin (CORS).
            </div>
          </div>
        )}

        {servers.map((server) => {
          const status = statuses[server.id];
          const open = expanded[server.id] ?? true;
          const tools = status?.tools ?? [];
          const enabledCount = server.enabledTools == null ? tools.length : tools.filter((tool) => server.enabledTools!.includes(tool.name)).length;
          const serverTransport = status?.transport ?? (server.transport === 'sse' ? 'sse' : 'http');
          return (
            <div key={server.id} className="rounded-md border border-line-soft bg-bg/40" data-mcp-server={server.id}>
              <div className="flex items-start gap-2 px-2 py-2">
                <Switch
                  checked={server.enabled}
                  label={`Enable ${server.name}`}
                  onChange={(next) => {
                    useMcpStore.getState().setEnabled(server.id, next);
                    if (next) void useMcpStore.getState().refreshServer(server.id);
                  }}
                />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="truncate text-[12.5px] font-medium text-ink">{server.name}</span>
                    {statusBadge(status, server.enabled)}
                    {status?.status === 'ready' && tools.length > 0 && enabledCount !== tools.length && (
                      <span className="text-[10px] text-faint">
                        {enabledCount}/{tools.length} enabled
                      </span>
                    )}
                  </div>
                  <div className="mt-0.5 break-all font-mono text-[10.5px] text-faint" title={server.url}>
                    {server.url}
                  </div>
                  {status?.status === 'ready' && (
                    <div className="mt-0.5 text-[10.5px] text-faint">
                      {serverTransport === 'sse' ? 'Legacy SSE' : 'Streamable HTTP'}
                      {status.tools.length > 0 ? ` · ${enabledCount} of ${status.tools.length} tools enabled` : ' · no tools listed'}
                    </div>
                  )}
                </div>
                <div className="flex shrink-0 items-center gap-0.5">
                  <IconButton
                    label={`Refresh ${server.name}`}
                    size="sm"
                    disabled={!server.enabled || status?.status === 'connecting'}
                    onClick={() => void useMcpStore.getState().refreshServer(server.id)}
                  >
                    <RefreshCw size={12} className={status?.status === 'connecting' ? 'animate-spin' : ''} />
                  </IconButton>
                  <IconButton
                    label={`Remove ${server.name}`}
                    size="sm"
                    tone="danger"
                    onClick={() => useMcpStore.getState().removeServer(server.id)}
                  >
                    <Trash2 size={12} />
                  </IconButton>
                </div>
              </div>

              {status?.status === 'error' && status.error && (
                <div className="mx-2 mb-2 flex items-start gap-1.5 rounded border border-danger/25 bg-danger/5 px-2 py-1.5 text-[11px] leading-4 text-danger">
                  <AlertCircle size={12} className="mt-0.5 shrink-0" />
                  <span className="break-words">{status.error}</span>
                </div>
              )}

              {status?.status === 'connecting' && (
                <div className="flex items-center gap-1.5 px-2 pb-2 text-[11px] text-muted">
                  <Loader2 size={11} className="animate-spin text-accent" /> Connecting and listing tools…
                </div>
              )}

              {status?.status === 'ready' && tools.length > 0 && (
                <div className="border-t border-line-soft px-1.5 py-1">
                  <button
                    type="button"
                    onClick={() => setExpanded((state) => ({ ...state, [server.id]: !open }))}
                    className="flex w-full items-center gap-1.5 rounded px-1 py-1 text-left text-[11px] text-muted hover:bg-hover hover:text-ink"
                  >
                    {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                    <span className="font-medium">Tools on this server</span>
                    <span className="text-faint">· {tools.length}</span>
                  </button>
                  {open && (
                    <div className="qz-scroll max-h-64 space-y-0.5 overflow-y-auto pb-1">
                      {tools.map((tool) => (
                        <ToolRow
                          key={tool.qualifiedName}
                          serverId={server.id}
                          tool={tool}
                          enabled={server.enabledTools == null || server.enabledTools.includes(tool.name)}
                        />
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}

        {adding ? (
          <form onSubmit={(e) => void submit(e)} className="space-y-2 rounded-md border border-line bg-bg/40 p-2.5" data-mcp-add-form>
            <Field label="Name (optional)">
              <Input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="DeepWiki"
                autoComplete="off"
                spellCheck={false}
                className="text-[12px]"
              />
            </Field>
            <Field label="Server URL">
              <Input
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="https://mcp.deepwiki.com/mcp"
                autoComplete="off"
                spellCheck={false}
                required
                className="font-code text-[12px]"
              />
            </Field>
            <Field label="Transport">
              <Select value={transport} onChange={(e) => setTransport(e.target.value as McpTransport)} aria-label="MCP transport" className="w-full">
                <option value="auto">Auto-detect (Streamable HTTP, then legacy SSE)</option>
                <option value="http">Streamable HTTP</option>
                <option value="sse">Legacy HTTP + SSE</option>
              </Select>
            </Field>
            <Field label="Headers (optional)" hint="One per line as Name: Value. Use this for API keys, for example Authorization: Bearer …">
              <Textarea
                value={headers}
                onChange={(e) => setHeaders(e.target.value)}
                rows={2}
                placeholder="Authorization: Bearer …"
                spellCheck={false}
                autoComplete="off"
                className="min-h-[52px] font-code text-[12px] leading-[18px]"
              />
            </Field>
            {formError && (
              <div className="flex items-start gap-1.5 text-[11px] leading-4 text-danger">
                <AlertCircle size={12} className="mt-0.5 shrink-0" />
                <span className="break-words">{formError}</span>
              </div>
            )}
            <div className="flex items-center justify-end gap-1.5">
              <Button
                type="button"
                variant="ghost"
                size="xs"
                onClick={() => {
                  setAdding(false);
                  setFormError(null);
                }}
              >
                Cancel
              </Button>
              <Button type="submit" variant="primary" size="xs" loading={busy} className={cn('gap-1')}>
                Add and connect
              </Button>
            </div>
          </form>
        ) : (
          <Button type="button" variant="secondary" size="xs" className="gap-1" onClick={() => setAdding(true)}>
            <Plus size={12} /> Add MCP server
          </Button>
        )}
      </div>
    </section>
  );
}
