/** Small dependency-free helpers shared across Quantz packages. */

export function uid(prefix = ''): string {
  const c = typeof globalThis !== 'undefined' ? (globalThis as { crypto?: Crypto }).crypto : undefined;
  const raw = c && 'randomUUID' in c ? c.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  return prefix ? `${prefix}_${raw.replace(/-/g, '').slice(0, 16)}` : raw;
}

export function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n));
}

export function formatBytes(bytes: number | undefined | null, digits = 1): string {
  if (bytes == null || Number.isNaN(bytes)) return '—';
  if (bytes === 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const value = bytes / Math.pow(1024, i);
  return `${value.toFixed(i === 0 ? 0 : digits)} ${units[i]}`;
}

export function formatDuration(ms: number | undefined): string {
  if (ms == null) return '—';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
  const m = Math.floor(ms / 60_000);
  const s = Math.round((ms % 60_000) / 1000);
  return `${m}m ${s}s`;
}

export function formatRelativeTime(timestamp: number | string | undefined, now = Date.now()): string {
  if (!timestamp) return '—';
  const t = typeof timestamp === 'string' ? Date.parse(timestamp) : timestamp;
  if (Number.isNaN(t)) return '—';
  const diff = Math.max(0, now - t);
  const s = Math.floor(diff / 1000);
  if (s < 45) return 'just now';
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.floor(h / 24);
  if (d < 30) return `${d}d ago`;
  return new Date(t).toLocaleDateString();
}

/** Rough token estimate (~4 chars per token for code/English). Used for context budgeting. */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  return Math.ceil(text.length / 4);
}

export function normalizePath(path: string): string {
  const parts: string[] = [];
  for (const part of path.replace(/\\/g, '/').split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') parts.pop();
    else parts.push(part);
  }
  return parts.join('/');
}

export function joinPath(base: string, rel: string): string {
  if (!base) return normalizePath(rel);
  if (/^([a-zA-Z]:)?[\\/]/.test(rel)) return rel.replace(/\\/g, '/');
  return normalizePath(`${base.replace(/\\/g, '/')}/${rel}`);
}

export function dirname(path: string): string {
  const p = normalizePath(path);
  const i = p.lastIndexOf('/');
  return i === -1 ? '' : p.slice(0, i);
}

export function basename(path: string): string {
  const p = normalizePath(path);
  const i = p.lastIndexOf('/');
  return i === -1 ? p : p.slice(i + 1);
}

export function extname(path: string): string {
  const b = basename(path);
  const i = b.lastIndexOf('.');
  return i <= 0 ? '' : b.slice(i + 1).toLowerCase();
}

const LANGUAGE_BY_EXT: Record<string, string> = {
  ts: 'typescript', tsx: 'typescript', mts: 'typescript', cts: 'typescript',
  js: 'javascript', jsx: 'javascript', mjs: 'javascript', cjs: 'javascript',
  py: 'python', pyi: 'python',
  rs: 'rust',
  c: 'c', h: 'c',
  cpp: 'cpp', cc: 'cpp', cxx: 'cpp', hpp: 'cpp', hh: 'cpp',
  cs: 'csharp',
  go: 'go',
  java: 'java',
  kt: 'kotlin', kts: 'kotlin',
  html: 'html', htm: 'html', vue: 'html', svelte: 'html',
  css: 'css', scss: 'scss', less: 'less',
  php: 'php',
  sql: 'sql',
  lua: 'lua',
  sh: 'shell', bash: 'shell', zsh: 'shell',
  ps1: 'powershell', psm1: 'powershell',
  asm: 'asm', s: 'asm', nasm: 'asm',
  md: 'markdown', mdx: 'markdown', markdown: 'markdown',
  yml: 'yaml', yaml: 'yaml',
  json: 'json', jsonc: 'json',
  toml: 'toml',
  xml: 'xml', svg: 'xml',
  dockerfile: 'dockerfile',
  swift: 'swift', rb: 'ruby', dart: 'dart', scala: 'scala', r: 'r',
  ini: 'ini', conf: 'ini', env: 'ini',
  txt: 'plaintext',
};

/** Map a file path to a Monaco language id. */
export function languageFromPath(path: string): string {
  const b = basename(path).toLowerCase();
  if (b === 'dockerfile') return 'dockerfile';
  if (b === 'makefile') return 'makefile';
  if (b === 'cargo.toml') return 'toml';
  return LANGUAGE_BY_EXT[extname(b)] ?? 'plaintext';
}

