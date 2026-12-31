import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AlertCircle, Palette, Puzzle, RefreshCw, Search, Trash2 } from 'lucide-react';
import {
  Badge,
  Button,
  EmptyState,
  IconButton,
  Input,
  SectionTitle,
  Spinner,
  Switch,
  cn,
} from '@quantz/ui';
import {
  OpenVsxClient,
  parseVsix,
  vsCodeThemeToQuantzTheme,
  type OpenVsxExtension,
} from '@quantz/extensions';
import type { CustomTheme } from '@quantz/shared';
import { idbDel, idbGet, idbSet } from '../lib/storage';
import { makeCustomTheme } from '../lib/settings';
import { toast } from '../lib/toast-bridge';
import { useAppStore } from '../state/app-store';

const EXT_KEY = 'extensions';
const BYTES_PREFIX = 'ext:';

interface InstalledExtensionRecord {
  id: string;
  namespace: string;
  name: string;
  displayName: string;
  version: string;
  description?: string;
  downloadCount?: number;
  installedAt: number;
  enabled: boolean;
  sizeBytes: number;
  /** Custom themes contributed by this extension and currently known to the editor. */
  themes: CustomTheme[];
  themeCount: number;
  snippetCount: number;
  /** True when the package declares a JavaScript entry point. Quantz does not execute it. */
  runtimeCode: boolean;
  warnings: string[];
}

let clientSingleton: OpenVsxClient | null = null;

