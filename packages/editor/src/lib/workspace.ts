import type { Checkpoint, FileEntry, ProjectSettings } from '@quantz/shared';
import { basename, dirname, extname, isBinaryPath, isSecretPath, languageFromPath, normalizePath, uid } from '@quantz/shared';
import { CodebaseIndex } from '@quantz/agent';
import { QZ, requireFs } from './context';
import {
  DesktopFs,
  LocalFolderFs,
  OpfsFs,
  FsError,
  safeRelPath,
  walkWorkspace,
  type FsChangeEvent,
  type FsProvider,
} from './fs';
import { useAppStore } from '../state/app-store';
import { idbAll, idbDel, idbGet, idbSet, lsDel, lsGet, lsSet } from './storage';
import { toast } from './toast-bridge';

/* ------------------------------------------------------------------ */
/* Starter template                                                     */
/* ------------------------------------------------------------------ */

const STARTER_FILES: Record<string, string> = {
  'README.md': `# Starter workspace

This workspace is stored in your browser with the Origin Private File System. Edits save automatically.

## Try it

- Open \`src/main.ts\`, select a function, and press Ctrl/Cmd+K to edit it with AI.
- Open the AI panel with Ctrl+Alt+B. Pick **Cloud → API Key Mode**, **Cloud → Free API**, or connect an environment and use **Local AI Model**.
- Click the cloud icon in the activity bar to connect a development machine. Files, the terminal, Git and local models then run on that machine, even when this tab is closed.

## Files

- \`src/main.ts\` — small TypeScript examples for trying inline edits and the coding agent.
- \`index.html\` — a static page. Open it and press Preview in the editor toolbar.
`,
  'index.html': `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Quantz starter page</title>
    <style>
      :root { color-scheme: dark; }
      body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #101112; color: #e8e9eb; font: 15px/1.6 ui-sans-serif, system-ui, sans-serif; }
      main { max-width: 560px; padding: 32px; }
      h1 { font-size: 28px; letter-spacing: -0.02em; margin: 0 0 8px; }
      p { color: #979ba1; margin: 0 0 18px; }
      code { font-family: ui-monospace, monospace; font-size: 13px; color: #b9f36b; }
      #time { font-family: ui-monospace, monospace; color: #b9f36b; }
    </style>
  </head>
  <body>
    <main>
      <h1>Starter page</h1>
      <p>Edit <code>index.html</code> and press Preview again to reload it.</p>
      <p>Rendered <span id="time"></span></p>
    </main>
    <script>
      document.getElementById('time').textContent = new Date().toLocaleString();
    </script>
  </body>
</html>
`,
  'src/main.ts': `export interface Task {
  id: string;
  title: string;
  minutes: number;
  done: boolean;
}

/** Format a duration in minutes as "1h 05m" or "42m". */
export function formatMinutes(totalMinutes: number): string {
  const rounded = Math.max(0, Math.round(totalMinutes));
  const hours = Math.floor(rounded / 60);
  const minutes = rounded % 60;
  if (hours === 0) return minutes + 'm';
  return hours + 'h ' + String(minutes).padStart(2, '0') + 'm';
}

/** Sum the remaining (not done) work for a list of tasks. */
export function remainingMinutes(tasks: Task[]): number {
  let total = 0;
  for (const task of tasks) {
    if (!task.done) total += task.minutes;
  }
  return total;
}

export function summarize(tasks: Task[]): string {
  const open = tasks.filter((task) => !task.done);
  const done = tasks.length - open.length;
  return done + ' of ' + tasks.length + ' done, ' + formatMinutes(remainingMinutes(tasks)) + ' remaining';
}

export const exampleTasks: Task[] = [
  { id: 'design', title: 'Sketch the layout', minutes: 45, done: true },
  { id: 'build', title: 'Build the editor view', minutes: 90, done: false },
  { id: 'test', title: 'Write tests', minutes: 30, done: false },
];
`,
};

