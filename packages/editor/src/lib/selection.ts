/** Tracks the latest non-empty Monaco selection so inline AI actions and @selection refs can read it. */

export interface EditorSelection {
  path: string;
  text: string;
  startLine: number;
  endLine: number;
  startColumn: number;
  endColumn: number;
}

let current: EditorSelection | null = null;

export function setEditorSelection(sel: EditorSelection | null): void {
  if (sel && sel.text.length > 0) current = sel;
  else current = null;
}

export function getEditorSelection(): EditorSelection | null {
  return current;
}

/** Clear the stored selection when the file it came from is closed. */
export function clearEditorSelectionFor(path?: string): void {
  if (!path || current?.path === path) current = null;
}

/**
 * Splice an inline edit proposal into file content. For cursor inserts at a line
 * boundary the proposal is kept on its own line(s) so generated code never glues
 * onto the neighbouring line.
 */
export function applyInlineText(full: string, startOffset: number, endOffset: number, selectedText: string, text: string): string {
  let inserted = text;
  if (!selectedText && inserted.length > 0) {
    const prevChar = startOffset > 0 ? full[startOffset - 1] : '';
    const nextChar = endOffset < full.length ? full[endOffset] : '';
    const atLineStart = prevChar === '' || prevChar === '\n';
    const atLineEnd = nextChar === '' || nextChar === '\n';
    if (atLineStart && !atLineEnd && !inserted.endsWith('\n')) inserted += '\n';
    if (atLineEnd && !atLineStart && !inserted.startsWith('\n')) inserted = '\n' + inserted;
  }
  return full.slice(0, startOffset) + inserted + full.slice(endOffset);
}
