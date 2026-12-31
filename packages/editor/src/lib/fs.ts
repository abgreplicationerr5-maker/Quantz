import type { FileEntry } from '@quantz/shared';
import { basename, createIgnoreMatcher, dirname, isBinaryPath, normalizePath } from '@quantz/shared';
import type { WorkerClient } from '@quantz/environments';
import type { DesktopBridge } from './desktop';

export class FsError extends Error {
  constructor(message: string, readonly code: 'not_found' | 'exists' | 'invalid' | 'unsupported' | 'io' = 'io') {
    super(message);
    this.name = 'FsError';
  }
}

export interface FsChangeEvent {
  path: string;
  kind: 'created' | 'changed' | 'deleted';
}

/** Workspace-scoped filesystem abstraction. Paths are workspace-relative, forward-slash separated. */
export interface FsProvider {
  readonly kind: 'opfs' | 'local-folder' | 'worker' | 'desktop';
  readonly label: string;
  /** Native root path when the provider maps to a real folder (desktop). */
  readonly root?: string;
  list(dir: string): Promise<FileEntry[]>;
  read(path: string): Promise<{ content: string; encoding: 'utf8' | 'base64'; size: number }>;
  write(path: string, content: string, encoding?: 'utf8' | 'base64'): Promise<void>;
  mkdir(path: string): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  delete(path: string, recursive?: boolean): Promise<void>;
  exists(path: string): Promise<boolean>;
  watch(cb: (ev: FsChangeEvent) => void): () => void;
  /** Optional: emit manually (providers without native watch use this after writes). */
  notify?(ev: FsChangeEvent): void;
}

/** Validate and normalize a workspace-relative path. Rejects traversal and absolute paths. */
export function safeRelPath(path: string, allowEmpty = true): string {
  const raw = path.replace(/\\/g, '/').replace(/^\/+/, '');
  const parts: string[] = [];
  for (const part of raw.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') throw new FsError('Path escapes the workspace', 'invalid');
    parts.push(part);
  }
  const out = parts.join('/');
  if (!out && !allowEmpty) throw new FsError('A file path is required', 'invalid');
  return out;
}

function sortEntries(entries: FileEntry[]): FileEntry[] {
  return entries.sort((a, b) => {
    if (a.type !== b.type) return a.type === 'dir' ? -1 : 1;
    return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
  });
}

