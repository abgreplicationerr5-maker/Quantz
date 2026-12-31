import { describe, expect, it } from 'vitest';
import { executeTool, getToolDefinitions, sanitizeWorkspacePath, TOOL_DEFINITIONS } from '../tools';
import { MemoryRuntime } from './helpers';

describe('sanitizeWorkspacePath', () => {
  it('normalizes valid relative paths', () => {
    expect(sanitizeWorkspacePath('src/app.ts')).toBe('src/app.ts');
    expect(sanitizeWorkspacePath('./src//app.ts')).toBe('src/app.ts');
    expect(sanitizeWorkspacePath('src\\app.ts')).toBe('src/app.ts');
    expect(sanitizeWorkspacePath('', { allowRoot: true })).toBe('');
  });

  it('rejects absolute paths, traversal and .git internals', () => {
    expect(() => sanitizeWorkspacePath('/etc/passwd')).toThrow(/relative/);
    expect(() => sanitizeWorkspacePath('C:\\Windows\\system.ini')).toThrow(/relative/);
    expect(() => sanitizeWorkspacePath('../secret.txt')).toThrow(/\.\./);
    expect(() => sanitizeWorkspacePath('src/../../secret.txt')).toThrow(/\.\./);
    expect(() => sanitizeWorkspacePath('.git/config')).toThrow(/\.git/);
    expect(() => sanitizeWorkspacePath('')).toThrow(/empty/);
    expect(() => sanitizeWorkspacePath(42)).toThrow(/string/);
  });
});

describe('tool definitions', () => {
  it('exposes the complete tool set with JSON schemas', () => {
    const names = TOOL_DEFINITIONS.map((t) => t.name);
    expect(names).toEqual(
      expect.arrayContaining([
        'read_file', 'list_dir', 'search_code', 'apply_patch', 'create_file', 'run_command', 'run_build', 'run_tests',
        'get_diagnostics', 'git_status', 'git_diff', 'open_preview', 'take_screenshot', 'fetch_docs', 'install_dependency', 'delete_file',
      ]),
    );
    for (const def of TOOL_DEFINITIONS) {
      expect(def.description.length).toBeGreaterThan(10);
      expect(def.parameters).toMatchObject({ type: 'object' });
    }
    expect(getToolDefinitions(['read_file']).map((t) => t.name)).toEqual(['read_file']);
  });
});

