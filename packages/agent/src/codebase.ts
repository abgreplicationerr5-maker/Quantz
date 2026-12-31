/**
 * Codebase intelligence: incremental repository index with symbol extraction, dependency graph,
 * full-text search, symbol search, and a lightweight local semantic search (TF-IDF vectors).
 *
 * Everything runs locally and deterministically — no network calls, no external services.
 * Secret-like files and ignored/generated files never enter the index.
 */
import {
  basename,
  createIgnoreMatcher,
  dirname,
  estimateTokens,
  isBinaryPath,
  joinPath,
  languageFromPath,
  normalizePath,
  truncate,
  type FileEntry,
  type GrepMatch,
} from '@quantz/shared';
import { isSecretLike } from './secret-guard';

export interface FileProvider {
  listFiles(): Promise<FileEntry[]>;
  readFile(path: string): Promise<string>;
}

export type SymbolKind =
  | 'function'
  | 'class'
  | 'interface'
  | 'type'
  | 'enum'
  | 'method'
  | 'variable'
  | 'constant'
  | 'struct'
  | 'trait'
  | 'impl'
  | 'module'
  | 'macro'
  | 'namespace'
  | 'heading'
  | 'other';

export interface IndexedSymbol {
  name: string;
  kind: SymbolKind;
  path: string;
  line: number;
  column: number;
  container?: string;
  signature?: string;
}

export interface ImportRef {
  specifier: string;
  line: number;
  resolved?: string;
}

export interface IndexedChunk {
  id: string;
  path: string;
  startLine: number;
  endLine: number;
  text: string;
  tokens: Record<string, number>;
  tokenCount: number;
}

export interface IndexedFile {
  path: string;
  language: string;
  size: number;
  lines: number;
  hash: string;
  content: string;
  symbols: IndexedSymbol[];
  imports: ImportRef[];
  chunkIds: string[];
}

export interface CodebaseIndexOptions {
  maxFileBytes?: number;
  maxFiles?: number;
  maxChunks?: number;
  chunkLines?: number;
  chunkOverlap?: number;
  extraIgnores?: string[];
  ignoreFileNames?: string[];
  onProgress?: (info: { indexed: number; total: number; path: string }) => void;
}

export interface SearchOptions {
  regex?: boolean;
  caseSensitive?: boolean;
  include?: string;
  exclude?: string;
  maxResults?: number;
  path?: string;
}

export interface SearchResponse {
  hits: GrepMatch[];
  truncated: boolean;
  filesScanned: number;
}

export interface SymbolMatch {
  name: string;
  kind: SymbolKind;
  path: string;
  line: number;
  column: number;
  container?: string;
  score: number;
}

export interface ReferenceHit extends GrepMatch {
  isDefinition: boolean;
}

export interface SemanticHit {
  chunkId: string;
  path: string;
  startLine: number;
  endLine: number;
  score: number;
  preview: string;
}

export interface ContextFile {
  path: string;
  content: string;
  score: number;
  reason: 'semantic' | 'symbol' | 'dependency';
  tokens: number;
  truncated?: boolean;
}

export interface CodebaseStats {
  files: number;
  chunks: number;
  symbols: number;
  languages: Record<string, number>;
  edges: number;
  externalImports: number;
  skipped: { ignored: number; secret: number; binary: number; oversized: number; generated: number; unreadable: number; limit: number };
  builtAt: number;
  durationMs?: number;
}

const STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'this', 'that', 'are', 'was', 'were', 'from', 'into', 'not', 'but', 'you', 'your',
  'have', 'has', 'had', 'can', 'will', 'would', 'should', 'could', 'there', 'their', 'then', 'than', 'when', 'what',
  'which', 'how', 'why', 'all', 'any', 'each', 'also', 'been', 'being', 'because', 'before', 'after', 'above', 'below',
  'between', 'both', 'does', 'did', 'doing', 'its', 'our', 'out', 'over', 'under', 'again', 'further', 'once', 'here',
  'more', 'most', 'other', 'some', 'such', 'only', 'own', 'same', 'too', 'very', 'just', 'now', 'use', 'using', 'used',
  'via', 'per', 'etc', 'let', 'const', 'var', 'function', 'return', 'import', 'export', 'true', 'false', 'null',
  'undefined', 'new', 'class', 'type', 'interface', 'async', 'await', 'else', 'if', 'while', 'switch', 'case', 'break',
  'continue', 'default', 'public', 'private', 'protected', 'static', 'readonly', 'void', 'string', 'number', 'boolean',
  'any', 'unknown', 'of', 'to', 'in', 'is', 'it', 'on', 'or', 'as', 'at', 'be', 'by', 'do', 'if', 'so', 'up',
  'we', 'an', 'my', 'me', 'us',
]);

/** Split identifiers into searchable lowercase tokens (camelCase and snake_case aware). */
export function tokenize(text: string): string[] {
  const out: string[] = [];
  const words = text.split(/[^A-Za-z0-9_]+/);
  for (const word of words) {
    if (!word) continue;
    const variants = new Set<string>();
    variants.add(word.toLowerCase());
    for (const piece of word.split('_')) {
      if (!piece) continue;
      variants.add(piece.toLowerCase());
      for (const camel of piece.replace(/([a-z0-9])([A-Z])/g, '$1 $2').split(' ')) {
        if (camel) variants.add(camel.toLowerCase());
      }
    }
    for (const v of variants) {
      if (v.length < 2 || v.length > 40) continue;
      if (/^\d+$/.test(v)) continue;
      if (STOPWORDS.has(v)) continue;
      out.push(v);
    }
  }
  return out;
}

function countTokens(text: string): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const token of tokenize(text)) counts[token] = (counts[token] ?? 0) + 1;
  return counts;
}

function hashContent(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function lineNumberAt(content: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index && i < content.length; i++) if (content.charCodeAt(i) === 10) line++;
  return line;
}

function makeSymbol(name: string, kind: SymbolKind, path: string, line: number, raw: string, container?: string): IndexedSymbol {
  const column = Math.max(0, raw.search(/\S|$/)) + 1;
  return { name, kind, path, line, column, container, signature: truncate(raw.trim(), 160, '…') };
}

/* ------------------------------------------------------------------ */
/* Symbol extraction                                                   */
/* ------------------------------------------------------------------ */

const CONTROL_KEYWORDS = new Set(['if', 'for', 'while', 'switch', 'catch', 'else', 'do', 'try', 'with', 'synchronized', 'foreach', 'lock', 'using', 'fixed', 'return', 'sizeof', 'typeof', 'new', 'delete']);

