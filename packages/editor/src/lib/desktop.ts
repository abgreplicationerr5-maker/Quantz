/**
 * Bridge to the Tauri desktop shell (apps/desktop/src-tauri).
 * Every function is a no-op / unsupported error when running in a browser.
 */

import type { ExecResult, FileEntry } from '@quantz/shared';

export function isTauri(): boolean {
  return typeof window !== 'undefined' && typeof (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ !== 'undefined';
}

type InvokeFn = <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;

let cachedInvoke: InvokeFn | null = null;

async function tauriInvoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  if (!isTauri()) throw new Error('Native features are only available in the Quantz desktop app');
  if (!cachedInvoke) {
    const mod = await import('@tauri-apps/api/core');
    cachedInvoke = mod.invoke as InvokeFn;
  }
  return cachedInvoke<T>(cmd, args);
}

export interface DesktopInfo {
  os: string;
  arch: string;
  version: string;
  homeDir: string;
}

export interface PtySpawnResult {
  id: string;
  shell: string;
}

export interface DesktopBridge {
  info(): Promise<DesktopInfo>;
  fsList(path: string): Promise<FileEntry[]>;
  fsRead(path: string, maxBytes?: number): Promise<{ content: string; encoding: 'utf8' | 'base64'; size: number; mtimeMs: number }>;
  fsWrite(path: string, content: string, encoding?: 'utf8' | 'base64'): Promise<{ size: number; mtimeMs: number }>;
  fsMkdir(path: string): Promise<void>;
  fsRename(from: string, to: string): Promise<void>;
  fsDelete(path: string, recursive?: boolean): Promise<void>;
  fsExists(path: string): Promise<boolean>;
  runProgram(
    program: string,
    args: string[],
    opts?: { cwd?: string; env?: Record<string, string>; timeoutMs?: number },
  ): Promise<ExecResult>;
  ptySpawn(opts: { cols: number; rows: number; cwd?: string; shell?: string; env?: Record<string, string> }): Promise<PtySpawnResult>;
  ptyWrite(id: string, data: string): Promise<void>;
  ptyResize(id: string, cols: number, rows: number): Promise<void>;
  ptyKill(id: string): Promise<void>;
  onPtyData(cb: (payload: { id: string; data: string }) => void): Promise<() => void>;
  onPtyExit(cb: (payload: { id: string; code: number }) => void): Promise<() => void>;
  onMenuAction(cb: (action: string) => void): Promise<() => void>;
  keyringSet(service: string, account: string, secret: string): Promise<void>;
  keyringGet(service: string, account: string): Promise<string | null>;
  keyringDelete(service: string, account: string): Promise<void>;
  pickFolder(): Promise<string | null>;
  openExternal(url: string): Promise<void>;
  windowMinimize(): Promise<void>;
  windowToggleMaximize(): Promise<void>;
  windowClose(): Promise<void>;
  setWindowTitle(title: string): Promise<void>;
}

function createDesktopBridge(): DesktopBridge {
  const bridge: DesktopBridge = {
    info: () => tauriInvoke<DesktopInfo>('desktop_info'),
    fsList: (path) => tauriInvoke<FileEntry[]>('fs_list', { path }),
    fsRead: (path, maxBytes) => tauriInvoke('fs_read', { path, maxBytes }),
    fsWrite: (path, content, encoding) => tauriInvoke('fs_write', { path, content, encoding: encoding ?? 'utf8' }),
    fsMkdir: async (path) => {
      await tauriInvoke('fs_mkdir', { path });
    },
    fsRename: async (from, to) => {
      await tauriInvoke('fs_rename', { from, to });
    },
    fsDelete: async (path, recursive) => {
      await tauriInvoke('fs_delete', { path, recursive: recursive ?? true });
    },
    fsExists: (path) => tauriInvoke<boolean>('fs_exists', { path }),
    runProgram: (program, args, opts) =>
      tauriInvoke<ExecResult>('run_program', {
        program,
        args,
        cwd: opts?.cwd,
        env: opts?.env,
        timeoutMs: opts?.timeoutMs,
      }),
    ptySpawn: (opts) => tauriInvoke<PtySpawnResult>('pty_spawn', opts),
    ptyWrite: async (id, data) => {
      await tauriInvoke('pty_write', { id, data });
    },
    ptyResize: async (id, cols, rows) => {
      await tauriInvoke('pty_resize', { id, cols, rows });
    },
    ptyKill: async (id) => {
      await tauriInvoke('pty_kill', { id });
    },
    onPtyData: async (cb) => {
      const { listen } = await import('@tauri-apps/api/event');
      return listen<{ id: string; data: string }>('pty://data', (e) => cb(e.payload));
    },
    onPtyExit: async (cb) => {
      const { listen } = await import('@tauri-apps/api/event');
      return listen<{ id: string; code: number }>('pty://exit', (e) => cb(e.payload));
    },
    onMenuAction: async (cb) => {
      const { listen } = await import('@tauri-apps/api/event');
      return listen<string>('menu://action', (e) => cb(e.payload));
    },
    keyringSet: async (service, account, secret) => {
      await tauriInvoke('keyring_set', { service, account, secret });
    },
    keyringGet: (service, account) => tauriInvoke<string | null>('keyring_get', { service, account }),
    keyringDelete: async (service, account) => {
      await tauriInvoke('keyring_delete', { service, account });
    },
    pickFolder: async () => {
      const { open } = await import('@tauri-apps/plugin-dialog');
      const result = await open({ directory: true, multiple: false, title: 'Open folder' });
      return typeof result === 'string' ? result : null;
    },
    openExternal: async (url) => {
      const { open } = await import('@tauri-apps/plugin-shell');
      await open(url);
    },
    windowMinimize: async () => {
      const { getCurrentWindow } = await import('@tauri-apps/api/window');
      await getCurrentWindow().minimize();
    },
    windowToggleMaximize: async () => {
      const { getCurrentWindow } = await import('@tauri-apps/api/window');
      await getCurrentWindow().toggleMaximize();
    },
    windowClose: async () => {
      const { getCurrentWindow } = await import('@tauri-apps/api/window');
      await getCurrentWindow().close();
    },
    setWindowTitle: async (title) => {
      const { getCurrentWindow } = await import('@tauri-apps/api/window');
      await getCurrentWindow().setTitle(title);
    },
  };
  return bridge;
}

export const desktop: DesktopBridge | null = isTauri() ? createDesktopBridge() : null;

export async function openExternalUrl(url: string): Promise<void> {
  if (!/^https?:\/\//i.test(url)) return;
  if (desktop) {
    await desktop.openExternal(url).catch(() => undefined);
    return;
  }
  window.open(url, '_blank', 'noopener,noreferrer');
}
