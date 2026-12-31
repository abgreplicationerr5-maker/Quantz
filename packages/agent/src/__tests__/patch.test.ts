import { describe, expect, it } from 'vitest';
import {
  applyHunkSelection,
  applyTextEdits,
  applyUnifiedDiff,
  computeFileHunks,
  createUnifiedDiff,
  diffStats,
  parseFilePatch,
  PatchError,
} from '../patch';

describe('applyTextEdits', () => {
  it('applies a unique replacement', () => {
    const res = applyTextEdits('const a = 1;\nconst b = 2;\n', [{ oldText: 'const a = 1;', newText: 'const a = 42;' }], 'a.ts');
    expect(res).toEqual({ content: 'const a = 42;\nconst b = 2;\n', applied: 1 });
  });

  it('applies multiple edits in order', () => {
    const res = applyTextEdits('one two three', [
      { oldText: 'one', newText: '1' },
      { oldText: 'three', newText: '3' },
    ]);
    expect(res.content).toBe('1 two 3');
    expect(res.applied).toBe(2);
  });

  it('rejects an ambiguous edit unless replace_all is set', () => {
    expect(() => applyTextEdits('x = 1\nx = 1\n', [{ oldText: 'x = 1', newText: 'x = 2' }], 'a.ts')).toThrowError(PatchError);
    try {
      applyTextEdits('x = 1\nx = 1\n', [{ oldText: 'x = 1', newText: 'x = 2' }], 'a.ts');
    } catch (error) {
      expect((error as PatchError).code).toBe('ambiguous_edit');
      expect((error as PatchError).message).toContain('2 locations');
    }
    const res = applyTextEdits('x = 1\nx = 1\n', [{ oldText: 'x = 1', newText: 'x = 2', replaceAll: true }]);
    expect(res.content).toBe('x = 2\nx = 2\n');
  });

  it('rejects missing and empty old text', () => {
    expect(() => applyTextEdits('abc', [{ oldText: 'zzz', newText: 'y' }])).toThrowError(/not found/);
    expect(() => applyTextEdits('abc', [{ oldText: '', newText: 'y' }])).toThrowError(/empty/);
  });

  it('falls back to whitespace-insensitive matching', () => {
    const content = 'function add(a, b) {\n    return a + b;\n}\n';
    const res = applyTextEdits(content, [
      { oldText: 'function add(a, b) {\n  return a + b;\n}', newText: 'function add(a, b) {\n  return a + b + 0;\n}' },
    ]);
    expect(res.content).toBe('function add(a, b) {\n  return a + b + 0;\n}\n');
  });

  it('reports whitespace-normalized ambiguity', () => {
    const content = 'if (a) {\n  run();\n}\n\nif (b) {\n  run();\n}\n';
    const bad = () => applyTextEdits(content, [{ oldText: '  run();', newText: '  run(1);' }]);
    // Exact match finds two occurrences already -> ambiguous_edit
    expect(bad).toThrowError(/matches 2 locations/);
    const fuzzyBad = () => applyTextEdits('a {\n  x = 1;\n}\nb {\n      x = 1;\n}\n', [{ oldText: 'x = 1;\n}\nb', newText: 'x = 2;\n}\nb' }]);
    expect(fuzzyBad).not.toThrow();
  });
});