interface BraceScope {
  name: string;
  declDepth: number;
  bodyDepth: number | null;
  kind: 'class' | 'impl' | 'trait';
}

function updateBraceScopes(scopes: BraceScope[], depth: number): void {
  for (const s of scopes) {
    if (s.bodyDepth === null && depth > s.declDepth) s.bodyDepth = depth;
  }
  while (scopes.length && scopes[scopes.length - 1].bodyDepth !== null && depth < (scopes[scopes.length - 1].bodyDepth as number)) {
    scopes.pop();
  }
}

function braceDelta(line: string): number {
  let opens = 0;
  let closes = 0;
  for (const ch of line) {
    if (ch === '{') opens++;
    else if (ch === '}') closes++;
  }
  return opens - closes;
}

/** Whether a declaration line can own a body that extends past the line itself. */
function opensScope(line: string): boolean {
  return line.includes('{') ? braceDelta(line) > 0 : true;
}

function stripLineComment(line: string): string {
  // Good enough for symbol scanning: remove // comments that are not inside quotes.
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === "'" && !inDouble && line[i - 1] !== '\\') inSingle = !inSingle;
    else if (ch === '"' && !inSingle && line[i - 1] !== '\\') inDouble = !inDouble;
    else if (!inSingle && !inDouble && ch === '/' && line[i + 1] === '/') return line.slice(0, i);
  }
  return line;
}

function extractTsSymbols(path: string, content: string): IndexedSymbol[] {
  const symbols: IndexedSymbol[] = [];
  const lines = content.split('\n');
  const scopes: BraceScope[] = [];
  let depth = 0;
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const line = stripLineComment(raw);
    const lineNo = i + 1;
    const trimmed = line.trim();
    if (!trimmed) {
      updateBraceScopes(scopes, depth);
      continue;
    }
    const top = scopes[scopes.length - 1];
    const insideClassBody = !!top && top.bodyDepth !== null && depth === top.bodyDepth;
    let m: RegExpExecArray | null;

    if ((m = /^\s*(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/.exec(line))) {
      symbols.push(makeSymbol(m[1], 'class', path, lineNo, raw));
      if (opensScope(line)) scopes.push({ name: m[1], declDepth: depth, bodyDepth: null, kind: 'class' });
    } else if ((m = /^\s*(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/.exec(line))) {
      symbols.push(makeSymbol(m[1], 'function', path, lineNo, raw));
    } else if ((m = /^\s*(?:export\s+)?(?:declare\s+)?interface\s+([A-Za-z_$][\w$]*)/.exec(line))) {
      symbols.push(makeSymbol(m[1], 'interface', path, lineNo, raw));
      if (opensScope(line)) scopes.push({ name: m[1], declDepth: depth, bodyDepth: null, kind: 'class' });
    } else if ((m = /^\s*(?:export\s+)?(?:declare\s+)?type\s+([A-Za-z_$][\w$]*)\s*(?:<|=)/.exec(line))) {
      symbols.push(makeSymbol(m[1], 'type', path, lineNo, raw));
    } else if ((m = /^\s*(?:export\s+)?(?:declare\s+)?(?:const\s+)?enum\s+([A-Za-z_$][\w$]*)/.exec(line))) {
      symbols.push(makeSymbol(m[1], 'enum', path, lineNo, raw));
      if (opensScope(line)) scopes.push({ name: m[1], declDepth: depth, bodyDepth: null, kind: 'class' });
    } else if ((m = /^\s*(?:export\s+)?(?:declare\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)/.exec(line))) {
      if (depth === 0) {
        const isConst = /^\s*(?:export\s+)?(?:declare\s+)?const\s+/.test(line);
        const kind: SymbolKind = isConst && /^[A-Z][A-Z0-9_]+$/.test(m[1]) ? 'constant' : 'variable';
        symbols.push(makeSymbol(m[1], kind, path, lineNo, raw));
      }
    } else if (insideClassBody) {
      m = /^\s*(?:(?:public|private|protected|static|async|readonly|override|abstract|get|set|declare)\s+)*\*?([A-Za-z_$][\w$]*)\s*(?:<[^>]*>)?\s*\(/.exec(line);
      if (m && !CONTROL_KEYWORDS.has(m[1])) {
        symbols.push(makeSymbol(m[1], 'method', path, lineNo, raw, top!.name));
      }
    }

    depth += braceDelta(line);
    updateBraceScopes(scopes, depth);
  }
  return symbols;
}

function extractPythonSymbols(path: string, content: string): IndexedSymbol[] {
  const symbols: IndexedSymbol[] = [];
  const lines = content.split('\n');
  const stack: Array<{ name: string; indent: number; kind: 'class' }> = [];
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const line = raw.replace(/#.*$/, '');
    if (!line.trim()) continue;
    const indent = line.search(/\S/);
    while (stack.length && indent <= stack[stack.length - 1].indent) stack.pop();
    let m: RegExpExecArray | null;
    if ((m = /^(\s*)class\s+([A-Za-z_]\w*)/.exec(line))) {
      symbols.push(makeSymbol(m[2], 'class', path, i + 1, raw));
      stack.push({ name: m[2], indent, kind: 'class' });
    } else if ((m = /^(\s*)(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(/.exec(line))) {
      const container = stack.length ? stack[stack.length - 1].name : undefined;
      symbols.push(makeSymbol(m[2], container ? 'method' : 'function', path, i + 1, raw, container));
    } else if ((m = /^([A-Z_][A-Z0-9_]*)\s*(?::[^=]+)?=/.exec(line))) {
      symbols.push(makeSymbol(m[1], 'constant', path, i + 1, raw));
    }
  }
  return symbols;
}

function extractRustSymbols(path: string, content: string): IndexedSymbol[] {
  const symbols: IndexedSymbol[] = [];
  const lines = content.split('\n');
  const scopes: BraceScope[] = [];
  let depth = 0;
  for (let i = 0; i < lines.length; i++) {
    const raw = stripLineComment(lines[i]);
    const trimmed = raw.trim();
    if (!trimmed) {
      updateBraceScopes(scopes, depth);
      continue;
    }
    const top = scopes[scopes.length - 1];
    const inImplBody = !!top && top.bodyDepth !== null && depth === top.bodyDepth;
    let m: RegExpExecArray | null;
    if ((m = /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:default\s+)?(?:const\s+)?(?:async\s+)?(?:unsafe\s+)?(?:extern\s+"[^"]*"\s+)?fn\s+([A-Za-z_]\w*)/.exec(raw))) {
      const container = inImplBody ? top!.name : undefined;
      symbols.push(makeSymbol(m[1], container ? 'method' : 'function', path, i + 1, lines[i], container));
    } else if ((m = /^\s*(?:pub(?:\([^)]*\))?\s+)?struct\s+([A-Za-z_]\w*)/.exec(raw))) {
      symbols.push(makeSymbol(m[1], 'struct', path, i + 1, lines[i]));
      scopes.push({ name: m[1], declDepth: depth, bodyDepth: null, kind: 'class' });
    } else if ((m = /^\s*(?:pub(?:\([^)]*\))?\s+)?enum\s+([A-Za-z_]\w*)/.exec(raw))) {
      symbols.push(makeSymbol(m[1], 'enum', path, i + 1, lines[i]));
      scopes.push({ name: m[1], declDepth: depth, bodyDepth: null, kind: 'class' });
    } else if ((m = /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:unsafe\s+)?trait\s+([A-Za-z_]\w*)/.exec(raw))) {
      symbols.push(makeSymbol(m[1], 'trait', path, i + 1, lines[i]));
      scopes.push({ name: m[1], declDepth: depth, bodyDepth: null, kind: 'trait' });
    } else if ((m = /^\s*impl(?:<[^>]*>)?\s+(?:[\w:<>]+\s+for\s+)?([A-Za-z_][\w:]*)/.exec(raw))) {
      symbols.push(makeSymbol(m[1], 'impl', path, i + 1, lines[i]));
      scopes.push({ name: m[1], declDepth: depth, bodyDepth: null, kind: 'impl' });
    } else if ((m = /^\s*(?:pub(?:\([^)]*\))?\s+)?mod\s+([A-Za-z_]\w*)/.exec(raw))) {
      symbols.push(makeSymbol(m[1], 'module', path, i + 1, lines[i]));
    } else if ((m = /^\s*macro_rules!\s*([A-Za-z_]\w*)/.exec(raw))) {
      symbols.push(makeSymbol(m[1], 'macro', path, i + 1, lines[i]));
    } else if ((m = /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:type|const|static)\s+(?:mut\s+)?([A-Za-z_]\w*)/.exec(raw))) {
      const kind: SymbolKind = /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:type)\s+/.test(raw) ? 'type' : 'constant';
      symbols.push(makeSymbol(m[1], kind, path, i + 1, lines[i]));
    }
    depth += braceDelta(raw);
    updateBraceScopes(scopes, depth);
  }
  return symbols;
}

