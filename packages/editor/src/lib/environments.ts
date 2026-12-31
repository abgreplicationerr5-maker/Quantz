import type { ExecResult, GitBlameLine, GitBranchInfo, GitCommitResult, GitDiffResult, GitLogEntry, GitStatusResult, SystemInfo } from '@quantz/shared';
import { basename, normalizePath, stripAnsi } from '@quantz/shared';
import { WebSocketTransport, WorkerClient, WorkerRpcError, type Transport } from '@quantz/environments';
import { activeWorker, QZ } from './context';
import { WorkerFs } from './fs';
import { attachFs } from './workspace';
import { getApiClient } from './auth';
import { refreshLocalModels, wireWorkerModelEvents } from './credentials';
import { useAppStore, type OutputChannel } from '../state/app-store';
import { useEnvStore, type EnvironmentEntry, type TerminalInfo } from '../state/env-store';
import { toast } from './toast-bridge';
import { lsGet } from './storage';

/* ------------------------------------------------------------------ */
/* Terminal IO bus                                                     */
/* ------------------------------------------------------------------ */

type DataListener = (data: string) => void;
type ExitListener = (code: number) => void;
const dataListeners = new Map<string, Set<DataListener>>();
const exitListeners = new Map<string, Set<ExitListener>>();

export function onTerminalData(id: string, cb: DataListener): () => void {
  let set = dataListeners.get(id);
  if (!set) {
    set = new Set();
    dataListeners.set(id, set);
  }
  set.add(cb);
  return () => {
    set!.delete(cb);
    if (set!.size === 0) dataListeners.delete(id);
  };
}

export function onTerminalExit(id: string, cb: ExitListener): () => void {
  let set = exitListeners.get(id);
  if (!set) {
    set = new Set();
    exitListeners.set(id, set);
  }
  set.add(cb);
  return () => set!.delete(cb);
}

const terminalBuffers = new Map<string, string>();
let lastTerminalId: string | null = null;
const MAX_TERMINAL_BUFFER = 24_000;

function emitTerminalData(id: string, data: string) {
  lastTerminalId = id;
  const next = ((terminalBuffers.get(id) ?? '') + data).slice(-MAX_TERMINAL_BUFFER);
  terminalBuffers.set(id, next);
  const set = dataListeners.get(id);
  if (set) for (const cb of set) cb(data);
}

/** Recent output of the active (or most recent) terminal, with ANSI escapes removed. */
export function getTerminalBuffer(id?: string): string {
  const target = id ?? useEnvStore.getState().activeTerminalId ?? lastTerminalId ?? undefined;
  let text = target ? terminalBuffers.get(target) ?? '' : '';
  if (!text && target !== undefined) {
    // Fall back to the most recent terminal that produced output.
    text = lastTerminalId ? terminalBuffers.get(lastTerminalId) ?? '' : '';
  }
  return stripAnsi(text.replace(/\u001B\][^\u0007\u001B]*(?:\u0007|\u001B\\)/g, '').replace(/\u001B\[[0-?]*[ -/]*[@-~]/g, '')).trimEnd();
}

function emitTerminalExit(id: string, code: number) {
  const set = exitListeners.get(id);
  if (set) for (const cb of set) cb(code);
}

/* ------------------------------------------------------------------ */
/* Port detection from real output                                     */
/* ------------------------------------------------------------------ */

// eslint-disable-next-line no-control-regex
const ANSI_RE = /\u001B\[[0-?]*[ -/]*[@-~]/g;
const PORT_RE = /(?:https?:\/\/)?(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]):(\d{2,5})/g;

export function detectPortsFromText(raw: string): void {
  const text = stripAnsi(raw.replace(ANSI_RE, ''));
  let match: RegExpExecArray | null;
  PORT_RE.lastIndex = 0;
  while ((match = PORT_RE.exec(text))) {
    const port = Number(match[1]);
    if (port >= 1024 && port <= 65535) {
      useAppStore.getState().addPort({ port, url: `http://localhost:${port}`, source: 'terminal', label: 'Detected in output' });
    }
  }
}

