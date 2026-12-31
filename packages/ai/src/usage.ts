/** Token usage, cost estimation and spending-limit helpers. */
import { uid } from '@quantz/shared';
import type { UsageInfo, UsageRecord } from '@quantz/shared';

export interface ModelPricing {
  inputCostPerMTok?: number;
  outputCostPerMTok?: number;
}

export interface UsageDelta {
  inputTokens: number;
  outputTokens: number;
  reasoningTokens?: number;
  totalTokens?: number;
}

/**
 * Compute cost in USD from provider-reported token counts and per-million-token prices.
 * Returns undefined when either price is unknown. Never guesses prices.
 */
export function computeCostUsd(usage: Pick<UsageDelta, 'inputTokens' | 'outputTokens'>, pricing: ModelPricing): number | undefined {
  const { inputCostPerMTok, outputCostPerMTok } = pricing;
  if (inputCostPerMTok === undefined || outputCostPerMTok === undefined) return undefined;
  if (inputCostPerMTok < 0 || outputCostPerMTok < 0) return undefined;
  const cost = (usage.inputTokens / 1_000_000) * inputCostPerMTok + (usage.outputTokens / 1_000_000) * outputCostPerMTok;
  return Math.round(cost * 1e8) / 1e8;
}

export function addUsage(current: UsageInfo | undefined, delta: UsageDelta & { costUsd?: number }): UsageInfo {
  const base: UsageInfo = current ?? { inputTokens: 0, outputTokens: 0, requests: 0 };
  const inputTokens = base.inputTokens + Math.max(0, delta.inputTokens || 0);
  const outputTokens = base.outputTokens + Math.max(0, delta.outputTokens || 0);
  const reasoningTokens =
    (base.reasoningTokens ?? 0) + Math.max(0, delta.reasoningTokens ?? 0) || undefined;
  const costUsd = delta.costUsd !== undefined ? (base.costUsd ?? 0) + delta.costUsd : base.costUsd;
  return {
    inputTokens,
    outputTokens,
    totalTokens: delta.totalTokens && delta.totalTokens > 0 ? (base.totalTokens ?? base.inputTokens + base.outputTokens) + delta.totalTokens : inputTokens + outputTokens,
    ...(reasoningTokens ? { reasoningTokens } : {}),
    ...(costUsd !== undefined ? { costUsd } : {}),
    requests: (base.requests ?? 0) + 1,
  };
}

export function createUsageRecord(input: {
  provider: string;
  model: string;
  mode: string;
  inputTokens: number;
  outputTokens: number;
  costUsd?: number;
  conversationId?: string;
  timestamp?: number;
}): UsageRecord {
  return {
    id: uid('usage'),
    timestamp: input.timestamp ?? Date.now(),
    provider: input.provider,
    model: input.model,
    mode: input.mode,
    inputTokens: Math.max(0, input.inputTokens || 0),
    outputTokens: Math.max(0, input.outputTokens || 0),
    ...(input.costUsd !== undefined ? { costUsd: input.costUsd } : {}),
    ...(input.conversationId ? { conversationId: input.conversationId } : {}),
  };
}

export interface UsageSummary {
  requests: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  costUsd: number;
  /** True when at least one record had no known price, so costUsd is a lower bound. */
  costIncomplete: boolean;
  byProvider: Record<string, { requests: number; inputTokens: number; outputTokens: number; costUsd: number }>;
}

export function summarizeUsage(records: UsageRecord[]): UsageSummary {
  const summary: UsageSummary = {
    requests: 0,
    inputTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    costUsd: 0,
    costIncomplete: false,
    byProvider: {},
  };
  for (const record of records) {
    summary.requests += 1;
    summary.inputTokens += record.inputTokens;
    summary.outputTokens += record.outputTokens;
    summary.totalTokens += record.inputTokens + record.outputTokens;
    if (record.costUsd === undefined) summary.costIncomplete = true;
    else summary.costUsd += record.costUsd;
    const p = (summary.byProvider[record.provider] ??= { requests: 0, inputTokens: 0, outputTokens: 0, costUsd: 0 });
    p.requests += 1;
    p.inputTokens += record.inputTokens;
    p.outputTokens += record.outputTokens;
    if (record.costUsd !== undefined) p.costUsd += record.costUsd;
  }
  summary.costUsd = Math.round(summary.costUsd * 1e6) / 1e6;
  return summary;
}

export function totalCostUsd(records: UsageRecord[]): number {
  return Math.round(records.reduce((sum, r) => sum + (r.costUsd ?? 0), 0) * 1e6) / 1e6;
}

/** True when recorded spending plus an optional pending cost reaches or exceeds the limit. */
export function exceedsSpendingLimit(records: UsageRecord[], limitUsd: number | undefined, additionalCostUsd = 0): boolean {
  if (limitUsd === undefined || limitUsd === null || Number.isNaN(limitUsd) || limitUsd < 0) return false;
  return totalCostUsd(records) + additionalCostUsd >= limitUsd;
}

export function remainingBudgetUsd(records: UsageRecord[], limitUsd: number | undefined): number | undefined {
  if (limitUsd === undefined || limitUsd === null) return undefined;
  return Math.max(0, limitUsd - totalCostUsd(records));
}

/** Compact token counts for status bars: 950 -> "950", 12_300 -> "12.3K", 1_250_000 -> "1.25M". */
export function formatTokenCount(count: number | undefined | null): string {
  if (count === undefined || count === null || Number.isNaN(count)) return '—';
  if (count < 1000) return String(Math.round(count));
  if (count < 1_000_000) {
    const k = count / 1000;
    return `${k >= 100 ? Math.round(k) : k.toFixed(1).replace(/\.0$/, '')}K`;
  }
  const m = count / 1_000_000;
  return `${m >= 100 ? Math.round(m) : m.toFixed(2).replace(/\.?0+$/, '')}M`;
}

export function formatUsd(amount: number | undefined | null): string {
  if (amount === undefined || amount === null || Number.isNaN(amount)) return '—';
  if (amount === 0) return '$0.00';
  if (amount < 0.01) return `$${amount.toFixed(4)}`;
  return `$${amount.toFixed(2)}`;
}

/** Percentage of context window used (0-100, clamped). */
export function contextUsagePercent(usedTokens: number, contextWindow: number | undefined): number | undefined {
  if (!contextWindow || contextWindow <= 0) return undefined;
  return Math.max(0, Math.min(100, Math.round((usedTokens / contextWindow) * 100)));
}

/** Filter records to a time window, e.g. the last 30 days. */
export function usageSince(records: UsageRecord[], sinceMs: number): UsageRecord[] {
  return records.filter((r) => r.timestamp >= sinceMs);
}

/** Group usage records by UTC day for simple charting. */
export function usageByDay(records: UsageRecord[]): Array<{ day: string; requests: number; tokens: number; costUsd: number }> {
  const map = new Map<string, { day: string; requests: number; tokens: number; costUsd: number }>();
  for (const r of records) {
    const day = new Date(r.timestamp).toISOString().slice(0, 10);
    const entry = map.get(day) ?? { day, requests: 0, tokens: 0, costUsd: 0 };
    entry.requests += 1;
    entry.tokens += r.inputTokens + r.outputTokens;
    entry.costUsd += r.costUsd ?? 0;
    map.set(day, entry);
  }
  return [...map.values()].sort((a, b) => a.day.localeCompare(b.day));
}
