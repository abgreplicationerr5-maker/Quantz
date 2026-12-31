import { describe, expect, it } from 'vitest';
import type { DbQueryResult } from '@quantz/shared';
import {
  DatabaseService,
  connectionLabel,
  formatRowsAsCSV,
  formatRowsAsJSON,
  formatRowsAsTable,
  isMutatingSql,
  maskConnectionString,
  parsePostgresUrl,
  splitSqlStatements,
  stripSqlComments,
  supabaseDirectUrl,
  supabaseProjectUrl,
} from '../index';

describe('Postgres URL helpers', () => {
  it('parses URLs and masks the password', () => {
    const parsed = parsePostgresUrl('postgresql://app_user:s3cr%40t@db.example.com:6543/quantz?sslmode=require');
    expect(parsed).toMatchObject({ protocol: 'postgresql:', host: 'db.example.com', port: 6543, database: 'quantz', user: 'app_user', hasPassword: true, sslmode: 'require' });
    expect(parsed?.masked).toBe('postgresql://app_user:••••••@db.example.com:6543/quantz?sslmode=require');
    expect(parsed?.masked).not.toContain('s3cr');
  });

  it('defaults the port and reports no password', () => {
    const parsed = parsePostgresUrl('postgres://localhost/mydb');
    expect(parsed).toMatchObject({ host: 'localhost', port: 5432, database: 'mydb', hasPassword: false });
    expect(parsed?.masked).toBe('postgres://localhost/mydb');
  });

  it('rejects non-postgres URLs', () => {
    expect(parsePostgresUrl('https://example.com/db')).toBeNull();
    expect(parsePostgresUrl('mysql://root:pw@localhost/db')).toBeNull();
    expect(parsePostgresUrl('')).toBeNull();
  });

  it('masks arbitrary connection strings safely', () => {
    expect(maskConnectionString('postgres://user:supersecret@host:5432/db')).toBe('postgres://user:••••••@host:5432/db');
    expect(maskConnectionString('redis://default:hunter2@cache.local:6379')).toBe('redis://default:••••••@cache.local:6379');
    expect(maskConnectionString('postgres://host/db')).toBe('postgres://host/db');
    expect(maskConnectionString('not a url with pass:word@thing')).toBe('not a url with pass:word@thing');
  });

  it('builds Supabase URLs and validates refs', () => {
    expect(supabaseDirectUrl('abcdefghijklmnopqrst', 'p@ss word')).toBe('postgresql://postgres:p%40ss%20word@db.abcdefghijklmnopqrst.supabase.co:5432/postgres?sslmode=require');
    expect(supabaseProjectUrl('abcdefghijklmnopqrst')).toBe('https://abcdefghijklmnopqrst.supabase.co');
    expect(() => supabaseDirectUrl('short', 'x')).toThrow(/Invalid Supabase project ref/);
  });

  it('creates a safe connection label', () => {
    expect(connectionLabel('postgres://reader:pw@db.local:5432/analytics')).toBe('reader@db.local:5432/analytics');
    expect(connectionLabel('garbage')).toBe('PostgreSQL');
  });
});

describe('splitSqlStatements', () => {
  it('splits on semicolons outside strings and comments', () => {
    const script = `
      -- setup
      CREATE TABLE users (id int, name text DEFAULT 'a;b');
      INSERT INTO users VALUES (1, 'O''Brien; still string');
      /* block; comment */
      SELECT * FROM users WHERE name = $$dollar;quoted$$;
    `;
    const statements = splitSqlStatements(script);
    expect(statements).toHaveLength(3);
    expect(statements[0]).toMatch(/^-- setup\s+CREATE TABLE users/);
    expect(statements[1]).toContain("'O''Brien; still string'");
    expect(statements[2]).toContain('$$dollar;quoted$$');
  });

  it('handles dollar-quoted function bodies with tags and nested block comments', () => {
    const script = `CREATE FUNCTION f() RETURNS int AS $body$
      BEGIN
        RETURN 42;
      END;
    $body$ LANGUAGE plpgsql;
    /* outer /* nested; */ still comment */
    SELECT 1;
    -- trailing comment only`;
    const statements = splitSqlStatements(script);
    expect(statements).toHaveLength(2);
    expect(statements[0]).toContain('RETURN 42;');
    expect(statements[0]).toContain('LANGUAGE plpgsql');
    expect(statements[1].endsWith('SELECT 1')).toBe(true);
  });

  it('handles E-strings with escaped quotes, identifiers and empty input', () => {
    const statements = splitSqlStatements(`SELECT E'it\\'s; fine'; SELECT "weird;name" FROM t;`);
    expect(statements).toHaveLength(2);
    expect(statements[0]).toBe("SELECT E'it\\'s; fine'");
    expect(splitSqlStatements('   ;;  -- nothing\n ')).toEqual([]);
    expect(splitSqlStatements('SELECT 1')).toEqual(['SELECT 1']);
  });

  it('strips comments outside literals', () => {
    const stripped = stripSqlComments("SELECT '-- keep' -- drop\n/* x */ FROM t");
    expect(stripped).toContain("SELECT '-- keep'");
    expect(stripped).toContain('FROM t');
    expect(stripped).not.toContain('drop');
    expect(stripped).not.toContain('x */');
  });

  it('flags mutating statements', () => {
    expect(isMutatingSql('SELECT 1')).toBe(false);
    expect(isMutatingSql('WITH x AS (SELECT 1) SELECT * FROM x')).toBe(false);
    expect(isMutatingSql('INSERT INTO t VALUES (1)')).toBe(true);
    expect(isMutatingSql('DROP TABLE t')).toBe(true);
    expect(isMutatingSql('WITH x AS (SELECT 1) DELETE FROM t')).toBe(true);
    expect(isMutatingSql('  -- comment\n  update t set a = 1')).toBe(true);
  });
});