export function isTextLanguage(language: string): boolean {
  return language !== 'binary';
}

const BINARY_EXTS = new Set([
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'ico', 'bmp', 'tiff', 'pdf', 'zip', 'gz', 'tgz', 'bz2', 'xz', '7z', 'rar',
  'exe', 'dll', 'so', 'dylib', 'bin', 'o', 'a', 'class', 'jar', 'wasm', 'gguf', 'ggml', 'safetensors', 'pt', 'pth', 'onnx',
  'mp3', 'mp4', 'mov', 'avi', 'mkv', 'wav', 'ogg', 'woff', 'woff2', 'ttf', 'otf', 'eot', 'sqlite', 'db', 'node', 'icns', 'dmg', 'msi', 'deb', 'rpm', 'appimage',
]);

export function isBinaryPath(path: string): boolean {
  return BINARY_EXTS.has(extname(path));
}

/** File names / patterns that often hold secrets. These are excluded from AI context and indexing. */
const SECRET_PATTERNS: RegExp[] = [
  /(^|\/)\.env(\..+)?$/i,
  /(^|\/)\.env\.example$/i,
  /\.(pem|key|p12|pfx|keystore|jks|crt)$/i,
  /(^|\/)id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$/i,
  /(^|\/)\.npmrc$/i,
  /(^|\/)\.netrc$/i,
  /(^|\/)\.pypirc$/i,
  /(^|\/)credentials(\.json)?$/i,
  /(^|\/)secrets?\.(json|ya?ml|toml|txt)$/i,
  /(^|\/)service[-_]?account[^/]*\.json$/i,
  /(^|\/)\.aws\/credentials$/i,
  /(^|\/)\.ssh\//i,
];

export function isSecretPath(path: string): boolean {
  const p = normalizePath(path);
  // .env.example is safe to read (it should only contain names).
  if (/\.env\.example$/i.test(p) || /\.env\.sample$/i.test(p)) return false;
  return SECRET_PATTERNS.some((re) => re.test(p));
}

