/**
 * Patch utilities: precise text edits, unified diff parsing/applying, and hunk-level accept/reject
 * used by the inline diff review UI.
 */
import { createTwoFilesPatch } from 'diff';

export class PatchError extends Error {
  readonly code: string;
  readonly path?: string;

  constructor(message: string, code: string, path?: string) {
    super(message);
    this.name = 'PatchError';
    this.code = code;
    this.path = path;
  }
}

export interface TextEdit {
  oldText: string;
  newText: string;
  replaceAll?: boolean;
}

export interface TextEditResult {
  content: string;
  applied: number;
}

function findAllOccurrences(haystack: string, needle: string): number[] {
  const positions: number[] = [];
  if (!needle) return positions;
  let from = 0;
  for (;;) {
    const idx = haystack.indexOf(needle, from);
    if (idx === -1) break;
    positions.push(idx);
    from = idx + Math.max(1, needle.length);
  }
  return positions;
}

function splitLines(text: string): string[] {
  return text.split('\n');
}

function normalizeForFuzzy(line: string): string {
  return line.replace(/\s+/g, ' ').trim();
}

/** Find line ranges in `content` whose whitespace-normalized text matches `needle`. */
function findFuzzyRanges(content: string, needle: string): Array<{ start: number; count: number }> {
  const source = splitLines(content);
  const rawNeedle = splitLines(needle);
  // Trim blank leading/trailing lines from the needle.
  let first = 0;
  let last = rawNeedle.length - 1;
  while (first <= last && rawNeedle[first].trim() === '') first++;
  while (last >= first && rawNeedle[last].trim() === '') last--;
  if (first > last) return [];
  const needleLines = rawNeedle.slice(first, last + 1).map(normalizeForFuzzy);
  const sourceNorm = source.map(normalizeForFuzzy);
  const ranges: Array<{ start: number; count: number }> = [];
  const n = needleLines.length;
  for (let i = 0; i + n <= sourceNorm.length; i++) {
    let match = true;
    for (let j = 0; j < n; j++) {
      if (sourceNorm[i + j] !== needleLines[j]) {
        match = false;
        break;
      }
    }
    if (match) ranges.push({ start: i, count: n });
  }
  return ranges;
}

/**
 * Apply precise edits to a file's content. Each edit must match exactly one location (or use
 * replaceAll). If an exact match fails, a whitespace-insensitive line match is attempted.
 */
export function applyTextEdits(content: string, edits: TextEdit[], path?: string): TextEditResult {
  if (!Array.isArray(edits)) throw new PatchError('edits must be an array.', 'invalid_edit', path);
  let out = content;
  let applied = 0;
  for (let i = 0; i < edits.length; i++) {
    const edit = edits[i];
    if (!edit || typeof edit.oldText !== 'string' || typeof edit.newText !== 'string') {
      throw new PatchError(`Edit ${i + 1}: old_text and new_text must be strings.`, 'invalid_edit', path);
    }
    if (edit.oldText.length === 0) {
      throw new PatchError(
        `Edit ${i + 1}: old_text is empty. Use create_file for new files, or include surrounding context in old_text.`,
        'empty_old_text',
        path,
      );
    }
    if (edit.oldText === edit.newText) {
      applied++;
      continue;
    }
    const positions = findAllOccurrences(out, edit.oldText);
    if (positions.length === 1) {
      const p = positions[0];
      out = out.slice(0, p) + edit.newText + out.slice(p + edit.oldText.length);
      applied++;
      continue;
    }
    if (positions.length > 1) {
      if (edit.replaceAll) {
        out = out.split(edit.oldText).join(edit.newText);
        applied++;
        continue;
      }
      throw new PatchError(
        `Edit ${i + 1}: old_text matches ${positions.length} locations${path ? ` in ${path}` : ''}. Include more surrounding lines to make it unique, or set replace_all.`,
        'ambiguous_edit',
        path,
      );
    }
    // Exact match failed: try whitespace-insensitive line matching.
    const fuzzy = findFuzzyRanges(out, edit.oldText);
    if (fuzzy.length === 1) {
      const lines = splitLines(out);
      const range = fuzzy[0];
      const newLines = splitLines(edit.newText);
      // If the original block ended without a newline and the file ends there, keep it consistent.
      lines.splice(range.start, range.count, ...newLines);
      out = lines.join('\n');
      applied++;
      continue;
    }
    if (fuzzy.length > 1) {
      throw new PatchError(
        `Edit ${i + 1}: old_text is ambiguous after whitespace normalization (${fuzzy.length} matches)${path ? ` in ${path}` : ''}. Include more context.`,
        'ambiguous_edit',
        path,
      );
    }
    throw new PatchError(
      `Edit ${i + 1}: old_text was not found${path ? ` in ${path}` : ''}. Re-read the file and copy the exact text.`,
      'old_text_not_found',
      path,
    );
  }
  return { content: out, applied };
}

