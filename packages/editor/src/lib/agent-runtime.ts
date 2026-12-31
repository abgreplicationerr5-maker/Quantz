import type { AgentRuntime, CommandOptions, CommandResult, Diagnostic, GrepOptions } from '@quantz/agent';
import type { FileEntry, GrepMatch, GitStatusResult } from '@quantz/shared';
import { basename, normalizePath, truncate } from '@quantz/shared';
import { QZ, activeWorker, requireFs } from './context';
import { readTextFileSafe, walkWorkspace } from './fs';
import { fileLanguage, getIndex, refreshDir, takeCheckpointFromPrevious } from './workspace';
import { gitDiff, gitStatus, runShellCommand } from './environments';
import { getVaultExtra } from './credentials';
import { createMcpBridge } from './mcp-runtime';
import { useAppStore } from '../state/app-store';

function parentDir(path: string): string {
  const norm = normalizePath(path);
  const idx = norm.lastIndexOf('/');
  return idx < 0 ? '' : norm.slice(0, idx);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const BINARY_EXT = /\.(png|jpe?g|gif|webp|ico|bmp|pdf|zip|gz|tgz|tar|7z|rar|exe|dll|so|dylib|bin|wasm|woff2?|ttf|otf|eot|mp3|mp4|mov|webm|wav|ogg|gguf|onnx|pt|safetensors|class|jar|o|a|lockb|db|sqlite)$/i;

export function isProbablyBinary(path: string): boolean {
  return BINARY_EXT.test(path);
}

const SAFE_PACKAGE_RE = /^(@[a-zA-Z0-9._-]+\/)?[a-zA-Z0-9._-]+(@[a-zA-Z0-9._^~-]+)?$/;
const MANAGER_WHITELIST = new Set(['npm', 'pnpm', 'yarn', 'bun', 'pip', 'pip3', 'cargo', 'go', 'gem', 'composer', 'dotnet']);

function installCommand(manager: string, pkg: string, dev?: boolean): string {
  switch (manager) {
    case 'npm':
      return `npm install ${dev ? '--save-dev ' : ''}${pkg}`;
    case 'pnpm':
      return `pnpm add ${dev ? '-D ' : ''}${pkg}`;
    case 'yarn':
      return `yarn add ${dev ? '-D ' : ''}${pkg}`;
    case 'bun':
      return `bun add ${dev ? '-d ' : ''}${pkg}`;
    case 'pip':
    case 'pip3':
      return `${manager} install ${pkg}`;
    case 'cargo':
      return `cargo add ${pkg}`;
    case 'go':
      return `go get ${pkg}`;
    case 'gem':
      return `gem install ${pkg}`;
    case 'composer':
      return `composer require ${pkg}`;
    case 'dotnet':
      return `dotnet add package ${pkg}`;
    default:
      throw new Error(`Unsupported package manager: ${manager}`);
  }
}

/** AgentRuntime backed by the active filesystem, worker/desktop command execution and editor state. */
export function createAgentRuntime(): AgentRuntime {
  const runtime: AgentRuntime = {
    async readFile(path) {
      const fs = requireFs();
      const rel = normalizePath(path);
      if (isProbablyBinary(rel)) throw new Error(`${rel} is a binary file and cannot be read as text.`);
      try {
        const { text } = await readTextFileSafe(fs, rel, 1024 * 1024);
        return text;
      } catch (error) {
        throw new Error(`Could not read ${rel}: ${errorMessage(error)}`);
      }
    },

    async writeFile(path, content) {
      const fs = requireFs();
      const rel = normalizePath(path);
      const dir = parentDir(rel);
      try {
        if (dir) await fs.mkdir(dir).catch(() => undefined);
        else if (fs.kind === 'worker' || fs.kind === 'desktop') {
          // Root exists for worker/desktop; OPFS root exists too.
        }
        await fs.write(rel, content);
      } catch (error) {
        throw new Error(`Could not write ${rel}: ${errorMessage(error)}`);
      }
      const store = useAppStore.getState();
      if (store.files[rel]) store.loadFileContent(rel, content, fileLanguage(rel));
      getIndex()?.updateFile(rel, content);
      await refreshDir(dir).catch(() => undefined);
    },

    async deleteFile(path) {
      const fs = requireFs();
      const rel = normalizePath(path);
      try {
        await fs.delete(rel, false);
      } catch (error) {
        throw new Error(`Could not delete ${rel}: ${errorMessage(error)}`);
      }
      const store = useAppStore.getState();
      store.closeTabsUnder(rel);
      getIndex()?.removeFile(rel);
      await refreshDir(parentDir(rel)).catch(() => undefined);
    },

    async listDir(path, depth = 1) {
      const fs = requireFs();
      const root = normalizePath(path ?? '');
      const maxDepth = Math.max(1, Math.min(depth ?? 1, 4));
      const out: FileEntry[] = [];
      const MAX = 600;
      const visit = async (dir: string, level: number): Promise<void> => {
        if (out.length >= MAX) return;
        let entries: FileEntry[];
        try {
          entries = await fs.list(dir);
        } catch (error) {
          if (level === 1) throw new Error(`Could not list ${dir || '.'}: ${errorMessage(error)}`);
          return;
        }
        entries.sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'dir' ? -1 : 1));
        for (const entry of entries) {
          if (out.length >= MAX) return;
          out.push(entry);
          if (entry.type === 'dir' && level < maxDepth) await visit(entry.path, level + 1);
        }
      };
      await visit(root, 1);
      return out;
    },

    async grep(query, opts: GrepOptions = {}) {
      const worker = activeWorker();
      const maxResults = Math.min(opts.maxResults ?? 80, 400);
      if (worker) {
        const res = await worker.client.request('search.grep', {
          query,
          regex: opts.regex,
          caseSensitive: opts.caseSensitive,
          include: opts.include,
          exclude: opts.exclude,
          maxResults,
        });
        return res.matches;
      }
      const fs = requireFs();
      let pattern: RegExp;
      try {
        pattern = new RegExp(opts.regex ? query : escapeRegExp(query), opts.caseSensitive ? 'g' : 'gi');
      } catch (error) {
        throw new Error(`Invalid regular expression: ${errorMessage(error)}`);
      }
      const includeRe = opts.include ? globToRegExp(opts.include) : null;
      const excludeRe = opts.exclude ? globToRegExp(opts.exclude) : null;
      const { files } = await walkWorkspace(fs, { maxFiles: 2000 });
      const matches: GrepMatch[] = [];
      for (const file of files) {
        if (matches.length >= maxResults) break;
        if (includeRe && !includeRe.test(file.path)) continue;
        if (excludeRe && excludeRe.test(file.path)) continue;
        if (isProbablyBinary(file.path)) continue;
        let text: string;
        try {
          ({ text } = await readTextFileSafe(fs, file.path, 256 * 1024));
        } catch {
          continue;
        }
        const lines = text.split('\n');
        for (let i = 0; i < lines.length; i++) {
          if (matches.length >= maxResults) break;
          pattern.lastIndex = 0;
          const m = pattern.exec(lines[i]);
          if (m) {
            matches.push({ path: file.path, line: i + 1, column: m.index + 1, text: truncate(lines[i].trim(), 300, '…') });
          }
        }
      }
      return matches;
    },

    async runCommand(command, opts: CommandOptions = {}): Promise<CommandResult> {
      const res = await runShellCommand(command, {
        cwd: opts.cwd,
        timeoutMs: opts.timeoutMs ?? 120_000,
        channel: 'agent',
        label: opts.label ?? command,
      });
      return { exitCode: res.exitCode, stdout: res.stdout, stderr: res.stderr, durationMs: res.durationMs, timedOut: res.timedOut };
    },

    async getDiagnostics(path): Promise<Diagnostic[]> {
      const problems = useAppStore.getState().problems;
      return problems
        .filter((p) => !path || p.path === normalizePath(path))
        .map<Diagnostic>((p) => ({ path: p.path, line: p.line, column: p.column, severity: p.severity, message: p.message, source: p.source }));
    },

    async gitStatus(): Promise<GitStatusResult | null> {
      try {
        return await gitStatus();
      } catch {
        return null;
      }
    },

    async gitDiff(opts) {
      try {
        return (await gitDiff({ path: opts?.path, staged: opts?.staged })).diff;
      } catch {
        return '';
      }
    },

    async openPreview() {
      const url = useAppStore.getState().previewUrl;
      if (!url) throw new Error('No preview server is open. Start the dev server and open its localhost URL first.');
      return url;
    },

    async fetchDocs(query: string) {
      const key = getVaultExtra('exaApiKey');
      if (!key) throw new Error('Web lookup needs an Exa API key. Open Settings → AI & Models and add one under Web search.');
      const trimmed = query.trim();
      if (!trimmed) throw new Error('Empty search query.');
      let res: Response;
      try {
        res = await fetch('https://api.exa.ai/search', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-api-key': key },
          body: JSON.stringify({ query: trimmed, numResults: 5, contents: { text: { maxCharacters: 3000 } } }),
        });
      } catch (error) {
        throw new Error(`Web lookup failed: ${errorMessage(error)}`);
      }
      if (!res.ok) {
        const body = await res.text().catch(() => '');
        throw new Error(`Exa search failed (${res.status}): ${truncate(body, 300, '…')}`);
      }
      const data = (await res.json()) as { results?: Array<{ title?: string; url?: string; text?: string; summary?: string }> };
      const results = data.results ?? [];
      if (!results.length) return `No web results for: ${trimmed}`;
      return results
        .map((r, i) => `[${i + 1}] ${r.title ?? 'Untitled'}\n${r.url ?? ''}\n${truncate(r.summary || r.text || '', 2500, '…')}`)
        .join('\n\n');
    },

    async installDependency(manager, pkg, dev) {
      if (!MANAGER_WHITELIST.has(manager)) throw new Error(`Unsupported package manager: ${manager}`);
      const name = pkg.trim();
      if (!SAFE_PACKAGE_RE.test(name)) throw new Error(`Invalid package name: ${pkg}`);
      const command = installCommand(manager, name, dev);
      const res = await runShellCommand(command, { timeoutMs: 300_000, channel: 'agent', label: command });
      return { exitCode: res.exitCode, stdout: res.stdout, stderr: res.stderr, durationMs: res.durationMs, timedOut: res.timedOut };
    },

    async onCheckpoint(paths, label, previous) {
      const cp = await takeCheckpointFromPrevious(label, previous, 'agent');
      return cp.id;
    },

    mcp: createMcpBridge(),
  };
  return runtime;
}

function globToRegExp(glob: string): RegExp {
  const escaped = glob
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*\//g, '\u0000')
    .replace(/\*\*/g, '\u0001')
    .replace(/\*/g, '[^/]*')
    .replace(/\?/g, '[^/]')
    .replace(/\u0000/g, '(?:.*/)?')
    .replace(/\u0001/g, '.*');
  return new RegExp(escaped);
}

/** Human summary of the runtime's backing platform, shown in prompts. */
export function runtimePlatform(): string {
  if (QZ.platform === 'desktop') return 'Quantz Desktop (Tauri)';
  if (activeWorker()) return `Quantz Cloud Environment (${activeWorker()!.env.name})`;
  return 'Quantz Web (browser workspace)';
}

export { basename };
