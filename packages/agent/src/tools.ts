import {
  normalizePath,
  redactSecrets,
  truncate,
  type ToolDefinition,
} from '@quantz/shared';
import { applyTextEdits, applyUnifiedDiff, PatchError } from './patch';
import { isSecretLike } from './secret-guard';
import type { AgentRuntime, CommandResult, ToolExecutionResult } from './types';

export const READ_ONLY_TOOLS = [
  'read_file',
  'list_dir',
  'search_code',
  'get_diagnostics',
  'git_status',
  'git_diff',
  'fetch_docs',
] as const;

export const EDIT_TOOLS = ['apply_patch', 'create_file'] as const;

export const EXEC_TOOLS = [
  'run_command',
  'run_build',
  'run_tests',
  'install_dependency',
  'open_preview',
  'take_screenshot',
] as const;

export const ALL_TOOL_NAMES = [
  ...READ_ONLY_TOOLS,
  ...EDIT_TOOLS,
  'delete_file',
  ...EXEC_TOOLS,
] as const;

export type ToolName = (typeof ALL_TOOL_NAMES)[number];

/** Tools that change state and therefore need permission checks by default. */
export const DESTRUCTIVE_TOOLS: ReadonlySet<string> = new Set([
  'apply_patch',
  'create_file',
  'delete_file',
  'run_command',
  'run_build',
  'run_tests',
  'install_dependency',
]);

export class ToolError extends Error {
  readonly code: string;
  constructor(message: string, code = 'tool_error') {
    super(message);
    this.name = 'ToolError';
    this.code = code;
  }
}

const DEFAULT_MAX_OUTPUT = 16_000;