/* ------------------------------------------------------------------ */
/* Unified diffs                                                       */
/* ------------------------------------------------------------------ */

export interface DiffHunk {
  id: string;
  header: string;
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  /** Raw diff lines including the leading ' ', '+', '-' or '\' marker. */
  lines: string[];
}

export interface ParsedFilePatch {
  oldPath: string | null;
  newPath: string | null;
  hunks: DiffHunk[];
  isNew: boolean;
  isDeleted: boolean;
}

const HUNK_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/;

function stripDiffPath(raw: string): string | null {
  let p = raw.trim();
  // Strip timestamps (tab separated) that some tools add.
  const tab = p.indexOf('\t');
  if (tab !== -1) p = p.slice(0, tab);
  if (p.startsWith('"') && p.endsWith('"')) p = p.slice(1, -1);
  if (p === '/dev/null') return null;
  if (p.startsWith('a/') || p.startsWith('b/')) p = p.slice(2);
  return p;
}

/** Parse a single-file unified diff. Returns null when the text contains no diff sections. */
export function parseFilePatch(patch: string): ParsedFilePatch | null {
  const lines = patch.replace(/\r\n/g, '\n').split('\n');
  let oldPath: string | null = null;
  let newPath: string | null = null;
  let sawHeader = false;
  const hunks: DiffHunk[] = [];
  let current: DiffHunk | null = null;
  let oldRemaining = 0;
  let newRemaining = 0;

  const finish = () => {
    if (current) {
      current.id = `h${hunks.length + 1}`;
      hunks.push(current);
      current = null;
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith('diff --git ') || line.startsWith('index ') || line.startsWith('new file mode') || line.startsWith('deleted file mode') || line.startsWith('similarity index') || line.startsWith('rename from') || line.startsWith('rename to')) {
      continue;
    }
    if (line.startsWith('--- ') && !current) {
      oldPath = stripDiffPath(line.slice(4));
      sawHeader = true;
      continue;
    }
    if (line.startsWith('+++ ') && !current) {
      newPath = stripDiffPath(line.slice(4));
      sawHeader = true;
      continue;
    }
    const m = HUNK_RE.exec(line);
    if (m) {
      finish();
      oldRemaining = m[2] === undefined ? 1 : parseInt(m[2], 10);
      newRemaining = m[4] === undefined ? 1 : parseInt(m[4], 10);
      current = {
        id: '',
        header: line,
        oldStart: parseInt(m[1], 10),
        oldLines: oldRemaining,
        newStart: parseInt(m[3], 10),
        newLines: newRemaining,
        lines: [],
      };
      continue;
    }
    if (!current) continue;
    if (line.startsWith('\\')) {
      current.lines.push(line);
      continue;
    }
    if (line === '' && i === lines.length - 1) {
      // Trailing newline artifact at the end of the patch text.
      continue;
    }
    const marker = line[0];
    if (marker === ' ' || marker === '-' || marker === '+') {
      current.lines.push(line);
      if (marker === ' ') {
        oldRemaining--;
        newRemaining--;
      } else if (marker === '-') {
        oldRemaining--;
      } else {
        newRemaining--;
      }
      if (oldRemaining <= 0 && newRemaining <= 0) finish();
      continue;
    }
    // Unknown line inside a hunk: tolerate empty context lines some editors emit.
    if (line === '') {
      current.lines.push(' ');
      oldRemaining--;
      newRemaining--;
      if (oldRemaining <= 0 && newRemaining <= 0) finish();
    }
  }
  finish();
  if (!sawHeader && hunks.length === 0) return null;
  return {
    oldPath,
    newPath,
    hunks,
    isNew: oldPath === null && newPath !== null,
    isDeleted: newPath === null && oldPath !== null,
  };
}

