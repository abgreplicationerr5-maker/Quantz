import { useCallback, useMemo, useState, type KeyboardEvent } from 'react';
import { AlertCircle, Database, Download, Play, Trash2 } from 'lucide-react';
import {
  Badge,
  Button,
  EmptyState,
  Field,
  IconButton,
  Input,
  Kbd,
  SectionTitle,
  Spinner,
  StatusDot,
  cn,
} from '@quantz/ui';
import type { DbQueryResult } from '@quantz/shared';
import { connectionLabel, formatCellValue, formatRowsAsCSV, splitSqlStatements } from '@quantz/database';
import { activeWorker } from '../lib/context';
import { toast } from '../lib/toast-bridge';
import { useAppStore } from '../state/app-store';
import { useEnvStore } from '../state/env-store';

const SESSION_KEY = 'quantz.db.url';
const MAX_ROWS = 500;
const MAX_DISPLAY_ROWS = 200;
const HISTORY_LIMIT = 10;

interface Outcome {
  sql: string;
  result?: DbQueryResult;
  error?: string;
}

function readSessionUrl(): string {
  try {
    return sessionStorage.getItem(SESSION_KEY) ?? '';
  } catch {
    return '';
  }
}

function writeSessionUrl(value: string): void {
  try {
    if (value) sessionStorage.setItem(SESSION_KEY, value);
    else sessionStorage.removeItem(SESSION_KEY);
  } catch {
    // sessionStorage may be unavailable (private mode); the value still lives in memory.
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function oneLine(sql: string, max = 90): string {
  const text = sql.replace(/\s+/g, ' ').trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

export function DatabasePanel() {
  const environments = useEnvStore((s) => s.environments);
  const activeEnvironmentId = useEnvStore((s) => s.activeEnvironmentId);
  const workerEnv =
    environments.find((e) => e.id === activeEnvironmentId && (e.status === 'ready' || e.status === 'connected')) ?? null;

  const [url, setUrlState] = useState<string>(() => readSessionUrl());
  const [sql, setSql] = useState('SELECT 1 AS ok;');
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [outcomes, setOutcomes] = useState<Outcome[]>([]);
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [history, setHistory] = useState<string[]>([]);

  const setUrl = (value: string) => {
    setUrlState(value);
    writeSessionUrl(value);
  };

  const targetLabel = useMemo(() => (url.trim() ? connectionLabel(url) : null), [url]);
  const display = outcomes[selectedIdx] ?? outcomes[outcomes.length - 1] ?? null;
  const result = display?.result ?? null;

  const pushHistory = (text: string) => {
    setHistory((h) => [text, ...h.filter((q) => q !== text)].slice(0, HISTORY_LIMIT));
  };

  const run = useCallback(async () => {
    if (running) return;
    const worker = activeWorker();
    if (!worker) {
      setError('Connect an environment to run SQL. The query is executed by the Quantz worker on that machine.');
      return;
    }
    const connectionUrl = url.trim();
    if (!connectionUrl) {
      setError('Enter a Postgres connection URL first. It is kept in this tab’s session only.');
      return;
    }
    const script = sql.trim();
    if (!script) {
      setError('Write a SQL statement first.');
      return;
    }
    let statements: string[];
    try {
      statements = splitSqlStatements(script);
    } catch (e) {
      setError(errorMessage(e));
      return;
    }
    if (statements.length === 0) {
      setError('No SQL statements found in the editor.');
      return;
    }
    setRunning(true);
    setError(null);
    pushHistory(script);
    const list: Outcome[] = [];
    try {
      for (const stmt of statements) {
        try {
          const res = await worker.client.request('db.query', { connectionUrl, sql: stmt, maxRows: MAX_ROWS }, { timeoutMs: 45_000 });
          list.push({ sql: stmt, result: res });
        } catch (e) {
          const message = errorMessage(e);
          list.push({ sql: stmt, error: message });
          setOutcomes(list);
          setSelectedIdx(list.length - 1);
          setError(message);
          return;
        }
      }
      setOutcomes(list);
      let lastWithColumns = list.length - 1;
      for (let i = list.length - 1; i >= 0; i--) {
        if ((list[i].result?.columns.length ?? 0) > 0) {
          lastWithColumns = i;
          break;
        }
      }
      setSelectedIdx(Math.max(0, lastWithColumns));
    } catch (e) {
      setError(errorMessage(e));
      if (list.length > 0) {
        setOutcomes(list);
        setSelectedIdx(list.length - 1);
      }
    } finally {
      setRunning(false);
    }
  }, [running, sql, url]);

  const clearAll = () => {
    setSql('');
    setOutcomes([]);
    setSelectedIdx(0);
    setError(null);
  };

  const exportCsv = () => {
    if (!result || result.columns.length === 0) return;
    try {
      const csv = formatRowsAsCSV(result.columns, result.rows);
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
      const objectUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = objectUrl;
      a.download = `quantz-query-${new Date().toISOString().replace(/[:.]/g, '-')}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
      toast({ title: 'CSV exported', description: `${result.rows.length} row${result.rows.length === 1 ? '' : 's'} saved.`, tone: 'success' });
    } catch (e) {
      toast({ title: 'Could not export CSV', description: errorMessage(e), tone: 'error' });
    }
  };

  const onSqlKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      void run();
    }
  };

  const openConnect = () => useAppStore.getState().setConnectDialogOpen(true);

  const displayRows = result ? result.rows.slice(0, MAX_DISPLAY_ROWS) : [];
  const isMulti = outcomes.length > 1;

  return (
    <div className="flex h-full min-h-0 flex-col bg-sidebar text-sm">
      <div className="flex h-[35px] shrink-0 items-center justify-between border-b border-line-soft px-3">
        <span className="text-[11px] font-semibold uppercase tracking-[0.07em] text-faint">Database</span>
        {workerEnv && (
          <span className="inline-flex items-center gap-1.5 text-2xs text-faint">
            <StatusDot tone="ok" />
            {workerEnv.name}
          </span>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {!workerEnv ? (
          <EmptyState
            icon={<Database className="h-5 w-5" />}
            title="No environment connected"
            description="SQL runs through a connected Quantz worker with Postgres network access (pgx on the worker machine). Connect an environment to run queries here."
            actions={
              <Button size="sm" variant="primary" onClick={openConnect}>
                Connect environment
              </Button>
            }
          />
        ) : (
          <>
            <section className="border-b border-line-soft pb-1">
              <SectionTitle>Connection</SectionTitle>
              <div className="space-y-2 px-3 pb-2.5">
                <Field
                  label="Postgres connection URL"
                  hint="Sent to the connected environment with each query. Kept in this tab’s session only and never written to localStorage."
                >
                  <div className="flex gap-1.5">
                    <Input
                      type="password"
                      value={url}
                      onChange={(e) => setUrl(e.target.value)}
                      placeholder="postgresql://user:password@host:5432/dbname?sslmode=require"
                      className="font-mono text-xs"
                      spellCheck={false}
                      autoComplete="off"
                    />
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={!url}
                      onClick={() => {
                        setUrl('');
                        toast({ title: 'Connection URL forgotten', tone: 'info' });
                      }}
                    >
                      Forget
                    </Button>
                  </div>
                </Field>
                {targetLabel && (
                  <div className="flex items-center gap-1.5 text-2xs text-faint">
                    <Database className="h-3 w-3 shrink-0" />
                    <span className="truncate font-mono">Target: {targetLabel}</span>
                  </div>
                )}
              </div>
            </section>

            <section className="border-b border-line-soft pb-1">
              <SectionTitle
                actions={
                  <IconButton label="Clear editor and results" size="sm" onClick={clearAll} disabled={running || (!sql && outcomes.length === 0)}>
                    <Trash2 className="h-3.5 w-3.5" />
                  </IconButton>
                }
              >
                SQL console
              </SectionTitle>
              <div className="space-y-2 px-3 pb-2.5">
                <textarea
                  value={sql}
                  onChange={(e) => setSql(e.target.value)}
                  onKeyDown={onSqlKeyDown}
                  placeholder="SELECT * FROM users LIMIT 20;"
                  spellCheck={false}
                  autoComplete="off"
                  rows={7}
                  aria-label="SQL statements"
                  className="min-h-[132px] w-full resize-y rounded border border-line bg-bg px-2 py-1.5 font-mono text-xs leading-[18px] text-ink placeholder:text-faint transition-colors duration-fast hover:border-faint/50 focus:border-accent/60 focus:outline-none"
                />
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Button size="sm" variant="primary" loading={running} disabled={running} onClick={() => void run()}>
                      {!running && <Play className="h-3.5 w-3.5" />}
                      Run
                    </Button>
                    <span className="inline-flex items-center gap-1 text-2xs text-faint">
                      or <Kbd>Ctrl</Kbd>+<Kbd>Enter</Kbd>
                    </span>
                    {running && <span className="text-2xs text-muted">Executing on {workerEnv.name}…</span>}
                  </div>
                  {result && result.columns.length > 0 && (
                    <Button size="sm" variant="secondary" onClick={exportCsv}>
                      <Download className="h-3.5 w-3.5" />
                      Export CSV
                    </Button>
                  )}
                </div>
                <p className="text-2xs leading-4 text-faint">
                  Queries run with a 30-second limit on the environment. Multiple statements are split and executed in order. Results are capped at {MAX_ROWS} rows.
                </p>
              </div>
            </section>

            {(error || outcomes.length > 0) && (
              <section className="border-b border-line-soft pb-1">
                <SectionTitle
                  actions={
                    result ? (
                      <span className="px-1 font-mono text-2xs text-faint">{result.durationMs} ms</span>
                    ) : undefined
                  }
                >
                  Results
                </SectionTitle>
                <div className="space-y-2 px-3 pb-2.5">
                  {error && (
                    <div className="flex items-start gap-1.5 rounded border border-danger/25 bg-danger/10 px-2 py-1.5 text-xs leading-[17px] text-danger">
                      <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                      <span className="min-w-0 break-words">{error}</span>
                    </div>
                  )}

                  {isMulti && (
                    <div className="overflow-hidden rounded border border-line-soft">
                      {outcomes.map((o, i) => (
                        <button
                          key={`${i}-${o.sql.slice(0, 24)}`}
                          type="button"
                          onClick={() => setSelectedIdx(i)}
                          className={cn(
                            'flex w-full items-center gap-2 border-b border-line-soft px-2 py-1.5 text-left text-2xs transition-colors duration-fast last:border-b-0',
                            i === selectedIdx ? 'bg-active/70' : 'hover:bg-hover',
                          )}
                        >
                          <span className="w-4 shrink-0 font-mono text-faint">{i + 1}.</span>
                          <span className="min-w-0 flex-1 truncate font-mono text-muted">{oneLine(o.sql)}</span>
                          {o.error ? (
                            <span className="shrink-0 text-danger">failed</span>
                          ) : o.result ? (
                            <span className="shrink-0 font-mono text-faint">
                              {o.result.rows.length} row{o.result.rows.length === 1 ? '' : 's'} · {o.result.durationMs} ms
                            </span>
                          ) : null}
                        </button>
                      ))}
                    </div>
                  )}

                  {result && (
                    <>
                      <div className="flex flex-wrap items-center gap-2 text-2xs text-faint">
                        <span className="font-mono text-muted">
                          {result.rowCount} row{result.rowCount === 1 ? '' : 's'}
                        </span>
                        <span>·</span>
                        <span>{result.columns.length} column{result.columns.length === 1 ? '' : 's'}</span>
                        {result.truncated && <Badge tone="warn">More rows available</Badge>}
                      </div>

                      {result.columns.length === 0 ? (
                        <div className="rounded border border-line-soft bg-surface/60 px-2.5 py-2 text-xs leading-[18px] text-muted">
                          Statement executed. No rows returned.
                        </div>
                      ) : (
                        <>
                          <div className="max-h-[46vh] overflow-auto rounded border border-line-soft bg-bg">
                            <table className="w-full border-collapse text-left font-mono text-[11.5px]">
                              <thead className="sticky top-0 z-[1] bg-elevated">
                                <tr>
                                  {result.columns.map((col, i) => (
                                    <th key={`${col}-${i}`} scope="col" className="whitespace-nowrap border-b border-line px-2 py-1.5 font-medium text-muted">
                                      {col}
                                    </th>
                                  ))}
                                </tr>
                              </thead>
                              <tbody>
                                {displayRows.length === 0 ? (
                                  <tr>
                                    <td colSpan={result.columns.length} className="px-2 py-2 text-faint">
                                      No rows returned.
                                    </td>
                                  </tr>
                                ) : (
                                  displayRows.map((row, ri) => (
                                    <tr key={ri} className="odd:bg-surface/30">
                                      {result.columns.map((_, ci) => {
                                        const value = row[ci];
                                        const text = formatCellValue(value);
                                        const isNull = value === null || value === undefined;
                                        return (
                                          <td
                                            key={ci}
                                            title={text.length > 120 ? text.slice(0, 2000) : undefined}
                                            className={cn('max-w-[340px] truncate border-b border-line-soft px-2 py-1 align-top', isNull ? 'italic text-faint' : 'text-ink')}
                                          >
                                            {text}
                                          </td>
                                        );
                                      })}
                                    </tr>
                                  ))
                                )}
                              </tbody>
                            </table>
                          </div>
                          <div className="flex flex-wrap items-center justify-between gap-2 text-2xs text-faint">
                            <span>
                              {result.rows.length > MAX_DISPLAY_ROWS
                                ? `Showing the first ${MAX_DISPLAY_ROWS} of ${result.rows.length} returned rows. Export CSV includes all returned rows.`
                                : `${result.rows.length} row${result.rows.length === 1 ? '' : 's'} shown.`}
                            </span>
                            {result.durationMs != null && <span className="font-mono">query time {result.durationMs} ms</span>}
                          </div>
                        </>
                      )}
                    </>
                  )}
                  {!result && !error && outcomes.length > 0 && (
                    <div className="flex items-center gap-2 text-xs text-muted">
                      <Spinner className="h-3.5 w-3.5" />
                      Running…
                    </div>
                  )}
                </div>
              </section>
            )}

            {history.length > 0 && (
              <section className="border-b border-line-soft pb-1 last:border-b-0">
                <SectionTitle
                  actions={
                    <IconButton label="Clear history" size="sm" onClick={() => setHistory([])}>
                      <Trash2 className="h-3 w-3" />
                    </IconButton>
                  }
                >
                  History
                </SectionTitle>
                <div className="space-y-1 px-3 pb-2.5">
                  {history.map((q, i) => (
                    <button
                      key={`${i}-${q.slice(0, 20)}`}
                      type="button"
                      onClick={() => setSql(q)}
                      title={q}
                      className="block w-full truncate rounded border border-line-soft bg-surface/60 px-2 py-1 text-left font-mono text-[11px] text-muted transition-colors duration-fast hover:bg-hover hover:text-ink"
                    >
                      {oneLine(q, 110)}
                    </button>
                  ))}
                </div>
              </section>
            )}
          </>
        )}
      </div>
    </div>
  );
}
