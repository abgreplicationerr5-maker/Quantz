/**
 * Split a SQL script into individual statements.
 * Handles single-quoted strings (incl. '' escapes and E'...' backslash escapes), double-quoted identifiers,
 * line comments, nested block comments, and PostgreSQL dollar-quoted strings.
 */
export function splitSqlStatements(script: string): string[] {
  const statements: string[] = [];
  let current = '';
  let i = 0;
  const n = script.length;

  const flush = () => {
    const trimmed = current.trim();
    current = '';
    if (!trimmed) return;
    // Drop statements that contain only comments / whitespace.
    if (stripSqlComments(trimmed).trim() === '') return;
    statements.push(trimmed.replace(/;\s*$/, '').trim());
  };

  while (i < n) {
    const ch = script[i];
    const next = script[i + 1];

    // Line comment
    if (ch === '-' && next === '-') {
      const end = script.indexOf('\n', i);
      const stop = end === -1 ? n : end + 1;
      current += script.slice(i, stop);
      i = stop;
      continue;
    }

    // Block comment (supports nesting)
    if (ch === '/' && next === '*') {
      let depth = 1;
      let j = i + 2;
      while (j < n && depth > 0) {
        if (script[j] === '/' && script[j + 1] === '*') {
          depth++;
          j += 2;
        } else if (script[j] === '*' && script[j + 1] === '/') {
          depth--;
          j += 2;
        } else {
          j++;
        }
      }
      current += script.slice(i, j);
      i = j;
      continue;
    }

    // Single-quoted string (optionally E'...' for escape strings)
    if (ch === "'") {
      const isEscapeString = /[eE]$/.test(current) && !/[A-Za-z0-9_]/.test(current.slice(-2, -1) ?? '');
      let j = i + 1;
      while (j < n) {
        const c = script[j];
        if (c === '\\' && isEscapeString) {
          j += 2;
          continue;
        }
        if (c === "'") {
          if (script[j + 1] === "'") {
            j += 2;
            continue;
          }
          j++;
          break;
        }
        j++;
      }
      current += script.slice(i, j);
      i = j;
      continue;
    }

    // Double-quoted identifier
    if (ch === '"') {
      let j = i + 1;
      while (j < n) {
        if (script[j] === '"') {
          if (script[j + 1] === '"') {
            j += 2;
            continue;
          }
          j++;
          break;
        }
        j++;
      }
      current += script.slice(i, j);
      i = j;
      continue;
    }

    // Dollar-quoted string: $tag$ ... $tag$ (tag may be empty)
    if (ch === '$') {
      const tagMatch = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(script.slice(i));
      if (tagMatch) {
        const tag = tagMatch[0];
        const end = script.indexOf(tag, i + tag.length);
        if (end === -1) {
          current += script.slice(i);
          i = n;
        } else {
          current += script.slice(i, end + tag.length);
          i = end + tag.length;
        }
        continue;
      }
    }

    if (ch === ';') {
      flush();
      i++;
      continue;
    }

    current += ch;
    i++;
  }
  flush();
  return statements;
}

/** Remove `--` and block comments outside of string literals (best-effort display helper). */
export function stripSqlComments(sql: string): string {
  let out = '';
  let i = 0;
  const n = sql.length;
  while (i < n) {
    const ch = sql[i];
    const next = sql[i + 1];
    if (ch === '-' && next === '-') {
      const end = sql.indexOf('\n', i);
      i = end === -1 ? n : end;
      continue;
    }
    if (ch === '/' && next === '*') {
      let depth = 1;
      let j = i + 2;
      while (j < n && depth > 0) {
        if (sql[j] === '/' && sql[j + 1] === '*') {
          depth++;
          j += 2;
        } else if (sql[j] === '*' && sql[j + 1] === '/') {
          depth--;
          j += 2;
        } else {
          j++;
        }
      }
      out += ' ';
      i = j;
      continue;
    }
    if (ch === "'" || ch === '"') {
      const quote = ch;
      let j = i + 1;
      while (j < n) {
        if (sql[j] === quote) {
          if (sql[j + 1] === quote) {
            j += 2;
            continue;
          }
          j++;
          break;
        }
        j++;
      }
      out += sql.slice(i, j);
      i = j;
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

/** True when a statement is likely to modify data or schema (used for confirmation hints). */
export function isMutatingSql(sql: string): boolean {
  const clean = stripSqlComments(sql).trim().toUpperCase();
  if (!clean) return false;
  if (/^(SELECT|SHOW|EXPLAIN|WITH\s|VALUES|TABLE)\b/.test(clean)) {
    // `WITH ... DELETE/UPDATE/INSERT` is data-modifying.
    return /\b(INSERT|UPDATE|DELETE|MERGE)\b/.test(clean) && /^(WITH)\b/.test(clean) && !/^SELECT\b/.test(clean.replace(/^WITH\s+(?:RECURSIVE\s+)?[^)]*\)\s*/i, '').trim());
  }
  return /^(INSERT|UPDATE|DELETE|MERGE|CREATE|ALTER|DROP|TRUNCATE|GRANT|REVOKE|COMMENT|VACUUM|REINDEX|CALL|DO|COPY|REFRESH)\b/.test(clean);
}