export const TOOL_DEFINITIONS: ToolDefinition[] = [
  {
    name: 'read_file',
    description:
      'Read a UTF-8 text file from the workspace. Read the file before editing it. Use start_line/end_line for very large files.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Workspace-relative file path, e.g. src/app.ts' },
        start_line: { type: 'integer', description: 'First line to return (1-based, optional)' },
        end_line: { type: 'integer', description: 'Last line to return (inclusive, optional)' },
      },
      required: ['path'],
      additionalProperties: false,
    },
  },
  {
    name: 'list_dir',
    description: 'List files and directories under a workspace-relative directory. Use "" for the workspace root.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Workspace-relative directory, or empty string for the root' },
        depth: { type: 'integer', description: 'Recursion depth (1-4, default 1)' },
      },
      required: ['path'],
      additionalProperties: false,
    },
  },
  {
    name: 'search_code',
    description: 'Search text in workspace files. Returns path, line number and the matching line. Prefer this over reading many files.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Text or regular expression to search for' },
        regex: { type: 'boolean', description: 'Treat query as a regular expression (default false)' },
        case_sensitive: { type: 'boolean', description: 'Case-sensitive search (default true for plain text)' },
        include: { type: 'string', description: 'Only search files matching this glob, e.g. src/**/*.ts' },
        exclude: { type: 'string', description: 'Skip files matching this glob' },
        max_results: { type: 'integer', description: 'Maximum matches to return (default 40, max 200)' },
      },
      required: ['query'],
      additionalProperties: false,
    },
  },
  {
    name: 'apply_patch',
    description:
      'Edit an existing file with precise replacements. Provide edits: each {old_text, new_text} must match the file exactly and be unique, or set replace_all. Alternatively provide a unified diff in `diff`. Prefer this over rewriting whole files.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Workspace-relative file path' },
        edits: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              old_text: { type: 'string', description: 'Exact existing text to replace' },
              new_text: { type: 'string', description: 'Replacement text' },
              replace_all: { type: 'boolean', description: 'Replace every occurrence (default false)' },
            },
            required: ['old_text', 'new_text'],
          },
          description: 'Precise replacements applied in order',
        },
        diff: { type: 'string', description: 'Unified diff for this file (alternative to edits)' },
      },
      required: ['path'],
      additionalProperties: false,
    },
  },
  {
    name: 'create_file',
    description: 'Create a new file with full content. Fails if the file already exists unless overwrite is true. Use apply_patch to modify existing files.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Workspace-relative file path' },
        content: { type: 'string', description: 'Complete file content' },
        overwrite: { type: 'boolean', description: 'Overwrite an existing file (default false)' },
      },
      required: ['path', 'content'],
      additionalProperties: false,
    },
  },
  {
    name: 'delete_file',
    description: 'Delete a file from the workspace. This is destructive and needs user approval unless explicitly allowed.',
    parameters: {
      type: 'object',
      properties: { path: { type: 'string', description: 'Workspace-relative file path' } },
      required: ['path'],
      additionalProperties: false,
    },
  },
  {
    name: 'run_command',
    description: 'Run a non-interactive shell command in the workspace (build, lint, format, git, scripts). Use run_tests for tests. Avoid interactive commands.',
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'Shell command line' },
        cwd: { type: 'string', description: 'Working directory relative to the workspace root (optional)' },
        timeout_ms: { type: 'integer', description: 'Timeout in milliseconds (default 120000)' },
      },
      required: ['command'],
      additionalProperties: false,
    },
  },
  {
    name: 'run_build',
    description: 'Build the project. Uses the provided command, or detects the build script from package.json.',
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'Build command (optional; auto-detected when omitted)' },
        timeout_ms: { type: 'integer', description: 'Timeout in milliseconds (default 600000)' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'run_tests',
    description: 'Run the project test suite. Uses the provided command, or detects npm test / cargo test / go test / pytest.',
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'Test command (optional; auto-detected when omitted)' },
        timeout_ms: { type: 'integer', description: 'Timeout in milliseconds (default 600000)' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'get_diagnostics',
    description: 'Read current errors and warnings from the editor language services.',
    parameters: {
      type: 'object',
      properties: { path: { type: 'string', description: 'Limit to one file (optional)' } },
      additionalProperties: false,
    },
  },
  {
    name: 'git_status',
    description: 'Show the current git branch, sync state and changed files.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'git_diff',
    description: 'Show uncommitted git changes (staged and unstaged) so you can review the current changeset.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Limit the diff to one file (optional)' },
        staged: { type: 'boolean', description: 'Show staged changes instead (optional)' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'open_preview',
    description: 'Open or resolve the application preview URL for a running dev server.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'take_screenshot',
    description: 'Capture the current application preview. Returns an image reference for visual checks.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'fetch_docs',
    description: 'Look up current library or API documentation. Use for version-specific or unfamiliar APIs.',
    parameters: {
      type: 'object',
      properties: { query: { type: 'string', description: 'Library, API, or error to look up' } },
      required: ['query'],
      additionalProperties: false,
    },
  },
  {
    name: 'install_dependency',
    description: 'Install a package with the project package manager. Package names and versions are validated before running.',
    parameters: {
      type: 'object',
      properties: {
        manager: { type: 'string', enum: ['npm', 'pnpm', 'yarn', 'bun', 'pip', 'cargo', 'go'], description: 'Package manager' },
        package: { type: 'string', description: 'Package name, optionally with a version, e.g. zod@^3.23.0' },
        dev: { type: 'boolean', description: 'Install as a development dependency (npm/pnpm/yarn/bun)' },
      },
      required: ['manager', 'package'],
      additionalProperties: false,
    },
  },
];

export function getToolDefinitions(names?: readonly string[]): ToolDefinition[] {
  if (!names) return TOOL_DEFINITIONS;
  const allowed = new Set(names);
  return TOOL_DEFINITIONS.filter((d) => allowed.has(d.name));
}