describe('unified diffs', () => {
  const before = ['export function greet(name: string) {', '  const prefix = "Hello";', '  const punctuation = "!";', '  return prefix + ", " + name + punctuation;', '}', '', 'export const VERSION = 1;', ''].join('\n');
  const after = ['export function greet(name: string) {', '  const prefix = "Hi";', '  const punctuation = "!";', '  return prefix + ", " + name + punctuation;', '}', '', 'export const VERSION = 2;', ''].join('\n');

  it('creates an empty diff for identical content', () => {
    expect(createUnifiedDiff('a.ts', before, before)).toBe('');
    expect(diffStats(createUnifiedDiff('a.ts', before, after))).toEqual({ additions: 2, deletions: 2 });
  });

  it('round-trips createUnifiedDiff -> applyUnifiedDiff', () => {
    const diff = createUnifiedDiff('src/greet.ts', before, after);
    const parsed = parseFilePatch(diff);
    expect(parsed?.oldPath).toBe('src/greet.ts');
    expect(parsed?.newPath).toBe('src/greet.ts');
    expect(parsed?.hunks.length).toBeGreaterThan(0);
    const res = applyUnifiedDiff(before, diff, 'src/greet.ts');
    expect(res.content).toBe(after);
  });

  it('applies a new-file diff', () => {
    const patch = '--- /dev/null\n+++ b/src/new.ts\n@@ -0,0 +1,2 @@\n+export const a = 1;\n+export const b = 2;\n';
    const res = applyUnifiedDiff(null, patch);
    expect(res.parsed.isNew).toBe(true);
    expect(res.content).toBe('export const a = 1;\nexport const b = 2;\n');
  });

  it('finds a hunk whose line numbers are shifted', () => {
    const content = ['// header 1', '// header 2', 'const x = 1;', 'const y = 2;', 'const z = 3;', ''].join('\n');
    const patch = ['--- a/file.ts', '+++ b/file.ts', '@@ -1,3 +1,3 @@', ' const x = 1;', '-const y = 2;', '+const y = 20;', ' const z = 3;', ''].join('\n');
    expect(applyUnifiedDiff(content, patch).content).toBe(['// header 1', '// header 2', 'const x = 1;', 'const y = 20;', 'const z = 3;', ''].join('\n'));
  });

  it('throws a conflict error when the hunk does not match', () => {
    const patch = ['--- a/file.ts', '+++ b/file.ts', '@@ -1,2 +1,2 @@', ' const missing = 1;', '-const y = 2;', '+const y = 20;', ''].join('\n');
    try {
      applyUnifiedDiff('const y = 2;\n', patch, 'file.ts');
      throw new Error('expected failure');
    } catch (error) {
      expect(error).toBeInstanceOf(PatchError);
      expect((error as PatchError).code).toBe('hunk_conflict');
    }
  });
});

describe('hunk-level review', () => {
  const before = [
    'export function first() {',
    '  const a = 1;',
    '  return a;',
    '}',
    '',
    '// filler line 1',
    '// filler line 2',
    '// filler line 3',
    '// filler line 4',
    '// filler line 5',
    '// filler line 6',
    '',
    'export function second() {',
    '  const b = 2;',
    '  return b;',
    '}',
    '',
  ].join('\n');
  const after = [
    'export function first() {',
    '  const a = 10;',
    '  return a;',
    '}',
    '',
    '// filler line 1',
    '// filler line 2',
    '// filler line 3',
    '// filler line 4',
    '// filler line 5',
    '// filler line 6',
    '',
    'export function second() {',
    '  const b = 20;',
    '  return b;',
    '}',
    '',
  ].join('\n');

  it('splits changes into separate hunks', () => {
    const hunks = computeFileHunks(before, after, 'src/fns.ts');
    expect(hunks.length).toBe(2);
    expect(hunks.map((h) => h.id)).toEqual(['h1', 'h2']);
  });

  it('accepting every hunk reproduces the new file and rejecting all reproduces the original', () => {
    const hunks = computeFileHunks(before, after, 'src/fns.ts');
    const all = applyHunkSelection(before, hunks, hunks.map((h) => h.id));
    expect(all.content).toBe(after);
    expect(all.accepted).toEqual(['h1', 'h2']);
    expect(all.rejected).toEqual([]);
    const none = applyHunkSelection(before, hunks, []);
    expect(none.content).toBe(before);
    expect(none.rejected).toEqual(['h1', 'h2']);
  });

  it('accepts individual hunks and rejects the rest', () => {
    const hunks = computeFileHunks(before, after, 'src/fns.ts');
    const onlyFirst = applyHunkSelection(before, hunks, ['h1']);
    expect(onlyFirst.content).toContain('const a = 10;');
    expect(onlyFirst.content).toContain('const b = 2;');
    expect(onlyFirst.content).not.toContain('const b = 20;');
    expect(onlyFirst.content).toBe(before.replace('const a = 1;', 'const a = 10;'));
    const onlySecond = applyHunkSelection(before, hunks, ['h2']);
    expect(onlySecond.content).toBe(before.replace('const b = 2;', 'const b = 20;'));
  });
});
