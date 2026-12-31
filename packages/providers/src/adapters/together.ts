import type { ModelInfo } from '@quantz/shared';
import { buildModel, perMTok, prettyModelName } from '../capabilities';
import type { ModelDraft } from '../capabilities';
import { asArray, asNumber, asRecord, asString } from '../http';
import { createOpenAiCompatAdapter } from '../openai-compat';
import { PROVIDERS } from '../registry';

const NON_CHAT_TYPE = /(embed|image|audio|video|rerank|moderation)/i;

function toModel(raw: Record<string, unknown>): ModelInfo | null {
  const id = asString(raw.id);
  if (!id) return null;
  const type = asString(raw.type).toLowerCase();
  if (type && !['chat', 'language', 'code'].includes(type)) return null;
  if (!type && NON_CHAT_TYPE.test(id)) return null;

  const facts: NonNullable<ModelDraft['provider']> = {};
  const context = asNumber(raw.context_length);
  if (context) facts.contextWindow = context;
  const pricing = asRecord(raw.pricing);
  const input = perMTok(pricing.input);
  const output = perMTok(pricing.output);
  if (input !== undefined) facts.inputCostPerMTok = input;
  if (output !== undefined) facts.outputCostPerMTok = output;

  return buildModel('together', {
    id,
    name: asString(raw.display_name) || asString(raw.name) || prettyModelName(id),
    provider: Object.keys(facts).length ? facts : undefined,
    raw,
  });
}

/** Together AI: OpenAI-compatible chat with per-1M-token pricing and context length in `/models`. */
export const togetherAdapter = createOpenAiCompatAdapter(PROVIDERS.together, {
  mapModels(payload) {
    const rows = asArray(asRecord(payload).data);
    const models: ModelInfo[] = [];
    for (const row of rows) {
      const model = toModel(asRecord(row));
      if (model) models.push(model);
    }
    return models;
  },
});
