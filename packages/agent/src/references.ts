/**
 * Context references: parse @file, @folder, @selection, @terminal, @git, @problems, @docs,
 * @codebase and @web mentions, resolve them through caller-provided resolvers, redact secrets
 * and fit the result inside a token budget. The UI uses `inclusion` to show exactly what was sent.
 */
import { estimateTokens, redactSecrets, truncate, type ContextRef, type ContextRefKind } from '@quantz/shared';

export interface Mention {
  kind: ContextRefKind;
  value: string;
  raw: string;
  index: number;
}

const MENTION_RE = /(^|[\s([{])@(file|folder|selection|terminal|git|problems|docs|codebase|web)(?::("[^"]+"|'[^']+'|\S+))?/g;

/** Parse context references from a chat message. Supports @file:src/app.ts and @"path with space" forms. */
export function parseReferences(input: string): Mention[] {
  const mentions: Mention[] = [];
  const seen = new Set<string>();
  if (!input) return mentions;
  MENTION_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = MENTION_RE.exec(input))) {
    const kind = m[2] as ContextRefKind;
    let value = m[3] ?? '';
    if (value.length >= 2 && ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))) {
      value = value.slice(1, -1);
    } else {
      // Trailing sentence punctuation is not part of an unquoted reference value.
      value = value.replace(/[.,;:!?]+$/, '');
    }
    // Skip e-mail-like text such as "user@file" — the regex requires a boundary, but double check.
    const charBefore = m.index > 0 ? input[m.index] : '';
    if (charBefore && !/[\s([{]/.test(charBefore)) continue;
    const key = `${kind}\u0000${value}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const raw = input.slice(m.index + m[1].length, m.index + m[0].length);
    mentions.push({ kind, value, raw, index: m.index + m[1].length });
  }
  return mentions;
}

export interface ReferenceContent {
  label?: string;
  content: string;
  size?: number;
}

export type ReferenceResolver = (value: string, mention: Mention) => ReferenceContent | Promise<ReferenceContent>;

export type ReferenceResolvers = Partial<Record<ContextRefKind, ReferenceResolver>>;

export interface ContextInclusion {
  kind: ContextRefKind;
  value: string;
  label: string;
  included: boolean;
  tokens: number;
  truncated: boolean;
  note?: string;
}

export interface ResolveReferencesOptions {
  maxTokens?: number;
  label?: (mention: Mention) => string;
}

export interface ResolvedReferences {
  refs: ContextRef[];
  prompt: string;
  totalTokens: number;
  truncated: boolean;
  mentions: Mention[];
  inclusion: ContextInclusion[];
}

function escapeAttr(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** Render resolved references as a prompt block. */
export function buildContextPrompt(refs: ContextRef[], maxTokens?: number): { prompt: string; totalTokens: number; truncated: boolean } {
  if (!refs.length) return { prompt: '', totalTokens: 0, truncated: false };
  const blocks: string[] = [];
  let used = 0;
  let truncated = false;
  for (const ref of refs) {
    let content = ref.content ?? '';
    if (content === '') continue;
    let tokens = estimateTokens(content);
    if (maxTokens != null && used + tokens > maxTokens) {
      const remaining = maxTokens - used;
      if (remaining < 40) {
        truncated = true;
        break;
      }
      content = truncate(content, Math.max(160, remaining * 4), '\n… [truncated to fit context budget]');
      tokens = estimateTokens(content);
      truncated = true;
    }
    used += tokens;
    blocks.push(`<ref kind="${ref.kind}" target="${escapeAttr(ref.value)}">\n${content}\n</ref>`);
  }
  if (!blocks.length) return { prompt: '', totalTokens: 0, truncated };
  return { prompt: `<context>\n${blocks.join('\n')}\n</context>`, totalTokens: used, truncated };
}

function defaultLabel(m: Mention): string {
  return m.value ? `@${m.kind}:${m.value}` : `@${m.kind}`;
}

/**
 * Resolve mentions in `input` using the provided resolvers, enforce the token budget, redact
 * high-confidence secret values, and report exactly what was included.
 */
export async function resolveReferences(
  input: string,
  resolvers: ReferenceResolvers,
  opts: ResolveReferencesOptions = {},
): Promise<ResolvedReferences> {
  const mentions = parseReferences(input);
  const maxTokens = opts.maxTokens ?? 12_000;
  const refs: ContextRef[] = [];
  const inclusion: ContextInclusion[] = [];
  let used = 0;
  let truncated = false;

  for (const mention of mentions) {
    const label = opts.label?.(mention) ?? defaultLabel(mention);
    const resolver = resolvers[mention.kind];
    if (!resolver) {
      const note = `@${mention.kind} references are not available in this environment.`;
      refs.push({ kind: mention.kind, value: mention.value, label, content: `[unavailable: ${note}]`, size: 0 });
      inclusion.push({ kind: mention.kind, value: mention.value, label, included: false, tokens: 0, truncated: false, note });
      continue;
    }
    let resolved: ReferenceContent;
    try {
      resolved = await resolver(mention.value, mention);
    } catch (error) {
      const note = `Could not resolve ${label}: ${(error as Error).message}`;
      refs.push({ kind: mention.kind, value: mention.value, label, content: `[unresolved: ${(error as Error).message}]`, size: 0 });
      inclusion.push({ kind: mention.kind, value: mention.value, label, included: false, tokens: 0, truncated: false, note });
      continue;
    }
    const finalLabel = resolved.label ? resolved.label : label;
    const { text: safeContent } = redactSecrets(resolved.content ?? '');
    let content = safeContent;
    let tokens = estimateTokens(content);
    let refTruncated = false;
    const remaining = maxTokens - used;
    if (remaining <= 20) {
      truncated = true;
      inclusion.push({ kind: mention.kind, value: mention.value, label: finalLabel, included: false, tokens: 0, truncated: true, note: 'Context budget exhausted; this reference was not included.' });
      continue;
    }
    if (tokens > remaining) {
      content = truncate(content, Math.max(160, remaining * 4), '\n… [truncated to fit context budget]');
      tokens = estimateTokens(content);
      refTruncated = true;
      truncated = true;
    }
    used += tokens;
    refs.push({ kind: mention.kind, value: mention.value, label: finalLabel, content, size: resolved.size ?? safeContent.length });
    inclusion.push({ kind: mention.kind, value: mention.value, label: finalLabel, included: true, tokens, truncated: refTruncated });
  }

  const { prompt, totalTokens, truncated: promptTruncated } = buildContextPrompt(refs, maxTokens);
  return {
    refs,
    prompt,
    totalTokens,
    truncated: truncated || promptTruncated,
    mentions,
    inclusion,
  };
}

/** Strip context mentions from a message so the model receives clean instructions. */
export function stripReferences(input: string): string {
  MENTION_RE.lastIndex = 0;
  return input
    .replace(MENTION_RE, (match, prefix: string) => (prefix ? prefix : ''))
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}
