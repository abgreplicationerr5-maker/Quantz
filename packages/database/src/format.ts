/** Result formatting helpers for the SQL editor and table browser. */

export function formatCellValue(value: unknown): string {
  if (value === null || value === undefined) return 'NULL';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') return String(value);
  if (value instanceof Date) return value.toISOString();
  if (value instanceof Uint8Array) {
    const hex = Array.from(value.slice(0, 16))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
    return `\\x${hex}${value.length > 16 ? '…' : ''}`;
  }
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function truncateCell(text: string, maxWidth: number): string {
  const singleLine = text.replace(/\r?\n/g, '\\n');
  if (singleLine.length <= maxWidth) return singleLine;
  return `${singleLine.slice(0, Math.max(0, maxWidth - 1))}…`;
}

export interface TableFormatOptions {
  maxColWidth?: number;
  maxRows?: number;
  nullText?: string;
}

/** Render rows as a monospace ASCII/box-drawing table. */
export function formatRowsAsTable(columns: string[], rows: unknown[][], options: TableFormatOptions = {}): string {
  const maxColWidth = options.maxColWidth ?? 48;
  const maxRows = options.maxRows ?? 500;
  const nullText = options.nullText ?? 'NULL';
  const shownRows = rows.slice(0, maxRows);
  const cells: string[][] = shownRows.map((row) =>
    columns.map((_, idx) => {
      const value = row[idx];
      const text = value === null || value === undefined ? nullText : formatCellValue(value);
      return truncateCell(text, maxColWidth);
    }),
  );
  const widths = columns.map((col, idx) => {
    let w = Math.min(maxColWidth, col.length);
    for (const row of cells) w = Math.max(w, Math.min(maxColWidth, row[idx]?.length ?? 0));
    return Math.max(1, w);
  });
  const line = (left: string, mid: string, right: string, fill = '─') => `${left}${widths.map((w) => fill.repeat(w + 2)).join(mid)}${right}`;
  const renderRow = (row: string[]) => `│ ${row.map((cell, idx) => (cell ?? '').padEnd(widths[idx])).join(' │ ')} │`;
  const out: string[] = [];
  out.push(line('┌', '┬', '┐'));
  out.push(renderRow(columns.map((c, idx) => truncateCell(c, widths[idx]))));
  out.push(line('├', '┼', '┤'));
  for (const row of cells) out.push(renderRow(row));
  out.push(line('└', '┴', '┘'));
  if (rows.length === 0) out.push('(0 rows)');
  else if (rows.length > maxRows) out.push(`… ${rows.length - maxRows} more rows not shown`);
  return out.join('\n');
}

function csvEscape(value: unknown): string {
  if (value === null || value === undefined) return '';
  const text = formatCellValue(value);
  if (/[",\r\n]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

/** RFC 4180 CSV output. */
export function formatRowsAsCSV(columns: string[], rows: unknown[][]): string {
  const lines = [columns.map(csvEscape).join(',')];
  for (const row of rows) lines.push(columns.map((_, idx) => csvEscape(row[idx])).join(','));
  return lines.join('\r\n');
}

/** JSON array of row objects. */
export function formatRowsAsJSON(columns: string[], rows: unknown[][]): string {
  const objects = rows.map((row) => {
    const obj: Record<string, unknown> = {};
    columns.forEach((col, idx) => {
      obj[col] = row[idx] === undefined ? null : row[idx];
    });
    return obj;
  });
  return JSON.stringify(objects, null, 2);
}
