import { describe, expect, it } from 'vitest';
import { applyInlineText } from '../lib/selection';

describe('applyInlineText', () => {
  const full = 'export function sum(values) {\n  return 0;\n}\n';

  it('keeps a cursor insert at the start of a line on its own lines', () => {
    const out = applyInlineText(full, 0, 0, '', '/**\n * Adds values.\n */');
    expect(out).toBe('/**\n * Adds values.\n */\nexport function sum(values) {\n  return 0;\n}\n');
  });

  it('inserts below a line when the cursor sits at the end of it', () => {
    const at = 'const x = 1;'.length;
    const out = applyInlineText('const x = 1;\nnext();', at, at, '', 'console.log(x);');
    expect(out).toBe('const x = 1;\nconsole.log(x);\nnext();');
  });

  it('replaces a selection verbatim without adding separators', () => {
    const before = 'const a = 1;\nconst b = 2;\n';
    const start = before.indexOf('1');
    const end = start + 1;
    const out = applyInlineText(before, start, end, '1', '42');
    expect(out).toBe('const a = 42;\nconst b = 2;\n');
  });

  it('keeps inline completion text on the same line in the middle of a line', () => {
    const text = 'const greeting = ;';
    const at = text.indexOf(';');
    const out = applyInlineText(text, at, at, '', "'hello'");
    expect(out).toBe("const greeting = 'hello';");
  });
});
