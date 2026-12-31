/**
 * Repository instructions and persistent project memory.
 *  - AGENTS.md, .quantz/rules.md and .quantz/rules/*.md are loaded as project rules.
 *  - .quantz/memory.md stores durable notes between sessions.
 */
import { truncate } from '@quantz/shared';
import type { AgentRuntime } from './types';

export const MAX_MEMORY_CHARS = 16_000;
export const MAX_RULES_CHARS = 24_000;

export interface ProjectInstructions {
  agentsMd: string;
  rules: string[];
  memory: string;
  combinedRules: string;
}

export async function safeRead(runtime: AgentRuntime, path: string): Promise<string | null> {
  try {
    return await runtime.readFile(path);
  } catch {
    return null;
  }
}

export async function readAgentsFile(runtime: AgentRuntime, path = 'AGENTS.md'): Promise<string> {
  const direct = await safeRead(runtime, path);
  if (direct !== null) return direct;
  // Case variants are common on case-sensitive filesystems.
  for (const alt of ['agents.md', 'Agents.md', '.github/AGENTS.md', '.github/copilot-instructions.md']) {
    const text = await safeRead(runtime, alt);
    if (text !== null) return text;
  }
  return '';
}

export async function readMemory(runtime: AgentRuntime, path = '.quantz/memory.md'): Promise<string> {
  return (await safeRead(runtime, path)) ?? '';
}

function clampMemory(text: string): string {
  const trimmed = text.trim();
  if (trimmed.length <= MAX_MEMORY_CHARS) return trimmed;
  // Keep the newest notes at the end.
  return `… [older memory trimmed]\n${trimmed.slice(trimmed.length - MAX_MEMORY_CHARS + 32)}`;
}

export async function writeMemory(runtime: AgentRuntime, content: string, path = '.quantz/memory.md'): Promise<string> {
  const clamped = clampMemory(content);
  await runtime.writeFile(path, clamped ? `${clamped}\n` : '');
  return clamped;
}

function isoDay(now: number): string {
  return new Date(now).toISOString().slice(0, 10);
}

/** Append one durable note. Duplicate notes are ignored. Returns the new memory content. */
export async function appendMemory(
  runtime: AgentRuntime,
  entry: string,
  opts: { now?: number; path?: string; heading?: string } = {},
): Promise<string> {
  const path = opts.path ?? '.quantz/memory.md';
  const note = entry.trim();
  if (!note) return readMemory(runtime, path);
  const existing = await readMemory(runtime, path);
  if (existing.includes(note)) return existing.trim();
  const heading = opts.heading ?? `Note — ${isoDay(opts.now ?? Date.now())}`;
  const block = `## ${heading}\n- ${note.replace(/\n/g, '\n  ')}`;
  const next = existing.trim() ? `${existing.trim()}\n\n${block}` : `# Project memory\n\n${block}`;
  return writeMemory(runtime, next, path);
}

/** Store a compressed session summary in project memory. */
export async function saveConversationSummary(runtime: AgentRuntime, summary: string, opts: { now?: number; path?: string } = {}): Promise<string> {
  return appendMemory(runtime, truncate(summary.trim(), 4000, '…'), {
    now: opts.now,
    path: opts.path,
    heading: `Session — ${isoDay(opts.now ?? Date.now())}`,
  });
}

/** Load AGENTS.md, project rules and memory, merged into a single rules block for the system prompt. */
export async function readProjectInstructions(
  runtime: AgentRuntime,
  opts: { extraRules?: string; maxChars?: number } = {},
): Promise<ProjectInstructions> {
  const maxChars = opts.maxChars ?? MAX_RULES_CHARS;
  const agentsMd = await readAgentsFile(runtime);
  const rules: string[] = [];
  const sections: string[] = [];

  if (agentsMd.trim()) sections.push(`## AGENTS.md\n${agentsMd.trim()}`);

  const rulesMd = await safeRead(runtime, '.quantz/rules.md');
  if (rulesMd?.trim()) sections.push(`## .quantz/rules.md\n${rulesMd.trim()}`);

  // Individual rule files under .quantz/rules/ (best effort; listDir may not exist in every runtime).
  try {
    const entries = await runtime.listDir('.quantz/rules', 1);
    const files = entries.filter((e) => e.type === 'file' && /\.(md|txt)$/i.test(e.path)).sort((a, b) => a.path.localeCompare(b.path)).slice(0, 12);
    for (const file of files) {
      const text = await safeRead(runtime, file.path);
      if (text?.trim()) {
        rules.push(file.path);
        sections.push(`## ${file.path}\n${text.trim()}`);
      }
    }
  } catch {
    // No rules directory.
  }

  if (opts.extraRules?.trim()) sections.push(`## Project configuration rules\n${opts.extraRules.trim()}`);

  const combinedRules = truncate(sections.join('\n\n'), maxChars, '\n… [rules truncated]');
  const memory = await readMemory(runtime);
  return { agentsMd, rules, memory, combinedRules };
}