interface HunkLineSet {
  oldLines: string[];
  newLines: string[];
  noNewlineOld: boolean;
  noNewlineNew: boolean;
}

function hunkSides(hunk: DiffHunk): HunkLineSet {
  const oldLines: string[] = [];
  const newLines: string[] = [];
  let noNewlineOld = false;
  let noNewlineNew = false;
  let lastMarker: string | null = null;
  for (const raw of hunk.lines) {
    if (raw.startsWith('\\')) {
      if (lastMarker === '+' || lastMarker === ' ') noNewlineNew = true;
      if (lastMarker === '-' || lastMarker === ' ') noNewlineOld = true;
      continue;
    }
    const marker = raw[0];
    const text = raw.slice(1);
    lastMarker = marker;
    if (marker === ' ') {
      oldLines.push(text);
      newLines.push(text);
    } else if (marker === '-') {
      oldLines.push(text);
    } else if (marker === '+') {
      newLines.push(text);
    }
  }
  return { oldLines, newLines, noNewlineOld, noNewlineNew };
}

function linesMatchAt(source: string[], start: number, expected: string[], exact: boolean): boolean {
  if (start < 0 || start + expected.length > source.length) return false;
  for (let i = 0; i < expected.length; i++) {
    const a = source[start + i];
    const b = expected[i];
    if (exact ? a !== b : a.replace(/\s+$/, '') !== b.replace(/\s+$/, '')) return false;
  }
  return true;
}

function locateHunk(source: string[], expected: string[], target: number): { pos: number; exact: boolean } | null {
  for (const exact of [true, false]) {
    if (linesMatchAt(source, target, expected, exact)) return { pos: target, exact };
    for (let offset = 1; offset < source.length + 1; offset++) {
      for (const pos of [target - offset, target + offset]) {
        if (pos < 0) continue;
        if (linesMatchAt(source, pos, expected, exact)) return { pos, exact };
        if (pos >= source.length) break;
      }
    }
  }
  return null;
}

/** Apply parsed hunks to file content. */
export function applyHunks(content: string, hunks: DiffHunk[], path?: string): string {
  if (hunks.length === 0) return content;
  const hadTrailingNewline = content.endsWith('\n');
  const source = splitLines(content);
  if (hadTrailingNewline && source[source.length - 1] === '') source.pop();
  const output: string[] = [];
  let cursor = 0;
  let delta = 0;
  let finalNoNewline: boolean | null = null;

  for (const hunk of hunks) {
    const sides = hunkSides(hunk);
    const target = Math.max(0, hunk.oldStart - 1 + delta);
    const found = locateHunk(source, sides.oldLines, target);
    if (!found) {
      throw new PatchError(
        `Hunk ${hunk.header} does not match the file${path ? ` ${path}` : ''}. The file may have changed since the patch was created.`,
        'hunk_conflict',
        path,
      );
    }
    for (let i = cursor; i < found.pos; i++) output.push(source[i]);
    for (const line of sides.newLines) output.push(line);
    cursor = found.pos + sides.oldLines.length;
    delta = output.length - cursor;
    if (sides.noNewlineNew) finalNoNewline = true;
    else if (hunk.newLines > 0) finalNoNewline = null;
  }
  for (let i = cursor; i < source.length; i++) output.push(source[i]);
  let result = output.join('\n');
  const trailing = finalNoNewline === true ? false : finalNoNewline === false ? true : hadTrailingNewline;
  if (trailing && result.length > 0) result += '\n';
  return result;
}

/**
 * Apply a unified diff to file content. New-file and deleted-file patches are supported:
 * pass content = null (or '') for new files. Returns the new content plus metadata.
 */
