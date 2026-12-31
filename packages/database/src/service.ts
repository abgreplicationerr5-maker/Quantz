/** Query service with bounded history and script execution over an injected query function. */
import type { DbQueryResult } from '@quantz/shared';
import { splitSqlStatements } from './sql';

export type DbQueryFn = (sql: string, params?: unknown[]) => Promise<DbQueryResult>;

export interface QueryHistoryEntry {
  id: string;
  sql: string;
  params?: unknown[];
  /** Safe connection label (never includes a password). */
  connection: string;
  startedAt: number;
  durationMs: number;
  rowCount?: number;
  error?: string;
}

export interface StatementOutcome {
  index: number;
  statement: string;
  result?: DbQueryResult;
  error?: string;
  durationMs: number;
}

export interface DatabaseServiceOptions {
  connectionLabel?: string;
  historyLimit?: number;
  now?: () => number;
  id?: () => string;
}

let counter = 0;
function defaultId(): string {
  counter += 1;
  return `q${Date.now().toString(36)}_${counter}`;
}

export class DatabaseService {
  private queryFn: DbQueryFn;
  private connection: string;
  private historyLimit: number;
  private entries: QueryHistoryEntry[] = [];
  private now: () => number;
  private nextId: () => string;

  constructor(queryFn: DbQueryFn, options: DatabaseServiceOptions = {}) {
    this.queryFn = queryFn;
    this.connection = options.connectionLabel ?? 'PostgreSQL';
    this.historyLimit = Math.max(1, options.historyLimit ?? 100);
    this.now = options.now ?? (() => Date.now());
    this.nextId = options.id ?? defaultId;
  }

  /** Run one statement, recording it in history whether it succeeds or fails. */
  async query(sql: string, params?: unknown[]): Promise<DbQueryResult> {
    const startedAt = this.now();
    const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    try {
      const result = await this.queryFn(sql, params);
      const elapsed = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0;
      this.push({ id: this.nextId(), sql, params, connection: this.connection, startedAt, durationMs: Math.round(elapsed), rowCount: result.rowCount });
      return result;
    } catch (error) {
      const elapsed = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0;
      this.push({
        id: this.nextId(),
        sql,
        params,
        connection: this.connection,
        startedAt,
        durationMs: Math.round(elapsed),
        error: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }
  }

  /** Split and execute a script. Stops at the first error unless `stopOnError` is false. */
  async runScript(script: string, options: { stopOnError?: boolean } = {}): Promise<StatementOutcome[]> {
    const stopOnError = options.stopOnError ?? true;
    const statements = splitSqlStatements(script);
    const outcomes: StatementOutcome[] = [];
    for (let index = 0; index < statements.length; index++) {
      const statement = statements[index];
      const startedAt = this.now();
      const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
      try {
        const result = await this.query(statement);
        const elapsed = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0;
        outcomes.push({ index, statement, result, durationMs: Math.round(elapsed) });
      } catch (error) {
        const elapsed = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0;
        outcomes.push({ index, statement, error: error instanceof Error ? error.message : String(error), durationMs: Math.round(elapsed) });
        if (stopOnError) break;
      }
    }
    return outcomes;
  }

  async testConnection(): Promise<{ ok: boolean; message: string; latencyMs: number }> {
    const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    try {
      await this.queryFn('select 1 as ok', undefined);
      const latencyMs = Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0);
      return { ok: true, message: 'Connection succeeded', latencyMs };
    } catch (error) {
      const latencyMs = Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0);
      return { ok: false, message: error instanceof Error ? error.message : String(error), latencyMs };
    }
  }

  setConnectionLabel(label: string): void {
    this.connection = label;
  }

  /** Most recent first. */
  history(): QueryHistoryEntry[] {
    return [...this.entries].reverse();
  }

  clearHistory(): void {
    this.entries = [];
  }

  private push(entry: QueryHistoryEntry): void {
    this.entries.push(entry);
    if (this.entries.length > this.historyLimit) {
      this.entries.splice(0, this.entries.length - this.historyLimit);
    }
  }
}