/** Validate and normalize a workspace-relative path. Rejects absolute paths, traversal and .git internals. */
export function sanitizeWorkspacePath(input: unknown, opts: { allowRoot?: boolean } = {}): string {
  if (typeof input !== 'string') throw new ToolError('path must be a string', 'invalid_path');
  const raw = input.trim().replace(/\\/g, '/');
  if ((opts.allowRoot && (raw === '' || raw === '.' || raw === './')) || raw === '') {
    if (opts.allowRoot) return '';
    throw new ToolError('path must not be empty', 'invalid_path');
  }
  if (/^([a-zA-Z]:)?\//.test(raw) || raw.startsWith('~')) {
    throw new ToolError(`Path must be relative to the workspace root: ${input}`, 'invalid_path');
  }
  if (raw.split('/').some((seg) => seg === '..')) {
    throw new ToolError(`Path may not contain "..": ${input}`, 'invalid_path');
  }
  const p = normalizePath(raw);
  if (!p) {
    if (opts.allowRoot) return '';
    throw new ToolError('path resolves to the workspace root; provide a file path', 'invalid_path');
  }
  if (p === '.git' || p.startsWith('.git/')) {
    throw new ToolError('Access to .git internals is not allowed', 'invalid_path');
  }
  return p;
}

function parseArgs(args: string | Record<string, unknown> | undefined): Record<string, unknown> {
  if (args == null) return {};
  if (typeof args === 'string') {
    const trimmed = args.trim();
    if (!trimmed) return {};
    try {
      const parsed = JSON.parse(trimmed);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new ToolError('Tool arguments must be a JSON object.', 'invalid_arguments');
      }
      return parsed as Record<string, unknown>;
    } catch (error) {
      if (error instanceof ToolError) throw error;
      throw new ToolError(`Tool arguments are not valid JSON: ${(error as Error).message}`, 'invalid_arguments');
    }
  }
  if (typeof args !== 'object' || Array.isArray(args)) {
    throw new ToolError('Tool arguments must be an object.', 'invalid_arguments');
  }
  return args;
}

function requireString(args: Record<string, unknown>, key: string): string {
  const value = args[key];
  if (typeof value !== 'string' || value.length === 0) {
    throw new ToolError(`"${key}" is required and must be a non-empty string.`, 'invalid_arguments');
  }
  return value;
}

function optionalString(args: Record<string, unknown>, key: string): string | undefined {
  const value = args[key];
  if (value == null) return undefined;
  if (typeof value !== 'string') throw new ToolError(`"${key}" must be a string.`, 'invalid_arguments');
  return value;
}

function optionalNumber(args: Record<string, unknown>, key: string): number | undefined {
  const value = args[key];
  if (value == null) return undefined;
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new ToolError(`"${key}" must be a number.`, 'invalid_arguments');
  return value;
}

function trimOutput(text: string, maxChars: number): string {
  return truncate(text, maxChars, '\n… [output truncated]');
}

function redactNote(original: string): string {
  const { text, redacted } = redactSecrets(original);
  return redacted > 0 ? `${text}\n[${redacted} potential secret value(s) redacted]` : text;
}

