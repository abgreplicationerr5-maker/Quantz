import { useEffect, useMemo, useRef, useState } from 'react';
import { Terminal as XTerm } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import '@xterm/xterm/css/xterm.css';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  ExternalLink,
  Info,
  Loader2,
  Plus,
  RefreshCw,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import { basename, stripAnsi } from '@quantz/shared';
import { Badge, Button, IconButton, cn } from '@quantz/ui';
import { canExec } from '../lib/context';
import { closeTerminal, openTerminal, onTerminalData, onTerminalExit, resizeTerminal, writeTerminal } from '../lib/environments';
import { dispatchEditor } from '../lib/commands';
import { useAppStore, type BottomTab, type OutputChannel } from '../state/app-store';
import { useEnvStore, type TerminalInfo } from '../state/env-store';

/* ------------------------------------------------------------------ */
/* Shared helpers                                                      */
/* ------------------------------------------------------------------ */

function cssToken(name: string, fallback: string): string {
  const raw = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  const parts = raw.split(/[\s,]+/).map(Number);
  if (parts.length >= 3 && parts.slice(0, 3).every((n) => Number.isFinite(n))) {
    return `#${parts
      .slice(0, 3)
      .map((n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0'))
      .join('')}`;
  }
  return /^#[0-9a-f]{3,8}$/i.test(raw) ? raw : fallback;
}

function xtermTheme() {
  const light = document.documentElement.dataset.theme === 'quantz-light';
  const accent = cssToken('--qz-accent', '#B9F36B');
  return {
    background: 'rgba(0,0,0,0)',
    foreground: cssToken('--qz-text', '#E8E9EB'),
    cursor: accent,
    cursorAccent: cssToken('--qz-editor', '#111213'),
    selectionBackground: `${accent}${light ? '55' : '44'}`,
    black: light ? '#1B1C1E' : '#1B1C1E',
    red: light ? '#B83A3A' : '#E26E6E',
    green: light ? '#2D7F4A' : '#6EBE82',
    yellow: light ? '#946A12' : '#E0B256',
    blue: light ? '#2F66AC' : '#79A9E3',
    magenta: light ? '#8A4FB0' : '#C99AEA',
    cyan: light ? '#1F7F86' : '#6FC7C7',
    white: light ? '#5B5F63' : '#C9CCD1',
    brightBlack: light ? '#7C8085' : '#6B6F75',
    brightRed: '#F08A8A',
    brightGreen: '#8FD6A0',
    brightYellow: '#EFC97A',
    brightBlue: '#9DC1F0',
    brightMagenta: '#DDB5F5',
    brightCyan: '#93DDDD',
    brightWhite: light ? '#1B1C1E' : '#F2F3F4',
  };
}

/* ------------------------------------------------------------------ */
/* Terminal                                                            */
/* ------------------------------------------------------------------ */

