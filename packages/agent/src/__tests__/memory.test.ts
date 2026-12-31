import { describe, expect, it } from 'vitest';
import { appendMemory, MAX_MEMORY_CHARS, readAgentsFile, readMemory, readProjectInstructions, saveConversationSummary, writeMemory } from '../memory';
import { MemoryRuntime } from './helpers';

describe('project instructions', () => {
  it('loads AGENTS.md, rules.md and rule files', async () => {
    const runtime = new MemoryRuntime({
      'AGENTS.md': '# Agent rules\nUse pnpm.',
      '.quantz/rules.md': 'Never edit generated files.',
      '.quantz/rules/style.md': 'Use tabs.',
      '.quantz/rules/other.txt': 'Run tests after edits.',
      '.quantz/rules/ignore.json': '{}',
      '.quantz/memory.md': '# Project memory\n\n## Note — 2026-01-01\n- Auth lives in src/auth.ts',
    });
    const info = await readProjectInstructions(runtime);
    expect(info.agentsMd).toContain('Use pnpm.');
    expect(info.rules).toEqual(['.quantz/rules/other.txt', '.quantz/rules/style.md']);
    expect(info.combinedRules).toContain('## AGENTS.md');
    expect(info.combinedRules).toContain('Never edit generated files.');
    expect(info.combinedRules).toContain('Use tabs.');
    expect(info.combinedRules).toContain('Run tests after edits.');
    expect(info.combinedRules).not.toContain('ignore.json');
    expect(info.memory).toContain('src/auth.ts');
  });

  it('works when the repository has no instruction files', async () => {
    const runtime = new MemoryRuntime({ 'src/a.ts': 'export {};' });
    const info = await readProjectInstructions(runtime);
    expect(info.agentsMd).toBe('');
    expect(info.rules).toEqual([]);
    expect(info.combinedRules).toBe('');
    expect(info.memory).toBe('');
  });

  it('supports extra rules and case-variant AGENTS files', async () => {
    const runtime = new MemoryRuntime({ 'agents.md': 'lowercase rules', '.github/copilot-instructions.md': 'github rules' });
    expect(await readAgentsFile(runtime)).toBe('lowercase rules');
    const info = await readProjectInstructions(runtime, { extraRules: 'Project setting: strict TypeScript.' });
    expect(info.combinedRules).toContain('strict TypeScript');
  });

  it('truncates very long rules to the configured limit', async () => {
    const runtime = new MemoryRuntime({ 'AGENTS.md': 'rule '.repeat(8000) });
    const info = await readProjectInstructions(runtime, { maxChars: 500 });
    expect(info.combinedRules.length).toBeLessThanOrEqual(520);
    expect(info.combinedRules).toContain('[rules truncated]');
  });
});

describe('project memory', () => {
  it('creates, appends and deduplicates notes', async () => {
    const runtime = new MemoryRuntime();
    const first = await appendMemory(runtime, 'The API base URL is configured in src/config.ts.', { now: Date.UTC(2026, 0, 2) });
    expect(first).toContain('# Project memory');
    expect(first).toContain('## Note — 2026-01-02');
    expect(first).toContain('- The API base URL is configured in src/config.ts.');
    expect(await readMemory(runtime)).toContain('src/config.ts');

    const second = await appendMemory(runtime, 'Tests run with npm test.', { now: Date.UTC(2026, 0, 3) });
    expect(second).toContain('src/config.ts');
    expect(second).toContain('Tests run with npm test.');
    expect((second.match(/## Note/g) ?? []).length).toBe(2);

    const duplicate = await appendMemory(runtime, 'Tests run with npm test.', { now: Date.UTC(2026, 0, 4) });
    expect((duplicate.match(/## Note/g) ?? []).length).toBe(2);
    expect(runtime.files.get('.quantz/memory.md')).toBe(`${duplicate}\n`);
  });

  it('ignores empty entries and saves session summaries', async () => {
    const runtime = new MemoryRuntime();
    await appendMemory(runtime, '   ');
    expect(runtime.files.has('.quantz/memory.md')).toBe(false);
    await saveConversationSummary(runtime, 'Refactored the parser and added 4 tests.', { now: Date.UTC(2026, 4, 6) });
    const memory = await readMemory(runtime);
    expect(memory).toContain('## Session — 2026-05-06');
    expect(memory).toContain('Refactored the parser');
  });

  it('clamps memory size keeping the newest notes', async () => {
    const runtime = new MemoryRuntime();
    const huge = `${'old note\n'.repeat(3000)}NEWEST NOTE`;
    const written = await writeMemory(runtime, huge);
    expect(written.length).toBeLessThanOrEqual(MAX_MEMORY_CHARS);
    expect(written).toContain('NEWEST NOTE');
    expect(written).toContain('older memory trimmed');
    expect(runtime.files.get('.quantz/memory.md')).toBe(`${written}\n`);
  });
});
