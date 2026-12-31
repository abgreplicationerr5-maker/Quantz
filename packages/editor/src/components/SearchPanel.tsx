import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronDown, ChevronRight, FileText, RefreshCw, Search, X } from 'lucide-react';
import { Badge, Button, EmptyState, IconButton, Input, Spinner, cn, inputClass } from '@quantz/ui';
import { QZ } from '../lib/context';
import { readTextFileSafe, walkWorkspace } from '../lib/fs';
import { openFileFromTree, openLocalFolder } from '../lib/workspace';
import { useAppStore } from '../state/app-store';

const MAX_MATCHES = 300;

interface SearchMatch {
  line: number;
  column: number;
  text: string;
  matchStart: number;
  matchLength: number;
}

interface FileResult {
  path: string;
  matches: SearchMatch[];
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function globToRegExp(glob: string): RegExp {
  const escaped = glob
    .trim()
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*\//g, '\u0000')
    .replace(/\*\*/g, '\u0001')
    .replace(/\*/g, '[^/]*')
    .replace(/\?/g, '[^/]')
    .replace(/\u0000/g, '(?:.*/)?')
    .replace(/\u0001/g, '.*');
  return new RegExp(`^${escaped}$`);
}

function buildMatcher(patterns: string): ((path: string) => boolean) | null {
  const parts = patterns
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length === 0) return null;
  const regexes = parts.map(globToRegExp);
  return (path: string) => {
    const base = path.split('/').pop() ?? path;
    return regexes.some((re) => re.test(path) || re.test(base));
  };
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function basename(path: string): string {
  return path.split('/').pop() ?? path;
}

function dirname(path: string): string {
  const idx = path.lastIndexOf('/');
  return idx < 0 ? '' : path.slice(0, idx);
}

interface LineSegments {
  before: string;
  match: string;
  after: string;
}

/** Trim long lines to a window around the match while keeping the exact matched text. */
function segmentsFor(match: SearchMatch): LineSegments {
  const { text, matchStart, matchLength } = match;
  const end = Math.min(text.length, matchStart + matchLength);
  const windowStart = Math.max(0, matchStart - 80);
  const windowEnd = Math.min(text.length, end + 160);
  return {
    before: (windowStart > 0 ? '…' : '') + text.slice(windowStart, matchStart),
    match: text.slice(matchStart, end),
    after: text.slice(end, windowEnd) + (windowEnd < text.length ? '…' : ''),
  };
}

export function SearchPanel() {
  const workspaceName = useAppStore((s) => s.workspaceName);
  const workspaceKind = useAppStore((s) => s.workspaceKind);
  const hasFs = QZ.fs != null && workspaceKind !== 'none';

  const [query, setQuery] = useState('');
  const [include, setInclude] = useState('');
  const [exclude, setExclude] = useState('');
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [regex, setRegex] = useState(false);
  const [runTick, setRunTick] = useState(0);

  const [results, setResults] = useState<FileResult[]>([]);
  const [searching, setSearching] = useState(false);
  const [searched, setSearched] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [scanned, setScanned] = useState(0);
  const [totalMatches, setTotalMatches] = useState(0);
  const [truncated, setTruncated] = useState(false);
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());

  const inputRef = useRef<HTMLInputElement>(null);
  const runRef = useRef(0);

  useEffect(() => {
    const onFocusRequest = () => {
      const el = inputRef.current;
      if (!el) return;
      el.focus();
      el.select();
    };
    window.addEventListener('quantz:focus-search', onFocusRequest);
    return () => window.removeEventListener('quantz:focus-search', onFocusRequest);
  }, []);