function TerminalView({ terminal, visible }: { terminal: TerminalInfo; visible: boolean }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<XTerm | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const settings = useAppStore((s) => s.settings);
  const editorFontSize = useAppStore((s) => s.editorFontSize);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const term = new XTerm({
      fontFamily: `'${useAppStore.getState().settings.fontCode}', 'JetBrains Mono Variable', ui-monospace, monospace`,
      fontSize: Math.max(10, useAppStore.getState().editorFontSize),
      lineHeight: 1.25,
      cursorBlink: true,
      cursorStyle: 'bar',
      allowProposedApi: false,
      scrollback: 5000,
      convertEol: false,
      theme: xtermTheme(),
      allowTransparency: true,
      macOptionIsMeta: true,
      rightClickSelectsWord: false,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.loadAddon(new WebLinksAddon((_event, uri) => window.dispatchEvent(new CustomEvent('quantz:open-external', { detail: { url: uri } }))));
    term.open(host);
    termRef.current = term;
    fitRef.current = fit;
    try {
      fit.fit();
    } catch {
      // ignore initial fit failures when hidden
    }
    if (terminal.status === 'open' && terminal.shell) {
      // xterm input goes straight to the PTY session.
    }
    const offData = onTerminalData(terminal.id, (data) => term.write(data));
    const offExit = onTerminalExit(terminal.id, (code) => {
      term.write(`\r\n\x1b[2m[process exited with code ${code}]\x1b[0m\r\n`);
    });
    const dInput = term.onData((data) => writeTerminal(terminal.id, data));
    const dResize = term.onResize(({ cols, rows }) => resizeTerminal(terminal.id, cols, rows));
    const ro = new ResizeObserver(() => {
      if (!host.isConnected || host.clientWidth === 0 || host.clientHeight === 0) return;
      try {
        fit.fit();
      } catch {
        // ignore
      }
    });
    ro.observe(host);
    const onTheme = () => {
      term.options.theme = xtermTheme();
    };
    window.addEventListener('quantz:theme-applied', onTheme);
    return () => {
      offData();
      offExit();
      dInput.dispose();
      dResize.dispose();
      ro.disconnect();
      window.removeEventListener('quantz:theme-applied', onTheme);
      term.dispose();
      termRef.current = null;
      fitRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [terminal.id]);

  useEffect(() => {
    const term = termRef.current;
    if (!term) return;
    term.options.fontFamily = `'${settings.fontCode}', 'JetBrains Mono Variable', ui-monospace, monospace`;
    term.options.fontSize = Math.max(10, editorFontSize);
    term.options.theme = xtermTheme();
    if (visible) {
      window.setTimeout(() => {
        try {
          fitRef.current?.fit();
          term.focus();
        } catch {
          // ignore
        }
      }, 20);
    }
  }, [visible, settings.fontCode, editorFontSize, settings.theme, settings.accent]);

  return (
    <div
      className={cn('relative h-full w-full', !visible && 'hidden')}
      onMouseDown={() => termRef.current?.focus()}
      data-terminal-id={terminal.id}
    >
      <div ref={hostRef} className="qz-terminal-host" />
      {terminal.status === 'spawning' && (
        <div className="pointer-events-none absolute inset-0 flex items-center gap-2 bg-editor/80 px-3 text-xs text-muted">
          <Loader2 size={13} className="animate-spin text-accent" /> Starting shell…
        </div>
      )}
      {terminal.status === 'error' && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-editor p-4 text-center text-xs">
          <div className="flex items-center gap-1.5 text-danger">
            <AlertCircle size={14} /> {terminal.error || 'The shell could not start.'}
          </div>
          <Button
            variant="secondary"
            size="xs"
            onClick={() => {
              const id = terminal.id;
              void closeTerminal(id).then(() => openTerminal());
            }}
          >
            Start a new terminal
          </Button>
        </div>
      )}
    </div>
  );
}

function TerminalPanel() {
  const terminals = useEnvStore((s) => s.terminals);
  const activeTerminalId = useEnvStore((s) => s.activeTerminalId);
  const setActiveTerminal = useEnvStore((s) => s.setActiveTerminal);
  const [starting, setStarting] = useState(false);
  const autoStartedRef = useRef(false);
  const active = terminals.find((t) => t.id === activeTerminalId) ?? terminals[0] ?? null;

  const start = async () => {
    if (starting) return;
    setStarting(true);
    try {
      const t = await openTerminal();
      if (!t) {
        // Fall through to the empty state guidance.
      }
    } finally {
      setStarting(false);
    }
  };

  // Start one shell automatically the first time the terminal tab is opened with a runtime available.
  useEffect(() => {
    if (autoStartedRef.current || terminals.length > 0 || !canExec()) return;
    autoStartedRef.current = true;
    void start();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (terminals.length === 0) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 p-4 text-center" data-terminal-empty>
        {canExec() ? (
          <>
            <Loader2 size={16} className="animate-spin text-accent" />
            <div className="text-xs text-muted">Starting a shell in the {useAppStore.getState().workspaceKind === 'worker' ? 'connected environment' : 'desktop workspace'}…</div>
          </>
        ) : (
          <>
            <div className="text-sm font-medium text-ink">No shell is available in the browser workspace</div>
            <p className="max-w-[380px] text-xs leading-[18px] text-muted">
              Connect a worker environment (Cloud → Connect environment) or open the Quantz desktop app to run a real terminal, Git and builds.
            </p>
            <div className="mt-1 flex gap-2">
              <Button variant="primary" size="xs" onClick={() => useAppStore.getState().setConnectDialogOpen(true)}>
                Connect environment
              </Button>
              <Button
                variant="secondary"
                size="xs"
                onClick={() => {
                  autoStartedRef.current = false;
                  void start();
                }}
                loading={starting}
              >
                Check again
              </Button>
            </div>
          </>
        )}
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col bg-editor" data-terminal-panel>
      <div className="flex h-7 shrink-0 items-center gap-0.5 overflow-x-auto border-b border-line-soft bg-sidebar px-1.5">
        {terminals.map((t) => {
          const isActive = active?.id === t.id;
          return (
            <div
              key={t.id}
              className={cn(
                'group flex h-6 shrink-0 cursor-pointer items-center gap-1.5 rounded px-2 text-2xs transition-colors',
                isActive ? 'bg-active text-ink' : 'text-muted hover:bg-hover hover:text-ink',
              )}
              onClick={() => setActiveTerminal(t.id)}
              data-terminal-tab={t.id}
            >
              {t.status === 'error' ? <XCircle size={11} className="text-danger" /> : t.status === 'closed' ? <Circle size={9} className="text-faint" /> : t.status === 'spawning' ? <Loader2 size={11} className="animate-spin text-accent" /> : <span className="h-1.5 w-1.5 rounded-full bg-added" />}
              <span className="max-w-[140px] truncate">{t.title}</span>
              <button
                type="button"
                aria-label={`Close ${t.title}`}
                onClick={(e) => {
                  e.stopPropagation();
                  void closeTerminal(t.id);
                }}
                className="rounded p-0.5 text-faint opacity-0 hover:bg-active hover:text-ink group-hover:opacity-100"
              >
                <X size={11} />
              </button>
            </div>
          );
        })}
        <IconButton label="New terminal" size="sm" onClick={() => void start()} disabled={starting}>
          <Plus size={14} />
        </IconButton>
        <div className="ml-auto flex items-center gap-1 pr-1 text-[10.5px] text-faint">
          {active && active.status === 'open' && (
            <>
              <span className="hidden sm:inline">{active.shell || 'shell'}</span>
              <span className="hidden md:inline">· real PTY session</span>
            </>
          )}
        </div>
      </div>
      <div className="relative min-h-0 flex-1">
        {terminals.map((t) => (
          <div key={t.id} className="absolute inset-0">
            <TerminalView terminal={t} visible={t.id === active?.id} />
          </div>
        ))}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Problems                                                            */
/* ------------------------------------------------------------------ */

function ProblemsPanel() {
  const problems = useAppStore((s) => s.problems);
  const [filter, setFilter] = useState<'all' | 'error' | 'warning' | 'info'>('all');
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const errors = problems.filter((p) => p.severity === 'error').length;
  const warnings = problems.filter((p) => p.severity === 'warning').length;
  const infos = problems.length - errors - warnings;
  const shown = problems.filter((p) => filter === 'all' || p.severity === filter || (filter === 'info' && (p.severity === 'info' || p.severity === 'hint')));
  const byFile = useMemo(() => {
    const map = new Map<string, typeof problems>();
    for (const p of shown) {
      const list = map.get(p.path) ?? [];
      list.push(p);
      map.set(p.path, list);
    }
    return [...map.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [shown]);

  const filters: Array<{ id: typeof filter; label: string; count: number; icon: React.ReactNode }> = [
    { id: 'all', label: 'All', count: problems.length, icon: null },
    { id: 'error', label: 'Errors', count: errors, icon: <XCircle size={11} className="text-danger" /> },
    { id: 'warning', label: 'Warnings', count: warnings, icon: <AlertTriangle size={11} className="text-warn" /> },
    { id: 'info', label: 'Info', count: infos, icon: <Info size={11} className="text-info" /> },
  ];

  return (
    <div className="flex h-full min-h-0 flex-col" data-problems-panel>
      <div className="flex h-7 shrink-0 items-center gap-1 border-b border-line-soft bg-sidebar px-2">
        {filters.map((f) => (
          <button
            key={f.id}
            type="button"
            onClick={() => setFilter(f.id)}
            className={cn('flex h-6 items-center gap-1 rounded px-1.5 text-2xs transition-colors', filter === f.id ? 'bg-active text-ink' : 'text-muted hover:bg-hover hover:text-ink')}
          >
            {f.icon}
            <span>{f.label}</span>
            <span className="text-faint">{f.count}</span>
          </button>
        ))}
        <span className="ml-auto pr-1 text-[10.5px] text-faint">Problems update live from the TypeScript, JSON, CSS and HTML language services.</span>
      </div>
      <div className="qz-scroll min-h-0 flex-1 py-1">
        {byFile.length === 0 ? (
          <div className="flex flex-col items-center gap-1.5 px-4 py-6 text-center text-xs text-muted">
            <CheckCircle2 size={18} className="text-added" />
            <span className="font-medium text-ink">No problems in open files</span>
            <span className="text-faint">Open .ts, .tsx, .js, .json, .css or .html files to see live diagnostics here.</span>
          </div>
        ) : (
          byFile.map(([path, list]) => {
            const open = !collapsed[path];
            return (
              <div key={path} className="mb-0.5">
                <button
                  type="button"
                  onClick={() => setCollapsed((c) => ({ ...c, [path]: open }))}
                  className="flex w-full items-center gap-1.5 px-2 py-1 text-left text-xs text-ink hover:bg-hover"
                >
                  {open ? <ChevronDown size={12} className="text-faint" /> : <ChevronRight size={12} className="text-faint" />}
                  <span className="truncate font-medium">{basename(path)}</span>
                  <span className="truncate text-2xs text-faint">{path}</span>
                  <span className="ml-auto shrink-0 rounded bg-elevated px-1 text-[10px] text-muted">{list.length}</span>
                </button>
                {open &&
                  list.map((p, i) => (
                    <button
                      key={`${p.line}:${p.column}:${i}`}
                      type="button"
                      onClick={() => {
                        useAppStore.getState().openFile(p.path, { pinned: true });
                        useAppStore.getState().setBottomPanelTab('problems');
                        // Reveal after the editor has loaded the file.
                        window.setTimeout(() => dispatchEditor('revealLine', { line: p.line, column: p.column }), 250);
                      }}
                      className="flex w-full items-start gap-2 px-2 py-0.5 pl-7 text-left text-xs hover:bg-hover"
                    >
                      <span className="mt-0.5 shrink-0">
                        {p.severity === 'error' ? <XCircle size={12} className="text-danger" /> : p.severity === 'warning' ? <AlertTriangle size={12} className="text-warn" /> : <Info size={12} className="text-info" />}
                      </span>
                      <span className="min-w-0 flex-1 break-words text-muted">{p.message}</span>
                      <span className="shrink-0 font-mono text-[10.5px] text-faint">
                        {p.source ? `${p.source} ` : ''}[{p.line}, {p.column}]
                      </span>
                    </button>
                  ))}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Output                                                              */
/* ------------------------------------------------------------------ */

const CHANNELS: Array<{ id: OutputChannel; label: string }> = [
  { id: 'tasks', label: 'Tasks' },
  { id: 'build', label: 'Build' },
  { id: 'tests', label: 'Tests' },
  { id: 'agent', label: 'Agent' },
  { id: 'git', label: 'Git' },
  { id: 'providers', label: 'Providers' },
  { id: 'deploy', label: 'Deploy' },
  { id: 'system', label: 'System' },
];

function OutputPanel() {
  const output = useAppStore((s) => s.output);
  const clearOutput = useAppStore((s) => s.clearOutput);
  const [channel, setChannel] = useState<OutputChannel>('tasks');
  const scrollRef = useRef<HTMLDivElement>(null);
  const lines = output.filter((l) => l.channel === channel);
  const channelsWithOutput = new Set(output.map((l) => l.channel));

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [lines.length, channel]);

  return (
    <div className="flex h-full min-h-0 flex-col" data-output-panel>
      <div className="flex h-7 shrink-0 items-center gap-0.5 overflow-x-auto border-b border-line-soft bg-sidebar px-2">
        {CHANNELS.map((c) => (
          <button
            key={c.id}
            type="button"
            onClick={() => setChannel(c.id)}
            className={cn('flex h-6 shrink-0 items-center gap-1 rounded px-1.5 text-2xs transition-colors', channel === c.id ? 'bg-active text-ink' : 'text-muted hover:bg-hover hover:text-ink')}
          >
            {c.label}
            {channelsWithOutput.has(c.id) && channel !== c.id && <span className="h-1 w-1 rounded-full bg-accent/70" />}
          </button>
        ))}
        <IconButton label={`Clear ${channel} output`} size="sm" className="ml-auto" onClick={() => clearOutput(channel)}>
          <Trash2 size={12} />
        </IconButton>
      </div>
      <div ref={scrollRef} className="qz-scroll min-h-0 flex-1 px-3 py-2 font-code text-[11.5px] leading-[18px]">
        {lines.length === 0 ? (
          <div className="py-4 text-center text-xs text-faint">No output in {CHANNELS.find((c) => c.id === channel)?.label}. Commands run from tasks, tests, builds and the agent write here.</div>
        ) : (
          lines.map((l) => (
            <pre key={l.id} className={cn('whitespace-pre-wrap break-words font-code', l.text.startsWith('$ ') ? 'text-ink' : l.text.startsWith('[exit') ? 'text-warn' : 'text-muted')}>
              {l.text}
            </pre>
          ))
        )}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Ports                                                               */
/* ------------------------------------------------------------------ */

function PortsPanel() {
  const ports = useAppStore((s) => s.ports);
  const addPort = useAppStore((s) => s.addPort);
  const removePort = useAppStore((s) => s.removePort);
  const [manual, setManual] = useState('');
  const [error, setError] = useState<string | null>(null);

  const addManual = () => {
    const raw = manual.trim();
    if (!raw) return;
    const m = /^(?:https?:\/\/)?(?:localhost|127\.0\.0\.1)?:?(\d{2,5})\/?$/.exec(raw);
    if (!m) {
      setError('Enter a port number like 5173 or a localhost URL.');
      return;
    }
    const port = Number(m[1]);
    if (port < 1 || port > 65535) {
      setError('Port must be between 1 and 65535.');
      return;
    }
    addPort({ port, url: `http://localhost:${port}`, source: 'manual', label: 'Added manually' });
    setManual('');
    setError(null);
  };

  return (
    <div className="flex h-full min-h-0 flex-col" data-ports-panel>
      <div className="flex h-7 shrink-0 items-center gap-1.5 border-b border-line-soft bg-sidebar px-2">
        <span className="text-2xs text-faint">Ports are detected from terminal, task and agent output (localhost URLs).</span>
        <div className="ml-auto flex items-center gap-1">
          <input
            value={manual}
            onChange={(e) => setManual(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') addManual();
            }}
            placeholder="Add port (5173)"
            className="h-5.5 w-32 rounded border border-line bg-bg/60 px-1.5 text-2xs text-ink outline-none placeholder:text-faint focus:border-accent/60"
          />
          <Button variant="secondary" size="xs" onClick={addManual}>
            Add
          </Button>
        </div>
      </div>
      {error && <div className="px-2 py-1 text-2xs text-danger">{error}</div>}
      <div className="qz-scroll min-h-0 flex-1 p-1">
        {ports.length === 0 ? (
          <div className="flex flex-col items-center gap-1 px-4 py-6 text-center text-xs">
            <div className="font-medium text-ink">No local servers detected yet</div>
            <div className="text-faint">Start a dev server in a terminal or task, for example <span className="font-code">npm run dev</span>, and its localhost URL appears here automatically.</div>
          </div>
        ) : (
          ports.map((p) => (
            <div key={p.port} className="flex items-center gap-2 rounded px-2 py-1 text-xs hover:bg-hover">
              <span className="font-mono text-accent">{p.port}</span>
              <span className="min-w-0 flex-1 truncate font-mono text-muted">{p.url}</span>
              <Badge tone="neutral">{p.source}</Badge>
              <Button
                variant="secondary"
                size="xs"
                onClick={() => {
                  const app = useAppStore.getState();
                  app.setPreviewUrl(p.url);
                  app.setPreviewDevice('responsive');
                  app.setSidebarView('run');
                }}
              >
                Preview
              </Button>
              <IconButton label="Open in browser" size="sm" onClick={() => window.dispatchEvent(new CustomEvent('quantz:open-external', { detail: { url: p.url } }))}>
                <ExternalLink size={12} />
              </IconButton>
              <IconButton label={`Remove port ${p.port}`} size="sm" onClick={() => removePort(p.port)}>
                <X size={12} />
              </IconButton>
            </div>
          ))
        )}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Tasks / Runs                                                        */
/* ------------------------------------------------------------------ */

function RunsPanel() {
  const runs = useAppStore((s) => s.runs);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  return (
    <div className="flex h-full min-h-0 flex-col" data-runs-panel>
      <div className="qz-scroll min-h-0 flex-1 p-1">
        {runs.length === 0 ? (
          <div className="flex flex-col items-center gap-1 px-4 py-6 text-center text-xs">
            <div className="font-medium text-ink">No tasks run in this session</div>
            <div className="text-faint">Run a script, build or test from the Run &amp; Debug panel. Results and timing appear here.</div>
          </div>
        ) : (
          runs.map((r) => {
            const open = Boolean(expanded[r.id]);
            const duration = r.endedAt ? `${((r.endedAt - r.startedAt) / 1000).toFixed(1)}s` : null;
            return (
              <div key={r.id} className="mb-0.5">
                <button
                  type="button"
                  onClick={() => setExpanded((e) => ({ ...e, [r.id]: !open }))}
                  className="flex w-full items-center gap-2 rounded px-2 py-1 text-left text-xs hover:bg-hover"
                >
                  {open ? <ChevronDown size={12} className="text-faint" /> : <ChevronRight size={12} className="text-faint" />}
                  {r.status === 'running' ? (
                    <Loader2 size={12} className="animate-spin text-accent" />
                  ) : r.status === 'passed' ? (
                    <CheckCircle2 size={12} className="text-added" />
                  ) : r.status === 'failed' ? (
                    <XCircle size={12} className="text-danger" />
                  ) : (
                    <Circle size={12} className="text-faint" />
                  )}
                  <span className="truncate font-medium text-ink">{r.name}</span>
                  <span className="truncate font-mono text-[10.5px] text-faint">{r.command}</span>
                  <span className="ml-auto flex shrink-0 items-center gap-2 text-[10.5px]">
                    {r.exitCode != null && <span className={r.exitCode === 0 ? 'text-added' : 'text-danger'}>exit {r.exitCode}</span>}
                    {duration && <span className="text-faint">{duration}</span>}
                    <span className={cn('capitalize', r.status === 'passed' ? 'text-added' : r.status === 'failed' ? 'text-danger' : r.status === 'running' ? 'text-accent' : 'text-faint')}>{r.status}</span>
                  </span>
                </button>
                {open && (
                  <pre className="mx-2 mb-1.5 max-h-56 overflow-auto whitespace-pre-wrap break-words rounded border border-line-soft bg-bg/60 p-2 font-code text-[11.5px] leading-[18px] text-muted">
                    {r.output ? stripAnsi(r.output) : '(no output captured)'}
                  </pre>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* BottomPanel shell                                                   */
/* ------------------------------------------------------------------ */

const TABS: Array<{ id: BottomTab; label: string }> = [
  { id: 'terminal', label: 'Terminal' },
  { id: 'problems', label: 'Problems' },
  { id: 'output', label: 'Output' },
  { id: 'tasks', label: 'Tasks' },
  { id: 'ports', label: 'Ports' },
];

export function BottomPanel() {
  const tab = useAppStore((s) => s.bottomPanelTab);
  const setTab = useAppStore((s) => s.setBottomPanelTab);
  const toggleBottomPanel = useAppStore((s) => s.toggleBottomPanel);
  const problems = useAppStore((s) => s.problems);
  const runs = useAppStore((s) => s.runs);
  const ports = useAppStore((s) => s.ports);
  const terminals = useEnvStore((s) => s.terminals);
  const isStreaming = useAppStore((s) => s.indexStats.status === 'indexing');

  // Map legacy tabs written by other panels onto our tab strip.
  const effective: BottomTab = TABS.some((t) => t.id === tab) ? tab : tab === 'build' || tab === 'tests' || tab === 'agent' || tab === 'debug' ? 'tasks' : 'terminal';
  const errorCount = problems.filter((p) => p.severity === 'error').length;
  const counts: Partial<Record<BottomTab, number>> = {
    problems: problems.length,
    ports: ports.length,
    tasks: runs.length,
    terminal: terminals.length,
  };
  const toneClass: Partial<Record<BottomTab, string>> = {
    problems: errorCount > 0 ? 'text-danger' : undefined,
  };

  return (
    <section className="flex h-full min-h-0 flex-col border-t border-line-soft bg-editor" aria-label="Panel">
      <div className="flex h-[30px] shrink-0 items-center gap-0.5 border-b border-line-soft bg-sidebar px-2">
        {TABS.map((t) => {
          const active = effective === t.id;
          const count = counts[t.id];
          return (
            <button
              key={t.id}
              type="button"
              data-panel-tab={t.id}
              onClick={() => setTab(t.id)}
              className={cn(
                'relative flex h-full items-center gap-1.5 px-2 text-2xs uppercase tracking-wide transition-colors',
                active ? 'text-ink' : 'text-muted hover:text-ink',
                toneClass[t.id],
              )}
            >
              {t.label}
              {count != null && count > 0 && <span className={cn('rounded bg-elevated px-1 text-[10px] normal-case', active ? 'text-ink' : 'text-faint')}>{count}</span>}
              {active && <span className="absolute inset-x-1.5 bottom-0 h-[2px] bg-accent" />}
            </button>
          );
        })}
        {isStreaming && (
          <span className="ml-2 flex items-center gap-1 text-[10.5px] text-faint">
            <RefreshCw size={10} className="animate-spin" /> indexing
          </span>
        )}
        <div className="ml-auto flex items-center gap-0.5">
          <IconButton label="Close panel (Ctrl+J)" size="sm" onClick={() => toggleBottomPanel(false)}>
            <X size={14} />
          </IconButton>
        </div>
      </div>
      <div className="min-h-0 flex-1">
        {effective === 'terminal' && <TerminalPanel />}
        {effective === 'problems' && <ProblemsPanel />}
        {effective === 'output' && <OutputPanel />}
        {effective === 'tasks' && <RunsPanel />}
        {effective === 'ports' && <PortsPanel />}
      </div>
    </section>
  );
}