/* ------------------------------------------------------------------ */
/* Worker terminal wiring                                              */
/* ------------------------------------------------------------------ */

const clientPtyMaps = new WeakMap<WorkerClient, Map<string, string>>(); // ptyId -> terminalId
const terminalPty = new Map<string, { client: WorkerClient; ptyId: string }>(); // terminalId -> pty
let desktopWiring: Promise<void> | null = null;
const desktopTerminalPty = new Map<string, { terminalId: string; ptyId: string }>();

function wireClientPty(client: WorkerClient) {
  if (clientPtyMaps.has(client)) return;
  const map = new Map<string, string>();
  clientPtyMaps.set(client, map);
  client.on('pty.data', ({ id, data }) => {
    const termId = map.get(id);
    if (!termId) return;
    emitTerminalData(termId, data);
    detectPortsFromText(data);
  });
  client.on('pty.exit', ({ id, exitCode }) => {
    const termId = map.get(id);
    if (!termId) return;
    useEnvStore.getState().updateTerminal(termId, { status: 'closed' });
    emitTerminalExit(termId, exitCode);
  });
}

async function ensureDesktopPtyWiring(): Promise<void> {
  const desktop = QZ.desktop;
  if (!desktop) return;
  if (!desktopWiring) {
    desktopWiring = (async () => {
      await desktop.onPtyData(({ id, data }) => {
        const hit = desktopTerminalPty.get(id);
        if (!hit) return;
        emitTerminalData(hit.terminalId, data);
        detectPortsFromText(data);
      });
      await desktop.onPtyExit(({ id, code }) => {
        const hit = desktopTerminalPty.get(id);
        if (!hit) return;
        useEnvStore.getState().updateTerminal(hit.terminalId, { status: 'closed' });
        emitTerminalExit(hit.terminalId, code);
        desktopTerminalPty.delete(id);
      });
    })();
  }
  await desktopWiring;
}

/* ------------------------------------------------------------------ */
/* Environment connection                                              */
/* ------------------------------------------------------------------ */

