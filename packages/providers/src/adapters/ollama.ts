/** Ollama adapter: OpenAI-compatible endpoint at /v1 with a native /api/tags fallback. */

import type { AdapterContext, InferenceRequest, ModelInfo, ProviderAdapter, ProviderCredential, ProviderTestResult, StreamEvent } from '@quantz/shared';
import { errorMessage } from '@quantz/shared';
import { buildModel } from '../capabilities';
import { asArray, asRecord, asString, fetchJson, getFetch, joinUrl, ProviderHttpError } from '../http';
import { buildHeaders, createOpenAiCompatAdapter, modelFromRaw, resolveBase } from '../openai-compat';
import { PROVIDERS } from '../registry';
import { separateThinkTags, upgradeModel } from '../think-tags';

const meta = PROVIDERS.ollama;
const EMBEDDING = /(embed|bge|mxbai|all-minilm|snowflake-arctic-embed|nomic-embed)/i;

function finalize(models: ModelInfo[]): ModelInfo[] {
  return models
    .filter((m) => !EMBEDDING.test(m.id))
    .map((m) => upgradeModel(m, { tools: true }));
}

async function listModels(cred: ProviderCredential, ctx: AdapterContext = {}): Promise<ModelInfo[]> {
  const fetchFn = getFetch(ctx);
  const base = resolveBase(meta, cred);
  const headers = buildHeaders(meta, cred);
  let openAiError: unknown;

  try {
    const payload = await fetchJson<unknown>(fetchFn, { url: joinUrl(base, '/models'), method: 'GET', headers }, meta.label);
    const obj = asRecord(payload);
    if (Array.isArray(obj.data)) {
      const mapped = obj.data.map((row) => modelFromRaw('ollama', asRecord(row))).filter((m): m is ModelInfo => Boolean(m));
      return finalize(mapped);
    }
  } catch (error) {
    openAiError = error;
    if (error instanceof ProviderHttpError && error.status === 401) throw error;
  }

  // Older servers or custom builds may only expose the native API.
  const origin = base.replace(/\/v1$/, '');
  try {
    const tags = await fetchJson<unknown>(fetchFn, { url: joinUrl(origin, '/api/tags'), method: 'GET', headers }, meta.label);
    const rows = asArray(asRecord(tags).models);
    const models: ModelInfo[] = [];
    for (const row of rows) {
      const raw = asRecord(row);
      const id = asString(raw.name) || asString(raw.model);
      if (!id) continue;
      const details = asRecord(raw.details);
      const bits = [asString(details.family), asString(details.parameter_size), asString(details.quantization_level)].filter(Boolean);
      models.push(
        buildModel('ollama', {
          id,
          name: id,
          description: bits.length ? bits.join(' · ') : undefined,
          raw,
        }),
      );
    }
    return finalize(models);
  } catch (error) {
    throw openAiError ?? error;
  }
}

const base = createOpenAiCompatAdapter(meta);

export const ollamaAdapter: ProviderAdapter = {
  meta,
  listModels,
  streamChat(cred: ProviderCredential, request: InferenceRequest, ctx: AdapterContext = {}): AsyncGenerator<StreamEvent, void, unknown> {
    return separateThinkTags(base.streamChat(cred, request, ctx));
  },
  async testConnection(cred, ctx = {}): Promise<ProviderTestResult> {
    const started = Date.now();
    try {
      const models = await listModels(cred, ctx);
      return { ok: true, message: `Connected. ${models.length} local model${models.length === 1 ? '' : 's'} available.`, latencyMs: Date.now() - started, modelCount: models.length };
    } catch (error) {
      return { ok: false, message: errorMessage(error), latencyMs: Date.now() - started };
    }
  },
};