describe('result formatting', () => {
  const columns = ['id', 'name', 'meta', 'note'];
  const rows: unknown[][] = [
    [1, 'Ada', { ok: true }, null],
    [2, 'Grace "Hopper"', [1, 2], 'line1\nline2'],
  ];

  it('formats a bordered table with truncation and NULL text', () => {
    const table = formatRowsAsTable(columns, rows);
    expect(table).toContain('│ id │ name');
    expect(table).toContain('NULL');
    expect(table).toContain('{"ok":true}');
    expect(table.split('\n')[0]).toMatch(/^┌/);
    expect(formatRowsAsTable(columns, rows.slice(0, 1), { maxColWidth: 4 })).toContain('…');
    expect(formatRowsAsTable(columns, [])).toContain('(0 rows)');
    expect(formatRowsAsTable(['n'], [[1]], { maxRows: 0 })).toContain('1 more rows not shown');
  });

  it('formats CSV with quoting and JSON objects', () => {
    const csv = formatRowsAsCSV(columns, rows);
    expect(csv.split('\r\n')[0]).toBe('id,name,meta,note');
    expect(csv).toContain('"Grace ""Hopper"""');
    expect(csv).toContain('"line1\nline2"');
    expect(csv.split('\r\n')[1]).toBe('1,Ada,"{""ok"":true}",');
    const json = JSON.parse(formatRowsAsJSON(columns, rows));
    expect(json[0]).toEqual({ id: 1, name: 'Ada', meta: { ok: true }, note: null });
    expect(json[1].name).toBe('Grace "Hopper"');
  });
});

describe('DatabaseService', () => {
  const okResult = (rowCount: number): DbQueryResult => ({ columns: ['n'], rows: Array.from({ length: rowCount }, (_, i) => [i]), rowCount, durationMs: 1 });

  it('records successful and failed queries in bounded history', async () => {
    let fail = false;
    const service = new DatabaseService(async (sql) => {
      if (fail) throw new Error('syntax error at or near "SELEC"');
      return okResult(sql.length);
    }, { connectionLabel: 'me@db:5432/app', historyLimit: 3 });
    const res = await service.query('SELECT 1');
    expect(res.rowCount).toBe(8);
    fail = true;
    await expect(service.query('SELEC 2')).rejects.toThrow(/syntax error/);
    fail = false;
    await service.query('SELECT 3');
    await service.query('SELECT 4');
    const history = service.history();
    expect(history).toHaveLength(3);
    expect(history[0].sql).toBe('SELECT 4');
    expect(history.some((h) => h.error?.includes('syntax error'))).toBe(true);
    expect(history.every((h) => h.connection === 'me@db:5432/app')).toBe(true);
    service.clearHistory();
    expect(service.history()).toHaveLength(0);
  });

  it('runs scripts and stops on the first error by default', async () => {
    const service = new DatabaseService(async (sql) => {
      if (sql.startsWith('BAD')) throw new Error('boom');
      return okResult(1);
    });
    const outcomes = await service.runScript('SELECT 1; BAD SQL; SELECT 3;');
    expect(outcomes).toHaveLength(2);
    expect(outcomes[0]).toMatchObject({ index: 0, statement: 'SELECT 1' });
    expect(outcomes[1].error).toBe('boom');
    const all = await service.runScript('SELECT 1; BAD SQL; SELECT 3;', { stopOnError: false });
    expect(all).toHaveLength(3);
    expect(all[2].result?.rowCount).toBe(1);
  });

  it('tests connections without throwing', async () => {
    let down = false;
    const service = new DatabaseService(async () => {
      if (down) throw new Error('ECONNREFUSED');
      return okResult(1);
    });
    expect((await service.testConnection()).ok).toBe(true);
    down = true;
    const res = await service.testConnection();
    expect(res.ok).toBe(false);
    expect(res.message).toContain('ECONNREFUSED');
  });
});
