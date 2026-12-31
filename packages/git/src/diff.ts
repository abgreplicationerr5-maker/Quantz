/** Unified diff parsing, stats, merge-conflict helpers and a heuristic commit message generator. */

export interface DiffLine {
  type: 'context' | 'add' | 'delete' | 'meta';
  content: string;
  oldLine?: number;
  newLine?: number;
}

export interface DiffHunk {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  /** Text after the closing @@ (function context). */
  header: string;
  lines: DiffLine[];
}

export interface DiffFile {
  oldPath: string;
  newPath: string;
  status: 'modified' | 'added' | 'deleted' | 'renamed' | 'copied';
  hunks: DiffHunk[];
  binary: boolean;
  additions: number;
  deletions: number;
}

export interface ParsedDiff {
  files: DiffFile[];
  additions: number;
  deletions: number;
}

function stripPrefix(p: string): string {
  const clean = p.replace(/^"|"$/g, '');
  if (clean === '/dev/null') return clean;
  return clean.replace(/^[ab]\//, '');
}

/** Parse `git diff` output (unified format) into structured files and hunks. */
export function parseUnifiedDiff(diff: string): ParsedDiff {
  const files: DiffFile[] = [];
  const lines = diff.replace(/\r\n/g, '\n').split('\n');
  let current: DiffFile | null = null;
  let hunk: DiffHunk | null = null;
  let oldLine = 0;
  let newLine = 0;

  const pushFile = () => {
    if (current) files.push(current);
    current = null;
    hunk = null;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith('diff --git ')) {
      pushFile();
      const m = /^diff --git (?:"?a\/)?(.+?)"? (?:"?b\/)?(.+?)"?$/.exec(line);
      const oldPath = m ? m[1] : '';
      const newPath = m ? m[2] : oldPath;
      current = { oldPath, newPath, status: 'modified', hunks: [], binary: false, additions: 0, deletions: 0 };
      continue;
    }
    if (!current) {
      // Some diffs start with --- / +++ without a `diff --git` header.
      if (line.startsWith('--- ')) {
        current = { oldPath: stripPrefix(line.slice(4).trim()), newPath: '', status: 'modified', hunks: [], binary: false, additions: 0, deletions: 0 };
      }
      continue;
    }
    if (line.startsWith('new file mode')) {
      current.status = 'added';
      continue;
    }
    if (line.startsWith('deleted file mode')) {
      current.status = 'deleted';
      continue;
    }
    if (line.startsWith('rename from ')) {
      current.oldPath = line.slice('rename from '.length).trim();
      current.status = 'renamed';
      continue;
    }
    if (line.startsWith('rename to ')) {
      current.newPath = line.slice('rename to '.length).trim();
      current.status = 'renamed';
      continue;
    }
    if (line.startsWith('copy from ')) {
      current.oldPath = line.slice('copy from '.length).trim();
      current.status = 'copied';
      continue;
    }
    if (line.startsWith('copy to ')) {
      current.newPath = line.slice('copy to '.length).trim();
      current.status = 'copied';
      continue;
    }
    if (line.startsWith('Binary files ') || line === 'GIT binary patch') {
      current.binary = true;
      continue;
    }
    if (line.startsWith('--- ')) {
      const p = stripPrefix(line.slice(4).trim());
      if (p === '/dev/null') {
        current.status = 'added';
        current.oldPath = '/dev/null';
      } else {
        current.oldPath = p;
      }
      continue;
    }
    if (line.startsWith('+++ ')) {
      const p = stripPrefix(line.slice(4).trim());
      if (p === '/dev/null') {
        current.status = 'deleted';
        current.newPath = '/dev/null';
      } else {
        current.newPath = p;
      }
      continue;
    }
    if (line.startsWith('@@')) {
      const m = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)$/.exec(line);
      if (!m) continue;
      hunk = {
        oldStart: Number(m[1]),
        oldLines: m[2] === undefined ? 1 : Number(m[2]),
        newStart: Number(m[3]),
        newLines: m[4] === undefined ? 1 : Number(m[4]),
        header: m[5] ?? '',
        lines: [],
      };
      current.hunks.push(hunk);
      oldLine = hunk.oldStart;
      newLine = hunk.newStart;
      continue;
    }
    if (!hunk) continue;
    if (line.startsWith('\\')) {
      hunk.lines.push({ type: 'meta', content: line });
      continue;
    }
    if (line.startsWith('+')) {
      hunk.lines.push({ type: 'add', content: line.slice(1), newLine: newLine++ });
      current.additions += 1;
      continue;
    }
    if (line.startsWith('-')) {
      hunk.lines.push({ type: 'delete', content: line.slice(1), oldLine: oldLine++ });
      current.deletions += 1;
      continue;
    }
    if (line.startsWith(' ') || line === '') {
      // Empty line inside a hunk is a blank context line.
      if (line === '' && i === lines.length - 1) continue;
      hunk.lines.push({ type: 'context', content: line.slice(1), oldLine: oldLine++, newLine: newLine++ });
      continue;
    }
    // Anything else (e.g. index line, mode lines) is metadata between files/hunks.
  }
  pushFile();
  return {
    files,
    additions: files.reduce((n, f) => n + f.additions, 0),
    deletions: files.reduce((n, f) => n + f.deletions, 0),
  };
}

export function diffStats(parsed: ParsedDiff): { files: number; additions: number; deletions: number } {
  return { files: parsed.files.length, additions: parsed.additions, deletions: parsed.deletions };
}

/* ------------------------------------------------------------------ */
/* Merge conflicts                                                     */
/* ------------------------------------------------------------------ */

export interface ConflictBlock {
  /** Zero-based index in the source text. */
  index: number;
  startLine: number;
  separatorLine: number;
  endLine: number;
  oursLabel: string;
  theirsLabel: string;
  ours: string;
  theirs: string;
  base?: string;
}

const START_MARKER = /^<{7}(?:\s(.*))?$/;
const BASE_MARKER = /^\|{7}(?:\s(.*))?$/;
const SEP_MARKER = /^={7}$/;
const END_MARKER = /^>{7}(?:\s(.*))?$/;

export function hasConflictMarkers(text: string): boolean {
  return /^<{7}(?:\s|$)/m.test(text) && /^={7}$/m.test(text) && /^>{7}(?:\s|$)/m.test(text);
}

/** Parse standard (and diff3-style) conflict markers. Line numbers are 1-based. */
export function parseConflicts(text: string): ConflictBlock[] {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const blocks: ConflictBlock[] = [];
  let i = 0;
  while (i < lines.length) {
    const start = START_MARKER.exec(lines[i]);
    if (!start) {
      i++;
      continue;
    }
    const startLine = i;
    const ours: string[] = [];
    const theirs: string[] = [];
    let base: string[] | undefined;
    let separatorLine = -1;
    let endLine = -1;
    let oursLabel = start[1] ?? '';
    let theirsLabel = '';
    i++;
    let mode: 'ours' | 'base' | 'theirs' = 'ours';
    while (i < lines.length) {
      const line = lines[i];
      if (BASE_MARKER.test(line)) {
        mode = 'base';
        base = [];
      } else if (SEP_MARKER.test(line)) {
        separatorLine = i;
        mode = 'theirs';
      } else if (END_MARKER.test(line)) {
        endLine = i;
        theirsLabel = END_MARKER.exec(line)?.[1] ?? '';
        break;
      } else if (mode === 'ours') {
        ours.push(line);
      } else if (mode === 'base') {
        base!.push(line);
      } else {
        theirs.push(line);
      }
      i++;
    }
    if (endLine !== -1) {
      blocks.push({
        index: blocks.length,
        startLine,
        separatorLine,
        endLine,
        oursLabel,
        theirsLabel,
        ours: ours.join('\n'),
        theirs: theirs.join('\n'),
        base: base ? base.join('\n') : undefined,
      });
      i = endLine + 1;
    } else {
      i = startLine + 1;
    }
  }
  return blocks;
}

export type ConflictResolution = 'ours' | 'theirs' | 'both' | 'both-reversed' | string;

/** Resolve every conflict in `text`. A resolver function may return custom text for a block. */
export function resolveConflicts(text: string, resolver: (conflict: ConflictBlock) => ConflictResolution, eol = '\n'): string {
  const blocks = parseConflicts(text);
  if (blocks.length === 0) return text;
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const out: string[] = [];
  let cursor = 0;
  for (const block of blocks) {
    for (let i = cursor; i < block.startLine; i++) out.push(lines[i]);
    const choice = resolver(block);
    let replacement: string[];
    if (choice === 'ours') replacement = block.ours === '' ? [] : block.ours.split('\n');
    else if (choice === 'theirs') replacement = block.theirs === '' ? [] : block.theirs.split('\n');
    else if (choice === 'both') replacement = `${block.ours}${block.ours && block.theirs ? '\n' : ''}${block.theirs}`.split('\n').filter((l, idx, arr) => !(arr.length === 1 && l === ''));
    else if (choice === 'both-reversed') replacement = `${block.theirs}${block.theirs && block.ours ? '\n' : ''}${block.ours}`.split('\n').filter((l, idx, arr) => !(arr.length === 1 && l === ''));
    else replacement = choice.split('\n');
    out.push(...replacement);
    cursor = block.endLine + 1;
  }
  for (let i = cursor; i < lines.length; i++) out.push(lines[i]);
  return out.join(eol);
}

/* ------------------------------------------------------------------ */
/* Heuristic commit message (fallback when AI is not used)             */
/* ------------------------------------------------------------------ */

function topArea(path: string): string {
  const parts = path.split('/');
  if (parts.length === 1) return 'root';
  if ((parts[0] === 'apps' || parts[0] === 'packages') && parts.length > 2) return parts[1];
  return parts[0];
}

/**
 * Produce a short imperative commit subject from a unified diff. Deterministic fallback for
 * "generate commit message" when no AI provider is configured.
 */
export function generateCommitMessage(diff: string): string {
  const parsed = parseUnifiedDiff(diff);
  if (parsed.files.length === 0) return 'Update project files';
  const filePath = (f: { newPath: string; oldPath: string }): string => (f.newPath && f.newPath !== '/dev/null' ? f.newPath : f.oldPath);
  if (parsed.files.length === 1) {
    const f = parsed.files[0];
    const name = filePath(f);
    if (f.status === 'added') return `Add ${name}`;
    if (f.status === 'deleted') return `Remove ${name}`;
    if (f.status === 'renamed') return `Rename ${f.oldPath} to ${f.newPath}`;
    const total = f.additions + f.deletions;
    if (total > 0 && f.deletions === 0) return `Extend ${name}`;
    if (total > 0 && f.additions === 0) return `Trim ${name}`;
    return `Update ${name}`;
  }
  const areas = Array.from(new Set(parsed.files.map((f) => topArea(filePath(f)))));
  const summary = areas.length <= 3 ? areas.join(', ') : `${areas.slice(0, 3).join(', ')} +${areas.length - 3}`;
  const added = parsed.files.filter((f) => f.status === 'added').length;
  const deleted = parsed.files.filter((f) => f.status === 'deleted').length;
  let verb = 'Update';
  if (added === parsed.files.length) verb = 'Add';
  else if (deleted === parsed.files.length) verb = 'Remove';
  return `${verb} ${summary} (${parsed.files.length} files)`;
}