function buildDirectTransport(env: EnvironmentEntry): Transport {
  let url = (env.url ?? '').trim();
  if (!url) throw new Error('Enter the worker WebSocket address, for example ws://127.0.0.1:8790.');
  if (!/^wss?:\/\//i.test(url)) url = `ws://${url}`;
  const u = new URL(url);
  if (env.token) u.searchParams.set('token', env.token);
  return new WebSocketTransport(u.toString());
}

function buildRelayTransport(env: EnvironmentEntry): Transport {
  const api = getApiClient();
  if (!api || !useAppStore.getState().auth.apiToken) {
    throw new Error('Sign in to your Quantz server in Cloud → Self-hosted server before connecting a paired worker.');
  }
  if (!env.deviceId) throw new Error('This environment has no paired device id.');
  return api.openRelay(env.deviceId);
}

/** Connect a worker, wait for its hello, switch the workspace to it and return the updated entry. */
export async function connectEnvironment(envId: string): Promise<EnvironmentEntry> {
  const store = useEnvStore.getState();
  const env = store.environments.find((e) => e.id === envId);
  if (!env) throw new Error('Environment not found');
  // Close an existing client for this environment first.
  const previous = QZ.workerClients.get(envId);
  if (previous) {
    previous.close();
    QZ.workerClients.delete(envId);
  }
  store.updateEnvironment(envId, { status: 'connecting', error: undefined });
  const transport = env.kind === 'relay' ? buildRelayTransport(env) : buildDirectTransport(env);
  const client = new WorkerClient(transport);
  QZ.workerClients.set(envId, client);
  wireClientPty(client);
  wireWorkerModelEvents(envId);

  client.onStatus((status) => {
    const cur = useEnvStore.getState().environments.find((e) => e.id === envId);
    if (!cur) return;
    if (status === 'ready') return; // handled after hello below
    if (status === 'disconnected' && cur.status === 'ready') {
      useEnvStore.getState().updateEnvironment(envId, { status: 'disconnected', error: 'Connection lost' });
      useEnvStore.getState().log('env', `${cur.name} disconnected`);
      toast({ title: `${cur.name} disconnected`, description: 'Reconnect from the Cloud panel to continue using its terminal, Git and models.', tone: 'warn' });
    }
  });

  try {
    await client.connect();
    const hello = await client.waitForHello(env.kind === 'relay' ? 7000 : 9000);
    const info: SystemInfo = hello.info;
    useEnvStore.getState().updateEnvironment(envId, {
      status: 'ready',
      info,
      error: undefined,
      lastConnectedAt: Date.now(),
      name: env.name || hello.name,
    });
    useEnvStore.getState().setActiveEnvironment(envId);
    useEnvStore.getState().log('env', `Connected to ${hello.name} (${info.os}/${info.arch})`);
    const updated = useEnvStore.getState().environments.find((e) => e.id === envId)!;
    const workerFs = new WorkerFs(client, hello.name);
    await attachFs(workerFs, {
      name: hello.name || env.name,
      kind: 'worker',
      id: envId,
      root: info.workspaceRoot,
      environmentId: envId,
    });
    void refreshLocalModels().catch(() => false);
    return updated;
  } catch (error) {
    const raw = error instanceof Error ? error.message : 'Connection failed';
    let message = raw;
    if (env.kind === 'relay' && /did not identify itself|timed out/i.test(raw)) {
      message = 'The paired worker is offline. Run `quantz-worker connect` on that machine, then try again.';
    } else if (/connection closed before/i.test(raw)) {
      message = 'The worker rejected the connection. Check the access token.';
    }
    client.close();
    QZ.workerClients.delete(envId);
    useEnvStore.getState().updateEnvironment(envId, { status: 'error', error: message });
    throw new Error(message);
  }
}

export async function disconnectEnvironment(envId: string): Promise<void> {
  const env = useEnvStore.getState().environments.find((e) => e.id === envId);
  const client = QZ.workerClients.get(envId);
  client?.close();
  QZ.workerClients.delete(envId);
  for (const [termId, info] of [...terminalPty.entries()]) {
    if (QZ.workerClients.get(envId) === info.client || info.client === client) {
      terminalPty.delete(termId);
      useEnvStore.getState().updateTerminal(termId, { status: 'closed' });
    }
  }
  useEnvStore.getState().updateEnvironment(envId, { status: 'disconnected', info: undefined, error: undefined });
  if (env) useEnvStore.getState().log('env', `Disconnected from ${env.name}`);
  if (useEnvStore.getState().activeEnvironmentId === envId) {
    useEnvStore.getState().setActiveEnvironment(null);
    // Return to the local workspace so the editor keeps working.
    const { bootWorkspace } = await import('./workspace');
    await bootWorkspace();
  }
}

export async function removeEnvironment(envId: string): Promise<void> {
  await disconnectEnvironment(envId).catch(() => undefined);
  useEnvStore.getState().removeEnvironment(envId);
}

/** Try to re-establish saved direct environments quietly? Only the active one is required, and only on user action. */

/* ------------------------------------------------------------------ */
/* Terminal sessions                                                   */
/* ------------------------------------------------------------------ */

export async function openTerminal(opts: { cwd?: string; cols?: number; rows?: number } = {}): Promise<TerminalInfo | null> {
  const envStore = useEnvStore.getState();
  const cols = opts.cols ?? 100;
  const rows = opts.rows ?? 28;
  const worker = activeWorker();
  if (worker) {
    const count = envStore.terminals.filter((t) => t.environmentId === worker.env.id).length + 1;
    const term = envStore.addTerminal({ environmentId: worker.env.id, title: `Terminal ${count}`, status: 'spawning', cwd: opts.cwd });
    try {
      const res = await worker.client.request('pty.open', { cols, rows, cwd: opts.cwd ?? '' });
      const map = clientPtyMaps.get(worker.client);
      map?.set(res.id, term.id);
      terminalPty.set(term.id, { client: worker.client, ptyId: res.id });
      useEnvStore.getState().updateTerminal(term.id, { status: 'open', shell: basename(res.shell || 'shell'), title: basename(res.shell || 'shell') });
      return useEnvStore.getState().terminals.find((t) => t.id === term.id) ?? term;
    } catch (error) {
      useEnvStore.getState().updateTerminal(term.id, { status: 'error', error: error instanceof Error ? error.message : 'Could not start a terminal' });
      return useEnvStore.getState().terminals.find((t) => t.id === term.id) ?? term;
    }
  }
  if (QZ.desktop) {
    await ensureDesktopPtyWiring();
    const count = envStore.terminals.length + 1;
    const term = envStore.addTerminal({ environmentId: 'desktop', title: `Terminal ${count}`, status: 'spawning', cwd: opts.cwd });
    try {
      const res = await QZ.desktop.ptySpawn({ cols, rows, cwd: opts.cwd ?? (QZ.fs?.kind === 'desktop' ? QZ.fs.root : undefined) });
      desktopTerminalPty.set(res.id, { terminalId: term.id, ptyId: res.id });
      useEnvStore.getState().updateTerminal(term.id, { status: 'open', shell: basename(res.shell || 'shell'), title: basename(res.shell || 'shell') });
      return useEnvStore.getState().terminals.find((t) => t.id === term.id) ?? term;
    } catch (error) {
      useEnvStore.getState().updateTerminal(term.id, { status: 'error', error: error instanceof Error ? error.message : 'Could not start a terminal' });
      return useEnvStore.getState().terminals.find((t) => t.id === term.id) ?? term;
    }
  }
  return null;
}

export function writeTerminal(terminalId: string, data: string): void {
  const workerPty = terminalPty.get(terminalId);
  if (workerPty) {
    workerPty.client.request('pty.write', { id: workerPty.ptyId, data }).catch(() => undefined);
    return;
  }
  const d = desktopTerminalPty.get(terminalId) ?? [...desktopTerminalPty.values()].find((v) => v.terminalId === terminalId);
  if (d && QZ.desktop) {
    QZ.desktop.ptyWrite(d.ptyId, data).catch(() => undefined);
  }
}

export function resizeTerminal(terminalId: string, cols: number, rows: number): void {
  const workerPty = terminalPty.get(terminalId);
  if (workerPty) {
    workerPty.client.request('pty.resize', { id: workerPty.ptyId, cols, rows }).catch(() => undefined);
    return;
  }
  const d = [...desktopTerminalPty.values()].find((v) => v.terminalId === terminalId);
  if (d && QZ.desktop) {
    QZ.desktop.ptyResize(d.ptyId, cols, rows).catch(() => undefined);
  }
}

export async function closeTerminal(terminalId: string): Promise<void> {
  const workerPty = terminalPty.get(terminalId);
  if (workerPty) {
    terminalPty.delete(terminalId);
    await workerPty.client.request('pty.close', { id: workerPty.ptyId }).catch(() => undefined);
  }
  for (const [ptyId, info] of [...desktopTerminalPty.entries()]) {
    if (info.terminalId === terminalId) {
      desktopTerminalPty.delete(ptyId);
      await QZ.desktop?.ptyKill(info.ptyId).catch(() => undefined);
    }
  }
  useEnvStore.getState().removeTerminal(terminalId);
}

/* ------------------------------------------------------------------ */
/* One-shot command execution                                          */
/* ------------------------------------------------------------------ */

export interface ShellExecOptions {
  cwd?: string;
  timeoutMs?: number;
  channel?: OutputChannel;
  label?: string;
  onOutput?: (chunk: string, stream: 'stdout' | 'stderr') => void;
}

let desktopPlatformCache: { os: string } | null = null;

export async function runShellCommand(command: string, opts: ShellExecOptions = {}): Promise<ExecResult> {
  const started = Date.now();
  const channel = opts.channel;
  const worker = activeWorker();
  let result: ExecResult;
  if (worker) {
    result = await worker.client.request('exec', { command, cwd: opts.cwd, timeoutMs: opts.timeoutMs ?? 120_000 }, { timeoutMs: (opts.timeoutMs ?? 120_000) + 15_000 });
  } else if (QZ.desktop) {
    if (!desktopPlatformCache) {
      try {
        desktopPlatformCache = await QZ.desktop.info();
      } catch {
        desktopPlatformCache = { os: 'linux' };
      }
    }
    const isWin = /win/i.test(desktopPlatformCache.os);
    const program = isWin ? 'powershell.exe' : '/bin/sh';
    const args = isWin ? ['-NoProfile', '-Command', command] : ['-c', command];
    const cwd = opts.cwd && QZ.fs?.kind === 'desktop' ? `${QZ.fs.root}/${opts.cwd}` : QZ.fs?.kind === 'desktop' ? QZ.fs.root : undefined;
    result = await QZ.desktop.runProgram(program, args, { cwd, timeoutMs: opts.timeoutMs ?? 120_000 });
  } else {
    throw new Error('No command runtime. Connect an environment in Cloud, or use the Quantz desktop app.');
  }
  const full = `${result.stdout}${result.stderr ? (result.stdout && !result.stdout.endsWith('\n') ? '\n' : '') + result.stderr : ''}`;
  if (channel) {
    const store = useAppStore.getState();
    if (opts.label) store.pushOutput(channel, `$ ${command}`);
    if (full.trim()) store.pushOutput(channel, full.replace(/\s+$/, ''));
    if (result.exitCode !== 0) store.pushOutput(channel, `[exit ${result.exitCode}${result.timedOut ? ', timed out' : ''}]`);
  }
  opts.onOutput?.(full, 'stdout');
  detectPortsFromText(full);
  if (!worker && !QZ.desktop) throw new Error('No command runtime');
  return { ...result, durationMs: result.durationMs || Date.now() - started };
}

/* ------------------------------------------------------------------ */
/* Git (worker RPC first, desktop git CLI fallback)                    */
/* ------------------------------------------------------------------ */

export class GitUnavailableError extends Error {
  constructor() {
    super('Git needs a connected environment or the Quantz desktop app.');
    this.name = 'GitUnavailableError';
  }
}

async function desktopGit<T>(args: string[], parse: (res: ExecResult) => T, cwd?: string): Promise<T> {
  if (!QZ.desktop) throw new GitUnavailableError();
  const root = QZ.fs?.kind === 'desktop' ? QZ.fs.root : undefined;
  const fullArgs = ['-C', cwd && root ? `${root}/${cwd}` : root ?? '.', ...args];
  const res = await QZ.desktop.runProgram('git', fullArgs, { cwd: root, timeoutMs: 30_000 });
  if (res.exitCode !== 0 && !/not a git repository/i.test(res.stderr)) {
    const err = new Error((res.stderr || res.stdout || `git exited with ${res.exitCode}`).trim());
    throw err;
  }
  return parse(res);
}

function parseGitStatusPorcelain(out: string): GitStatusResult {
  const lines = out.split('\n').filter(Boolean);
  let branch = 'HEAD';
  let upstream: string | undefined;
  let ahead = 0;
  let behind = 0;
  const changes: GitStatusResult['changes'] = [];
  for (const line of lines) {
    if (line.startsWith('## ')) {
      const info = line.slice(3);
      const noCommits = /^No commits yet on (.+)$/.exec(info);
      if (noCommits) {
        branch = noCommits[1].trim();
        continue;
      }
      const [head, track] = info.split('...');
      branch = head.replace(/^Initial commit on /, '').trim();
      if (track) {
        const m = /\[(.+?)\]/.exec(track);
        if (m) {
          const up = m[1];
          ahead = Number(/ahead (\d+)/.exec(up)?.[1] ?? 0);
          behind = Number(/behind (\d+)/.exec(up)?.[1] ?? 0);
          upstream = track.split(' ')[0] || undefined;
        }
      }
      continue;
    }
    if (line.length < 4) continue;
    const x = line[0];
    const y = line[1];
    let path = line.slice(3);
    let oldPath: string | undefined;
    if (path.includes(' -> ')) {
      const parts = path.split(' -> ');
      oldPath = parts[0].replace(/^"|"$/g, '');
      path = parts[1].replace(/^"|"$/g, '');
    }
    if (x === '?' && y === '?') changes.push({ path, status: 'untracked', staged: false });
    else if (x === '!' && y === '!') continue;
    else {
      if (x !== ' ') changes.push({ path, status: x, staged: true, oldPath });
      if (y !== ' ') changes.push({ path, status: y, staged: false, oldPath });
    }
  }
  return { branch, upstream, ahead, behind, changes, clean: changes.length === 0 };
}

export async function gitStatus(): Promise<GitStatusResult> {
  const worker = activeWorker();
  if (worker) return worker.client.request('git.status', {});
  if (QZ.desktop) {
    return desktopGit(['status', '--porcelain=v1', '-b'], (res) => parseGitStatusPorcelain(res.stdout));
  }
  throw new GitUnavailableError();
}

export async function gitDiff(opts: { path?: string; staged?: boolean } = {}): Promise<GitDiffResult> {
  const worker = activeWorker();
  if (worker) return worker.client.request('git.diff', opts);
  if (QZ.desktop) {
    return desktopGit(['diff', ...(opts.staged ? ['--cached'] : []), ...(opts.path ? ['--', opts.path] : [])], (res) => {
      const files = [...res.stdout.matchAll(/^diff --git a\/(.+?) b\//gm)].map((m) => m[1]);
      return { diff: res.stdout, files };
    });
  }
  throw new GitUnavailableError();
}

export async function gitLog(limit = 50): Promise<GitLogEntry[]> {
  const worker = activeWorker();
  if (worker) return (await worker.client.request('git.log', { limit })).entries;
  if (QZ.desktop) {
    return desktopGit(
      ['log', `-n${limit}`, '--pretty=format:%H%x1f%h%x1f%an%x1f%ae%x1f%aI%x1f%s%x1f%D'],
      (res) =>
        res.stdout
          .split('\n')
          .filter(Boolean)
          .map((line) => {
            const [hash, shortHash, author, email, date, subject, refs] = line.split('\x1f');
            return { hash, shortHash, author, email, date, subject, refs };
          }),
    );
  }
  throw new GitUnavailableError();
}

export async function gitBranches(): Promise<GitBranchInfo[]> {
  const worker = activeWorker();
  if (worker) return (await worker.client.request('git.branches', {})).branches;
  if (QZ.desktop) {
    return desktopGit(
      ['branch', '-vv', '--no-color'],
      (res) =>
        res.stdout
          .split('\n')
          .filter(Boolean)
          .map((line) => {
            const current = line.startsWith('*');
            const rest = line.slice(2).trim();
            const [name, commit] = rest.split(/\s+/);
            return { name, current, commit: commit?.replace(/^\[.*\]$/, '') };
          })
          .map((b) => ({ ...b, commit: b.commit && /^[0-9a-f]{7,}$/.test(b.commit) ? b.commit : undefined })),
    );
  }
  throw new GitUnavailableError();
}

export async function gitCreateBranch(name: string, checkout = true): Promise<void> {
  const worker = activeWorker();
  if (worker) {
    await worker.client.request('git.branch.create', { name, checkout });
    return;
  }
  if (QZ.desktop) {
    await desktopGit(['branch', name], () => undefined);
    if (checkout) await desktopGit(['checkout', name], () => undefined);
    return;
  }
  throw new GitUnavailableError();
}

export async function gitCheckout(name: string): Promise<void> {
  const worker = activeWorker();
  if (worker) {
    await worker.client.request('git.checkout', { name });
    return;
  }
  if (QZ.desktop) {
    await desktopGit(['checkout', name], () => undefined);
    return;
  }
  throw new GitUnavailableError();
}

export async function gitStage(paths: string[]): Promise<void> {
  const worker = activeWorker();
  if (worker) {
    await worker.client.request('git.add', { paths });
    return;
  }
  if (QZ.desktop) {
    await desktopGit(['add', '--', ...paths], () => undefined);
    return;
  }
  throw new GitUnavailableError();
}

export async function gitUnstage(paths: string[]): Promise<void> {
  const worker = activeWorker();
  if (worker) {
    await worker.client.request('git.unstage', { paths });
    return;
  }
  if (QZ.desktop) {
    await desktopGit(['reset', 'HEAD', '--', ...paths], () => undefined);
    return;
  }
  throw new GitUnavailableError();
}

export async function gitCommit(message: string, all = false): Promise<GitCommitResult> {
  const worker = activeWorker();
  if (worker) return worker.client.request('git.commit', { message, all });
  if (QZ.desktop) {
    return desktopGit(['commit', ...(all ? ['-a'] : []), '-m', message], (res) => {
      const m = /\[.+? ([0-9a-f]{7,})\]/.exec(res.stdout);
      return { hash: m?.[1] ?? '', summary: res.stdout.trim().split('\n')[0] ?? 'Committed' };
    });
  }
  throw new GitUnavailableError();
}

export async function gitPush(remote?: string, branch?: string, setUpstream = false): Promise<string> {
  const worker = activeWorker();
  if (worker) return (await worker.client.request('git.push', { remote, branch, setUpstream }, { timeoutMs: 120_000 })).output;
  if (QZ.desktop) {
    const args = ['push', ...(setUpstream ? ['-u'] : []), ...(remote ? [remote] : []), ...(branch ? [branch] : [])];
    return desktopGit(args, (res) => `${res.stdout}${res.stderr}`);
  }
  throw new GitUnavailableError();
}

export async function gitPull(): Promise<string> {
  const worker = activeWorker();
  if (worker) return (await worker.client.request('git.pull', {}, { timeoutMs: 120_000 })).output;
  if (QZ.desktop) return desktopGit(['pull'], (res) => `${res.stdout}${res.stderr}`);
  throw new GitUnavailableError();
}

export async function gitFetch(): Promise<string> {
  const worker = activeWorker();
  if (worker) return (await worker.client.request('git.fetch', {}, { timeoutMs: 120_000 })).output;
  if (QZ.desktop) return desktopGit(['fetch', '--all', '--prune'], (res) => `${res.stdout}${res.stderr}`);
  throw new GitUnavailableError();
}

export async function gitInit(branch = 'main'): Promise<void> {
  const worker = activeWorker();
  if (worker) {
    await worker.client.request('git.init', { branch });
    return;
  }
  if (QZ.desktop) {
    await desktopGit(['init', '-b', branch], () => undefined);
    return;
  }
  throw new GitUnavailableError();
}

export async function gitClone(url: string, dir: string): Promise<void> {
  const worker = activeWorker();
  if (worker) {
    await worker.client.request('git.clone', { url, dir }, { timeoutMs: 300_000 });
    return;
  }
  if (QZ.desktop) {
    const root = QZ.fs?.kind === 'desktop' ? QZ.fs.root : undefined;
    if (!root) throw new Error('Open a folder first, then clone into it.');
    const res = await QZ.desktop.runProgram('git', ['clone', url, `${root}/${dir}`], { cwd: root, timeoutMs: 300_000 });
    if (res.exitCode !== 0) throw new Error((res.stderr || res.stdout).trim());
    return;
  }
  throw new GitUnavailableError();
}

export async function gitShow(ref: string, path?: string): Promise<string> {
  const worker = activeWorker();
  if (worker) return (await worker.client.request('git.show', { ref, path })).content;
  if (QZ.desktop) return desktopGit(['show', path ? `${ref}:${path}` : ref], (res) => res.stdout);
  throw new GitUnavailableError();
}

export async function gitBlame(path: string): Promise<GitBlameLine[]> {
  const worker = activeWorker();
  if (worker) return (await worker.client.request('git.blame', { path })).lines;
  if (QZ.desktop) {
    return desktopGit(['blame', '--line-porcelain', '--', path], (res) => {
      const lines: GitBlameLine[] = [];
      let hash = '';
      let author = '';
      let date = '';
      for (const line of res.stdout.split('\n')) {
        if (/^[0-9a-f]{40} /.test(line)) hash = line.split(' ')[0];
        else if (line.startsWith('author ')) author = line.slice(7);
        else if (line.startsWith('author-time ')) date = new Date(Number(line.slice(12)) * 1000).toISOString();
        else if (line.startsWith('\t')) lines.push({ line: lines.length + 1, hash: hash.slice(0, 8), author, date, content: line.slice(1) });
      }
      return lines;
    });
  }
  throw new GitUnavailableError();
}

export async function gitMerge(branch: string): Promise<{ output: string; conflicts: string[] }> {
  const worker = activeWorker();
  if (worker) return worker.client.request('git.merge', { branch });
  if (QZ.desktop) {
    const mergeRoot = QZ.fs?.kind === 'desktop' ? QZ.fs.root : undefined;
    const res = await QZ.desktop.runProgram('git', ['-C', mergeRoot ?? '.', 'merge', '--no-edit', branch], { cwd: mergeRoot, timeoutMs: 60_000 });
    const conflicts = [...`${res.stdout}\n${res.stderr}`.matchAll(/^\s*CONFLICT.*?:\s+(.+)$/gm)].map((m) => m[1]);
    if (res.exitCode !== 0 && conflicts.length === 0) throw new Error((res.stderr || res.stdout).trim());
    return { output: `${res.stdout}${res.stderr}`, conflicts };
  }
  throw new GitUnavailableError();
}

/* ------------------------------------------------------------------ */
/* Self-hosted pairing helpers                                         */
/* ------------------------------------------------------------------ */

export async function createPairingCode(workspaceId: string | null, name?: string): Promise<{ code: string; expiresAt: number }> {
  const api = getApiClient();
  if (!api || !useAppStore.getState().auth.apiToken) throw new Error('Sign in to your Quantz server first.');
  const res = await api.createPairing(workspaceId, name);
  return { code: res.code, expiresAt: res.expiresAt };
}

export async function connectPairedWorker(deviceId: string, name: string, workspaceId?: string | null): Promise<EnvironmentEntry> {
  const envStore = useEnvStore.getState();
  const existing = envStore.environments.find((e) => e.kind === 'relay' && e.deviceId === deviceId);
  const env = existing ?? envStore.addEnvironment({ name, kind: 'relay', deviceId, workspaceId: workspaceId ?? null });
  return connectEnvironment(env.id);
}

/* ------------------------------------------------------------------ */
/* Saved local (direct) environment defaults                           */
/* ------------------------------------------------------------------ */

export function directWorkerHint(): { url: string; workspace: string } {
  return {
    url: lsGet<string>('quantz.lastDirectWorkerUrl', 'ws://127.0.0.1:8790'),
    workspace: lsGet<string>('quantz.lastDirectWorkerWorkspace', ''),
  };
}

export { WorkerRpcError };
