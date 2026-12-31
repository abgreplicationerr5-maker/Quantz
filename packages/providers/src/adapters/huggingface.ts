import type { InferenceRequest, ModelInfo, ProviderCredential, StreamEvent } from '@quantz/shared';
import { asArray, asRecord } from '../http';
import { createOpenAiCompatAdapter, modelFromRaw } from '../openai-compat';
import { PROVIDERS } from '../registry';
import { looksToolCapable, separateThinkTags, upgradeModel } from '../think-tags';

const meta = PROVIDERS.huggingface;

/**
 * Hugging Face Inference Providers (router). The router exposes an OpenAI-compatible
 * chat endpoint and a model catalog. Open-weight models sometimes print their reasoning
 * inside `...` blocks; those are split into reasoning events.
 */
const base = createOpenAiCompatAdapter(meta, {
  mapModels(payload) {
    const obj = asRecord(payload);
    const rows: unknown[] = Array.isArray(payload) ? payload : asArray(obj.data);
    const models: ModelInfo[] = [];
    for (const row of rows) {
      const raw = asRecord(row);
      const model = modelFromRaw('huggingface', raw);
      if (model) models.push(upgradeModel(model, { tools: looksToolCapable(model.id) }));
    }
    return models;
  },
});

export const huggingfaceAdapter = {
  meta,
  listModels: base.listModels,
  testConnection: base.testConnection,
  streamChat(cred: ProviderCredential, request: InferenceRequest, ctx = {}): AsyncGenerator<StreamEvent, void, unknown> {
    return separateThinkTags(base.streamChat(cred, request, ctx));
  },
};
