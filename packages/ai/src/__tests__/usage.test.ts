import { describe, expect, it } from 'vitest';
import type { UsageRecord } from '@quantz/shared';
import {
  addUsage,
  computeCostUsd,
  contextUsagePercent,
  createUsageRecord,
  exceedsSpendingLimit,
  formatTokenCount,
  formatUsd,
  remainingBudgetUsd,
  summarizeUsage,
  totalCostUsd,
  usageByDay,
  usageSince,
} from '../usage';

const record = (overrides: Partial<UsageRecord> = {}): UsageRecord => ({
  id: overrides.id ?? Math.random().toString(36),
  timestamp: overrides.timestamp ?? Date.UTC(2026, 11, 30, 12, 0, 0),
  provider: overrides.provider ?? 'openai',
  model: overrides.model ?? 'gpt-x',
  mode: overrides.mode ?? 'API Key Mode',
  inputTokens: overrides.inputTokens ?? 1000,
  outputTokens: overrides.outputTokens ?? 500,
  ...(overrides.costUsd !== undefined ? { costUsd: overrides.costUsd } : {}),
});

describe('computeCostUsd', () => {
  it('computes cost from per-million-token prices', () => {
    // 1M input tokens at $3 + 1M output at $15
    expect(computeCostUsd({ inputTokens: 1_000_000, outputTokens: 1_000_000 }, { inputCostPerMTok: 3, outputCostPerMTok: 15 })).toBe(18);
    expect(computeCostUsd({ inputTokens: 1500, outputTokens: 500 }, { inputCostPerMTok: 2, outputCostPerMTok: 8 })).toBeCloseTo(0.007, 6);
  });

  it('returns undefined when pricing is not known (never guesses)', () => {
    expect(computeCostUsd({ inputTokens: 1000, outputTokens: 500 }, {})).toBeUndefined();
    expect(computeCostUsd({ inputTokens: 1000, outputTokens: 500 }, { inputCostPerMTok: 3 })).toBeUndefined();
    expect(computeCostUsd({ inputTokens: 1000, outputTokens: 500 }, { inputCostPerMTok: -1, outputCostPerMTok: 2 })).toBeUndefined();
  });
});

describe('addUsage', () => {
  it('accumulates token counts and requests', () => {
    const first = addUsage(undefined, { inputTokens: 100, outputTokens: 50 });
    expect(first).toMatchObject({ inputTokens: 100, outputTokens: 50, totalTokens: 150, requests: 1 });
    const second = addUsage(first, { inputTokens: 200, outputTokens: 20, reasoningTokens: 10, costUsd: 0.002 });
    expect(second).toMatchObject({ inputTokens: 300, outputTokens: 70, totalTokens: 370, reasoningTokens: 10, requests: 2, costUsd: 0.002 });
    expect(second.costUsd).toBeCloseTo(0.002, 8);
  });

  it('keeps cost undefined when no delta carries a cost', () => {
    const usage = addUsage(undefined, { inputTokens: 5, outputTokens: 5 });
    expect(usage.costUsd).toBeUndefined();
  });
});

