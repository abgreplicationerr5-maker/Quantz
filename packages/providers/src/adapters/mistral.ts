import type { ModelInfo } from '@quantz/shared';
import { buildModel, prettyModelName } from '../capabilities';
import type { ModelDraft } from '../capabilities';
import { asNumber, asRecord, asString } from '../http';
import { createOpenAiCompatAdapter } from '../openai-compat';
import { PROVIDERS } from '../registry';

const meta = PROVIDERS.mistral;

function toModel(raw: Record<string, unknown>): ModelInfo | null {
  const id = asString(raw.id);
  if (!id) return null;
  const caps = asRecord(raw.capabilities);
  if (caps.completion_chat === false) return null;
  if (/(embed|moderation|ocr|vision-encoder)/i.test(id) && caps.completion_chat !== true) return null;

  const facts: NonNullable<ModelDraft['provider']> = {};
  if (typeof caps.function_calling === 'boolean') facts.tools = caps.function_calling;
  if (typeof caps.vision === 'boolean') facts.vision = caps.vision;
  if (typeof caps.reasoning === 'boolean') facts.reasoning = caps.reasoning;
  const context = asNumber(raw.max_context_length) ?? asNumber(raw.context_length);
  if (context) facts.contextWindow = context;

  return buildModel('mistral', {
    id,
    name: asString(raw.name) || prettyModelName(id),
    description: asString(raw.description) || undefined,
    provider: Object.keys(facts).length ? facts : undefined,
    deprecated: raw.deprecation === true || raw.deprecated === true ? true : undefined,
    raw,
  });
}

/**
 * Mistral's chat completions endpoint is OpenAI-compatible. Model capabilities
 * (`function_calling`, `vision`, `reasoning`) come from each model's entry in `/v1/models`.
 */
export const mistralAdapter = createOpenAiCompatAdapter(meta, {
  mapModel: toModel,
});
