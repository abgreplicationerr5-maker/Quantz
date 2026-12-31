import { describe, expect, it } from 'vitest';
import { buildContextPrompt, parseReferences, resolveReferences, stripReferences, type ReferenceResolvers } from '../references';

describe('parseReferences', () => {
  it('parses all supported reference kinds', () => {
    const input = 'Check @file:src/app.ts and @folder:src/utils, compare @selection with @terminal and @git. Also @problems @docs @codebase @web';
    const mentions = parseReferences(input);
    expect(mentions.map((m) => `${m.kind}:${m.value}`)).toEqual([
      'file:src/app.ts',
      'folder:src/utils',
      'selection:',
      'terminal:',
      'git:',
      'problems:',
      'docs:',
      'codebase:',
      'web:',
    ]);
    expect(mentions[0].raw).toBe('@file:src/app.ts');
  });

  it('supports quoted values and ignores duplicates and emails', () => {
    const mentions = parseReferences('@file:"src/my file.ts" @file:\'a b.ts\' @file:src/x.ts @file:src/x.ts mail me at dev@file.example');
    expect(mentions.map((m) => m.value)).toEqual(['src/my file.ts', 'a b.ts', 'src/x.ts']);
    expect(parseReferences('')).toEqual([]);
    expect(parseReferences('no references here')).toEqual([]);
  });

  it('strips mentions from instruction text', () => {
    expect(stripReferences('Refactor @file:src/app.ts and explain @selection please')).toBe('Refactor and explain please');
  });
});

describe('resolveReferences', () => {
  const resolvers: ReferenceResolvers = {
    file: (value) => ({ label: value.split('/').pop(), content: `// content of ${value}` }),
    folder: async (value) => ({ content: `files in ${value}: a.ts, b.ts` }),
    selection: () => ({ content: 'const selected = 1;' }),
    terminal: () => ({ content: 'npm test\n1 failing' }),
    git: () => ({ content: 'diff --git a/a b/a\n+const x = 1;' }),
    problems: () => ({ content: 'src/a.ts:1 error: bad' }),
  };

  it('resolves references, labels them and builds a prompt block', async () => {
    const input = 'Fix @file:src/app.ts using @selection, @problems and @git';
    const res = await resolveReferences(input, resolvers, { maxTokens: 1000 });
    expect(res.mentions).toHaveLength(4);
    expect(res.refs).toHaveLength(4);
    expect(res.refs[0]).toMatchObject({ kind: 'file', value: 'src/app.ts', label: 'app.ts', content: '// content of src/app.ts' });
    expect(res.inclusion.map((i) => [i.kind, i.included])).toEqual([['file', true], ['selection', true], ['problems', true], ['git', true]]);
    expect(res.prompt).toContain('<context>');
    expect(res.prompt).toContain('<ref kind="file" target="src/app.ts">');
    expect(res.prompt).toContain('// content of src/app.ts');
    expect(res.prompt).toContain('diff --git a/a b/a');
    expect(res.totalTokens).toBeGreaterThan(0);
    expect(res.truncated).toBe(false);
  });

  it('marks unavailable resolvers and reports errors per reference', async () => {
    const partial: ReferenceResolvers = {
      file: () => {
        throw new Error('file not found');
      },
    };
    const res = await resolveReferences('@file:missing.ts and @web:latest docs', partial);
    expect(res.inclusion[0]).toMatchObject({ kind: 'file', included: false });
    expect(res.inclusion[0].note).toContain('file not found');
    expect(res.refs[0].content).toContain('[unresolved: file not found]');
    expect(res.inclusion[1]).toMatchObject({ kind: 'web', included: false });
    expect(res.inclusion[1].note).toContain('not available');
    expect(res.inclusion[1].tokens).toBe(0);
  });

  it('redacts secrets in resolved content', async () => {
    const secretResolvers: ReferenceResolvers = {
      file: () => ({ content: 'const key = "sk-abcdefghijklmnopqrstuvwxyz123456";' }),
    };
    const res = await resolveReferences('@file:config.ts', secretResolvers);
    expect(res.refs[0].content).not.toContain('sk-abcdefghijklmnopqrstuvwxyz123456');
    expect(res.refs[0].content).toContain('[REDACTED_SECRET]');
  });

  it('enforces the token budget and stops when it runs out', async () => {
    const big: ReferenceResolvers = {
      file: (value) => ({ content: `${value}: ` + 'x'.repeat(4000) }),
    };
    const input = '@file:a.ts @file:b.ts @file:c.ts @file:d.ts';
    const res = await resolveReferences(input, big, { maxTokens: 150 });
    expect(res.totalTokens).toBeLessThanOrEqual(150);
    expect(res.truncated).toBe(true);
    expect(res.inclusion.length).toBe(4);
    expect(res.inclusion.some((i) => i.truncated && i.included)).toBe(true);
    expect(res.inclusion.some((i) => !i.included && i.note?.includes('budget'))).toBe(true);
    expect(res.refs.length).toBeLessThan(4);
  });

  it('returns an empty prompt when there are no references', async () => {
    const res = await resolveReferences('plain question', resolvers);
    expect(res.refs).toEqual([]);
    expect(res.prompt).toBe('');
    expect(res.totalTokens).toBe(0);
  });

  it('buildContextPrompt enforces its own budget', () => {
    const refs = [
      { kind: 'file' as const, value: 'a.ts', label: 'a.ts', content: 'a'.repeat(200) },
      { kind: 'file' as const, value: 'b.ts', label: 'b.ts', content: 'b'.repeat(200) },
    ];
    const full = buildContextPrompt(refs);
    expect(full.prompt).toContain('a.ts');
    expect(full.prompt).toContain('b.ts');
    const tight = buildContextPrompt(refs, 40);
    expect(tight.truncated).toBe(true);
    expect(tight.totalTokens).toBeLessThanOrEqual(40);
    expect(tight.prompt).toContain('[truncated to fit context budget]');
    expect(buildContextPrompt([]).prompt).toBe('');
  });
});