export function applyUnifiedDiff(content: string | null, patch: string, path?: string): { content: string; parsed: ParsedFilePatch } {
  const parsed = parseFilePatch(patch);
  if (!parsed) throw new PatchError('No unified diff hunks were found in the patch.', 'invalid_patch', path);
  if (parsed.hunks.length === 0) {
    if (parsed.isDeleted) return { content: '', parsed };
    return { content: content ?? '', parsed };
  }
  if (parsed.isNew) {
    const lines: string[] = [];
    let noNewline = false;
    for (const hunk of parsed.hunks) {
      for (const raw of hunk.lines) {
        if (raw.startsWith('\\')) {
          noNewline = true;
          continue;
        }
        if (raw.startsWith('+')) lines.push(raw.slice(1));
        else if (raw.startsWith(' ')) lines.push(raw.slice(1));
      }
    }
    return { content: lines.join('\n') + (noNewline ? '' : '\n'), parsed };
  }
  if (content === null) throw new PatchError('Cannot apply a modification patch to a missing file.', 'missing_file', path);
  return { content: applyHunks(content, parsed.hunks, parsed.newPath ?? parsed.oldPath ?? path), parsed };
}

/** Create a unified diff for one file. */
export function createUnifiedDiff(path: string, before: string, after: string, context = 3): string {
  if (before === after) return '';
  const patch = createTwoFilesPatch(`a/${path}`, `b/${path}`, before, after, '', '', { context });
  return patch;
}

/** Compute reviewable hunks (with stable ids) between two versions of a file. */
export function computeFileHunks(before: string, after: string, path = 'file', context = 3): DiffHunk[] {
  const diff = createUnifiedDiff(path, before, after, context);
  const parsed = parseFilePatch(diff);
  return parsed?.hunks ?? [];
}

export interface HunkSelectionResult {
  content: string;
  accepted: string[];
  rejected: string[];
}

/**
 * Reconstruct a file from `before` plus hunks, accepting only the hunks whose ids are in
 * `acceptedIds` and rejecting the rest. Rejecting all hunks returns the original content.
 */
export function applyHunkSelection(before: string, hunks: DiffHunk[], acceptedIds: Iterable<string>, path?: string): HunkSelectionResult {
  const acceptedSet = new Set(acceptedIds);
  const hadTrailingNewline = before.endsWith('\n');
  const source = splitLines(before);
  if (hadTrailingNewline && source[source.length - 1] === '') source.pop();
  const output: string[] = [];
  let cursor = 0;
  let delta = 0;
  const accepted: string[] = [];
  const rejected: string[] = [];

  for (const hunk of hunks) {
    const sides = hunkSides(hunk);
    const target = Math.max(0, hunk.oldStart - 1 + delta);
    const found = locateHunk(source, sides.oldLines, target);
    if (!found) {
      throw new PatchError(
        `Hunk ${hunk.header} does not match the original content${path ? ` of ${path}` : ''}.`,
        'hunk_conflict',
        path,
      );
    }
    for (let i = cursor; i < found.pos; i++) output.push(source[i]);
    const take = acceptedSet.has(hunk.id);
    const chosen = take ? sides.newLines : sides.oldLines;
    for (const line of chosen) output.push(line);
    if (take) accepted.push(hunk.id);
    else rejected.push(hunk.id);
    cursor = found.pos + sides.oldLines.length;
    delta = output.length - cursor;
  }
  for (let i = cursor; i < source.length; i++) output.push(source[i]);
  let content = output.join('\n');
  if (hadTrailingNewline && content.length > 0) content += '\n';
  return { content, accepted, rejected };
}

/** Count added/removed lines in a unified diff (for UI summaries). */
export function diffStats(patch: string): { additions: number; deletions: number } {
  let additions = 0;
  let deletions = 0;
  for (const line of patch.split('\n')) {
    if (line.startsWith('+++') || line.startsWith('---')) continue;
    if (line.startsWith('+')) additions++;
    else if (line.startsWith('-')) deletions++;
  }
  return { additions, deletions };
}