  useEffect(() => {
    const fs = QZ.fs;
    const trimmed = query.trim();
    const runId = ++runRef.current;

    if (!fs || !hasFs) {
      setResults([]);
      setSearched(false);
      setSearching(false);
      setError(null);
      setScanned(0);
      setTotalMatches(0);
      setTruncated(false);
      return;
    }
    if (!trimmed) {
      setResults([]);
      setSearched(false);
      setSearching(false);
      setError(null);
      setScanned(0);
      setTotalMatches(0);
      setTruncated(false);
      return;
    }

    let pattern: RegExp;
    try {
      pattern = new RegExp(regex ? query : escapeRegExp(query), caseSensitive ? 'g' : 'gi');
    } catch (err) {
      setError(`Invalid regular expression: ${errorText(err)}`);
      setResults([]);
      setSearched(false);
      setSearching(false);
      setTotalMatches(0);
      return;
    }

    setSearching(true);
    setError(null);
    setSearched(false);

    const timer = window.setTimeout(async () => {
      try {
        const includeFn = buildMatcher(include);
        const excludeFn = buildMatcher(exclude);
        const { files, truncated: walkTruncated } = await walkWorkspace(fs, { maxFiles: 3000 });
        if (runRef.current !== runId) return;
        let isTruncated = walkTruncated;
        const candidates = files.filter((file) => {
          if (includeFn && !includeFn(file.path)) return false;
          if (excludeFn && excludeFn(file.path)) return false;
          return true;
        });
        let filesScanned = 0;
        let total = 0;
        const grouped: FileResult[] = [];
        for (const file of candidates) {
          if (runRef.current !== runId) return;
          if (total >= MAX_MATCHES) {
            isTruncated = true;
            break;
          }
          let text: string;
          try {
            const res = await readTextFileSafe(fs, file.path, 256 * 1024);
            text = res.text;
            if (res.truncated) isTruncated = true;
          } catch {
            continue;
          }
          if (runRef.current !== runId) return;
          filesScanned++;
          const lines = text.split('\n');
          const fileMatches: SearchMatch[] = [];
          for (let i = 0; i < lines.length; i++) {
            pattern.lastIndex = 0;
            const m = pattern.exec(lines[i]);
            if (m && m[0].length > 0) {
              fileMatches.push({
                line: i + 1,
                column: m.index + 1,
                text: lines[i],
                matchStart: m.index,
                matchLength: m[0].length,
              });
              total++;
              if (total >= MAX_MATCHES) {
                isTruncated = true;
                break;
              }
            }
          }
          if (fileMatches.length > 0) grouped.push({ path: file.path, matches: fileMatches });
        }
        if (runRef.current !== runId) return;
        setResults(grouped);
        setScanned(filesScanned);
        setTotalMatches(total);
        setTruncated(isTruncated);
        setSearched(true);
        setCollapsed(new Set());
      } catch (err) {
        if (runRef.current !== runId) return;
        setError(`Search failed: ${errorText(err)}`);
        setResults([]);
        setTotalMatches(0);
        setSearched(true);
      } finally {
        if (runRef.current === runId) setSearching(false);
      }
    }, 280);

    return () => {
      window.clearTimeout(timer);
      if (runRef.current === runId) runRef.current++;
    };
  }, [query, include, exclude, caseSensitive, regex, runTick, hasFs, workspaceName, workspaceKind]);

  const clearAll = () => {
    setQuery('');
    setInclude('');
    setExclude('');
    setError(null);
    inputRef.current?.focus();
  };

  const bumpRun = () => {
    if (hasFs) setRunTick((n) => n + 1);
  };

