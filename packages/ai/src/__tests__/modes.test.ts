import { describe, expect, it } from 'vitest';
import {
  AI_CATEGORIES,
  CLOUD_MODES,
  CLOUD_MODE_INFO,
  DEFAULT_AI_SELECTION,
  FREE_API_PRIVACY_NOTICE,
  LOCAL_MODES,
  LOCAL_MODE_INFO,
  getOptionsForCategory,
  getSelectedMode,
  isFreeSelection,
  isLocalSelection,
  normalizeSelection,
  selectionLabel,
  usesApiKey,
} from '../modes';

describe('AI mode option names', () => {
  it('uses the exact Cloud option names', () => {
    expect(CLOUD_MODES).toEqual(['API Key Mode', 'Cloud Environment', 'Free API']);
  });

  it('uses the exact Local option name', () => {
    expect(LOCAL_MODES).toEqual(['Local AI Model']);
  });

  it('defaults to Cloud with API Key Mode', () => {
    expect(DEFAULT_AI_SELECTION).toEqual({
      category: 'cloud',
      cloudMode: 'API Key Mode',
      localMode: 'Local AI Model',
    });
    expect(DEFAULT_AI_SELECTION.category).toBe('cloud');
  });

  it('defines both primary categories', () => {
    expect(AI_CATEGORIES.map((c) => c.id)).toEqual(['cloud', 'local']);
    expect(AI_CATEGORIES.map((c) => c.label)).toEqual(['Cloud', 'Local']);
  });

  it('has metadata for every option', () => {
    for (const mode of CLOUD_MODES) expect(CLOUD_MODE_INFO[mode].label).toBe(mode);
    for (const mode of LOCAL_MODES) expect(LOCAL_MODE_INFO[mode].label).toBe(mode);
    expect(CLOUD_MODE_INFO['Free API'].isFree).toBe(true);
    expect(CLOUD_MODE_INFO['API Key Mode'].requiresKey).toBe(true);
    expect(LOCAL_MODE_INFO['Local AI Model'].requiresKey).toBe(false);
  });

  it('normalizes invalid selections back to safe defaults', () => {
    expect(normalizeSelection(null)).toEqual(DEFAULT_AI_SELECTION);
    expect(normalizeSelection({ category: 'local', cloudMode: 'Nonsense' as never, localMode: 'Local AI Model' })).toEqual({
      category: 'local',
      cloudMode: 'API Key Mode',
      localMode: 'Local AI Model',
    });
    expect(normalizeSelection({ category: 'cloud', cloudMode: 'Free API' }).cloudMode).toBe('Free API');
  });

  it('returns options per category', () => {
    expect(getOptionsForCategory('cloud')).toEqual(['API Key Mode', 'Cloud Environment', 'Free API']);
    expect(getOptionsForCategory('local')).toEqual(['Local AI Model']);
  });

  it('reports labels and helper predicates', () => {
    expect(getSelectedMode({ category: 'cloud', cloudMode: 'Free API', localMode: 'Local AI Model' })).toBe('Free API');
    expect(getSelectedMode({ category: 'local', cloudMode: 'Free API', localMode: 'Local AI Model' })).toBe('Local AI Model');
    expect(selectionLabel({ category: 'cloud', cloudMode: 'API Key Mode', localMode: 'Local AI Model' })).toBe('Cloud · API Key Mode');
    expect(selectionLabel({ category: 'local', cloudMode: 'API Key Mode', localMode: 'Local AI Model' })).toBe('Local · Local AI Model');
    const free = { category: 'cloud' as const, cloudMode: 'Free API' as const, localMode: 'Local AI Model' as const };
    expect(isFreeSelection(free)).toBe(true);
    expect(usesApiKey(free)).toBe(false);
    expect(isLocalSelection(free)).toBe(false);
    expect(isFreeSelection({ ...free, category: 'local' })).toBe(false);
    expect(isLocalSelection({ ...free, category: 'local' })).toBe(true);
  });

  it('states the Free API privacy notice with clear scope limits', () => {
    expect(FREE_API_PRIVACY_NOTICE).toContain('community-hosted');
    expect(FREE_API_PRIVACY_NOTICE).toContain('never sent automatically');
  });
});
