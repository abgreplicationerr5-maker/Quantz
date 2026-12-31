import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ChevronRight,
  Clock,
  ExternalLink,
  Globe,
  Play,
  RefreshCw,
  XCircle,
} from 'lucide-react';
import {
  Badge,
  Button,
  IconButton,
  Input,
  SectionTitle,
  Spinner,
  StatusDot,
  cn,
} from '@quantz/ui';
import { uid } from '@quantz/shared';
import { QZ, activeWorker, canExec } from '../lib/context';
import { readTextFileSafe, type FsProvider } from '../lib/fs';
import { runShellCommand } from '../lib/environments';
import { toast } from '../lib/toast-bridge';
import { useAppStore } from '../state/app-store';
import { useEnvStore } from '../state/env-store';

type TaskKind = 'build' | 'test' | 'task';

interface TaskItem {
  id: string;
  label: string;
  command: string;
  kind: TaskKind;
  group: string;
  hint?: string;
}

interface ProjectDetection {
  detected: string[];
  scripts: TaskItem[];
  tasks: TaskItem[];
  note?: string;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function formatDuration(ms?: number): string {
  if (ms == null || !Number.isFinite(ms) || ms < 0) return '—';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  const seconds = ms / 1000;
  if (seconds < 60) return `${seconds.toFixed(1)} s`;
  const minutes = Math.floor(seconds / 60);
  return `${minutes}m ${Math.round(seconds - minutes * 60)}s`;
}

async function fsExists(fs: FsProvider, path: string): Promise<boolean> {
  try {
    return await fs.exists(path);
  } catch {
    return false;
  }
}

async function readWorkspaceText(fs: FsProvider, path: string): Promise<string | null> {
  try {
    if (!(await fs.exists(path))) return null;
    const { text } = await readTextFileSafe(fs, path, 512 * 1024);
    return text;
  } catch {
    return null;
  }
}

function classifyScriptKind(name: string): TaskKind {
  if (/test|spec|lint|typecheck|type-check|check/.test(name)) return 'test';
  if (/build|compile|bundle/.test(name)) return 'build';
  return 'task';
}

async function detectProject(fs: FsProvider | null): Promise<ProjectDetection> {
  if (!fs) {
    return { detected: [], scripts: [], tasks: [], note: 'Open a folder or workspace to detect project tasks.' };
  }
  const detected: string[] = [];
  const scripts: TaskItem[] = [];
  const tasks: TaskItem[] = [];

  // Node.js / package.json
  const pkgText = await readWorkspaceText(fs, 'package.json');
  if (pkgText != null) {
    try {
      const pkg = JSON.parse(pkgText) as { scripts?: Record<string, unknown>; packageManager?: string };
      let pm: 'npm' | 'pnpm' | 'yarn' | 'bun' = 'npm';
      const declared = typeof pkg.packageManager === 'string' ? pkg.packageManager : '';
      if (declared.startsWith('pnpm') || (await fsExists(fs, 'pnpm-lock.yaml'))) pm = 'pnpm';
      else if (declared.startsWith('yarn') || (await fsExists(fs, 'yarn.lock'))) pm = 'yarn';
      else if (declared.startsWith('bun') || (await fsExists(fs, 'bun.lockb')) || (await fsExists(fs, 'bun.lock'))) pm = 'bun';
      detected.push(`Node.js (${pm})`);
      const scriptEntries =
        pkg.scripts && typeof pkg.scripts === 'object'
          ? Object.entries(pkg.scripts).filter(([, value]) => typeof value === 'string') as Array<[string, string]>
          : [];
      for (const [name, body] of scriptEntries) {
        const command = pm === 'npm' ? `npm run ${name}` : pm === 'yarn' ? `yarn run ${name}` : `${pm} run ${name}`;
        scripts.push({
          id: `pkg:${name}`,
          label: `${name}`,
          command,
          kind: classifyScriptKind(name),
          group: `package.json scripts (${pm})`,
          hint: body,
        });
      }
      if (!(await fsExists(fs, 'node_modules'))) {
        const installCommand = pm === 'npm' ? 'npm install' : `${pm} install`;
        tasks.push({
          id: 'node:install',
          label: 'Install dependencies',
          command: installCommand,
          kind: 'task',
          group: 'Dependencies',
          hint: 'No node_modules directory found in this workspace.',
        });
      }
    } catch {
      // Invalid package.json: still report the file type below.
      detected.push('package.json (could not parse scripts)');
    }
  }

  // Python
  const pyprojectText = await readWorkspaceText(fs, 'pyproject.toml');
  const requirementsText = await readWorkspaceText(fs, 'requirements.txt');
  const setupPy = await fsExists(fs, 'setup.py');
  const mainPy = await fsExists(fs, 'main.py');
  const appPy = await fsExists(fs, 'app.py');
  const managePy = await fsExists(fs, 'manage.py');
  if (pyprojectText != null || requirementsText != null || setupPy || mainPy || appPy || managePy) {
    detected.push('Python');
    const install: TaskItem[] = [];
    if (requirementsText != null) {
      install.push({
        id: 'py:requirements',
        label: 'Install requirements',
        command: 'python3 -m pip install -r requirements.txt',
        kind: 'task',
        group: 'Python',
        hint: 'Install packages listed in requirements.txt',
      });
    } else if (pyprojectText != null || setupPy) {
      install.push({
        id: 'py:editable',
        label: 'Install project (editable)',
        command: 'python3 -m pip install -e .',
        kind: 'task',
        group: 'Python',
        hint: 'Install the package from pyproject.toml or setup.py',
      });
    }
    tasks.push(...install);
    if (mainPy) tasks.push({ id: 'py:main', label: 'Run main.py', command: 'python3 main.py', kind: 'task', group: 'Python' });
    if (appPy) tasks.push({ id: 'py:app', label: 'Run app.py', command: 'python3 app.py', kind: 'task', group: 'Python' });
    if (managePy) tasks.push({ id: 'py:manage', label: 'Run Django server', command: 'python3 manage.py runserver', kind: 'task', group: 'Python', hint: 'Long-running server. Stop it from the terminal if needed.' });
    const pytestConfigured =
      (await fsExists(fs, 'pytest.ini')) ||
      (await fsExists(fs, 'conftest.py')) ||
      (await fsExists(fs, 'tests')) ||
      (pyprojectText?.includes('[tool.pytest') ?? false);
    if (pytestConfigured) {
      tasks.push({ id: 'py:pytest', label: 'Run tests (pytest)', command: 'python3 -m pytest', kind: 'test', group: 'Python' });
    }
  }

  // Go
  if (await fsExists(fs, 'go.mod')) {
    detected.push('Go');
    tasks.push(
      { id: 'go:run', label: 'Run Go program', command: 'go run .', kind: 'task', group: 'Go' },
      { id: 'go:build', label: 'Build Go packages', command: 'go build ./...', kind: 'build', group: 'Go' },
      { id: 'go:test', label: 'Test Go packages', command: 'go test ./...', kind: 'test', group: 'Go' },
    );
  }

  // Rust
  if (await fsExists(fs, 'Cargo.toml')) {
    detected.push('Rust');
    tasks.push(
      { id: 'rust:run', label: 'Run (cargo run)', command: 'cargo run', kind: 'task', group: 'Rust' },
      { id: 'rs:build', label: 'Build (cargo build)', command: 'cargo build', kind: 'build', group: 'Rust' },
      { id: 'rs:test', label: 'Test (cargo test)', command: 'cargo test', kind: 'test', group: 'Rust' },
    );
  }

  return { detected, scripts, tasks };
}

function PanelHeader({ onRefresh, busy }: { onRefresh: () => void; busy: boolean }) {
  return (
    <div className="flex h-[35px] shrink-0 items-center justify-between border-b border-line-soft px-3">
      <span className="text-[11px] font-semibold uppercase tracking-[0.07em] text-faint">Run &amp; Debug</span>
      <IconButton label="Re-detect project" size="sm" disabled={busy} onClick={onRefresh}>
        <RefreshCw className={cn('h-3.5 w-3.5', busy && 'animate-spin')} />
      </IconButton>
    </div>
  );
}

function Group({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <div>
      <div className="mb-1 text-2xs font-semibold uppercase tracking-[0.07em] text-faint">{title}</div>
      {hint && <p className="mb-1.5 text-2xs leading-4 text-faint">{hint}</p>}
      <div className="space-y-1">{children}</div>
    </div>
  );
}

function TaskRow({
  task,
  running,
  disabled,
  onRun,
}: {
  task: TaskItem;
  running: boolean;
  disabled: boolean;
  onRun: () => void;
}) {
  return (
    <div className="flex items-center gap-2 rounded border border-line-soft bg-surface/60 px-2 py-1.5">
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          <span className="truncate text-[12.5px] font-medium text-ink">{task.label}</span>
          {task.kind === 'test' && <Badge tone="outline">test</Badge>}
          {task.kind === 'build' && <Badge tone="outline">build</Badge>}
        </div>
        <div className="mt-0.5 truncate font-mono text-2xs text-faint" title={task.command}>
          {task.command}
        </div>
        {task.hint && <div className="mt-0.5 truncate text-2xs text-faint" title={task.hint}>{task.hint}</div>}
      </div>
      <Button size="xs" variant="primary" loading={running} disabled={disabled || running} onClick={onRun} title={disabled ? 'Connect an environment or use the desktop app to run commands' : `Run ${task.command}`}>
        {!running && <Play className="h-3 w-3" />}
        Run
      </Button>
    </div>
  );
}

export function RunDebugPanel() {
  const workspaceName = useAppStore((s) => s.workspaceName);
  const workspaceKind = useAppStore((s) => s.workspaceKind);
  const environmentId = useAppStore((s) => s.environmentId);
  const runs = useAppStore((s) => s.runs);
  const ports = useAppStore((s) => s.ports);
  const previewUrl = useAppStore((s) => s.previewUrl);
  const environments = useEnvStore((s) => s.environments);
  const activeEnvId = useEnvStore((s) => s.activeEnvironmentId);

  const [detection, setDetection] = useState<ProjectDetection | null>(null);
  const [detecting, setDetecting] = useState(false);
  const [detectError, setDetectError] = useState<string | null>(null);
  const [running, setRunning] = useState<Record<string, boolean>>({});
  const [manualUrl, setManualUrl] = useState('');

  const detectionRef = useRef<ProjectDetection | null>(null);
  const runTaskRef = useRef<(task: TaskItem) => void>(() => undefined);
  const runningRef = useRef<Record<string, boolean>>({});

  const execAvailable =
    Boolean(QZ.desktop) ||
    Boolean(activeEnvId && environments.some((e) => e.id === activeEnvId && (e.status === 'ready' || e.status === 'connected'))) ||
    Boolean(activeWorker());

  const detect = useCallback(async () => {
    setDetecting(true);
    setDetectError(null);
    try {
      const result = await detectProject(QZ.fs);
      setDetection(result);
    } catch (error) {
      setDetectError(errorMessage(error));
    } finally {
      setDetecting(false);
    }
  }, []);

  useEffect(() => {
    void detect();
  }, [detect, workspaceName, workspaceKind, environmentId, execAvailable]);

  useEffect(() => {
    detectionRef.current = detection;
  }, [detection]);

  const runTask = useCallback(async (task: TaskItem) => {
    if (!canExec()) {
      toast({ title: 'No command runtime', description: 'Connect an environment in Cloud, or use the Quantz desktop app to run commands.', tone: 'warn' });
      return;
    }
    // Synchronous guard so a double click cannot start the same task twice before React re-renders.
    if (runningRef.current[task.id]) return;
    runningRef.current[task.id] = true;
    setRunning((cur) => ({ ...cur, [task.id]: true }));
    const store = useAppStore.getState();
    const id = uid('run');
    store.startRun({ id, kind: task.kind, name: task.label, command: task.command, output: '' });
    store.setBottomPanelTab('output');
    store.toggleBottomPanel(true);
    const channel = task.kind === 'test' ? 'tests' : task.kind === 'build' ? 'build' : 'tasks';
    try {
      const res = await runShellCommand(task.command, { channel, label: task.command, timeoutMs: 300_000 });
      const combined = `${res.stdout}${res.stderr ? (res.stdout && !res.stdout.endsWith('\n') ? '\n' : '') + res.stderr : ''}`;
      const st = useAppStore.getState();
      if (combined.trim()) st.appendRunOutput(id, combined);
      st.updateRun(id, { status: res.exitCode === 0 ? 'passed' : 'failed', exitCode: res.exitCode, endedAt: Date.now() });
      if (res.exitCode === 0) {
        toast({ title: `${task.label} finished`, description: `Exited 0 in ${formatDuration(res.durationMs)}`, tone: 'success' });
      } else {
        toast({
          title: `${task.label} failed`,
          description: `Exited ${res.exitCode}${res.timedOut ? ' (timed out)' : ''}. See the Output panel.`,
          tone: 'error',
        });
      }
    } catch (error) {
      const message = errorMessage(error);
      const st = useAppStore.getState();
      st.appendRunOutput(id, message);
      st.pushOutput('system', `[${task.label}] ${message}`);
      st.updateRun(id, { status: 'failed', endedAt: Date.now() });
      toast({ title: `Could not run ${task.label}`, description: message, tone: 'error' });
    } finally {
      delete runningRef.current[task.id];
      setRunning((cur) => {
        const next = { ...cur };
        delete next[task.id];
        return next;
      });
    }
  }, []);

  useEffect(() => {
    runTaskRef.current = (task: TaskItem) => {
      void runTask(task);
    };
  }, [runTask]);

  // "Run Project" command / desktop menu (Ctrl+F5).
  useEffect(() => {
    const handler = () => {
      const d = detectionRef.current;
      if (!d) return;
      const preferred =
        d.scripts.find((s) => s.id === 'pkg:dev') ??
        d.scripts.find((s) => s.id === 'pkg:start') ??
        d.scripts.find((s) => s.id === 'pkg:build') ??
        d.scripts[0] ??
        d.tasks[0];
      if (preferred) {
        runTaskRef.current(preferred);
      } else {
        toast({ title: 'No runnable project detected', description: 'No package.json scripts, main.py, go.mod or Cargo.toml were found in this workspace.', tone: 'info' });
      }
    };
    window.addEventListener('quantz:run-project', handler);
    return () => window.removeEventListener('quantz:run-project', handler);
  }, []);

  const groups = useMemo(() => {
    const map = new Map<string, TaskItem[]>();
    if (!detection) return [] as Array<{ title: string; hint?: string; items: TaskItem[] }>;
    for (const item of [...detection.scripts, ...detection.tasks]) {
      const list = map.get(item.group) ?? [];
      list.push(item);
      map.set(item.group, list);
    }
    return [...map.entries()].map(([title, items]) => ({
      title,
      hint: title.startsWith('package.json scripts') ? 'Scripts run once and exit. Use the terminal for long-running dev servers.' : undefined,
      items,
    }));
  }, [detection]);

  const recentRuns = runs.slice(0, 5);

  const openPreview = (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed) return;
    const url = /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error('bad protocol');
    } catch {
      toast({ title: 'Enter a valid http:// or https:// URL', tone: 'warn' });
      return;
    }
    const store = useAppStore.getState();
    store.setPreviewUrl(url);
    store.setPreviewDevice('responsive');
    store.setBottomPanelTab('ports');
    store.toggleBottomPanel(true);
    toast({ title: 'Preview URL set', description: url, tone: 'info' });
  };

  return (
    <div className="flex h-full min-h-0 flex-col bg-sidebar text-sm">
      <PanelHeader onRefresh={() => void detect()} busy={detecting} />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <section className="border-b border-line-soft pb-1">
          <SectionTitle>Project</SectionTitle>
          <div className="space-y-2 px-3 pb-2.5">
            {detecting && !detection ? (
              <div className="flex items-center gap-2 text-xs text-muted">
                <Spinner className="h-3.5 w-3.5" />
                Inspecting workspace files…
              </div>
            ) : detectError ? (
              <div className="flex items-start gap-1.5 rounded border border-danger/25 bg-danger/10 px-2 py-1.5 text-xs leading-[17px] text-danger">
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span className="min-w-0 break-words">{detectError}</span>
              </div>
            ) : detection && detection.detected.length > 0 ? (
              <>
                <div className="flex flex-wrap items-center gap-1.5">
                  {detection.detected.map((label) => (
                    <Badge key={label} tone="outline">
                      {label}
                    </Badge>
                  ))}
                </div>
                <div className="text-xs leading-[17px] text-muted">
                  Workspace: <span className="text-ink">{workspaceName || 'untitled'}</span>
                </div>
              </>
            ) : (
              <div className="text-xs leading-[18px] text-faint">
                {detection?.note ?? 'No recognized project files (package.json, pyproject.toml, requirements.txt, go.mod, Cargo.toml) were found in this workspace.'}
              </div>
            )}
            {!execAvailable && (
              <div className="rounded-md border border-line-soft bg-surface/60 p-2.5">
                <div className="text-xs leading-[18px] text-muted">
                  Tasks need a command runtime. Connect a Quantz worker environment, or use the desktop app for local shells.
                </div>
                <div className="mt-2 flex flex-wrap items-center gap-1.5">
                  <Button size="xs" variant="primary" onClick={() => useAppStore.getState().setConnectDialogOpen(true)}>
                    Connect environment
                  </Button>
                  <Button size="xs" variant="ghost" onClick={() => useAppStore.getState().setSidebarView('cloud')}>
                    Cloud panel
                  </Button>
                </div>
              </div>
            )}
          </div>
        </section>

        <section className="border-b border-line-soft pb-1">
          <SectionTitle>Scripts &amp; tasks</SectionTitle>
          <div className="space-y-3 px-3 pb-2.5">
            {groups.length === 0 ? (
              <div className="rounded border border-dashed border-line px-2.5 py-2.5 text-xs leading-[18px] text-faint">
                No tasks detected yet. Quantz reads package.json scripts and common Python, Go and Rust project files.
              </div>
            ) : (
              groups.map((g) => (
                <Group key={g.title} title={g.title} hint={g.hint}>
                  {g.items.map((task) => (
                    <TaskRow
                      key={task.id}
                      task={task}
                      running={Boolean(running[task.id])}
                      disabled={!execAvailable}
                      onRun={() => void runTask(task)}
                    />
                  ))}
                </Group>
              ))
            )}
          </div>
        </section>

        <section className="border-b border-line-soft pb-1">
          <SectionTitle>Preview</SectionTitle>
          <div className="space-y-2 px-3 pb-2.5">
            <p className="text-xs leading-[17px] text-muted">
              Start a dev server from a task or a terminal, then open its localhost URL here. Localhost ports printed in terminal output are detected automatically.
            </p>
            {ports.length > 0 ? (
              <div className="space-y-1">
                {ports.map((p) => (
                  <div key={`${p.port}-${p.url}`} className="flex items-center gap-2 rounded border border-line-soft bg-surface/60 px-2 py-1.5">
                    <StatusDot tone={previewUrl === p.url ? 'accent' : 'ok'} />
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-mono text-xs text-ink">{p.url}</div>
                      <div className="truncate text-2xs text-faint">port {p.port}{p.label ? ` · ${p.label}` : ''} · via {p.source}</div>
                    </div>
                    <Button size="xs" variant="secondary" onClick={() => openPreview(p.url)}>
                      <ExternalLink className="h-3 w-3" />
                      Open
                    </Button>
                  </div>
                ))}
              </div>
            ) : (
              <div className="text-xs text-faint">No localhost ports detected yet.</div>
            )}
            <form
              className="flex gap-1.5"
              onSubmit={(e) => {
                e.preventDefault();
                openPreview(manualUrl);
              }}
            >
              <Input
                value={manualUrl}
                onChange={(e) => setManualUrl(e.target.value)}
                placeholder="http://localhost:3000"
                className="font-mono text-xs"
                spellCheck={false}
                autoComplete="off"
              />
              <Button type="submit" size="sm" variant="secondary" disabled={!manualUrl.trim()}>
                <Globe className="h-3.5 w-3.5" />
                Open
              </Button>
            </form>
            {previewUrl && (
              <div className="flex items-center gap-1.5 truncate text-2xs text-faint">
                <ChevronRight className="h-3 w-3 shrink-0" />
                Current preview: <span className="truncate font-mono text-muted">{previewUrl}</span>
              </div>
            )}
          </div>
        </section>

        <section className="border-b border-line-soft pb-1 last:border-b-0">
          <SectionTitle>Recent runs</SectionTitle>
          <div className="space-y-1 px-3 pb-2.5">
            {recentRuns.length === 0 ? (
              <div className="text-xs text-faint">No runs yet in this session.</div>
            ) : (
              recentRuns.map((r) => (
                <div key={r.id} className="flex items-start gap-2 rounded border border-line-soft bg-surface/60 px-2 py-1.5">
                  <span className="mt-0.5 shrink-0">
                    {r.status === 'running' ? (
                      <Spinner className="h-3.5 w-3.5" />
                    ) : r.status === 'passed' ? (
                      <CheckCircle2 className="h-3.5 w-3.5 text-added" />
                    ) : (
                      <XCircle className={cn('h-3.5 w-3.5', r.status === 'failed' ? 'text-danger' : 'text-faint')} />
                    )}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate text-xs font-medium text-ink">{r.name}</span>
                      <Badge tone="outline">{r.kind}</Badge>
                    </div>
                    <div className="truncate font-mono text-2xs text-faint">{r.command}</div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-2xs text-faint">
                      <span className="inline-flex items-center gap-1">
                        <Clock className="h-2.5 w-2.5" />
                        {r.status === 'running' ? 'running…' : formatDuration((r.endedAt ?? Date.now()) - r.startedAt)}
                      </span>
                      {r.exitCode != null && (
                        <>
                          <span>·</span>
                          <span className={r.exitCode === 0 ? 'text-added' : 'text-danger'}>exit {r.exitCode}</span>
                        </>
                      )}
                    </div>
                  </div>
                  <IconButton
                    label="Show output"
                    size="sm"
                    onClick={() => {
                      const st = useAppStore.getState();
                      st.setBottomPanelTab('output');
                      st.toggleBottomPanel(true);
                    }}
                  >
                    <ChevronRight className="h-3.5 w-3.5" />
                  </IconButton>
                </div>
              ))
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