describe('records and summaries', () => {
  it('creates usage records with ids', () => {
    const r = createUsageRecord({ provider: 'anthropic', model: 'claude-x', mode: 'API Key Mode', inputTokens: 10, outputTokens: 20, costUsd: 0.001 });
    expect(r.id).toMatch(/^usage_/);
    expect(r.timestamp).toBeGreaterThan(0);
    expect(r.costUsd).toBe(0.001);
  });

  it('summarizes usage overall and per provider', () => {
    const summary = summarizeUsage([
      record({ provider: 'openai', inputTokens: 1000, outputTokens: 500, costUsd: 0.01 }),
      record({ provider: 'openai', inputTokens: 2000, outputTokens: 1000, costUsd: 0.02 }),
      record({ provider: 'aihorde', inputTokens: 500, outputTokens: 250 }),
    ]);
    expect(summary.requests).toBe(3);
    expect(summary.inputTokens).toBe(3500);
    expect(summary.outputTokens).toBe(1750);
    expect(summary.totalTokens).toBe(5250);
    expect(summary.costUsd).toBeCloseTo(0.03, 6);
    expect(summary.costIncomplete).toBe(true);
    expect(summary.byProvider.openai).toMatchObject({ requests: 2, inputTokens: 3000, outputTokens: 1500 });
    expect(summary.byProvider.aihorde.requests).toBe(1);
  });

  it('reports cost incomplete only when a record lacks a price', () => {
    const summary = summarizeUsage([record({ costUsd: 0.5 }), record({ costUsd: 0.25 })]);
    expect(summary.costIncomplete).toBe(false);
    expect(summary.costUsd).toBe(0.75);
    expect(totalCostUsd([record({ costUsd: 0.5 }), record()])).toBe(0.5);
  });

  it('enforces spending limits', () => {
    const records = [record({ costUsd: 0.6 }), record({ costUsd: 0.3 })];
    expect(exceedsSpendingLimit(records, undefined)).toBe(false);
    expect(exceedsSpendingLimit(records, 1)).toBe(false);
    expect(exceedsSpendingLimit(records, 0.9)).toBe(true);
    expect(exceedsSpendingLimit(records, 1, 0.1)).toBe(true);
    expect(exceedsSpendingLimit(records, 0)).toBe(true);
    expect(remainingBudgetUsd(records, 2)).toBeCloseTo(1.1, 6);
    expect(remainingBudgetUsd(records, undefined)).toBeUndefined();
    expect(remainingBudgetUsd(records, 0.5)).toBe(0);
  });

  it('groups by UTC day and filters by time window', () => {
    const records = [
      record({ timestamp: Date.UTC(2026, 11, 29, 23, 0, 0), inputTokens: 100, outputTokens: 100, costUsd: 0.01 }),
      record({ timestamp: Date.UTC(2026, 11, 30, 1, 0, 0), inputTokens: 200, outputTokens: 100, costUsd: 0.02 }),
      record({ timestamp: Date.UTC(2026, 11, 30, 5, 0, 0), inputTokens: 50, outputTokens: 50 }),
    ];
    const days = usageByDay(records);
    expect(days).toHaveLength(2);
    expect(days[0]).toMatchObject({ day: '2026-12-29', requests: 1, tokens: 200 });
    expect(days[1]).toMatchObject({ day: '2026-12-30', requests: 2, tokens: 400 });
    expect(days[1].costUsd).toBeCloseTo(0.02, 6);
    expect(usageSince(records, Date.UTC(2026, 11, 30, 0, 0, 0))).toHaveLength(2);
  });
});

describe('formatting', () => {
  it('formats token counts compactly', () => {
    expect(formatTokenCount(undefined)).toBe('—');
    expect(formatTokenCount(0)).toBe('0');
    expect(formatTokenCount(950)).toBe('950');
    expect(formatTokenCount(1000)).toBe('1K');
    expect(formatTokenCount(12_300)).toBe('12.3K');
    expect(formatTokenCount(128_000)).toBe('128K');
    expect(formatTokenCount(1_250_000)).toBe('1.25M');
  });

  it('formats USD amounts', () => {
    expect(formatUsd(undefined)).toBe('—');
    expect(formatUsd(0)).toBe('$0.00');
    expect(formatUsd(0.0042)).toBe('$0.0042');
    expect(formatUsd(1.234)).toBe('$1.23');
  });

  it('computes context usage percentage', () => {
    expect(contextUsagePercent(50_000, 200_000)).toBe(25);
    expect(contextUsagePercent(300_000, 200_000)).toBe(100);
    expect(contextUsagePercent(1000, undefined)).toBeUndefined();
    expect(contextUsagePercent(1000, 0)).toBeUndefined();
  });
});
