import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, FileText, Hash, Search, Terminal } from 'lucide-react';
import type { FileEntry } from '@quantz/shared';
import { Kbd, cn } from '@quantz/ui';
import { QZ } from '../lib/context';
import { walkWorkspace } from '../lib/fs';
import { dispatchEditor, getCommands, runCommand, type EditorCommand } from '../lib/commands';
import { openFileFromTree } from '../lib/workspace';
import { useAppStore } from '../state/app-store';

interface PaletteItem {
  key: string;
  title: string;
  subtitle?: string;
  shortcut?: string;
  icon: React.ReactNode;
  run: () => void | Promise<void>;
}

const SYMBOL_RE = /^\s*(?:export\s+)?(?:default\s+)?(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?(function|class|interface|type|enum|struct|impl|trait|const|let|var|def|fn|func|module|namespace)\s+([A-Za-z_$][\w$]*)|^\s*(?:#{1,6})\s+(.+)$/;

function extractSymbols(content: string): Array<{ name: string; kind: string; line: number }> {
  const out: Array<{ name: string; kind: string; line: number }> = [];
  const lines = content.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const m = SYMBOL_RE.exec(lines[i]);
    if (!m) continue;
    if (m[3]) out.push({ name: m[3].trim(), kind: 'heading', line: i + 1 });
    else out.push({ name: m[2], kind: m[1], line: i + 1 });
    if (out.length >= 400) break;
  }
  return out;
}

function fuzzyScore(query: string, text: string): number {
  if (!query) return 1;
  const q = query.toLowerCase();
  const t = text.toLowerCase();
  const direct = t.indexOf(q);
  if (direct >= 0) {
    const base = 1000 - direct;
    return base + (direct === 0 || t[direct - 1] === '/' ? 300 : 0);
  }
  // Subsequence match.
  let qi = 0;
  let score = 0;
  let streak = 0;
  for (let i = 0; i < t.length && qi < q.length; i++) {
    if (t[i] === q[qi]) {
      qi++;
      streak++;
      score += 6 + streak * 2 + (i === 0 || t[i - 1] === '/' || t[i - 1] === '-' || t[i - 1] === '_' || t[i - 1] === '.' ? 8 : 0);
    } else {
      streak = 0;
    }
  }
  if (qi < q.length) return -1;
  return score - Math.floor(t.length / 12);
}

export function CommandPalette() {
  const palette = useAppStore((s) => s.commandPalette);
  const setCommandPalette = useAppStore((s) => s.setCommandPalette);
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const [files, setFiles] = useState<FileEntry[] | null>(null);
  const [loadingFiles, setLoadingFiles] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const commands = useMemo<EditorCommand[]>(() => (palette.open ? getCommands() : []), [palette.open]);

  const close = () => {
    setCommandPalette({ open: false });
    setQuery('');
  };

  useEffect(() => {
    if (!palette.open) return;
    setQuery('');
    setIndex(0);
    const t = window.setTimeout(() => inputRef.current?.focus(), 0);
    return () => window.clearTimeout(t);
  }, [palette.open, palette.mode]);

  // Load workspace files for quick open.
  useEffect(() => {
    if (!palette.open || palette.mode !== 'files') return;
    let cancelled = false;
    const fs = QZ.fs;
    if (!fs) {
      setFiles([]);
      return;
    }
    setLoadingFiles(true);
    walkWorkspace(fs, { maxFiles: 4000 })
      .then((res) => {
        if (!cancelled) setFiles(res.files);
      })
      .catch(() => {
        if (!cancelled) setFiles([]);
      })
      .finally(() => {
        if (!cancelled) setLoadingFiles(false);
      });
    return () => {
      cancelled = true;
    };
  }, [palette.open, palette.mode]);

  const activeTab = useAppStore((s) => s.activeTab);
  const activeContent = useAppStore((s) => (s.activeTab ? s.files[s.activeTab]?.content : undefined));

  const items = useMemo<PaletteItem[]>(() => {
    if (!palette.open) return [];
    const q = query.trim();
    if (palette.mode === 'commands' || (palette.mode === 'files' && q.startsWith('>'))) {
      const needle = palette.mode === 'files' ? q.slice(1).trim() : q;
      return commands
        .map((c) => ({ c, score: fuzzyScore(needle, `${c.category}: ${c.title}`) }))
        .filter((x) => x.score >= 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, 80)
        .map(({ c }) => ({
          key: c.id,
          title: c.title,
          subtitle: c.category,
          shortcut: c.shortcut,
          icon: <Terminal size={13} className="text-faint" />,
          run: () => runCommand(c.id),
        }));
    }
    if (palette.mode === 'symbols') {
      const syms = extractSymbols(activeContent ?? '');
      return syms
        .map((s) => ({ s, score: fuzzyScore(q, s.name) }))
        .filter((x) => x.score >= 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, 60)
        .map(({ s }) => ({
          key: `${s.line}:${s.name}`,
          title: s.name,
          subtitle: `line ${s.line} · ${s.kind}`,
          icon: <Hash size={13} className="text-faint" />,
          run: () => dispatchEditor('revealLine', { line: s.line }),
        }));
    }
    // Quick open files
    const list = files ?? [];
    if (!q && list.length) {
      return list.slice(0, 60).map((f) => ({
        key: f.path,
        title: f.name,
        subtitle: f.path,
        icon: <FileText size={13} className="text-faint" />,
        run: () => openFileFromTree(f.path, { pinned: true }),
      }));
    }
    return list
      .map((f) => ({ f, score: fuzzyScore(q, f.path) }))
      .filter((x) => x.score >= 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 60)
      .map(({ f }) => ({
        key: f.path,
        title: f.name,
        subtitle: f.path,
        icon: <FileText size={13} className="text-faint" />,
        run: () => openFileFromTree(f.path, { pinned: true }),
      }));
  }, [palette.open, palette.mode, query, commands, files, activeContent]);

  useEffect(() => {
    setIndex(0);
  }, [query, palette.mode]);

  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>(`[data-idx="${index}"]`);
    el?.scrollIntoView({ block: 'nearest' });
  }, [index]);

  if (!palette.open) return null;

  const execute = (item: PaletteItem | undefined) => {
    if (!item) return;
    close();
    setTimeout(() => void item.run(), 0);
  };

  const placeholder =
    palette.mode === 'commands'
      ? 'Type a command name…'
      : palette.mode === 'symbols'
        ? `Go to symbol in ${activeTab ?? 'editor'}…`
        : 'Search files by name (type > for commands)…';

  const emptyText =
    palette.mode === 'symbols'
      ? activeTab
        ? 'No symbols found in this file'
        : 'Open a file to search its symbols'
      : palette.mode === 'files' && !QZ.fs
        ? 'No workspace is open'
        : 'No matches';

  return (
    <div
      className="fixed inset-0 z-[80] flex items-start justify-center bg-black/45 px-4 pt-[9vh]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) close();
      }}
      role="dialog"
      aria-label="Command palette"
    >
      <div className="qz-palette w-full max-w-[620px] overflow-hidden rounded-lg border border-line bg-elevated shadow-menu">
        <div className="flex items-center gap-2 border-b border-line-soft px-3">
          <Search size={14} className="shrink-0 text-faint" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setIndex((i) => Math.min(items.length - 1, i + 1));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setIndex((i) => Math.max(0, i - 1));
              } else if (e.key === 'Enter') {
                e.preventDefault();
                execute(items[index]);
              } else if (e.key === 'Escape') {
                e.preventDefault();
                close();
              } else if (e.key === 'Tab') {
                e.preventDefault();
              }
            }}
            placeholder={placeholder}
            className="h-10 w-full bg-transparent text-sm text-ink outline-none placeholder:text-faint"
            spellCheck={false}
            autoComplete="off"
          />
          {palette.mode === 'files' && loadingFiles && <span className="shrink-0 text-2xs text-faint">Loading files…</span>}
          <Kbd>Esc</Kbd>
        </div>
        <div ref={listRef} className="max-h-[52vh] overflow-y-auto py-1">
          {items.length === 0 ? (
            <div className="px-3 py-6 text-center text-xs text-faint">{emptyText}</div>
          ) : (
            items.map((item, i) => (
              <button
                key={item.key}
                type="button"
                data-idx={i}
                onMouseMove={() => {
                  if (i !== index) setIndex(i);
                }}
                onClick={() => execute(item)}
                className={cn(
                  'flex w-full items-center gap-2.5 px-3 py-1.5 text-left text-sm transition-colors',
                  i === index ? 'bg-active text-ink' : 'text-muted hover:bg-hover hover:text-ink',
                )}
              >
                <span className="shrink-0">{item.icon}</span>
                <span className="flex min-w-0 flex-1 items-baseline gap-2">
                  <span className="truncate text-ink">{item.title}</span>
                  {item.subtitle && <span className="truncate text-2xs text-faint">{item.subtitle}</span>}
                </span>
                {item.shortcut ? <Kbd>{item.shortcut}</Kbd> : i === index ? <ArrowRight size={12} className="text-faint" /> : null}
              </button>
            ))
          )}
        </div>
        {palette.mode !== 'commands' && (
          <div className="flex items-center justify-between border-t border-line-soft px-3 py-1.5 text-2xs text-faint">
            <span>
              {palette.mode === 'files' ? 'Enter to open · type > for commands' : 'Enter to jump to symbol'}
            </span>
            <span className="flex items-center gap-2">
              <span className="flex items-center gap-1">
                <Kbd>↑</Kbd>
                <Kbd>↓</Kbd> navigate
              </span>
              <span className="flex items-center gap-1">
                <Kbd>↵</Kbd> select
              </span>
            </span>
          </div>
        )}
      </div>
    </div>
  );
}