function extractGoSymbols(path: string, content: string): IndexedSymbol[] {
  const symbols: IndexedSymbol[] = [];
  const lines = content.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const raw = stripLineComment(lines[i]);
    let m: RegExpExecArray | null;
    if ((m = /^func\s+(?:\(\s*\w*\s*\*?([A-Za-z_]\w*)(?:\[[^\]]*\])?\s*\)\s*)?([A-Za-z_]\w*)\s*(?:\[[^\]]*\])?\s*\(/.exec(raw))) {
      if (m[1]) symbols.push(makeSymbol(m[2], 'method', path, i + 1, lines[i], m[1]));
      else symbols.push(makeSymbol(m[2], 'function', path, i + 1, lines[i]));
    } else if ((m = /^type\s+([A-Za-z_]\w*)\s+(struct|interface)\b/.exec(raw))) {
      symbols.push(makeSymbol(m[1], m[2] as SymbolKind, path, i + 1, lines[i]));
    } else if ((m = /^type\s+([A-Za-z_]\w*)\b/.exec(raw))) {
      symbols.push(makeSymbol(m[1], 'type', path, i + 1, lines[i]));
    } else if ((m = /^(?:var|const)\s+([A-Za-z_]\w*)/.exec(raw))) {
      const kind: SymbolKind = raw.startsWith('const') ? 'constant' : 'variable';
      symbols.push(makeSymbol(m[1], kind, path, i + 1, lines[i]));
    }
  }
  return symbols;
}