describe('executeTool', () => {
  it('reads files with optional line ranges and blocks secret files', async () => {
    const runtime = new MemoryRuntime({ 'src/a.ts': 'line1\nline2\nline3\n', '.env': 'OPENAI_API_KEY=secret' });
    const full = await executeTool('read_file', { path: 'src/a.ts' }, runtime);
    expect(full.ok).toBe(true);
    expect(full.output).toBe('line1\nline2\nline3\n');
    const range = await executeTool('read_file', '{"path":"src/a.ts","start_line":2,"end_line":3}', runtime);
    expect(range.ok).toBe(true);
    expect(range.output).toBe('2\tline2\n3\tline3');
    const secret = await executeTool('read_file', { path: '.env' }, runtime);
    expect(secret.ok).toBe(false);
    expect(secret.error).toMatch(/secrets file/i);
    const missing = await executeTool('read_file', { path: 'nope.ts' }, runtime);
    expect(missing.ok).toBe(false);
    expect(missing.output).toContain('File not found');
  });

  it('redacts high-confidence secrets in tool output', async () => {
    const runtime = new MemoryRuntime({ 'src/a.ts': 'const key = "sk-abcdefghijklmnopqrstuvwxyz123456";\n' });
    const res = await executeTool('read_file', { path: 'src/a.ts' }, runtime);
    expect(res.ok).toBe(true);
    expect(res.output).not.toContain('sk-abcdefghijklmnopqrstuvwxyz123456');
    expect(res.output).toContain('[REDACTED_SECRET]');
    expect(res.output).toContain('potential secret value(s) redacted');
  });

  it('lists directories and searches code', async () => {
    const runtime = new MemoryRuntime({ 'src/a.ts': 'export const alpha = 1;\n', 'src/util/b.ts': 'export const beta = 2;\n', 'README.md': '# demo\n' });
    const listed = await executeTool('list_dir', { path: '', depth: 3 }, runtime);
    expect(listed.ok).toBe(true);
    expect(listed.output).toContain('src/');
    expect(listed.output).toContain('src/a.ts');
    expect(listed.output).toContain('src/util/b.ts');
    const search = await executeTool('search_code', { query: 'beta', include: 'src/**/*.ts' }, runtime);
    expect(search.ok).toBe(true);
    expect(search.output).toContain('src/util/b.ts:1: export const beta = 2;');
    const none = await executeTool('search_code', { query: 'zzz' }, runtime);
    expect(none.ok).toBe(true);
    expect(none.output).toBe('No matches found.');
  });

  it('applies precise patches and rejects ambiguous edits', async () => {
    const runtime = new MemoryRuntime({ 'src/a.ts': 'const a = 1;\nconst b = 1;\n' });
    const ambiguous = await executeTool('apply_patch', { path: 'src/a.ts', edits: [{ old_text: '= 1;', new_text: '= 2;' }] }, runtime);
    expect(ambiguous.ok).toBe(false);
    expect(ambiguous.error).toMatch(/2 locations/);
    expect(runtime.files.get('src/a.ts')).toBe('const a = 1;\nconst b = 1;\n');

    const ok = await executeTool('apply_patch', { path: 'src/a.ts', edits: [{ old_text: 'const a = 1;', new_text: 'const a = 10;' }] }, runtime);
    expect(ok.ok).toBe(true);
    expect(runtime.files.get('src/a.ts')).toBe('const a = 10;\nconst b = 1;\n');

    const diffPatch = ['--- a/src/a.ts', '+++ b/src/a.ts', '@@ -1,2 +1,2 @@', ' const a = 10;', '-const b = 1;', '+const b = 20;', ''].join('\n');
    const viaDiff = await executeTool('apply_patch', { path: 'src/a.ts', diff: diffPatch }, runtime);
    expect(viaDiff.ok).toBe(true);
    expect(runtime.files.get('src/a.ts')).toBe('const a = 10;\nconst b = 20;\n');
  });

  it('creates files safely', async () => {
    const runtime = new MemoryRuntime({ 'existing.txt': 'old' });
    const created = await executeTool('create_file', { path: 'src/new.ts', content: 'export const x = 1;\n' }, runtime);
    expect(created.ok).toBe(true);
    expect(runtime.files.get('src/new.ts')).toBe('export const x = 1;\n');
    const conflict = await executeTool('create_file', { path: 'existing.txt', content: 'new' }, runtime);
    expect(conflict.ok).toBe(false);
    expect(conflict.error).toContain('already exists');
    const overwrite = await executeTool('create_file', { path: 'existing.txt', content: 'new', overwrite: true }, runtime);
    expect(overwrite.ok).toBe(true);
    expect(runtime.files.get('existing.txt')).toBe('new');
    const secret = await executeTool('create_file', { path: '.env', content: 'X=1' }, runtime);
    expect(secret.ok).toBe(false);
    expect(runtime.files.has('.env')).toBe(false);
  });

  it('runs commands and reports non-zero exits', async () => {
    const runtime = new MemoryRuntime();
    runtime.commandHandler = (command) => {
      if (command === 'false') return { exitCode: 1, stdout: '', stderr: 'boom', durationMs: 12 };
      return { exitCode: 0, stdout: 'token=sk-abcdefghijklmnopqrstuvwxyz123456', stderr: '', durationMs: 8 };
    };
    const ok = await executeTool('run_command', { command: 'echo hi' }, runtime);
    expect(ok.ok).toBe(true);
    expect(ok.output).toContain('$ echo hi');
    expect(ok.output).not.toContain('sk-abcdefghijklmnopqrstuvwxyz123456');
    expect(ok.output).toContain('[exit code 0');
    const failed = await executeTool('run_command', { command: 'false' }, runtime);
    expect(failed.ok).toBe(false);
    expect(failed.output).toContain('[stderr]\nboom');
    expect(failed.meta?.exitCode).toBe(1);
  });

  it('detects build and test commands from project files', async () => {
    const node = new MemoryRuntime({ 'package.json': JSON.stringify({ scripts: { build: 'vite build', test: 'vitest run' } }) });
    expect((await executeTool('run_build', {}, node)).ok).toBe(true);
    expect(node.commands.at(-1)?.command).toBe('npm run build');
    expect((await executeTool('run_tests', {}, node)).ok).toBe(true);
    expect(node.commands.at(-1)?.command).toBe('npm test --silent');

    const cargo = new MemoryRuntime({ 'Cargo.toml': '[package]\nname="x"' });
    await executeTool('run_tests', {}, cargo);
    expect(cargo.commands.at(-1)?.command).toBe('cargo test');
    await executeTool('run_build', {}, cargo);
    expect(cargo.commands.at(-1)?.command).toBe('cargo build');

    const go = new MemoryRuntime({ 'go.mod': 'module example.com/x' });
    await executeTool('run_tests', {}, go);
    expect(go.commands.at(-1)?.command).toBe('go test ./...');

    const empty = new MemoryRuntime();
    const noTests = await executeTool('run_tests', {}, empty);
    expect(noTests.ok).toBe(false);
    expect(noTests.error).toMatch(/No test command/);
    const explicit = await executeTool('run_tests', { command: 'pytest -q' }, empty);
    expect(explicit.ok).toBe(true);
    expect(empty.commands.at(-1)?.command).toBe('pytest -q');

    const pnpm = new MemoryRuntime({ 'package.json': JSON.stringify({ packageManager: 'pnpm@9.0.0', scripts: { test: 'vitest' } }) });
    await executeTool('run_tests', {}, pnpm);
    expect(pnpm.commands.at(-1)?.command).toBe('pnpm test');
  });

  it('installs dependencies only with validated specs', async () => {
    const runtime = new MemoryRuntime();
    const bad = await executeTool('install_dependency', { manager: 'npm', package: 'zod; rm -rf /' }, runtime);
    expect(bad.ok).toBe(false);
    expect(bad.error).toMatch(/Invalid or unsafe package/);
    expect(runtime.installs).toHaveLength(0);

    const good = await executeTool('install_dependency', { manager: 'npm', package: 'zod@^3.23.0', dev: true }, runtime);
    expect(good.ok).toBe(true);
    expect(runtime.installs).toEqual([{ manager: 'npm', pkg: 'zod@^3.23.0', dev: true }]);
    expect(good.output).toContain('$ npm install --save-dev zod@^3.23.0');

    const scoped = await executeTool('install_dependency', { manager: 'npm', package: '@types/node@22' }, runtime);
    expect(scoped.ok).toBe(true);

    const cargo = await executeTool('install_dependency', { manager: 'cargo', package: 'serde@1.0' }, runtime);
    expect(cargo.ok).toBe(true);
    expect(cargo.output).toContain('$ cargo add serde=1.0');
  });

  it('formats diagnostics, git status, diffs, previews, screenshots and docs', async () => {
    const runtime = new MemoryRuntime();
    runtime.diagnostics = [
      { path: 'src/a.ts', line: 3, column: 5, severity: 'error', message: 'Type mismatch' },
      { path: 'src/b.ts', line: 1, severity: 'warning', message: 'Unused variable' },
    ];
    const diag = await executeTool('get_diagnostics', {}, runtime);
    expect(diag.ok).toBe(true);
    expect(diag.output).toContain('src/a.ts:3:5 error: Type mismatch');
    const diagFile = await executeTool('get_diagnostics', { path: 'src/b.ts' }, runtime);
    expect(diagFile.output).toBe('src/b.ts:1 warning: Unused variable');

    runtime.status = { branch: 'main', upstream: 'origin/main', ahead: 1, behind: 0, clean: false, changes: [{ path: 'src/a.ts', status: 'M', staged: false }] };
    const status = await executeTool('git_status', {}, runtime);
    expect(status.ok).toBe(true);
    expect(status.output).toContain('branch: main → origin/main');
    expect(status.output).toContain('unstaged M src/a.ts');

    runtime.diff = 'diff --git a/a b/a\n+const x = 1;\n';
    const diff = await executeTool('git_diff', { path: 'a' }, runtime);
    expect(diff.ok).toBe(true);
    expect(diff.output).toContain('+const x = 1;');
    const noDiffRuntime = new MemoryRuntime();
    noDiffRuntime.gitDiff = async () => '';
    expect((await executeTool('git_diff', {}, noDiffRuntime)).output).toBe('No changes.');

    expect((await executeTool('open_preview', {}, runtime)).output).toBe('Preview: http://localhost:5173');
    expect((await executeTool('take_screenshot', {}, runtime)).output).toContain('Screenshot captured:');
    runtime.docs = 'Docs '.repeat(50);
    expect((await executeTool('fetch_docs', { query: 'vite' }, runtime)).ok).toBe(true);
  });

  it('handles unknown tools, invalid JSON and unsupported runtime features', async () => {
    const runtime = new MemoryRuntime();
    const unknown = await executeTool('does_not_exist', {}, runtime);
    expect(unknown.ok).toBe(false);
    expect(unknown.error).toContain('Unknown tool');
    const invalidJson = await executeTool('read_file', '{not json', runtime);
    expect(invalidJson.ok).toBe(false);
    expect(invalidJson.error).toContain('not valid JSON');
    const bare = {
      readFile: runtime.readFile.bind(runtime),
      writeFile: runtime.writeFile.bind(runtime),
      deleteFile: runtime.deleteFile.bind(runtime),
      listDir: runtime.listDir.bind(runtime),
      grep: runtime.grep.bind(runtime),
      runCommand: runtime.runCommand.bind(runtime),
    };
    expect((await executeTool('open_preview', {}, bare)).ok).toBe(false);
    expect((await executeTool('git_status', {}, bare)).ok).toBe(false);
    expect((await executeTool('get_diagnostics', {}, bare)).ok).toBe(false);
    expect((await executeTool('fetch_docs', { query: 'x' }, bare)).ok).toBe(false);
    expect((await executeTool('take_screenshot', {}, bare)).ok).toBe(false);
  });

  it('truncates large outputs', async () => {
    const runtime = new MemoryRuntime({ 'big.txt': 'x'.repeat(5000) });
    const res = await executeTool('read_file', { path: 'big.txt' }, runtime, { maxOutputChars: 500 });
    expect(res.ok).toBe(true);
    expect(res.output.length).toBeLessThanOrEqual(520);
    expect(res.output).toContain('[output truncated]');
  });

  it('deletes files and reports missing files', async () => {
    const runtime = new MemoryRuntime({ 'obsolete.txt': 'bye' });
    const res = await executeTool('delete_file', { path: 'obsolete.txt' }, runtime);
    expect(res.ok).toBe(true);
    expect(runtime.deleted).toEqual(['obsolete.txt']);
    const again = await executeTool('delete_file', { path: 'obsolete.txt' }, runtime);
    expect(again.ok).toBe(false);
  });
});