  const toggleGroup = (path: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  const openMatch = async (path: string, line: number, column: number) => {
    await openFileFromTree(path, { pinned: true });
    window.dispatchEvent(new CustomEvent('quantz:editor', { detail: { action: 'revealLine', line, column } }));
  };

  let body: ReactNode;
  if (!hasFs) {
    body = (
      <EmptyState
        icon={<Search className="h-7 w-7" />}
        title="No workspace open"
        description="Open a folder from this computer or connect a cloud environment, then search across its files."
        actions={
          <>
            <Button variant="primary" size="sm" onClick={() => void openLocalFolder()}>
              Open folder
            </Button>
            <Button size="sm" onClick={() => useAppStore.getState().setConnectDialogOpen(true)}>
              Connect environment
            </Button>
          </>
        }
      />
    );
  } else if (!query.trim()) {
    body = (
      <EmptyState
        compact
        icon={<Search className="h-6 w-6" />}
        title="Search the workspace"
        description="Type to search file contents. Use Aa for case sensitivity and .* for regular expressions."
      />
    );
  } else {
    body = (
      <>
        <div className="flex items-center gap-2 border-b border-line-soft px-3 py-1.5 text-[11px] text-faint" aria-live="polite">
          {searching ? (
            <>
              <Spinner className="h-3 w-3" />
              <span>Searching…</span>
            </>
          ) : error ? (
            <span className="text-danger">Search error</span>
          ) : searched ? (
            <span>
              {totalMatches} result{totalMatches === 1 ? '' : 's'} in {scanned} file{scanned === 1 ? '' : 's'}
              {truncated ? ' · result limit reached, refine the search' : ''}
            </span>
          ) : (
            <span>Waiting…</span>
          )}
        </div>

        {error && (
          <div className="mx-2 mt-2 rounded border border-danger/25 bg-danger/10 px-2.5 py-2 text-xs leading-[17px] text-danger">{error}</div>
        )}

        {!searching && searched && !error && results.length === 0 && (
          <EmptyState
            compact
            icon={<Search className="h-6 w-6" />}
            title={`No results for “${query.trim()}”`}
            description="Check the spelling or pattern, or adjust the include and exclude filters."
          />
        )}

        <div className="py-1">
          {results.map((group) => {
            const isCollapsed = collapsed.has(group.path);
            const dir = dirname(group.path);
            return (
              <div key={group.path} className="mb-0.5">
                <button
                  type="button"
                  title={group.path}
                  onClick={() => toggleGroup(group.path)}
                  className="sticky top-0 z-[1] flex w-full items-center gap-1.5 border-b border-line-soft/70 bg-sidebar px-2 py-1 text-left hover:bg-hover"
                  aria-expanded={!isCollapsed}
                >
                  {isCollapsed ? (
                    <ChevronRight className="h-3.5 w-3.5 shrink-0 text-faint" />
                  ) : (
                    <ChevronDown className="h-3.5 w-3.5 shrink-0 text-faint" />
                  )}
                  <FileText className="h-3.5 w-3.5 shrink-0 text-muted" />
                  <span className="min-w-0 flex-1 truncate text-[12px] text-ink">
                    <span className="font-medium">{basename(group.path)}</span>
                    {dir && <span className="ml-1.5 text-[11px] text-faint">{dir}</span>}
                  </span>
                  <Badge tone="neutral">{group.matches.length}</Badge>
                </button>
                {!isCollapsed &&
                  group.matches.map((m) => {
                    const seg = segmentsFor(m);
                    return (
                      <button
                        key={`${m.line}:${m.column}`}
                        type="button"
                        title={`${group.path}:${m.line}:${m.column}`}
                        onClick={() => void openMatch(group.path, m.line, m.column)}
                        className="qz-row flex h-[24px] w-full items-center gap-2 px-2 text-left font-code text-[11.5px] leading-[17px] text-muted hover:bg-hover hover:text-ink"
                      >
                        <span className="w-8 shrink-0 text-right text-[10.5px] text-faint">{m.line}</span>
                        <span className="min-w-0 flex-1 truncate">
                          <span>{seg.before}</span>
                          {seg.match && <mark className="rounded-[2px] bg-accent/25 px-0.5 text-ink">{seg.match}</mark>}
                          <span>{seg.after}</span>
                        </span>
                      </button>
                    );
                  })}
              </div>
            );
          })}
        </div>
        {searching && results.length > 0 && (
          <div className="flex items-center gap-2 px-3 py-2 text-[11px] text-faint">
            <Spinner className="h-3 w-3" /> Updating results…
          </div>
        )}
      </>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col bg-sidebar text-sm">
      <div className="flex h-[35px] shrink-0 items-center justify-between border-b border-line-soft pl-3 pr-1.5">
        <span className="truncate text-[11px] font-semibold uppercase tracking-[0.07em] text-muted">Search</span>
        <div className="flex items-center gap-0.5">
          <IconButton label="Refresh search" size="sm" disabled={!hasFs || !query.trim()} onClick={bumpRun}>
            <RefreshCw className="h-3.5 w-3.5" />
          </IconButton>
          <IconButton label="Clear search" size="sm" disabled={!query && !include && !exclude} onClick={clearAll}>
            <X className="h-3.5 w-3.5" />
          </IconButton>
        </div>
      </div>

      <div className="shrink-0 space-y-1.5 border-b border-line-soft p-2">
        <div className="flex items-center gap-1.5">
          <div className="relative min-w-0 flex-1">
            <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-faint" />
            <input
              ref={inputRef}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.preventDefault();
                  e.stopPropagation();
                  setQuery('');
                } else if (e.key === 'Enter') {
                  e.preventDefault();
                  bumpRun();
                }
              }}
              placeholder="Search"
              spellCheck={false}
              autoComplete="off"
              aria-label="Search text"
              className={cn(inputClass, 'pl-7')}
            />
          </div>
          <button
            type="button"
            aria-pressed={caseSensitive}
            aria-label="Match case"
            title="Match case"
            onClick={() => setCaseSensitive((v) => !v)}
            className={cn(
              'inline-flex h-7 w-7 shrink-0 items-center justify-center rounded border font-code text-[11px] transition-colors duration-fast',
              caseSensitive ? 'border-accent/50 bg-accent/10 text-accent' : 'border-line bg-bg text-muted hover:bg-hover hover:text-ink',
            )}
          >
            Aa
          </button>
          <button
            type="button"
            aria-pressed={regex}
            aria-label="Use regular expression"
            title="Use regular expression"
            onClick={() => setRegex((v) => !v)}
            className={cn(
              'inline-flex h-7 w-7 shrink-0 items-center justify-center rounded border font-code text-[11px] transition-colors duration-fast',
              regex ? 'border-accent/50 bg-accent/10 text-accent' : 'border-line bg-bg text-muted hover:bg-hover hover:text-ink',
            )}
          >
            .*
          </button>
        </div>
        <Input
          value={include}
          onChange={(e) => setInclude(e.target.value)}
          placeholder="files to include (e.g. src/**, *.ts)"
          spellCheck={false}
          autoComplete="off"
          aria-label="Files to include"
          className="h-[26px] font-code text-[11.5px]"
        />
        <Input
          value={exclude}
          onChange={(e) => setExclude(e.target.value)}
          placeholder="files to exclude (e.g. dist/**, *.min.js)"
          spellCheck={false}
          autoComplete="off"
          aria-label="Files to exclude"
          className="h-[26px] font-code text-[11.5px]"
        />
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">{body}</div>
    </div>
  );
}