function extractJavaLikeSymbols(path: string, content: string, flavor: 'java' | 'csharp' | 'cpp', language: string): IndexedSymbol[] {
  const symbols: IndexedSymbol[] = [];
  const lines = content.split('\n');
  const scopes: BraceScope[] = [];
  let depth = 0;
  const classRe = flavor === 'cpp'
    ? /^\s*(class|struct|enum(?:\s+class)?|namespace)\s+([A-Za-z_]\w*)(?:\s*:[^{]+)?\s*\{?/
    : /^\s*(?:(?:public|private|protected|internal|abstract|sealed|static|final|partial|export)\s+)*(class|interface|enum|record|struct)\s+([A-Za-z_]\w*)/;
  const methodRe = flavor === 'java'
    ? /^\s*(?:(?:public|private|protected|static|final|abstract|synchronized|native|default|strictfp)\s+)*(?:<[^>]+>\s+)?(?:[\w.\[\]<>?,]+\s+)+([A-Za-z_]\w*)\s*\([^;]*\)\s*(?:throws [\w.,\s]+)?\{/
    : flavor === 'csharp'
      ? /^\s*(?:(?:public|private|protected|internal|static|virtual|override|abstract|sealed|async|extern|unsafe|new|readonly|partial)\s+)*(?:[\w<>\[\]?.,]+\s+)?([A-Za-z_]\w*)\s*(?:<[^>]*>)?\s*\([^;]*\)\s*(?:where\s+[^{]+)?(?:\{|=>)/
      : /^[\w\s\*&:<>,~]+\b([A-Za-z_]\w*)\s*\([^;{}]*\)\s*(?:const\s*)?(?:noexcept\s*)?\{/;

  for (let i = 0; i < lines.length; i++) {
    const raw = stripLineComment(lines[i]);
    const trimmed = raw.trim();
    if (!trimmed) {
      updateBraceScopes(scopes, depth);
      continue;
    }
    const top = scopes[scopes.length - 1];
    const inScopeBody = !!top && top.bodyDepth !== null && depth === top.bodyDepth;
    let m: RegExpExecArray | null;
    if ((m = classRe.exec(raw))) {
      const keyword = m[1].split(/\s+/)[0];
      const name = m[2];
      let kind: SymbolKind = 'class';
      if (keyword === 'struct') kind = 'struct';
      else if (keyword === 'enum') kind = 'enum';
      else if (keyword === 'interface') kind = 'interface';
      else if (keyword === 'namespace') kind = 'namespace';
      else if (keyword === 'record') kind = 'class';
      symbols.push(makeSymbol(name, kind, path, i + 1, lines[i]));
      if (keyword !== 'enum' || flavor === 'cpp') scopes.push({ name, declDepth: depth, bodyDepth: null, kind: 'class' });
    } else if (flavor === 'cpp' && depth === 0 && (m = /^\s*(?:typedef\s+)?(?:struct\s+)?\w[\w\s\*]*\s+(?:typedef\s+)?([A-Za-z_]\w*)\s*;/.exec(raw)) && /typedef/.test(trimmed)) {
      symbols.push(makeSymbol(m[1], 'type', path, i + 1, lines[i]));
    } else if (inScopeBody && methodRe.test(raw)) {
      m = methodRe.exec(raw);
      if (m && !CONTROL_KEYWORDS.has(m[1])) {
        const name = m[1];
        const kind: SymbolKind = name === top!.name ? 'method' : 'method';
        symbols.push(makeSymbol(name, kind, path, i + 1, lines[i], top!.name));
      }
    } else if (flavor === 'cpp' && depth === 0 && methodRe.test(raw)) {
      m = methodRe.exec(raw);
      if (m && !CONTROL_KEYWORDS.has(m[1])) symbols.push(makeSymbol(m[1], 'function', path, i + 1, lines[i]));
    }
    depth += braceDelta(raw);
    updateBraceScopes(scopes, depth);
  }
  void language;
  return symbols;
}

function extractPhpSymbols(path: string, content: string): IndexedSymbol[] {
  const symbols: IndexedSymbol[] = [];
  const lines = content.split('\n');
  const stack: Array<{ name: string; indent: number }> = [];
  for (let i = 0; i < lines.length; i++) {
    const line = stripLineComment(lines[i]);
    if (!line.trim()) continue;
    const indent = line.search(/\S/);
    while (stack.length && indent <= stack[stack.length - 1].indent) stack.pop();
    let m: RegExpExecArray | null;
    if ((m = /^\s*(?:abstract\s+|final\s+|readonly\s+)?class\s+([A-Za-z_]\w*)/.exec(line))) {
      symbols.push(makeSymbol(m[1], 'class', path, i + 1, lines[i]));
      stack.push({ name: m[1], indent });
    } else if ((m = /^\s*interface\s+([A-Za-z_]\w*)/.exec(line))) {
      symbols.push(makeSymbol(m[1], 'interface', path, i + 1, lines[i]));
      stack.push({ name: m[1], indent });
    } else if ((m = /^\s*trait\s+([A-Za-z_]\w*)/.exec(line))) {
      symbols.push(makeSymbol(m[1], 'trait', path, i + 1, lines[i]));
      stack.push({ name: m[1], indent });
    } else if ((m = /^\s*(?:namespace)\s+([\w\\]+)/.exec(line))) {
      symbols.push(makeSymbol(m[1], 'namespace', path, i + 1, lines[i]));
    } else if ((m = /^\s*(?:(?:public|private|protected|static|abstract|final)\s+)*function\s+&?\s*([A-Za-z_]\w*)\s*\(/.exec(line))) {
      const container = stack.length ? stack[stack.length - 1].name : undefined;
      symbols.push(makeSymbol(m[1], container ? 'method' : 'function', path, i + 1, lines[i], container));
    }
  }
  return symbols;
}

function extractRubySymbols(path: string, content: string): IndexedSymbol[] {
  const symbols: IndexedSymbol[] = [];
  const lines = content.split('\n');
  const stack: Array<{ name: string; indent: number }> = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].replace(/#.*$/, '');
    if (!line.trim()) continue;
    const indent = line.search(/\S/);
    if (/^\s*end\b/.test(line)) {
      while (stack.length && indent <= stack[stack.length - 1].indent) stack.pop();
      continue;
    }
    while (stack.length && indent <= stack[stack.length - 1].indent && /^\s*(class|module)\b/.test(line) === false) {
      // Only pop for new definitions at same/shallower indentation; keep simple.
      break;
    }
    let m: RegExpExecArray | null;
    if ((m = /^\s*class\s+([A-Za-z_][\w:]*)/.exec(line))) {
      symbols.push(makeSymbol(m[1], 'class', path, i + 1, lines[i]));
      stack.push({ name: m[1], indent });
    } else if ((m = /^\s*module\s+([A-Za-z_][\w:]*)/.exec(line))) {
      symbols.push(makeSymbol(m[1], 'module', path, i + 1, lines[i]));
      stack.push({ name: m[1], indent });
    } else if ((m = /^\s*def\s+(?:self\.)?([A-Za-z_]\w*[!?=]?)/.exec(line))) {
      const container = stack.length && indent > stack[stack.length - 1].indent ? stack[stack.length - 1].name : undefined;
      symbols.push(makeSymbol(m[1], container ? 'method' : 'function', path, i + 1, lines[i], container));
    }
  }
  return symbols;
}

function extractMarkdownSymbols(path: string, content: string): IndexedSymbol[] {
  const symbols: IndexedSymbol[] = [];
  const lines = content.split('\n');
  let inFence = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*(```|~~~)/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const m = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    if (m) symbols.push(makeSymbol(m[2], 'heading', path, i + 1, line));
  }
  return symbols;
}

export function extractSymbols(path: string, content: string, language?: string): IndexedSymbol[] {
  const lang = language ?? languageFromPath(path);
  switch (lang) {
    case 'typescript':
    case 'javascript':
      return extractTsSymbols(path, content);
    case 'python':
      return extractPythonSymbols(path, content);
    case 'rust':
      return extractRustSymbols(path, content);
    case 'go':
      return extractGoSymbols(path, content);
    case 'java':
      return extractJavaLikeSymbols(path, content, 'java', lang);
    case 'csharp':
      return extractJavaLikeSymbols(path, content, 'csharp', lang);
    case 'c':
    case 'cpp':
      return extractJavaLikeSymbols(path, content, 'cpp', lang);
    case 'php':
      return extractPhpSymbols(path, content);
    case 'ruby':
      return extractRubySymbols(path, content);
    case 'markdown':
      return extractMarkdownSymbols(path, content);
    default:
      return [];
  }
}

/* ------------------------------------------------------------------ */
/* Import extraction                                                   */
/* ------------------------------------------------------------------ */

export function extractImports(path: string, content: string, language?: string): ImportRef[] {
  const lang = language ?? languageFromPath(path);
  const refs: ImportRef[] = [];
  const seen = new Set<string>();
  const add = (specifier: string, index: number) => {
    const key = `${index}:${specifier}`;
    if (!specifier || seen.has(key)) return;
    seen.add(key);
    refs.push({ specifier, line: lineNumberAt(content, index) });
  };

  if (lang === 'typescript' || lang === 'javascript') {
    const patterns = [
      /(?:^|\n)\s*(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/g,
      /\brequire\(\s*['"]([^'"]+)['"]\s*\)/g,
      /\bimport\(\s*['"]([^'"]+)['"]\s*\)/g,
    ];
    for (const re of patterns) {
      let m: RegExpExecArray | null;
      while ((m = re.exec(content))) add(m[1], m.index);
    }
  } else if (lang === 'python') {
    let m: RegExpExecArray | null;
    const fromRe = /^[ \t]*from[ \t]+(\.*[\w.]*)[ \t]+import[ \t]+/gm;
    while ((m = fromRe.exec(content))) add(m[1], m.index);
    const importRe = /^[ \t]*import[ \t]+([\w.]+(?:[ \t]*,[ \t]*[\w.]+)*)/gm;
    while ((m = importRe.exec(content))) {
      for (const part of m[1].split(',')) add(part.trim(), m.index);
    }
  } else if (lang === 'rust') {
    let m: RegExpExecArray | null;
    const useRe = /^[ \t]*(?:pub(?:\([^)]*\))?[ \t]+)?use[ \t]+([^;]+);/gm;
    while ((m = useRe.exec(content))) {
      const raw = m[1].trim().replace(/^::/, '');
      const head = raw.split('::').slice(0, 3).join('::');
      add(head.replace(/[{}*]/g, ''), m.index);
    }
    const modRe = /^[ \t]*(?:pub(?:\([^)]*\))?[ \t]+)?mod[ \t]+([A-Za-z_]\w*)[ \t]*;/gm;
    while ((m = modRe.exec(content))) add(`self::${m[1]}`, m.index);
  } else if (lang === 'go') {
    let m: RegExpExecArray | null;
    const blockRe = /\bimport\s*\(([\s\S]*?)\)/g;
    while ((m = blockRe.exec(content))) {
      const base = m.index;
      const inner = m[1];
      const strRe = /"([^"]+)"/g;
      let s: RegExpExecArray | null;
      while ((s = strRe.exec(inner))) add(s[1], base + (m[0].indexOf(inner) > 0 ? m[0].indexOf(inner) : 0) + s.index);
    }
    const singleRe = /^[ \t]*import[ \t]+(?:[\w.]+[ \t]+)?"([^"]+)"/gm;
    while ((m = singleRe.exec(content))) add(m[1], m.index);
  } else if (lang === 'c' || lang === 'cpp') {
    let m: RegExpExecArray | null;
    const incRe = /^[ \t]*#include[ \t]+[<"]([^">]+)[">]/gm;
    while ((m = incRe.exec(content))) add(m[1], m.index);
  } else if (lang === 'java') {
    let m: RegExpExecArray | null;
    const re = /^[ \t]*import[ \t]+(?:static[ \t]+)?([\w.*]+)[ \t]*;/gm;
    while ((m = re.exec(content))) add(m[1], m.index);
  } else if (lang === 'csharp') {
    let m: RegExpExecArray | null;
    const re = /^[ \t]*using[ \t]+([\w.]+)[ \t]*;/gm;
    while ((m = re.exec(content))) add(m[1], m.index);
  } else if (lang === 'php') {
    let m: RegExpExecArray | null;
    const re = /(?:require|include)(?:_once)?\s*\(?\s*['"]([^'"]+)['"]/g;
    while ((m = re.exec(content))) add(m[1], m.index);
    const useRe = /^[ \t]*use[ \t]+([\w\\]+)/gm;
    while ((m = useRe.exec(content))) add(m[1], m.index);
  }
  return refs;
}

const TS_EXTENSIONS = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.json', '.vue', '.svelte'];

/** Resolve an import specifier to an indexed file path, when it is a local relative import. */
export function resolveImport(fromPath: string, specifier: string, language: string, fileSet: Set<string>): string | undefined {
  const spec = specifier.trim();
  if (!spec) return undefined;
  const tryCandidates = (bases: string[], exts: string[]): string | undefined => {
    for (const base of bases) {
      if (fileSet.has(base)) return base;
      for (const ext of exts) {
        if (fileSet.has(base + ext)) return base + ext;
      }
      for (const ext of ['.ts', '.tsx', '.js', '.jsx']) {
        if (fileSet.has(`${base}/index${ext}`)) return `${base}/index${ext}`;
      }
      for (const ext of exts) {
        if (fileSet.has(`${base}/__init__${ext}`)) return `${base}/__init__${ext}`;
      }
    }
    return undefined;
  };

  if (language === 'typescript' || language === 'javascript') {
    if (!spec.startsWith('.')) return undefined;
    const base = joinPath(dirname(fromPath), spec);
    return tryCandidates([base, base.replace(/\.(js|mjs|cjs|jsx)$/, '')], TS_EXTENSIONS);
  }
  if (language === 'python') {
    if (!spec.startsWith('.')) return undefined;
    const dots = /^\.+/.exec(spec)?.[0].length ?? 1;
    const rest = spec.slice(dots).replace(/\./g, '/');
    let dir = dirname(fromPath);
    for (let i = 1; i < dots; i++) dir = dirname(dir);
    const base = joinPath(dir, rest);
    return tryCandidates([base], ['.py', '.pyi']);
  }
  if (language === 'rust') {
    if (spec.startsWith('self::')) {
      const base = joinPath(dirname(fromPath), spec.slice(6).replace(/::/g, '/'));
      return tryCandidates([base], ['.rs']);
    }
    if (spec.startsWith('crate::')) {
      const rel = spec.slice(7).replace(/::/g, '/');
      const parts = rel.split('/');
      for (let i = parts.length; i >= 1; i--) {
        const found = tryCandidates([`src/${parts.slice(0, i).join('/')}`, joinPath('src', parts.slice(0, i).join('/'))], ['.rs']);
        if (found) return found;
      }
    }
    return undefined;
  }
  if (language === 'c' || language === 'cpp') {
    return tryCandidates([joinPath(dirname(fromPath), spec), spec], ['']);
  }
  if (language === 'php') {
    if (!spec.startsWith('.')) return undefined;
    return tryCandidates([joinPath(dirname(fromPath), spec)], ['.php']);
  }
  return undefined;
}

/* ------------------------------------------------------------------ */
/* Index                                                               */
/* ------------------------------------------------------------------ */

function isGeneratedOrMinified(content: string): boolean {
  const lines = content.split('\n');
  if (lines.length === 0) return false;
  let longest = 0;
  for (let i = 0; i < Math.min(lines.length, 50); i++) if (lines[i].length > longest) longest = lines[i].length;
  if (longest > 4000) return true;
  if (content.length > 8000 && lines.length < 15 && content.length / lines.length > 600) return true;
  const head = content.slice(0, 600);
  if (/Code generated .* DO NOT EDIT/i.test(head) || /@generated\b/.test(head)) return true;
  return false;
}

export class CodebaseIndex {
  private files = new Map<string, IndexedFile>();
  private chunks = new Map<string, IndexedChunk>();
  private df = new Map<string, number>();
  private options: Required<Omit<CodebaseIndexOptions, 'onProgress' | 'extraIgnores'>> & { extraIgnores: string[] };
  private ignore: (path: string, isDir?: boolean) => boolean = () => false;
  private skipped = { ignored: 0, secret: 0, binary: 0, oversized: 0, generated: 0, unreadable: 0, limit: 0 };
  private builtAt = 0;
  private lastBuildMs: number | undefined;

  constructor(options: CodebaseIndexOptions = {}) {
    this.options = {
      maxFileBytes: options.maxFileBytes ?? 256 * 1024,
      maxFiles: options.maxFiles ?? 8000,
      maxChunks: options.maxChunks ?? 8000,
      chunkLines: options.chunkLines ?? 70,
      chunkOverlap: options.chunkOverlap ?? 10,
      extraIgnores: options.extraIgnores ?? [],
      ignoreFileNames: options.ignoreFileNames ?? ['.gitignore', '.quantzignore'],
    };
    this.ignore = createIgnoreMatcher(this.options.extraIgnores, true);
  }

  /** Build (or rebuild) the index from a file provider. */
  async build(provider: FileProvider, options: CodebaseIndexOptions = {}): Promise<CodebaseStats> {
    const started = Date.now();
    const merged = { ...this.options, ...options };
    this.options = {
      maxFileBytes: merged.maxFileBytes ?? 256 * 1024,
      maxFiles: merged.maxFiles ?? 8000,
      maxChunks: merged.maxChunks ?? 8000,
      chunkLines: merged.chunkLines ?? 70,
      chunkOverlap: merged.chunkOverlap ?? 10,
      extraIgnores: merged.extraIgnores ?? [],
      ignoreFileNames: merged.ignoreFileNames ?? ['.gitignore', '.quantzignore'],
    };
    this.files.clear();
    this.chunks.clear();
    this.df.clear();
    this.skipped = { ignored: 0, secret: 0, binary: 0, oversized: 0, generated: 0, unreadable: 0, limit: 0 };

    const ignorePatterns: string[] = [];
    for (const name of this.options.ignoreFileNames) {
      try {
        const text = await provider.readFile(name);
        ignorePatterns.push(...text.split('\n'));
      } catch {
        // The workspace may not have this ignore file.
      }
    }
    this.ignore = createIgnoreMatcher([...ignorePatterns, ...this.options.extraIgnores], true);

    let entries: FileEntry[] = [];
    try {
      entries = await provider.listFiles();
    } catch {
      entries = [];
    }
    const paths = entries
      .filter((e) => e.type !== 'dir')
      .map((e) => normalizePath(e.path))
      .filter((p) => p && p !== '.git' && !p.startsWith('.git/'))
      .sort();
    const unique = [...new Set(paths)];
    const limited = unique.slice(0, this.options.maxFiles);
    this.skipped.limit = unique.length - limited.length;

    let indexed = 0;
    const concurrency = 8;
    for (let i = 0; i < limited.length; i += concurrency) {
      const batch = limited.slice(i, i + concurrency);
      await Promise.all(
        batch.map(async (path) => {
          if (this.shouldExclude(path)) return;
          let content: string;
          try {
            content = await provider.readFile(path);
          } catch {
            this.skipped.unreadable++;
            return;
          }
          if (typeof content !== 'string') return;
          this.addFileContent(path, content);
          indexed++;
          merged.onProgress?.({ indexed, total: limited.length, path });
        }),
      );
    }
    this.applyImportResolution();
    this.builtAt = Date.now();
    this.lastBuildMs = this.builtAt - started;
    return this.stats();
  }

  private shouldExclude(path: string): boolean {
    const p = normalizePath(path);
    if (isSecretLike(p)) {
      this.skipped.secret++;
      return true;
    }
    if (isBinaryPath(p)) {
      this.skipped.binary++;
      return true;
    }
    if (this.ignore(p, false)) {
      this.skipped.ignored++;
      return true;
    }
    return false;
  }

  private addFileContent(path: string, content: string): boolean {
    const p = normalizePath(path);
    if (isSecretLike(p)) {
      this.skipped.secret++;
      return false;
    }
    if (isBinaryPath(p)) {
      this.skipped.binary++;
      return false;
    }
    if (this.ignore(p, false)) {
      this.skipped.ignored++;
      return false;
    }
    if (content.length > this.options.maxFileBytes) {
      this.skipped.oversized++;
      return false;
    }
    if (isGeneratedOrMinified(content)) {
      this.skipped.generated++;
      return false;
    }
    const language = languageFromPath(p);
    const lines = content.split('\n');
    const symbols = extractSymbols(p, content, language);
    const imports = extractImports(p, content, language);
    const chunkIds: string[] = [];
    const windowSize = Math.max(5, this.options.chunkLines);
    const overlap = Math.max(0, Math.min(windowSize - 1, this.options.chunkOverlap));
    const step = windowSize - overlap;
    for (let start = 0; start < lines.length; start += step) {
      if (this.chunks.size >= this.options.maxChunks) {
        this.skipped.limit++;
        break;
      }
      const end = Math.min(lines.length, start + windowSize);
      const text = lines.slice(start, end).join('\n');
      const id = `${p}#${start + 1}`;
      const tokens = countTokens(text);
      // Path tokens get extra weight so filename matches rank higher.
      for (const token of tokenize(p)) tokens[token] = (tokens[token] ?? 0) + 2;
      let tokenCount = 0;
      for (const count of Object.values(tokens)) tokenCount += count;
      this.chunks.set(id, { id, path: p, startLine: start + 1, endLine: end, text, tokens, tokenCount });
      for (const token of Object.keys(tokens)) this.df.set(token, (this.df.get(token) ?? 0) + 1);
      chunkIds.push(id);
      if (end >= lines.length) break;
    }
    this.files.set(p, {
      path: p,
      language,
      size: content.length,
      lines: lines.length,
      hash: hashContent(content),
      content,
      symbols,
      imports,
      chunkIds,
    });
    return true;
  }

  private removeFileInternal(path: string): boolean {
    const p = normalizePath(path);
    const file = this.files.get(p);
    if (!file) return false;
    for (const chunkId of file.chunkIds) {
      const chunk = this.chunks.get(chunkId);
      if (!chunk) continue;
      for (const token of Object.keys(chunk.tokens)) {
        const next = (this.df.get(token) ?? 1) - 1;
        if (next <= 0) this.df.delete(token);
        else this.df.set(token, next);
      }
      this.chunks.delete(chunkId);
    }
    this.files.delete(p);
    return true;
  }

  /** Incrementally update one file. Pass content = null when the file was deleted. */
  updateFile(path: string, content: string | null): boolean {
    const p = normalizePath(path);
    this.removeFileInternal(p);
    let changed = false;
    if (content !== null) changed = this.addFileContent(p, content);
    this.applyImportResolution();
    return changed;
  }

  removeFile(path: string): boolean {
    return this.updateFile(path, null);
  }

  private applyImportResolution(): void {
    const fileSet = new Set(this.files.keys());
    for (const file of this.files.values()) {
      for (const ref of file.imports) {
        ref.resolved = resolveImport(file.path, ref.specifier, file.language, fileSet);
      }
    }
  }

  has(path: string): boolean {
    return this.files.has(normalizePath(path));
  }

  getFile(path: string): IndexedFile | undefined {
    return this.files.get(normalizePath(path));
  }

  listFiles(): string[] {
    return [...this.files.keys()].sort();
  }

  stats(): CodebaseStats {
    const languages: Record<string, number> = {};
    let symbolCount = 0;
    for (const file of this.files.values()) {
      languages[file.language] = (languages[file.language] ?? 0) + 1;
      symbolCount += file.symbols.length;
    }
    const graph = this.dependencyGraph();
    return {
      files: this.files.size,
      chunks: this.chunks.size,
      symbols: symbolCount,
      languages,
      edges: graph.edges.length,
      externalImports: graph.external.length,
      skipped: { ...this.skipped },
      builtAt: this.builtAt,
      durationMs: this.lastBuildMs,
    };
  }

  /* ---------------------------- Search ---------------------------- */

  search(query: string, opts: SearchOptions = {}): SearchResponse {
    if (!query) return { hits: [], truncated: false, filesScanned: 0 };
    const flags = `${opts.caseSensitive === false ? 'i' : ''}g`;
    const pattern = opts.regex ? query : escapeRegExp(query);
    let re: RegExp;
    try {
      re = new RegExp(pattern, flags);
    } catch (error) {
      throw new Error(`Invalid regular expression: ${(error as Error).message}`);
    }
    const includeMatcher = opts.include ? createIgnoreMatcher([opts.include], false) : null;
    const excludeMatcher = opts.exclude ? createIgnoreMatcher([opts.exclude], false) : null;
    const maxResults = Math.max(1, Math.min(1000, opts.maxResults ?? 50));
    const hits: GrepMatch[] = [];
    let truncated = false;
    let filesScanned = 0;
    const paths = [...this.files.keys()].sort();
    for (const path of paths) {
      if (truncated) break;
      if (opts.path && !(path === opts.path || path.startsWith(`${opts.path.replace(/\/$/, '')}/`))) continue;
      if (includeMatcher && !includeMatcher(path)) continue;
      if (excludeMatcher && excludeMatcher(path)) continue;
      const file = this.files.get(path)!;
      filesScanned++;
      const lines = file.content.split('\n');
      for (let i = 0; i < lines.length; i++) {
        re.lastIndex = 0;
        const m = re.exec(lines[i]);
        if (!m) continue;
        hits.push({ path, line: i + 1, column: m.index + 1, text: truncate(lines[i].trim(), 240, '…') });
        if (hits.length >= maxResults) {
          // Continue scanning the same file to detect whether more matches exist.
          const remaining = lines.slice(i + 1).some((l) => {
            re.lastIndex = 0;
            return re.test(l);
          });
          if (remaining) truncated = true;
          else {
            // Check later files cheaply.
            for (const later of paths.slice(paths.indexOf(path) + 1)) {
              const lf = this.files.get(later);
              if (!lf) continue;
              if (opts.path && !(later === opts.path || later.startsWith(`${opts.path.replace(/\/$/, '')}/`))) continue;
              if (lf.content.length > 2_000_000) continue;
              re.lastIndex = 0;
              if (re.test(lf.content)) {
                truncated = true;
                break;
              }
            }
          }
          return { hits, truncated, filesScanned };
        }
      }
    }
    return { hits, truncated, filesScanned };
  }

  searchSymbols(query: string, opts: { kind?: SymbolKind; limit?: number } = {}): SymbolMatch[] {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    const matches: SymbolMatch[] = [];
    for (const file of this.files.values()) {
      for (const sym of file.symbols) {
        if (opts.kind && sym.kind !== opts.kind) continue;
        const lower = sym.name.toLowerCase();
        let score = 0;
        if (lower === q) score = 100;
        else if (lower.startsWith(q)) score = 80;
        else if (lower.includes(q)) score = 60;
        else if (sym.container && sym.container.toLowerCase().includes(q)) score = 40;
        if (score > 0) {
          matches.push({ name: sym.name, kind: sym.kind, path: sym.path, line: sym.line, column: sym.column, container: sym.container, score });
        }
      }
    }
    matches.sort((a, b) => b.score - a.score || a.name.length - b.name.length || a.name.localeCompare(b.name) || a.path.localeCompare(b.path) || a.line - b.line);
    return matches.slice(0, opts.limit ?? 50);
  }

  symbols(path?: string): IndexedSymbol[] {
    if (path) return this.files.get(normalizePath(path))?.symbols ?? [];
    const all: IndexedSymbol[] = [];
    for (const file of this.files.values()) all.push(...file.symbols);
    return all;
  }

  references(symbol: string, opts: { limit?: number } = {}): ReferenceHit[] {
    const name = symbol.trim();
    if (!name) return [];
    let re: RegExp;
    try {
      re = new RegExp(`\\b${escapeRegExp(name)}\\b`, 'g');
    } catch {
      return [];
    }
    const limit = opts.limit ?? 100;
    const definitions = new Map<string, Set<number>>();
    for (const file of this.files.values()) {
      for (const sym of file.symbols) {
        if (sym.name === name) {
          if (!definitions.has(file.path)) definitions.set(file.path, new Set());
          definitions.get(file.path)!.add(sym.line);
        }
      }
    }
    const hits: ReferenceHit[] = [];
    for (const file of this.files.values()) {
      const lines = file.content.split('\n');
      for (let i = 0; i < lines.length; i++) {
        re.lastIndex = 0;
        const m = re.exec(lines[i]);
        if (!m) continue;
        hits.push({
          path: file.path,
          line: i + 1,
          column: m.index + 1,
          text: truncate(lines[i].trim(), 240, '…'),
          isDefinition: definitions.get(file.path)?.has(i + 1) ?? false,
        });
        if (hits.length >= limit) return hits;
      }
    }
    return hits;
  }

  /* ------------------------- Semantic search ------------------------ */

  private idf(token: string): number {
    const n = this.chunks.size || 1;
    const df = this.df.get(token) ?? 0;
    return Math.log(1 + n / (1 + df));
  }

  semanticSearch(query: string, limit = 12): SemanticHit[] {
    const qCounts: Record<string, number> = {};
    for (const token of tokenize(query)) qCounts[token] = (qCounts[token] ?? 0) + 1;
    const qTokens = Object.keys(qCounts);
    if (!qTokens.length || !this.chunks.size) return [];
    const qWeights = new Map<string, number>();
    let qNormSq = 0;
    for (const token of qTokens) {
      const w = (1 + Math.log(qCounts[token])) * this.idf(token);
      qWeights.set(token, w);
      qNormSq += w * w;
    }
    const qNorm = Math.sqrt(qNormSq);
    const scored: Array<{ chunk: IndexedChunk; score: number }> = [];
    for (const chunk of this.chunks.values()) {
      let dot = 0;
      let cNormSq = 0;
      for (const [token, tf] of Object.entries(chunk.tokens)) {
        const w = (1 + Math.log(tf)) * this.idf(token);
        cNormSq += w * w;
        const qw = qWeights.get(token);
        if (qw) dot += w * qw;
      }
      if (dot <= 0 || cNormSq <= 0) continue;
      const score = dot / (qNorm * Math.sqrt(cNormSq));
      if (score > 0.01) scored.push({ chunk, score });
    }
    scored.sort((a, b) => b.score - a.score || a.chunk.path.localeCompare(b.chunk.path) || a.chunk.startLine - b.chunk.startLine);
    return scored.slice(0, limit).map(({ chunk, score }) => ({
      chunkId: chunk.id,
      path: chunk.path,
      startLine: chunk.startLine,
      endLine: chunk.endLine,
      score: Math.round(score * 1000) / 1000,
      preview: truncate(chunk.text.split('\n').map((l) => l.trim()).filter(Boolean).slice(0, 3).join(' / '), 220, '…'),
    }));
  }

  /* ----------------------- Dependency graph ------------------------ */

  dependencyGraph(): { edges: Array<{ from: string; to: string }>; external: Array<{ from: string; specifier: string }> } {
    const edges: Array<{ from: string; to: string }> = [];
    const external: Array<{ from: string; specifier: string }> = [];
    const seenEdges = new Set<string>();
    const fileSet = new Set(this.files.keys());
    for (const file of this.files.values()) {
      for (const ref of file.imports) {
        const resolved = ref.resolved ?? resolveImport(file.path, ref.specifier, file.language, fileSet);
        if (resolved && resolved !== file.path) {
          const key = `${file.path}->${resolved}`;
          if (!seenEdges.has(key)) {
            seenEdges.add(key);
            edges.push({ from: file.path, to: resolved });
          }
        } else if (!resolved && !ref.specifier.startsWith('.') && !ref.specifier.startsWith('self::')) {
          external.push({ from: file.path, specifier: ref.specifier });
        }
      }
    }
    return { edges, external };
  }

  /** Importers of a file (reverse dependency lookup). */
  importersOf(path: string): string[] {
    const p = normalizePath(path);
    const graph = this.dependencyGraph();
    return [...new Set(graph.edges.filter((e) => e.to === p).map((e) => e.from))].sort();
  }

  /**
   * Select the most relevant files for a query within a token budget. Combines semantic chunk
   * matches, symbol matches and one hop of dependency expansion (imports and importers).
   */
  relevantFiles(query: string, budgetTokens = 8000, opts: { limit?: number } = {}): { files: ContextFile[]; totalTokens: number; truncated: boolean } {
    const candidates = new Map<string, { score: number; reason: ContextFile['reason'] }>();
    // Scores share one 0..100 scale: exact symbol matches (100) outrank semantic matches (< 60),
    // which outrank dependency expansion (0.45x of the file that pulled the dependency in).
    const addCandidate = (path: string, score: number, reason: ContextFile['reason']) => {
      const existing = candidates.get(path);
      if (!existing || score > existing.score) candidates.set(path, { score, reason });
    };

    for (const hit of this.semanticSearch(query, opts.limit ?? 12)) addCandidate(hit.path, hit.score * 60, 'semantic');
    for (const sym of this.searchSymbols(query, { limit: 20 })) addCandidate(sym.path, sym.score, 'symbol');

    // One hop of dependencies around the top 3 files.
    const graph = this.dependencyGraph();
    const topPaths = [...candidates.entries()].sort((a, b) => b[1].score - a[1].score).slice(0, 3).map(([p]) => p);
    for (const top of topPaths) {
      const baseScore = (candidates.get(top)?.score ?? 1) * 0.45;
      for (const edge of graph.edges) {
        if (edge.from === top) addCandidate(edge.to, baseScore, 'dependency');
        else if (edge.to === top) addCandidate(edge.from, baseScore, 'dependency');
      }
    }

    const sorted = [...candidates.entries()].sort((a, b) => b[1].score - a[1].score || a[0].localeCompare(b[0]));
    const files: ContextFile[] = [];
    let used = 0;
    let truncated = false;
    for (const [path, meta] of sorted) {
      const file = this.files.get(path);
      if (!file) continue;
      const remaining = budgetTokens - used;
      if (remaining < 120) {
        truncated = true;
        break;
      }
      const contentTokens = estimateTokens(file.content);
      let content = file.content;
      let wasTruncated = false;
      if (contentTokens > remaining) {
        const maxChars = Math.max(200, remaining * 4);
        content = truncate(file.content, maxChars, '\n… [truncated to fit context budget]');
        wasTruncated = true;
        truncated = true;
      }
      const tokens = estimateTokens(content);
      used += tokens;
      files.push({ path, content, score: Math.round(meta.score * 1000) / 1000, reason: meta.reason, tokens, truncated: wasTruncated || undefined });
    }
    return { files, totalTokens: used, truncated };
  }
}

export { basename };