function formatCommandResult(command: string, res: CommandResult, maxChars: number): string {
  const parts: string[] = [`$ ${command}`];
  if (res.stdout.trim()) parts.push(redactSecrets(res.stdout.trimEnd()).text);
  if (res.stderr.trim()) parts.push(`[stderr]\n${redactSecrets(res.stderr.trimEnd()).text}`);
  if (res.timedOut) parts.push('[timed out]');
  parts.push(`[exit code ${res.exitCode}${res.durationMs != null ? `, ${Math.round(res.durationMs)} ms` : ''}]`);
  return trimOutput(parts.join('\n'), maxChars);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

async function readTextOrNull(runtime: AgentRuntime, path: string): Promise<string | null> {
  try {
    return await runtime.readFile(path);
  } catch {
    return null;
  }
}

async function detectBuildCommand(runtime: AgentRuntime): Promise<string> {
  const pkgText = await readTextOrNull(runtime, 'package.json');
  if (pkgText) {
    try {
      const pkg = JSON.parse(pkgText) as { scripts?: Record<string, string>; packageManager?: string };
      if (pkg.scripts?.build) return pkg.packageManager?.startsWith('pnpm') ? 'pnpm run build' : pkg.packageManager?.startsWith('yarn') ? 'yarn build' : 'npm run build';
    } catch {
      // fall through
    }
  }
  if (await readTextOrNull(runtime, 'Cargo.toml')) return 'cargo build';
  if (await readTextOrNull(runtime, 'go.mod')) return 'go build ./...';
  if ((await readTextOrNull(runtime, 'Makefile'))?.match(/^build\s*:/m)) return 'make build';
  throw new ToolError('No build command was given and no supported build script was detected. Pass "command".', 'no_build_command');
}

async function detectTestCommand(runtime: AgentRuntime): Promise<string> {
  const pkgText = await readTextOrNull(runtime, 'package.json');
  if (pkgText) {
    try {
      const pkg = JSON.parse(pkgText) as { scripts?: Record<string, string>; packageManager?: string };
      if (pkg.scripts?.test && !/no test specified/i.test(pkg.scripts.test)) {
        return pkg.packageManager?.startsWith('pnpm') ? 'pnpm test' : pkg.packageManager?.startsWith('yarn') ? 'yarn test' : 'npm test --silent';
      }
    } catch {
      // fall through
    }
  }
  if (await readTextOrNull(runtime, 'Cargo.toml')) return 'cargo test';
  if (await readTextOrNull(runtime, 'go.mod')) return 'go test ./...';
  if ((await readTextOrNull(runtime, 'pytest.ini')) || (await readTextOrNull(runtime, 'pyproject.toml')) || (await readTextOrNull(runtime, 'setup.cfg'))) {
    return 'python3 -m pytest -q';
  }
  throw new ToolError('No test command was given and no supported test setup was detected. Pass "command".', 'no_test_command');
}

const PACKAGE_SPEC_RE = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-zA-Z0-9][a-zA-Z0-9._-]*(?:\[[a-zA-Z0-9_,.-]+\])?(?:(?:==|>=|<=|~=|!=|[=<>^~@])[A-Za-z0-9._+*^~-]+)?$/;
const SAFE_COMMAND_SEGMENT = /^[A-Za-z0-9._/@^~:<>=+*[\]-]+$/;

function buildInstallCommand(manager: string, pkg: string, dev: boolean): string {
  const spec = pkg.trim();
  if (!spec || !PACKAGE_SPEC_RE.test(spec) || /\s/.test(spec) || spec.includes('..')) {
    throw new ToolError(`Invalid or unsafe package specifier: ${pkg}`, 'invalid_package');
  }
  switch (manager) {
    case 'npm':
      return `npm install ${dev ? '--save-dev ' : ''}${spec}`;
    case 'pnpm':
      return `pnpm add ${dev ? '-D ' : ''}${spec}`;
    case 'yarn':
      return `yarn add ${dev ? '-D ' : ''}${spec}`;
    case 'bun':
      return `bun add ${dev ? '-d ' : ''}${spec}`;
    case 'pip':
      return `python3 -m pip install ${spec}`;
    case 'cargo':
      if (!/^[a-zA-Z0-9_-]+=[A-Za-z0-9._^~-]+$/.test(spec.replace('@', '=')) && !/^[a-zA-Z0-9_-]+$/.test(spec)) {
        throw new ToolError(`For cargo use "name" or "name=version": ${pkg}`, 'invalid_package');
      }
      return `cargo add ${spec.replace('@', '=')}`;
    case 'go':
      return `go get ${spec}`;
    default:
      throw new ToolError(`Unsupported package manager: ${manager}`, 'invalid_arguments');
  }
}