export type TemplateId = 'starter';

export async function writeStarterFiles(fs: FsProvider): Promise<void> {
  for (const [path, content] of Object.entries(STARTER_FILES)) {
    if (!(await fs.exists(path))) await fs.write(path, content);
  }
}

/* ------------------------------------------------------------------ */
/* Workspace lifecycle                                                  */
/* ------------------------------------------------------------------ */

let unwatch: (() => void) | null = null;
let saveTimers = new Map<string, ReturnType<typeof setTimeout>>();
let indexRefreshTimer: ReturnType<typeof setTimeout> | null = null;
let indexInstance: CodebaseIndex | null = null;
let indexFs: FsProvider | null = null;

export function getIndex(): CodebaseIndex | null {
  return indexInstance;
}

function readIgnoreFiles(fs: FsProvider): Promise<string[]> {
  return (async () => {
    const patterns: string[] = [];
    for (const file of ['.gitignore', '.quantzignore']) {
      try {
        if (fs.kind === 'worker') {
          // Worker grep/list already applies ignore rules; reading these files is still useful for the local indexer.
        }
        const res = await fs.read(joinRel('', file));
        patterns.push(...res.content.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#')));
      } catch {
        // missing ignore file
      }
    }
    return patterns;
  })();
}

function joinRel(dir: string, name: string): string {
  return normalizePath(dir ? `${dir}/${name}` : name);
}

function flushAutoSaves() {
  for (const [path, timer] of saveTimers) {
    clearTimeout(timer);
    saveTimers.delete(path);
    void saveFile(path);
  }
}

async function handleFsChange(ev: FsChangeEvent) {
  const fs = QZ.fs;
  if (!fs) return;
  const st = useAppStore.getState();
  const path = normalizePath(ev.path);
  const parent = dirname(path);
  await refreshDir(parent);
  // Refresh any expanded directory directly under a changed directory (rename/delete of folders).
  for (const [dir, expanded] of Object.entries(st.expandedDirs)) {
    if (expanded && (dir === parent || dir.startsWith(path + '/'))) await refreshDir(dir);
  }
  const open = useAppStore.getState().files[path];
  if (open) {
    if (ev.kind === 'deleted') {
      useAppStore.getState().closeTabsUnder(path);
    } else if (ev.kind === 'changed') {
      const cur = useAppStore.getState().files[path];
      if (cur && cur.dirty) {
        // Keep the user's unsaved text; surface the conflict once.
        if (!conflictNotice.has(path)) {
          conflictNotice.add(path);
          toast({ title: 'File changed on disk', description: `${path} has unsaved edits in the editor. Saving will overwrite the disk version.`, tone: 'warn' });
          setTimeout(() => conflictNotice.delete(path), 6000);
        }
      } else if (cur) {
        try {
          const res = await fs.read(path);
          if (!isBinaryPath(path)) {
            const latest = useAppStore.getState().files[path];
            if (latest && !latest.dirty && latest.content !== res.content) {
              useAppStore.getState().loadFileContent(path, res.content, languageFromPath(path));
            }
          }
        } catch {
          // file may have been removed again
        }
      }
    }
  }
  if (indexInstance) {
    if (indexRefreshTimer) clearTimeout(indexRefreshTimer);
    indexRefreshTimer = setTimeout(async () => {
      try {
        const idx = indexInstance;
        if (!idx || !QZ.fs) return;
        if (ev.kind === 'deleted') idx.removeFile(path);
        else if (!isBinaryPath(path) && !isSecretPath(path) && (await QZ.fs.exists(path))) {
          const res = await QZ.fs.read(path);
          if (res.content.length < 400_000) idx.updateFile(path, res.content);
        }
        const stats = idx.stats();
        useAppStore.getState().setIndexStats({ status: 'ready', files: stats.files, symbols: stats.symbols, chunks: stats.chunks, updatedAt: Date.now() });
      } catch {
        // keep previous index
      }
    }, 700);
  }
}

const conflictNotice = new Set<string>();

function attachWatcher(fs: FsProvider) {
  unwatch?.();
  unwatch = fs.watch((ev) => {
    void handleFsChange(ev);
  });
}

export async function refreshDir(dir: string): Promise<FileEntry[]> {
  const fs = QZ.fs;
  if (!fs) return [];
  const rel = safeRelPath(dir);
  useAppStore.getState().setTreeLoading(rel, true);
  try {
    const entries = await fs.list(rel);
    useAppStore.getState().setEntries(rel, entries.map((e) => ({ ...e, path: safeRelPath(e.path) })));
    return entries;
  } catch (error) {
    if (rel === '') {
      toast({ title: 'Could not read workspace', description: error instanceof Error ? error.message : 'Unknown error', tone: 'error' });
    }
    useAppStore.getState().setEntries(rel, []);
    return [];
  } finally {
    useAppStore.getState().setTreeLoading(rel, false);
  }
}

export async function refreshRoot(): Promise<void> {
  await refreshDir('');
}

/** Attach a filesystem to the editor and reset workspace state. */
export async function attachFs(
  fs: FsProvider,
  meta: { name: string; kind: 'browser' | 'local' | 'worker' | 'desktop'; id?: string; root?: string; environmentId?: string | null; openReadme?: boolean },
): Promise<void> {
  indexInstance = null;
  indexFs = null;
  QZ.fs = fs;
  attachWatcher(fs);
  useAppStore.getState().setWorkspace({
    name: meta.name,
    kind: meta.kind,
    id: meta.id ?? meta.name,
    root: meta.root ?? '',
    environmentId: meta.environmentId ?? null,
  });
  await refreshRoot();
  const entries = useAppStore.getState().entries[''] ?? [];
  if ((meta.openReadme ?? true) && entries.some((e) => e.path === 'README.md')) {
    await openFileFromTree('README.md', { preview: true });
  }
  // Build the code index in the background; the editor stays responsive.
  setTimeout(() => {
    void buildIndex();
  }, 250);
}

const LOCAL_META_KEY = 'quantz.workspace.v1';

interface StoredWorkspaceMeta {
  type: 'opfs' | 'local-folder' | 'desktop';
  id?: string;
  name?: string;
  root?: string;
}

function persistWorkspaceMeta(meta: StoredWorkspaceMeta | null) {
  if (meta == null) lsDel(LOCAL_META_KEY);
  else lsSet(LOCAL_META_KEY, meta);
}

export async function openOpfsWorkspace(id = 'starter', name?: string): Promise<void> {
  const fs = new OpfsFs(id, name ? `${name} · browser` : 'Browser workspace');
  if (id === 'starter') {
    const rootEntries = await fs.list('').catch(() => [] as FileEntry[]);
    if (rootEntries.length === 0) await writeStarterFiles(fs);
  }
  persistWorkspaceMeta({ type: 'opfs', id, name });
  await attachFs(fs, { name: name ?? 'Starter workspace', kind: 'browser', id, root: `opfs://${id}` });
}

export async function openLocalFolder(): Promise<boolean> {
  try {
    const fs = await LocalFolderFs.pick();
    if (!fs) return false;
    await idbSet('handles', LocalFolderFs.STORAGE_KEY, fs.handle);
    persistWorkspaceMeta({ type: 'local-folder', name: fs.label });
    await attachFs(fs, { name: fs.label, kind: 'local', root: fs.label });
    return true;
  } catch (error) {
    toast({ title: 'Could not open folder', description: error instanceof Error ? error.message : 'Unknown error', tone: 'error' });
    return false;
  }
}

export async function openDesktopFolder(path?: string): Promise<boolean> {
  const desktop = QZ.desktop;
  if (!desktop) return false;
  let root = path;
  if (!root) {
    try {
      root = (await desktop.pickFolder()) ?? undefined;
    } catch (error) {
      toast({ title: 'Could not open folder picker', description: error instanceof Error ? error.message : 'Unknown error', tone: 'error' });
      return false;
    }
  }
  if (!root) return false;
  const fs = new DesktopFs(desktop, root);
  persistWorkspaceMeta({ type: 'desktop', root, name: basename(convertSlashes(root)) });
  await attachFs(fs, { name: basename(convertSlashes(root)) || root, kind: 'desktop', root });
  return true;
}

function convertSlashes(p: string): string {
  return p.replace(/\\/g, '/');
}

/** Restore the last workspace, or create the real starter workspace in the browser on first run. */
export async function bootWorkspace(): Promise<void> {
  const meta = lsGet<StoredWorkspaceMeta | null>(LOCAL_META_KEY, null);
  if (QZ.platform === 'desktop' && QZ.desktop) {
    if (meta?.type === 'desktop' && meta.root && (await QZ.desktop.fsExists(meta.root).catch(() => false))) {
      const fs = new DesktopFs(QZ.desktop, meta.root);
      await attachFs(fs, { name: meta.name ?? basename(convertSlashes(meta.root)), kind: 'desktop', root: meta.root });
      return;
    }
    useAppStore.getState().setWorkspace({ name: '', kind: 'none' });
    return;
  }
  if (meta?.type === 'local-folder') {
    try {
      const handle = await idbGet<FileSystemDirectoryHandle>('handles', LocalFolderFs.STORAGE_KEY);
      if (handle) {
        const fs = new LocalFolderFs(handle);
        let granted = false;
        try {
          granted = await fs.ensurePermission(false);
        } catch {
          granted = false;
        }
        if (granted) {
          await attachFs(fs, { name: handle.name, kind: 'local', root: handle.name });
          return;
        }
        // Permission must be re-granted from a click; fall back to the browser workspace for now.
        lsSet('quantz.pendingFolderPermission', true);
      }
    } catch {
      // fall through to OPFS
    }
  }
  try {
    await openOpfsWorkspace(meta?.type === 'opfs' && meta.id ? meta.id : 'starter', meta?.type === 'opfs' ? meta.name : undefined);
  } catch (error) {
    useAppStore.getState().setWorkspace({ name: '', kind: 'none' });
    toast({
      title: 'Browser workspace unavailable',
      description: error instanceof Error ? error.message : 'The Origin Private File System could not be opened.',
      tone: 'error',
    });
  }
}

/* ------------------------------------------------------------------ */
/* File operations                                                      */
/* ------------------------------------------------------------------ */

export async function openFileFromTree(path: string, opts?: { pinned?: boolean; preview?: boolean }): Promise<void> {
  const rel = safeRelPath(path, false);
  const store = useAppStore.getState();
  const existing = store.files[rel];
  store.openFile(rel, opts);
  if (existing && !existing.loading && !existing.error) return;
  const fs = QZ.fs;
  if (!fs) return;
  if (isBinaryPath(rel)) {
    store.setFileError(rel, 'Binary files cannot be opened in the text editor.');
    return;
  }
  store.setFileLoading(rel, languageFromPath(rel));
  try {
    const res = await fs.read(rel);
    useAppStore.getState().loadFileContent(rel, res.content, languageFromPath(rel));
  } catch (error) {
    useAppStore.getState().setFileError(rel, error instanceof Error ? error.message : 'Could not read file');
  }
}

export async function saveFile(path: string): Promise<boolean> {
  const fs = QZ.fs;
  if (!fs) return false;
  const file = useAppStore.getState().files[path];
  if (!file || file.loading || file.error) return false;
  try {
    await fs.write(path, file.content);
    useAppStore.getState().markFileSaved(path, file.content);
    return true;
  } catch (error) {
    toast({ title: `Could not save ${basename(path)}`, description: error instanceof Error ? error.message : 'Unknown error', tone: 'error' });
    return false;
  }
}

export async function saveAllDirty(): Promise<void> {
  const dirty = Object.entries(useAppStore.getState().files).filter(([, f]) => f.dirty);
  for (const [path] of dirty) await saveFile(path);
}

export function scheduleAutoSave(path: string): void {
  const settings = useAppStore.getState().settings;
  if (settings.autoSave !== 'afterDelay') return;
  const existing = saveTimers.get(path);
  if (existing) clearTimeout(existing);
  saveTimers.set(
    path,
    setTimeout(() => {
      saveTimers.delete(path);
      void saveFile(path);
    }, settings.autoSaveDelayMs),
  );
}

if (typeof window !== 'undefined') {
  window.addEventListener('blur', () => {
    const settings = useAppStore.getState().settings;
    if (settings.autoSave === 'onFocusChange') flushAutoSaves();
  });
  window.addEventListener('beforeunload', (e) => {
    const dirty = Object.values(useAppStore.getState().files).some((f) => f.dirty);
    if (dirty && useAppStore.getState().settings.confirmBeforeExit) {
      e.preventDefault();
    }
  });
}

export function validateEntryName(name: string): string | null {
  const trimmed = name.trim();
  if (!trimmed) return 'Enter a name.';
  if (trimmed === '.' || trimmed === '..') return 'That name is reserved.';
  if (/[\\/]/.test(trimmed)) return 'Names cannot contain slashes.';
  // eslint-disable-next-line no-control-regex
  if (/[<>:"|?*\u0000-\u001f]/.test(trimmed)) return 'Names cannot contain < > : " | ? * or control characters.';
  return null;
}

export async function createEntry(dir: string, name: string, type: 'file' | 'dir', content = ''): Promise<string | null> {
  const fs = QZ.fs;
  if (!fs) return null;
  const invalid = validateEntryName(name);
  if (invalid) {
    toast({ title: 'Invalid name', description: invalid, tone: 'warn' });
    return null;
  }
  const relDir = safeRelPath(dir);
  const path = joinRel(relDir, name.trim());
  try {
    if (await fs.exists(path)) {
      toast({ title: 'Already exists', description: `${path} already exists in this workspace.`, tone: 'warn' });
      return null;
    }
    if (type === 'dir') {
      await fs.mkdir(path);
    } else {
      await fs.write(path, content);
    }
    if (relDir) {
      useAppStore.getState().setExpanded(relDir, true);
    }
    await refreshDir(relDir);
    if (type === 'file') await openFileFromTree(path);
    return path;
  } catch (error) {
    toast({ title: 'Could not create entry', description: error instanceof Error ? error.message : 'Unknown error', tone: 'error' });
    return null;
  }
}

export async function renameEntry(from: string, newName: string): Promise<boolean> {
  const fs = QZ.fs;
  if (!fs) return false;
  const invalid = validateEntryName(newName);
  if (invalid) {
    toast({ title: 'Invalid name', description: invalid, tone: 'warn' });
    return false;
  }
  const rel = safeRelPath(from, false);
  const parent = dirname(rel);
  const to = joinRel(parent, newName.trim());
  if (to === rel) return true;
  try {
    if (await fs.exists(to)) {
      toast({ title: 'Already exists', description: `${to} already exists in this workspace.`, tone: 'warn' });
      return false;
    }
    await fs.rename(rel, to);
    useAppStore.getState().renameTabsUnder(rel, to);
    await refreshDir(parent);
    return true;
  } catch (error) {
    toast({ title: 'Could not rename', description: error instanceof Error ? error.message : 'Unknown error', tone: 'error' });
    return false;
  }
}

export async function deleteEntry(path: string): Promise<boolean> {
  const fs = QZ.fs;
  if (!fs) return false;
  const rel = safeRelPath(path, false);
  try {
    await fs.delete(rel, true);
    useAppStore.getState().closeTabsUnder(rel);
    await refreshDir(dirname(rel));
    if (useAppStore.getState().selectedPath === rel || useAppStore.getState().selectedPath?.startsWith(`${rel}/`)) {
      useAppStore.getState().setSelectedPath(null);
    }
    return true;
  } catch (error) {
    toast({ title: 'Could not delete', description: error instanceof Error ? error.message : 'Unknown error', tone: 'error' });
    return false;
  }
}

/** Import dropped or picked files into the workspace (text only; images are skipped). */
export async function importFilesInto(dir: string, files: File[]): Promise<void> {
  const fs = QZ.fs;
  if (!fs) return;
  const relDir = safeRelPath(dir);
  for (const file of files) {
    const rel = file.webkitRelativePath || file.name;
    const target = normalizePath(relDir ? `${relDir}/${rel}` : rel);
    if (target.split('/').some((p) => p === '..') || target.split('/').includes('node_modules')) continue;
    if (isBinaryPath(target)) continue;
    try {
      await fs.write(target, await file.text());
    } catch (error) {
      toast({ title: `Could not import ${file.name}`, description: error instanceof Error ? error.message : 'Unknown error', tone: 'error' });
    }
  }
  await refreshDir(relDir);
}

/* ------------------------------------------------------------------ */
/* Checkpoints                                                          */
/* ------------------------------------------------------------------ */

export async function loadCheckpoints(): Promise<void> {
  const all = await idbAll<Checkpoint>('checkpoints');
  useAppStore.getState().setCheckpoints(all.map((r) => r.value));
}

export async function takeCheckpoint(label: string, paths?: string[], source?: string): Promise<Checkpoint> {
  const fs = QZ.fs;
  const store = useAppStore.getState();
  const targets = (paths && paths.length ? paths : store.tabs.map((t) => t.path)).map((p) => safeRelPath(p, false));
  const unique = [...new Set(targets)];
  const files: Checkpoint['files'] = [];
  for (const path of unique) {
    const open = store.files[path];
    if (open && !open.loading && !open.error) {
      files.push({ path, content: open.content, previous: null });
      continue;
    }
    if (!fs) continue;
    try {
      const res = await fs.read(path);
      files.push({ path, content: res.content, previous: null });
    } catch {
      // file missing before the change → restoring removes it
      files.push({ path, content: null, previous: null });
    }
  }
  const cp: Checkpoint = { id: uid('cp'), label, createdAt: Date.now(), files, source };
  useAppStore.getState().addCheckpoint(cp);
  await idbSet('checkpoints', cp.id, cp);
  const user = useAppStore.getState().auth;
  if (user.user) {
    // Conversations/settings sync through Supabase; checkpoints stay local unless the API is connected.
    const api = QZ.api;
    if (user.apiToken && api) api.saveCheckpoint({ id: cp.id, label: cp.label, files: cp.files }).catch(() => undefined);
  }
  return cp;
}

/** Checkpoint built from the agent runtime's "previous" map (contents before an edit). */
export async function takeCheckpointFromPrevious(label: string, previous: Record<string, string | null>, source?: string): Promise<Checkpoint> {
  const files: Checkpoint['files'] = Object.entries(previous).map(([path, content]) => ({
    path: safeRelPath(path, false),
    content,
    previous: null,
  }));
  const cp: Checkpoint = { id: uid('cp'), label, createdAt: Date.now(), files, source };
  useAppStore.getState().addCheckpoint(cp);
  await idbSet('checkpoints', cp.id, cp);
  return cp;
}

export async function restoreCheckpoint(id: string): Promise<boolean> {
  const fs = QZ.fs;
  if (!fs) return false;
  const cp = useAppStore.getState().checkpoints.find((c) => c.id === id);
  if (!cp) {
    toast({ title: 'Checkpoint not found', tone: 'warn' });
    return false;
  }
  try {
    // Keep a restore point so the restore itself can be undone.
    await takeCheckpoint(`Before restoring “${cp.label}”`, cp.files.map((f) => f.path), 'restore');
    for (const file of cp.files) {
      const path = safeRelPath(file.path, false);
      if (file.content == null) {
        if (await fs.exists(path)) await fs.delete(path, true);
        useAppStore.getState().closeTabsUnder(path);
      } else {
        await fs.write(path, file.content);
        const open = useAppStore.getState().files[path];
        if (open) useAppStore.getState().loadFileContent(path, file.content, open.language);
      }
      const parent = dirname(path);
      await refreshDir(parent);
      if (indexInstance) indexInstance.updateFile(path, file.content ?? null);
    }
    toast({ title: 'Checkpoint restored', description: `${cp.files.length} file${cp.files.length === 1 ? '' : 's'} returned to “${cp.label}”.`, tone: 'success' });
    return true;
  } catch (error) {
    toast({ title: 'Could not restore checkpoint', description: error instanceof Error ? error.message : 'Unknown error', tone: 'error' });
    return false;
  }
}

export async function deleteCheckpoint(id: string): Promise<void> {
  useAppStore.getState().removeCheckpoint(id);
  await idbDel('checkpoints', id);
}

/* ------------------------------------------------------------------ */
/* Codebase indexing                                                    */
/* ------------------------------------------------------------------ */

export async function buildIndex(): Promise<void> {
  const fs = QZ.fs;
  if (!fs) return;
  const store = useAppStore.getState();
  store.setIndexStats({ status: 'indexing', error: undefined });
  try {
    const ignorePatterns = await readIgnoreFiles(fs);
    const { files } = await walkWorkspace(fs, { ignorePatterns: [...ignorePatterns, '.gitignore', '.quantzignore'], maxFiles: 4000 });
    const index = new CodebaseIndex();
    const stats = await index.build(
      {
        listFiles: async () => files,
        readFile: async (path: string) => {
          const res = await fs.read(path);
          return res.content;
        },
      },
      { extraIgnores: ignorePatterns, maxFiles: 4000 },
    );
    // Ignore stale builds from a previous workspace.
    if (QZ.fs !== fs) return;
    indexInstance = index;
    indexFs = fs;
    useAppStore.getState().setIndexStats({ status: 'ready', files: stats.files, symbols: stats.symbols, chunks: stats.chunks, updatedAt: Date.now() });
  } catch (error) {
    if (QZ.fs === fs) {
      useAppStore.getState().setIndexStats({ status: 'error', error: error instanceof Error ? error.message : 'Indexing failed' });
    }
  }
}

export async function reindexWorkspace(): Promise<void> {
  indexInstance = null;
  await buildIndex();
}

/** Build @codebase context for a query within a token budget. */
export function codebaseContext(query: string, budgetTokens: number, limit = 6): Array<{ path: string; content: string }> {
  const idx = indexInstance;
  if (!idx) return [];
  try {
    return idx.relevantFiles(query, budgetTokens, { limit }).files.map((f) => ({ path: f.path, content: f.content }));
  } catch {
    return [];
  }
}

/** Read AGENTS.md / .quantz rules from the workspace for the agent. */
export async function loadProjectRules(): Promise<string> {
  const fs = QZ.fs;
  if (!fs) return '';
  const parts: string[] = [];
  for (const file of ['AGENTS.md', '.quantz/rules.md', '.quantz/instructions.md']) {
    try {
      if (await fs.exists(file)) {
        const res = await fs.read(file);
        if (res.content.trim()) parts.push(`# ${file}\n${res.content.trim()}`);
      }
    } catch {
      // optional file
    }
  }
  return parts.join('\n\n');
}

export function loadProjectSettings(): ProjectSettings {
  return useAppStore.getState().projectSettings;
}

export function fileLanguage(path: string): string {
  return languageFromPath(path);
}

export function isEditableText(path: string): boolean {
  return !isBinaryPath(path) && (extname(path) !== '' || !path.startsWith('.'));
}

export { FsError };