function decodeBase64(content: string): Uint8Array {
  const bin = atob(content);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

/* ------------------------------------------------------------------ */
/* Browser filesystem (OPFS or a user-picked local folder)             */
/* ------------------------------------------------------------------ */

export class DirectoryHandleFs implements FsProvider {
  private listeners = new Set<(ev: FsChangeEvent) => void>();

  constructor(
    readonly kind: 'opfs' | 'local-folder',
    readonly label: string,
    private readonly getRoot: () => Promise<FileSystemDirectoryHandle>,
  ) {}

  private async resolveDir(path: string, create = false): Promise<FileSystemDirectoryHandle> {
    const rel = safeRelPath(path);
    let handle = await this.getRoot();
    if (!rel) return handle;
    for (const segment of rel.split('/')) {
      handle = await handle.getDirectoryHandle(segment, { create });
    }
    return handle;
  }

  private async resolveFile(path: string, create = false): Promise<FileSystemFileHandle> {
    const rel = safeRelPath(path, false);
    const parent = await this.resolveDir(dirname(rel), create);
    return parent.getFileHandle(basename(rel), { create });
  }

  private async kindOf(path: string): Promise<'file' | 'dir' | null> {
    const rel = safeRelPath(path, false);
    const parent = await this.resolveDir(dirname(rel));
    const name = basename(rel);
    try {
      await parent.getFileHandle(name);
      return 'file';
    } catch {
      // not a file
    }
    try {
      await parent.getDirectoryHandle(name);
      return 'dir';
    } catch {
      return null;
    }
  }

  notify(ev: FsChangeEvent) {
    for (const cb of this.listeners) {
      try {
        cb(ev);
      } catch {
        // ignore
      }
    }
  }

  async list(dir: string): Promise<FileEntry[]> {
    const relDir = safeRelPath(dir);
    let dh: FileSystemDirectoryHandle;
    try {
      dh = await this.resolveDir(relDir);
    } catch {
      throw new FsError(`Folder not found: ${relDir || '/'}`, 'not_found');
    }
    const out: FileEntry[] = [];
    const dirIter = dh as unknown as { entries(): AsyncIterableIterator<[string, FileSystemHandle]> };
    for await (const [name, handle] of dirIter.entries()) {
      if (handle.kind === 'directory') {
        out.push({ path: normalizePath(`${relDir}/${name}`), name, type: 'dir' });
      } else {
        let size: number | undefined;
        let mtimeMs: number | undefined;
        try {
          const file = await (handle as FileSystemFileHandle).getFile();
          size = file.size;
          mtimeMs = file.lastModified;
        } catch {
          // ignore unreadable metadata
        }
        out.push({ path: normalizePath(`${relDir}/${name}`), name, type: 'file', size, mtimeMs });
      }
    }
    return sortEntries(out);
  }

  async read(path: string): Promise<{ content: string; encoding: 'utf8'; size: number }> {
    const rel = safeRelPath(path, false);
    let fh: FileSystemFileHandle;
    try {
      fh = await this.resolveFile(rel);
    } catch {
      throw new FsError(`File not found: ${rel}`, 'not_found');
    }
    const file = await fh.getFile();
    if (file.size > 8 * 1024 * 1024) throw new FsError('File is larger than 8 MB and cannot be opened in the editor', 'invalid');
    const content = await file.text();
    return { content, encoding: 'utf8', size: file.size };
  }

  async write(path: string, content: string, encoding: 'utf8' | 'base64' = 'utf8'): Promise<void> {
    const rel = safeRelPath(path, false);
    const fh = await this.resolveFile(rel, true);
    const writable = await fh.createWritable();
    try {
      await writable.write((encoding === 'base64' ? decodeBase64(content) : content) as unknown as FileSystemWriteChunkType);
    } finally {
      await writable.close();
    }
    this.notify({ path: rel, kind: 'changed' });
  }

  async mkdir(path: string): Promise<void> {
    await this.resolveDir(path, true);
  }

  private async copyRecursive(src: FileSystemDirectoryHandle, dest: FileSystemDirectoryHandle) {
    const srcIter = src as unknown as { entries(): AsyncIterableIterator<[string, FileSystemHandle]> };
    for await (const [name, handle] of srcIter.entries()) {
      if (handle.kind === 'directory') {
        const target = await dest.getDirectoryHandle(name, { create: true });
        await this.copyRecursive(handle as FileSystemDirectoryHandle, target);
      } else {
        const file = await (handle as FileSystemFileHandle).getFile();
        const target = await dest.getFileHandle(name, { create: true });
        const w = await target.createWritable();
        await w.write(await file.arrayBuffer());
        await w.close();
      }
    }
  }

  async rename(from: string, to: string): Promise<void> {
    const src = safeRelPath(from, false);
    const dest = safeRelPath(to, false);
    if (src === dest) return;
    const kind = await this.kindOf(src);
    if (!kind) throw new FsError(`File not found: ${src}`, 'not_found');
    if (await this.kindOf(dest)) throw new FsError(`Destination already exists: ${dest}`, 'exists');
    const destParent = await this.resolveDir(dirname(dest), true);
    if (kind === 'file') {
      const fh = await this.resolveFile(src);
      const file = await fh.getFile();
      const target = await destParent.getFileHandle(basename(dest), { create: true });
      const w = await target.createWritable();
      await w.write(await file.arrayBuffer());
      await w.close();
    } else {
      const srcDir = await this.resolveDir(src);
      const target = await destParent.getDirectoryHandle(basename(dest), { create: true });
      await this.copyRecursive(srcDir, target);
    }
    await this.delete(src, true);
    this.notify({ path: src, kind: 'deleted' });
    this.notify({ path: dest, kind: 'created' });
  }

  async delete(path: string, recursive = true): Promise<void> {
    const rel = safeRelPath(path, false);
    const parent = await this.resolveDir(dirname(rel));
    try {
      await parent.removeEntry(basename(rel), { recursive });
    } catch (error) {
      const err = error as { name?: string };
      if (err?.name === 'NotFoundError') throw new FsError(`File not found: ${rel}`, 'not_found');
      if (err?.name === 'InvalidModificationError') throw new FsError('Folder is not empty', 'invalid');
      throw error;
    }
    this.notify({ path: rel, kind: 'deleted' });
  }

  async exists(path: string): Promise<boolean> {
    try {
      return (await this.kindOf(path)) !== null;
    } catch {
      return false;
    }
  }

  watch(cb: (ev: FsChangeEvent) => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }
}

async function opfsRootFor(workspaceId: string): Promise<FileSystemDirectoryHandle> {
  const storage = (navigator as unknown as { storage?: { getDirectory?: () => Promise<FileSystemDirectoryHandle> } }).storage;
  if (!storage?.getDirectory) {
    throw new FsError('This browser does not support the Origin Private File System. Use a Chromium browser or the Quantz desktop app.', 'unsupported');
  }
  const base = await storage.getDirectory();
  const workspaces = await base.getDirectoryHandle('quantz-workspaces', { create: true });
  const safeId = workspaceId.replace(/[^a-zA-Z0-9_-]/g, '_') || 'default';
  return workspaces.getDirectoryHandle(safeId, { create: true });
}

export class OpfsFs extends DirectoryHandleFs {
  constructor(workspaceId: string, label = 'Browser workspace') {
    super('opfs', label, () => opfsRootFor(workspaceId));
    this.workspaceId = workspaceId;
  }
  readonly workspaceId: string;

  /** List every directory prefix so the explorer can render a virtualized tree without extra requests. */
  async listAllDirs(): Promise<string[]> {
    const dirs: string[] = [];
    const walk = async (dir: string) => {
      let entries: FileEntry[] = [];
      try {
        entries = await this.list(dir);
      } catch {
        return;
      }
      for (const e of entries) {
        if (e.type === 'dir') {
          if (e.name === 'node_modules' || e.name === '.git') continue;
          dirs.push(e.path);
          await walk(e.path);
        }
      }
    };
    await walk('');
    return dirs;
  }
}

type PickerWindow = Window & {
  showDirectoryPicker?: (options?: { mode?: 'read' | 'readwrite'; id?: string }) => Promise<FileSystemDirectoryHandle>;
};

export class LocalFolderFs extends DirectoryHandleFs {
  static readonly STORAGE_KEY = 'local-folder';

  constructor(handle: FileSystemDirectoryHandle) {
    super('local-folder', handle.name, async () => handle);
    this.handle = handle;
  }
  readonly handle: FileSystemDirectoryHandle;

  static supported(): boolean {
    return typeof window !== 'undefined' && typeof (window as PickerWindow).showDirectoryPicker === 'function';
  }

  static async pick(): Promise<LocalFolderFs | null> {
    const picker = (window as PickerWindow).showDirectoryPicker;
    if (!picker) throw new FsError('This browser cannot open local folders. Use Chrome, Edge or the Quantz desktop app, or start a browser workspace.', 'unsupported');
    try {
      const handle = await picker({ mode: 'readwrite', id: 'quantz-workspace' });
      return new LocalFolderFs(handle);
    } catch (error) {
      if ((error as { name?: string })?.name === 'AbortError') return null;
      throw error;
    }
  }

  /** Re-request read/write permission for a restored handle. Must be called from a user gesture. */
  async ensurePermission(request = true): Promise<boolean> {
    const handle = this.handle as FileSystemDirectoryHandle & {
      queryPermission?: (d: { mode: string }) => Promise<PermissionState>;
      requestPermission?: (d: { mode: string }) => Promise<PermissionState>;
    };
    if (!handle.queryPermission) return true;
    const current = await handle.queryPermission({ mode: 'readwrite' });
    if (current === 'granted') return true;
    if (!request || !handle.requestPermission) return false;
    const next = await handle.requestPermission({ mode: 'readwrite' });
    return next === 'granted';
  }
}

/* ------------------------------------------------------------------ */
/* Worker filesystem (connected cloud / dev environment)               */
/* ------------------------------------------------------------------ */

export class WorkerFs implements FsProvider {
  readonly kind = 'worker' as const;
  readonly label: string;
  private listeners = new Set<(ev: FsChangeEvent) => void>();
  private off: (() => void) | null = null;

  constructor(private readonly worker: WorkerClient, label = 'Environment') {
    this.label = label;
    this.off = worker.on('fs.changed', (ev) => {
      for (const cb of this.listeners) cb(ev);
    });
  }

  async list(dir: string): Promise<FileEntry[]> {
    const rel = safeRelPath(dir);
    const res = await this.worker.request('fs.list', { path: rel, depth: 1 });
    return sortEntries(
      res.entries.map((e) => ({
        path: safeRelPath(e.path),
        name: e.name,
        type: e.type,
        size: e.size,
        mtimeMs: e.mtimeMs,
      })),
    );
  }

  async read(path: string) {
    const rel = safeRelPath(path, false);
    const res = await this.worker.request('fs.read', { path: rel });
    return { content: res.content, encoding: res.encoding, size: res.size };
  }

  async write(path: string, content: string, encoding: 'utf8' | 'base64' = 'utf8') {
    await this.worker.request('fs.write', { path: safeRelPath(path, false), content, encoding }, { timeoutMs: 60_000 });
  }

  async mkdir(path: string) {
    await this.worker.request('fs.mkdir', { path: safeRelPath(path) });
  }

  async rename(from: string, to: string) {
    await this.worker.request('fs.rename', { from: safeRelPath(from, false), to: safeRelPath(to, false) });
  }

  async delete(path: string, recursive = true) {
    await this.worker.request('fs.delete', { path: safeRelPath(path, false), recursive });
  }

  async exists(path: string): Promise<boolean> {
    try {
      const rel = safeRelPath(path, false);
      const parent = normalizePath(dirname(rel));
      const entries = await this.list(parent);
      return entries.some((e) => e.path === rel);
    } catch {
      return false;
    }
  }

  watch(cb: (ev: FsChangeEvent) => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  dispose() {
    this.off?.();
    this.off = null;
  }
}

/* ------------------------------------------------------------------ */
/* Desktop filesystem (native, unrestricted by browser sandbox)        */
/* ------------------------------------------------------------------ */

export class DesktopFs implements FsProvider {
  readonly kind = 'desktop' as const;
  readonly label: string;
  private listeners = new Set<(ev: FsChangeEvent) => void>();

  constructor(
    private readonly bridge: DesktopBridge,
    readonly root: string,
    label?: string,
  ) {
    this.label = label ?? root;
  }

  private abs(rel: string): string {
    const r = safeRelPath(rel);
    if (!r) return this.root;
    const root = this.root.replace(/[\\/]+$/, '');
    return `${root}/${r}`;
  }

  private rel(absPath: string): string {
    const root = this.root.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
    const p = absPath.replace(/\\/g, '/');
    if (p.toLowerCase().startsWith(root + '/')) return p.slice(root.length + 1);
    if (p.toLowerCase() === root) return '';
    return p;
  }

  async list(dir: string): Promise<FileEntry[]> {
    const entries = await this.bridge.fsList(this.abs(dir));
    return sortEntries(
      entries.map((e) => ({
        ...e,
        path: this.rel(e.path),
      })),
    );
  }

  async read(path: string) {
    const res = await this.bridge.fsRead(this.abs(path));
    return { content: res.content, encoding: res.encoding, size: res.size };
  }

  async write(path: string, content: string, encoding: 'utf8' | 'base64' = 'utf8') {
    await this.bridge.fsWrite(this.abs(path), content, encoding);
    this.notify({ path: safeRelPath(path, false), kind: 'changed' });
  }

  async mkdir(path: string) {
    await this.bridge.fsMkdir(this.abs(path));
  }

  async rename(from: string, to: string) {
    await this.bridge.fsRename(this.abs(from), this.abs(to));
    this.notify({ path: safeRelPath(from, false), kind: 'deleted' });
    this.notify({ path: safeRelPath(to, false), kind: 'created' });
  }

  async delete(path: string, recursive = true) {
    await this.bridge.fsDelete(this.abs(path), recursive);
    this.notify({ path: safeRelPath(path, false), kind: 'deleted' });
  }

  async exists(path: string) {
    return this.bridge.fsExists(this.abs(path));
  }

  notify(ev: FsChangeEvent) {
    for (const cb of this.listeners) cb(ev);
  }

  watch(cb: (ev: FsChangeEvent) => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }
}

/* ------------------------------------------------------------------ */
/* Walking utilities                                                   */
/* ------------------------------------------------------------------ */

export interface WalkOptions {
  ignorePatterns?: string[];
  maxFiles?: number;
  maxDepth?: number;
  includeBinary?: boolean;
}

/** Recursively collect files under a workspace. Honors ignore files, default excludes and secret paths. */
export async function walkWorkspace(fs: FsProvider, opts: WalkOptions = {}): Promise<{ files: FileEntry[]; truncated: boolean }> {
  const ignore = createIgnoreMatcher(opts.ignorePatterns ?? []);
  const maxFiles = opts.maxFiles ?? 4000;
  const maxDepth = opts.maxDepth ?? 12;
  const files: FileEntry[] = [];
  let truncated = false;
  // Heavy directories are hidden by WorkerFs/Explorer; ignore matcher also covers them.
  const queue: Array<{ dir: string; depth: number }> = [{ dir: '', depth: 0 }];
  while (queue.length) {
    const { dir, depth } = queue.shift()!;
    if (depth > maxDepth) continue;
    let entries: FileEntry[];
    try {
      entries = await fs.list(dir);
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (files.length >= maxFiles) {
        truncated = true;
        return { files, truncated };
      }
      if (ignore(entry.path, entry.type === 'dir')) continue;
      if (entry.type === 'dir') {
        queue.push({ dir: entry.path, depth: depth + 1 });
      } else {
        if (!opts.includeBinary && isBinaryPath(entry.path)) continue;
        files.push(entry);
      }
    }
  }
  return { files, truncated };
}

export async function readTextFileSafe(fs: FsProvider, path: string, maxBytes = 512 * 1024): Promise<{ text: string; truncated: boolean }> {
  const res = await fs.read(path);
  let text = res.content;
  let truncated = false;
  if (text.length > maxBytes) {
    text = text.slice(0, maxBytes);
    truncated = true;
  }
  return { text, truncated };
}