/** Execute one agent tool. Never throws; failures come back as { ok: false, output }. */
export async function executeTool(
  name: string,
  rawArgs: string | Record<string, unknown> | undefined,
  runtime: AgentRuntime,
  opts: { maxOutputChars?: number } = {},
): Promise<ToolExecutionResult> {
  const maxChars = opts.maxOutputChars ?? DEFAULT_MAX_OUTPUT;
  try {
    const args = parseArgs(rawArgs);
    switch (name) {
      case 'read_file': {
        const path = sanitizeWorkspacePath(requireString(args, 'path'));
        if (isSecretLike(path)) {
          throw new ToolError(
            `Refusing to read "${path}": it looks like a secrets file. Secret files are excluded from AI context.`,
            'secret_file',
          );
        }
        let content = await runtime.readFile(path);
        const start = optionalNumber(args, 'start_line');
        const end = optionalNumber(args, 'end_line');
        if (start != null || end != null) {
          const lines = content.split('\n');
          const from = Math.max(1, Math.floor(start ?? 1));
          const to = Math.min(lines.length, Math.floor(end ?? lines.length));
          content = lines
            .slice(from - 1, to)
            .map((line, idx) => `${from + idx}\t${line}`)
            .join('\n');
        }
        const output = redactNote(content);
        return { ok: true, output: trimOutput(output, maxChars), meta: { path, chars: content.length } };
      }
      case 'list_dir': {
        const path = sanitizeWorkspacePath(args.path ?? '', { allowRoot: true });
        const depth = Math.min(4, Math.max(1, Math.floor(optionalNumber(args, 'depth') ?? 1)));
        const entries = await runtime.listDir(path, depth);
        const filtered = entries.filter((e) => !(e.path === '.git' || e.path.startsWith('.git/')));
        if (!filtered.length) return { ok: true, output: `(empty directory: ${path || '.'})` };
        const sorted = [...filtered].sort((a, b) => a.path.localeCompare(b.path));
        const lines = sorted.slice(0, 400).map((e) => `${e.type === 'dir' ? `${e.path}/` : e.path}${e.type === 'file' && e.size != null ? ` (${e.size} bytes)` : ''}`);
        if (sorted.length > 400) lines.push(`… ${sorted.length - 400} more entries`);
        return { ok: true, output: lines.join('\n'), meta: { count: filtered.length } };
      }
      case 'search_code': {
        const query = requireString(args, 'query');
        const maxResults = Math.min(200, Math.max(1, Math.floor(optionalNumber(args, 'max_results') ?? 40)));
        const matches = await runtime.grep(query, {
          regex: args.regex === true,
          caseSensitive: args.case_sensitive === true || args.case_sensitive === undefined,
          include: optionalString(args, 'include'),
          exclude: optionalString(args, 'exclude'),
          maxResults,
        });
        if (!matches.length) return { ok: true, output: 'No matches found.' };
        const lines = matches.map((m) => `${m.path}:${m.line}: ${m.text.trim()}`);
        return { ok: true, output: redactNote(trimOutput(lines.join('\n'), maxChars)), meta: { matches: matches.length } };
      }
      case 'apply_patch': {
        const path = sanitizeWorkspacePath(requireString(args, 'path'));
        const before = await runtime.readFile(path);
        let after: string;
        let detail: string;
        if (typeof args.diff === 'string' && args.diff.trim()) {
          if (!/^(---|\+\+\+|@@|diff --git)/m.test(args.diff)) {
            throw new ToolError('diff is not a unified diff (missing ---/+++/@@ headers).', 'invalid_patch');
          }
          const parsed = applyUnifiedDiff(before, args.diff, path);
          if (parsed.parsed.isDeleted) throw new ToolError('Use delete_file to delete a file.', 'invalid_patch');
          after = parsed.content;
          detail = `applied unified diff (${parsed.parsed.hunks.length} hunk${parsed.parsed.hunks.length === 1 ? '' : 's'})`;
        } else if (Array.isArray(args.edits) && args.edits.length > 0) {
          const edits = args.edits.map((raw, idx) => {
            if (!isObject(raw)) throw new ToolError(`edits[${idx}] must be an object with old_text and new_text.`, 'invalid_arguments');
            const oldText = raw.old_text ?? raw.oldText;
            const newText = raw.new_text ?? raw.newText;
            if (typeof oldText !== 'string' || typeof newText !== 'string') {
              throw new ToolError(`edits[${idx}] needs string old_text and new_text.`, 'invalid_arguments');
            }
            return { oldText, newText, replaceAll: raw.replace_all === true || raw.replaceAll === true };
          });
          const result = applyTextEdits(before, edits, path);
          after = result.content;
          detail = `${result.applied} edit${result.applied === 1 ? '' : 's'} applied`;
        } else {
          throw new ToolError('Provide either "edits" ([{old_text, new_text}]) or a unified "diff".', 'invalid_arguments');
        }
        if (after === before) {
          return { ok: true, output: `${path}: no changes (the new text is identical to the existing text).`, meta: { path, changed: false } };
        }
        await runtime.writeFile(path, after);
        return { ok: true, output: `Patched ${path}: ${detail}.`, meta: { path, changed: true } };
      }
      case 'create_file': {
        const path = sanitizeWorkspacePath(requireString(args, 'path'));
        if (isSecretLike(path)) {
          throw new ToolError(`Refusing to create "${path}": secret-like files (such as .env) must be created by the user in the Secrets manager.`, 'secret_file');
        }
        const content = typeof args.content === 'string' ? args.content : (() => { throw new ToolError('"content" is required and must be a string.', 'invalid_arguments'); })();
        const existing = await readTextOrNull(runtime, path);
        if (existing !== null && args.overwrite !== true) {
          throw new ToolError(`${path} already exists. Use apply_patch to change it, or pass overwrite: true to replace it.`, 'file_exists');
        }
        await runtime.writeFile(path, content);
        return { ok: true, output: `${existing === null ? 'Created' : 'Overwrote'} ${path} (${content.length} bytes).`, meta: { path, created: existing === null } };
      }
      case 'delete_file': {
        const path = sanitizeWorkspacePath(requireString(args, 'path'));
        await runtime.deleteFile(path);
        return { ok: true, output: `Deleted ${path}.`, meta: { path } };
      }
      case 'run_command': {
        const command = requireString(args, 'command');
        const cwd = optionalString(args, 'cwd');
        if (cwd !== undefined) sanitizeWorkspacePath(cwd, { allowRoot: true });
        const timeoutMs = optionalNumber(args, 'timeout_ms') ?? 120_000;
        const res = await runtime.runCommand(command, { cwd: cwd || undefined, timeoutMs });
        return {
          ok: res.exitCode === 0,
          output: formatCommandResult(command, res, maxChars),
          error: res.exitCode === 0 ? undefined : `Command exited with code ${res.exitCode}`,
          meta: { exitCode: res.exitCode, timedOut: res.timedOut === true },
        };
      }
      case 'run_build': {
        const command = optionalString(args, 'command')?.trim() || (await detectBuildCommand(runtime));
        const timeoutMs = optionalNumber(args, 'timeout_ms') ?? 600_000;
        const res = await runtime.runCommand(command, { timeoutMs, label: 'build' });
        return {
          ok: res.exitCode === 0,
          output: formatCommandResult(command, res, maxChars),
          error: res.exitCode === 0 ? undefined : `Build failed with exit code ${res.exitCode}`,
          meta: { exitCode: res.exitCode, timedOut: res.timedOut === true },
        };
      }
      case 'run_tests': {
        const command = optionalString(args, 'command')?.trim() || (await detectTestCommand(runtime));
        const timeoutMs = optionalNumber(args, 'timeout_ms') ?? 600_000;
        const res = await runtime.runCommand(command, { timeoutMs, label: 'test' });
        return {
          ok: res.exitCode === 0,
          output: formatCommandResult(command, res, maxChars),
          error: res.exitCode === 0 ? undefined : `Tests failed with exit code ${res.exitCode}`,
          meta: { exitCode: res.exitCode, timedOut: res.timedOut === true },
        };
      }
      case 'get_diagnostics': {
        if (!runtime.getDiagnostics) throw new ToolError('Diagnostics are not available in this environment.', 'unsupported');
        const pathArg = optionalString(args, 'path');
        const path = pathArg ? sanitizeWorkspacePath(pathArg) : undefined;
        const diagnostics = await runtime.getDiagnostics(path);
        if (!diagnostics.length) return { ok: true, output: 'No diagnostics.' };
        const lines = diagnostics.slice(0, 200).map((d) => `${d.path}:${d.line}${d.column != null ? `:${d.column}` : ''} ${d.severity}: ${d.message}`);
        return { ok: true, output: trimOutput(lines.join('\n'), maxChars), meta: { count: diagnostics.length } };
      }
      case 'git_status': {
        if (!runtime.gitStatus) throw new ToolError('Git is not available in this environment.', 'unsupported');
        const status = await runtime.gitStatus();
        if (!status) return { ok: true, output: 'Not a git repository (or no git integration is connected).' };
        const lines = [
          `branch: ${status.branch}${status.upstream ? ` → ${status.upstream}` : ''}`,
          `sync: ahead ${status.ahead}, behind ${status.behind}`,
        ];
        for (const c of status.changes) lines.push(`${c.staged ? 'staged  ' : 'unstaged'} ${c.status} ${c.path}${c.oldPath ? ` (from ${c.oldPath})` : ''}`);
        if (status.clean) lines.push('working tree clean');
        return { ok: true, output: lines.join('\n'), meta: { changes: status.changes.length } };
      }
      case 'git_diff': {
        if (!runtime.gitDiff) throw new ToolError('Git is not available in this environment.', 'unsupported');
        const pathArg = optionalString(args, 'path');
        const diff = await runtime.gitDiff({ path: pathArg ? sanitizeWorkspacePath(pathArg) : undefined, staged: args.staged === true });
        return { ok: true, output: diff.trim() ? redactNote(trimOutput(diff, maxChars)) : 'No changes.' };
      }
      case 'open_preview': {
        if (!runtime.openPreview) throw new ToolError('Application previews are not available in this environment.', 'unsupported');
        const url = await runtime.openPreview();
        return { ok: true, output: `Preview: ${url}`, meta: { url } };
      }
      case 'take_screenshot': {
        if (!runtime.screenshot) throw new ToolError('Screenshots are not available in this environment.', 'unsupported');
        const shot = await runtime.screenshot();
        return { ok: true, output: `Screenshot captured: ${shot}`, meta: { screenshot: shot } };
      }
      case 'fetch_docs': {
        const query = requireString(args, 'query');
        if (!runtime.fetchDocs) throw new ToolError('Documentation lookup is not configured in this environment.', 'unsupported');
        const docs = await runtime.fetchDocs(query);
        return { ok: true, output: trimOutput(redactSecrets(docs).text, maxChars) };
      }
      case 'install_dependency': {
        const manager = requireString(args, 'manager');
        const pkg = requireString(args, 'package');
        const dev = args.dev === true;
        const command = buildInstallCommand(manager, pkg, dev);
        const res = runtime.installDependency ? await runtime.installDependency(manager, pkg.trim(), dev) : await runtime.runCommand(command, { timeoutMs: 300_000, label: 'install' });
        return {
          ok: res.exitCode === 0,
          output: formatCommandResult(command, res, maxChars),
          error: res.exitCode === 0 ? undefined : `Install failed with exit code ${res.exitCode}`,
          meta: { exitCode: res.exitCode },
        };
      }
      default:
        throw new ToolError(`Unknown tool: ${name}`, 'unknown_tool');
    }
  } catch (error) {
    const message = error instanceof PatchError ? error.message : error instanceof Error ? error.message : String(error);
    const code = error instanceof PatchError ? error.code : error instanceof ToolError ? error.code : 'tool_error';
    return { ok: false, output: `Error: ${message}`, error: message, meta: { code } };
  }
}

export { SAFE_COMMAND_SEGMENT };