function openVsx(): OpenVsxClient | null {
  if (clientSingleton) return clientSingleton;
  try {
    clientSingleton = new OpenVsxClient({ clientId: 'quantz-editor' });
  } catch {
    clientSingleton = null;
  }
  return clientSingleton;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function formatBytes(bytes?: number | null): string {
  if (bytes == null || !Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  if (unit === 0) return `${Math.round(value)} B`;
  return `${value.toFixed(value >= 100 ? 0 : 1)} ${units[unit]}`;
}

function formatCount(n?: number | null): string {
  if (n == null) return '0';
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

function sortRecords(list: InstalledExtensionRecord[]): InstalledExtensionRecord[] {
  return [...list].sort((a, b) => b.installedAt - a.installedAt);
}

/** Keep customThemes in settings in sync with the enabled extensions that contribute color themes. */
function syncExtensionThemes(records: InstalledExtensionRecord[]): void {
  const store = useAppStore.getState();
  const settings = store.settings;
  const extensionThemes = records.filter((r) => r.enabled).flatMap((r) => r.themes);
  const kept = settings.customThemes.filter((t) => !t.id.startsWith('ext:'));
  const customThemes = [...kept, ...extensionThemes];
  const activeThemeStillExists = !settings.theme.startsWith('ext:') || customThemes.some((t) => t.id === settings.theme);
  store.updateSettings({
    customThemes,
    ...(activeThemeStillExists ? {} : { theme: 'quantz-dark' }),
  });
}

function githubLink(repo: OpenVsxExtension['repository']): string | null {
  if (!repo) return null;
  const raw = typeof repo === 'string' ? repo : repo.url ?? '';
  if (!raw) return null;
  const clean = raw.replace(/^git\+/, '').replace(/\.git$/, '');
  return /^https?:\/\//i.test(clean) ? clean : null;
}

function ExtensionRow({
  ext,
  installed,
  installing,
  error,
  onInstall,
}: {
  ext: OpenVsxExtension;
  installed: InstalledExtensionRecord | undefined;
  installing: boolean;
  error?: string;
  onInstall: () => void;
}) {
  const id = ext.id ?? `${ext.namespace}.${ext.name}`;
  const displayName = ext.displayName || ext.name;
  const sameVersion = installed && installed.version === ext.version;
  const repo = githubLink(ext.repository);
  return (
    <div className="rounded-md border border-line-soft bg-surface/60 p-2.5">
      <div className="flex items-start gap-2">
        <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded border border-line-soft bg-bg font-mono text-[11px] font-semibold text-muted">
          {displayName.slice(0, 1).toUpperCase()}
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
            <span className="truncate text-[12.5px] font-medium text-ink">{displayName}</span>
            <span className="shrink-0 font-mono text-2xs text-faint">v{ext.version}</span>
            {ext.verified && <Badge tone="info">Verified</Badge>}
          </div>
          <div className="mt-0.5 truncate font-mono text-2xs text-faint">
            {ext.namespace}.{ext.name}
          </div>
          {ext.description && <p className="mt-1 line-clamp-2 text-xs leading-[17px] text-muted">{ext.description}</p>}
          <div className="mt-1 flex flex-wrap items-center gap-x-1.5 text-2xs text-faint">
            <span>{formatCount(ext.downloadCount)} downloads</span>
            {ext.license && (
              <>
                <span>·</span>
                <span>{ext.license}</span>
              </>
            )}
            {repo && (
              <>
                <span>·</span>
                <button
                  type="button"
                  className="text-muted underline-offset-2 hover:text-ink hover:underline"
                  onClick={() => window.dispatchEvent(new CustomEvent('quantz:open-external', { detail: { url: repo } }))}
                >
                  Repository
                </button>
              </>
            )}
          </div>
          {error && (
            <div className="mt-1.5 flex items-start gap-1.5 text-xs leading-[17px] text-danger">
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span className="min-w-0 break-words">{error}</span>
            </div>
          )}
        </div>
        <div className="shrink-0">
          {sameVersion && !installing ? (
            <Badge tone="accent">Installed</Badge>
          ) : (
            <Button size="xs" variant={installed ? 'secondary' : 'primary'} loading={installing} disabled={installing} onClick={onInstall} aria-label={`${installed ? 'Update' : 'Install'} ${displayName} (${id})`}>
              {installed ? 'Update' : 'Install'}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}

export function ExtensionsPanel() {
  const activeTheme = useAppStore((s) => s.settings.theme);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<OpenVsxExtension[] | null>(null);
  const [total, setTotal] = useState(0);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);

  const [records, setRecords] = useState<InstalledExtensionRecord[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [installingId, setInstallingId] = useState<string | null>(null);
  const [rowErrors, setRowErrors] = useState<Record<string, string>>({});
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);
  const recordsRef = useRef<InstalledExtensionRecord[]>([]);

  useEffect(() => {
    recordsRef.current = records;
  }, [records]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const stored = await idbGet<InstalledExtensionRecord[]>('kv', EXT_KEY);
      if (cancelled) return;
      if (Array.isArray(stored)) {
        const cleaned = sortRecords(
          stored.filter((r) => r && typeof r.id === 'string' && Array.isArray(r.themes)),
        );
        setRecords(cleaned);
      }
      setLoaded(true);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!confirmRemoveId) return;
    const t = window.setTimeout(() => setConfirmRemoveId(null), 4000);
    return () => window.clearTimeout(t);
  }, [confirmRemoveId]);

  // Debounced Open VSX search.
  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) {
      setResults(null);
      setTotal(0);
      setSearchError(null);
      setSearching(false);
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      setSearching(true);
      setSearchError(null);
      void (async () => {
        try {
          const client = openVsx();
          if (!client) throw new Error('Open VSX search is not available in this environment.');
          const res = await client.search(q, { size: 20, sortBy: 'downloads', sortOrder: 'desc' });
          if (controller.signal.aborted) return;
          setResults(res.extensions);
          setTotal(res.totalSize);
        } catch (error) {
          if (controller.signal.aborted) return;
          setSearchError(errorMessage(error));
          setResults(null);
        } finally {
          if (!controller.signal.aborted) setSearching(false);
        }
      })();
    }, 350);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [query]);

  const installedById = useMemo(() => new Map(records.map((r) => [r.id, r])), [records]);

  const install = async (ext: OpenVsxExtension) => {
    const id = ext.id ?? `${ext.namespace}.${ext.name}`;
    if (installingId) return;
    setInstallingId(id);
    setRowErrors((cur) => ({ ...cur, [id]: '' }));
    try {
      const client = openVsx();
      if (!client) throw new Error('Open VSX downloads are not available in this environment.');
      const { bytes } = await client.downloadVsix(ext.namespace, ext.name, ext.version);
      const parsed = parseVsix(bytes);
      const manifest = parsed.manifest;
      const displayName = manifest.displayName || ext.displayName || manifest.name || ext.name;
      const themes: CustomTheme[] = parsed.themes.map((t, index) => {
        const themeId = `ext:${id}:${t.id ?? index}`;
        const converted = vsCodeThemeToQuantzTheme(t.theme, themeId, t.label);
        return makeCustomTheme(
          themeId,
          `${displayName}: ${converted.label}`,
          converted.type === 'light' ? 'light' : 'dark',
          { ...converted.ui },
        );
      });
      const record: InstalledExtensionRecord = {
        id,
        namespace: ext.namespace,
        name: ext.name,
        displayName,
        version: manifest.version || ext.version,
        description: manifest.description || ext.description,
        downloadCount: ext.downloadCount,
        installedAt: Date.now(),
        enabled: true,
        sizeBytes: bytes.byteLength,
        themes,
        themeCount: parsed.themes.length,
        snippetCount: parsed.snippets.reduce((sum, s) => sum + Object.keys(s.snippets).length, 0),
        runtimeCode: Boolean(manifest.main),
        warnings: parsed.errors,
      };
      await idbSet('kv', `${BYTES_PREFIX}${id}`, bytes);
      const next = sortRecords([...recordsRef.current.filter((r) => r.id !== id), record]);
      await idbSet('kv', EXT_KEY, next);
      setRecords(next);
      syncExtensionThemes(next);
      const parts: string[] = [];
      if (record.themeCount > 0) parts.push(`${record.themeCount} theme${record.themeCount === 1 ? '' : 's'}`);
      if (record.snippetCount > 0) parts.push(`${record.snippetCount} snippet${record.snippetCount === 1 ? '' : 's'}`);
      if (record.warnings.length > 0) {
        toast({
          title: `${displayName} installed with warnings`,
          description: record.warnings.slice(0, 2).join('; '),
          tone: 'warn',
        });
      } else {
        toast({
          title: `${displayName} v${record.version} installed`,
          description: parts.length > 0 ? `${parts.join(' · ')} stored in the package.${record.themeCount > 0 ? ' Themes were added to Settings → Appearance.' : ''}` : `Package saved on this device (${formatBytes(record.sizeBytes)}).`,
          tone: 'success',
        });
      }
    } catch (error) {
      const message = errorMessage(error);
      setRowErrors((cur) => ({ ...cur, [id]: message }));
      toast({ title: `Could not install ${ext.displayName || ext.name}`, description: message, tone: 'error' });
    } finally {
      setInstallingId(null);
    }
  };

  const toggleEnabled = async (record: InstalledExtensionRecord, enabled: boolean) => {
    const next = recordsRef.current.map((r) => (r.id === record.id ? { ...r, enabled } : r));
    setRecords(next);
    await idbSet('kv', EXT_KEY, next);
    syncExtensionThemes(next);
    if (!enabled && useAppStore.getState().settings.theme.startsWith(`ext:${record.id}:`)) {
      toast({ title: `${record.displayName} disabled`, description: 'The active theme from this extension was removed. Switched to Quantz Dark.', tone: 'info' });
    }
  };

  const uninstall = async (record: InstalledExtensionRecord) => {
    if (confirmRemoveId !== record.id) {
      setConfirmRemoveId(record.id);
      return;
    }
    setConfirmRemoveId(null);
    setRemovingId(record.id);
    try {
      await idbDel('kv', `${BYTES_PREFIX}${record.id}`);
      const next = recordsRef.current.filter((r) => r.id !== record.id);
      await idbSet('kv', EXT_KEY, next);
      setRecords(next);
      syncExtensionThemes(next);
      toast({ title: `${record.displayName} uninstalled`, tone: 'info' });
    } catch (error) {
      toast({ title: 'Could not uninstall extension', description: errorMessage(error), tone: 'error' });
    } finally {
      setRemovingId(null);
    }
  };

  let body: ReactNode;
  if (query.trim().length < 2) {
    body = (
      <div className="rounded border border-dashed border-line px-2.5 py-2.5 text-xs leading-[18px] text-faint">
        Type at least two characters to search the Open VSX registry. Results are live from open-vsx.org.
      </div>
    );
  } else if (searching && !results) {
    body = (
      <div className="flex items-center gap-2 rounded border border-line-soft bg-surface/60 px-2 py-2.5 text-xs text-muted">
        <Spinner className="h-3.5 w-3.5" />
        Searching Open VSX…
      </div>
    );
  } else if (searchError) {
    body = (
      <div className="flex items-start gap-1.5 rounded border border-danger/25 bg-danger/10 px-2 py-1.5 text-xs leading-[17px] text-danger">
        <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
        <span className="min-w-0 break-words">{searchError}</span>
      </div>
    );
  } else if (results) {
    body =
      results.length === 0 ? (
        <div className="text-xs leading-[18px] text-faint">
          No extensions found for “{query.trim()}”.
        </div>
      ) : (
        <>
          <div className="flex items-center justify-between text-2xs text-faint">
            <span>
              {results.length} of {formatCount(total)} results
            </span>
            {searching && <Spinner className="h-3 w-3" />}
          </div>
          <div className="space-y-2">
            {results.map((ext) => {
              const id = ext.id ?? `${ext.namespace}.${ext.name}`;
              return (
                <ExtensionRow
                  key={id}
                  ext={ext}
                  installed={installedById.get(id)}
                  installing={installingId === id}
                  error={rowErrors[id] || undefined}
                  onInstall={() => void install(ext)}
                />
              );
            })}
          </div>
        </>
      );
  } else {
    body = <div className="text-xs text-faint">No results yet.</div>;
  }

  return (
    <div className="flex h-full min-h-0 flex-col bg-sidebar text-sm">
      <div className="flex h-[35px] shrink-0 items-center justify-between border-b border-line-soft px-3">
        <span className="text-[11px] font-semibold uppercase tracking-[0.07em] text-faint">Extensions</span>
        <IconButton
          label="Clear search"
          size="sm"
          disabled={!query}
          onClick={() => {
            setQuery('');
            setRowErrors({});
          }}
        >
          <RefreshCw className="h-3.5 w-3.5" />
        </IconButton>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <section className="border-b border-line-soft pb-1">
          <div className="px-3 pb-1 pt-2.5 text-xs leading-[18px] text-muted">
            Search the Open VSX registry for VS Code-compatible extensions. Packages are downloaded as VSIX archives and stored on this device. Color themes they contribute are registered in Settings → Appearance. Extension JavaScript is not executed.
          </div>
          <div className="px-3 pb-2.5 pt-1.5">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-faint" />
              <Input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search extensions, e.g. material icon theme"
                className="pl-7"
                spellCheck={false}
                autoComplete="off"
              />
            </div>
          </div>
          <div className="space-y-2 px-3 pb-2.5">{body}</div>
        </section>

        <section className="border-b border-line-soft pb-1 last:border-b-0">
          <SectionTitle>Installed ({records.length})</SectionTitle>
          <div className="space-y-2 px-3 pb-2.5">
            {!loaded ? (
              <div className="flex items-center gap-2 text-xs text-muted">
                <Spinner className="h-3.5 w-3.5" />
                Loading installed extensions…
              </div>
            ) : records.length === 0 ? (
              <EmptyState
                compact
                icon={<Puzzle className="h-5 w-5" />}
                title="No extensions installed"
                description="Install a theme or snippet package from Open VSX above. Packages stay on this device."
              />
            ) : (
              records.map((r) => {
                const removing = removingId === r.id;
                const confirming = confirmRemoveId === r.id;
                return (
                  <div key={r.id} className={cn('rounded-md border border-line-soft bg-surface/60 p-2.5', !r.enabled && 'opacity-70')}>
                    <div className="flex items-start gap-2">
                      <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded border border-line-soft bg-bg font-mono text-[11px] font-semibold text-muted">
                        {(r.displayName || r.name).slice(0, 1).toUpperCase()}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                          <span className="truncate text-[12.5px] font-medium text-ink">{r.displayName}</span>
                          <span className="shrink-0 font-mono text-2xs text-faint">v{r.version}</span>
                          {!r.enabled && <Badge tone="outline">Disabled</Badge>}
                        </div>
                        <div className="mt-0.5 truncate font-mono text-2xs text-faint">
                          {r.namespace}.{r.name} · {formatBytes(r.sizeBytes)}
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-x-1.5 text-2xs text-faint">
                          {r.themeCount > 0 ? (
                            <span className="inline-flex items-center gap-1 text-muted">
                              <Palette className="h-3 w-3" />
                              {r.themeCount} color theme{r.themeCount === 1 ? '' : 's'}
                            </span>
                          ) : (
                            <span>No color themes</span>
                          )}
                          {r.snippetCount > 0 && (
                            <>
                              <span>·</span>
                              <span>{r.snippetCount} snippet{r.snippetCount === 1 ? '' : 's'} stored</span>
                            </>
                          )}
                          {r.runtimeCode && (
                            <>
                              <span>·</span>
                              <span title="Quantz stores the package but does not execute extension JavaScript.">runtime code not executed</span>
                            </>
                          )}
                        </div>
                        {r.themes.length > 0 && r.enabled && (
                          <div className="mt-1 flex flex-wrap gap-1">
                            {r.themes.map((t) => (
                              <button
                                key={t.id}
                                type="button"
                                onClick={() => {
                                  useAppStore.getState().updateSettings({ theme: t.id });
                                  toast({ title: `Theme: ${t.name}`, tone: 'info' });
                                }}
                                className={cn(
                                  'rounded border px-1.5 py-px text-2xs transition-colors duration-fast',
                                  activeTheme === t.id
                                    ? 'border-accent/40 bg-accent/10 text-accent'
                                    : 'border-line-soft text-muted hover:bg-hover hover:text-ink',
                                )}
                              >
                                {t.name}
                              </button>
                            ))}
                          </div>
                        )}
                        {r.description && <p className="mt-1 line-clamp-2 text-xs leading-[17px] text-muted">{r.description}</p>}
                        {r.warnings.length > 0 && (
                          <div className="mt-1 text-2xs leading-4 text-warn">{r.warnings.length} package warning{r.warnings.length === 1 ? '' : 's'}: {r.warnings[0]}</div>
                        )}
                        <div className="mt-2 flex flex-wrap items-center gap-2">
                          <label className="flex items-center gap-1.5 text-2xs text-muted">
                            <Switch checked={r.enabled} onChange={(v) => void toggleEnabled(r, v)} label={`Enable ${r.displayName}`} />
                            Enabled
                          </label>
                          <Button size="xs" variant={confirming ? 'danger' : 'ghost'} loading={removing} disabled={removing} onClick={() => void uninstall(r)}>
                            <Trash2 className="h-3 w-3" />
                            {confirming ? 'Click again to uninstall' : 'Uninstall'}
                          </Button>
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