/** Scan text for high-confidence credential values so they can be redacted before reaching an AI model. */
const SECRET_VALUE_PATTERNS: RegExp[] = [
  /\b(sk-[A-Za-z0-9_-]{16,})\b/g, // OpenAI / Anthropic style
  /\b(gh[pousr]_[A-Za-z0-9]{20,})\b/g, // GitHub tokens
  /\b(github_pat_[A-Za-z0-9_]{20,})\b/g,
  /\b(AKIA[0-9A-Z]{16})\b/g, // AWS access key id
  /\b(xox[baprs]-[A-Za-z0-9-]{10,})\b/g, // Slack
  /\b(hf_[A-Za-z0-9]{20,})\b/g, // Hugging Face
  /\b(AIza[0-9A-Za-z_-]{30,})\b/g, // Google API key
  /\b(gsk_[A-Za-z0-9]{20,})\b/g, // Groq
  /\b(csk-[A-Za-z0-9]{20,})\b/g, // Cerebras
  /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----[\s\S]+?-----END (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/g,
];

export function redactSecrets(text: string): { text: string; redacted: number } {
  let redacted = 0;
  let out = text;
  for (const re of SECRET_VALUE_PATTERNS) {
    out = out.replace(re, () => {
      redacted += 1;
      return '[REDACTED_SECRET]';
    });
  }
  return { text: out, redacted };
}

export function containsSecretValue(text: string): boolean {
  return SECRET_VALUE_PATTERNS.some((re) => {
    re.lastIndex = 0;
    return re.test(text);
  });
}

/* ------------------------------------------------------------------ */
/* Ignore matching (.gitignore + .quantzignore)                        */
/* ------------------------------------------------------------------ */

export const DEFAULT_IGNORES = [
  '.git/', 'node_modules/', 'dist/', 'build/', 'out/', 'target/', 'coverage/', '.next/', '.nuxt/', '.turbo/',
  '.cache/', '.vercel/', '.idea/', '.vscode/', '__pycache__/', '.venv/', 'venv/', 'vendor/', 'bin/', 'obj/',
  '.quantz/', '*.min.js', '*.map', '*.lock', 'package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', '*.log',
];

interface IgnoreRule {
  re: RegExp;
  negated: boolean;
  dirOnly: boolean;
}

function globToRegExpSource(glob: string): string {
  let out = '';
  let i = 0;
  while (i < glob.length) {
    const ch = glob[i];
    if (ch === '*') {
      if (glob[i + 1] === '*') {
        // ** matches across directories
        if (glob[i + 2] === '/') {
          out += '(?:.*/)?';
          i += 3;
          continue;
        }
        out += '.*';
        i += 2;
        continue;
      }
      out += '[^/]*';
      i += 1;
      continue;
    }
    if (ch === '?') {
      out += '[^/]';
      i += 1;
      continue;
    }
    if (ch === '[') {
      const end = glob.indexOf(']', i + 1);
      if (end !== -1) {
        out += glob.slice(i, end + 1);
        i = end + 1;
        continue;
      }
    }
    out += ch.replace(/[.+^${}()|\\]/g, '\\$&');
    i += 1;
  }
  return out;
}

/**
 * Build a matcher from gitignore-style patterns.
 * Supports comments, negation (!), directory-only patterns (trailing /), anchored patterns (leading /),
 * and * / ** / ? globs.
 */
export function createIgnoreMatcher(patterns: string[], extraDefaults = true): (path: string, isDir?: boolean) => boolean {
  const all = [...(extraDefaults ? DEFAULT_IGNORES : []), ...patterns];
  const rules: IgnoreRule[] = [];
  for (const rawLine of all) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    let negated = false;
    let pattern = line;
    if (pattern.startsWith('!')) {
      negated = true;
      pattern = pattern.slice(1);
    }
    const dirOnly = pattern.endsWith('/');
    if (dirOnly) pattern = pattern.slice(0, -1);
    const anchored = pattern.startsWith('/');
    if (anchored) pattern = pattern.slice(1);
    if (!pattern) continue;
    const hasSlash = pattern.includes('/');
    let source: string;
    if (anchored || hasSlash) {
      source = `^${globToRegExpSource(pattern)}(?:/.*)?$`;
    } else {
      source = `(?:^|/)${globToRegExpSource(pattern)}(?:/.*)?$`;
    }
    try {
      rules.push({ re: new RegExp(source), negated, dirOnly });
    } catch {
      // Ignore malformed patterns instead of breaking indexing.
    }
  }
  return (path: string, isDir = false) => {
    const p = normalizePath(path);
    let ignored = false;
    for (const rule of rules) {
      if (rule.dirOnly && !isDir && !rule.re.source.startsWith('^') && !p.includes('/')) continue;
      if (rule.re.test(p)) ignored = !rule.negated;
    }
    // A file is also ignored when any parent directory is ignored.
    if (!ignored) {
      const parts = p.split('/');
      for (let i = 1; i < parts.length; i++) {
        const prefix = parts.slice(0, i).join('/');
        let dirIgnored = false;
        for (const rule of rules) {
          if (rule.re.test(prefix)) dirIgnored = !rule.negated;
        }
        if (dirIgnored) {
          ignored = true;
          break;
        }
      }
    }
    return ignored;
  };
}

/* ------------------------------------------------------------------ */
/* Misc                                                                */
/* ------------------------------------------------------------------ */

export function safeJsonParse<T>(text: string, fallback: T): T {
  try {
    return JSON.parse(text) as T;
  } catch {
    return fallback;
  }
}

// eslint-disable-next-line no-control-regex
const ANSI_RE = /\u001B\[[0-?]*[ -/]*[@-~]|\u001B\][^\u0007]*(?:\u0007|\u001B\\)/g;

export function stripAnsi(text: string): string {
  return text.replace(ANSI_RE, '');
}

export function truncate(text: string, maxChars: number, note = '\n… [truncated]'): string {
  if (text.length <= maxChars) return text;
  return text.slice(0, Math.max(0, maxChars - note.length)) + note;
}

export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new DOMException('Aborted', 'AbortError'));
    const t = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/** Retry with exponential backoff for transient failures. Respects AbortSignal and Retry-After. */
export async function withRetry<T>(
  fn: (attempt: number) => Promise<T>,
  opts: { retries?: number; baseDelayMs?: number; signal?: AbortSignal; shouldRetry?: (error: unknown) => boolean } = {},
): Promise<T> {
  const retries = opts.retries ?? 3;
  const base = opts.baseDelayMs ?? 500;
  let lastError: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return await fn(attempt);
    } catch (error) {
      lastError = error;
      if (opts.signal?.aborted) throw error;
      if (attempt === retries) break;
      if (opts.shouldRetry && !opts.shouldRetry(error)) break;
      await sleep(base * Math.pow(2, attempt) + Math.random() * 150, opts.signal);
    }
  }
  throw lastError;
}

export function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError' || (error as { name?: string })?.name === 'AbortError';
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
}
