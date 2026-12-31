import { describe, expect, it } from 'vitest';
import { diffStats, generateCommitMessage, hasConflictMarkers, parseConflicts, parseUnifiedDiff, resolveConflicts } from '../diff';

const SAMPLE_DIFF = `diff --git a/src/app.ts b/src/app.ts
index 1111111..2222222 100644
--- a/src/app.ts
+++ b/src/app.ts
@@ -1,5 +1,6 @@
 import { x } from './x';
 
-const value = 1;
+const value = 2;
+const extra = value + 1;
 export function main() {
   return value;
 }
diff --git a/src/new.ts b/src/new.ts
new file mode 100644
index 0000000..3333333
--- /dev/null
+++ b/src/new.ts
@@ -0,0 +1,2 @@
+export const created = true;
+export const count = 1;
diff --git a/old.txt b/old.txt
deleted file mode 100644
index 4444444..0000000
--- a/old.txt
+++ /dev/null
@@ -1,2 +0,0 @@
-line one
-line two
`;

describe('parseUnifiedDiff', () => {
  it('parses files, statuses, hunks and line numbers', () => {
    const parsed = parseUnifiedDiff(SAMPLE_DIFF);
    expect(parsed.files).toHaveLength(3);
    const [app, added, deleted] = parsed.files;
    expect(app.status).toBe('modified');
    expect(app.newPath).toBe('src/app.ts');
    expect(app.hunks[0]).toMatchObject({ oldStart: 1, oldLines: 5, newStart: 1, newLines: 6 });
    const delLine = app.hunks[0].lines.find((l) => l.type === 'delete');
    const addLines = app.hunks[0].lines.filter((l) => l.type === 'add');
    expect(delLine).toMatchObject({ content: 'const value = 1;', oldLine: 3 });
    expect(addLines.map((l) => l.newLine)).toEqual([3, 4]);
    expect(added.status).toBe('added');
    expect(added.oldPath).toBe('/dev/null');
    expect(deleted.status).toBe('deleted');
    expect(deleted.newPath).toBe('/dev/null');
    expect(diffStats(parsed)).toEqual({ files: 3, additions: 4, deletions: 3 });
  });

  it('handles renames, binary files and quoted paths', () => {
    const diff = `diff --git a/old/name.ts b/new/name.ts
similarity index 90%
rename from old/name.ts
rename to new/name.ts
diff --git a/logo.png b/logo.png
Binary files a/logo.png and b/logo.png differ
`;
    const parsed = parseUnifiedDiff(diff);
    expect(parsed.files[0]).toMatchObject({ status: 'renamed', oldPath: 'old/name.ts', newPath: 'new/name.ts' });
    expect(parsed.files[1].binary).toBe(true);
    expect(parsed.files[1].hunks).toHaveLength(0);
  });

  it('returns empty result for empty input', () => {
    expect(parseUnifiedDiff('')).toEqual({ files: [], additions: 0, deletions: 0 });
  });
});

describe('merge conflict helpers', () => {
  const conflicted = ['const a = 1;', '<<<<<<< HEAD', 'const b = 2;', '=======', 'const b = 3;', '>>>>>>> feature/x', 'export { a, b };', ''].join('\n');

  it('detects and parses conflicts with labels', () => {
    expect(hasConflictMarkers(conflicted)).toBe(true);
    expect(hasConflictMarkers('const x = 1;\n')).toBe(false);
    const blocks = parseConflicts(conflicted);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toMatchObject({ startLine: 1, separatorLine: 3, endLine: 5, oursLabel: 'HEAD', theirsLabel: 'feature/x', ours: 'const b = 2;', theirs: 'const b = 3;' });
  });

  it('resolves conflicts with each strategy', () => {
    expect(resolveConflicts(conflicted, () => 'ours')).toContain('const b = 2;');
    expect(resolveConflicts(conflicted, () => 'ours')).not.toContain('const b = 3;');
    expect(resolveConflicts(conflicted, () => 'theirs')).toContain('const b = 3;');
    const both = resolveConflicts(conflicted, () => 'both');
    expect(both).toBe(['const a = 1;', 'const b = 2;', 'const b = 3;', 'export { a, b };', ''].join('\n'));
    const custom = resolveConflicts(conflicted, (c) => `const b = ${c.ours.match(/\d/)?.[0]} + ${c.theirs.match(/\d/)?.[0]};`);
    expect(custom).toContain('const b = 2 + 3;');
    expect(hasConflictMarkers(custom)).toBe(false);
  });

  it('supports diff3 base markers and multiple conflicts', () => {
    const diff3 = ['<<<<<<< ours', 'a', '||||||| base', 'b', '=======', 'c', '>>>>>>> theirs', 'mid', '<<<<<<< ours', 'd', '=======', 'e', '>>>>>>> theirs'].join('\n');
    const blocks = parseConflicts(diff3);
    expect(blocks).toHaveLength(2);
    expect(blocks[0]).toMatchObject({ base: 'b', ours: 'a', theirs: 'c' });
    const resolved = resolveConflicts(diff3, (c) => (c.index === 0 ? 'theirs' : 'ours'));
    expect(resolved).toBe('c\nmid\nd');
  });
});

describe('generateCommitMessage', () => {
  it('describes single-file and multi-file changes deterministically', () => {
    expect(generateCommitMessage(SAMPLE_DIFF)).toContain('src');
    expect(generateCommitMessage(SAMPLE_DIFF)).toMatch(/^Update src, root \(3 files\)/);
    const one = `diff --git a/README.md b/README.md\n--- a/README.md\n+++ b/README.md\n@@ -1 +1,2 @@\n # Quantz\n+More docs\n`;
    expect(generateCommitMessage(one)).toBe('Extend README.md');
    expect(generateCommitMessage('')).toBe('Update project files');
    const added = `diff --git a/docs/x.md b/docs/x.md\nnew file mode 100644\n--- /dev/null\n+++ b/docs/x.md\n@@ -0,0 +1 @@\n+hi\n`;
    expect(generateCommitMessage(added)).toBe('Add docs/x.md');
  });
});
