/** llama.cpp (llama-server) adapter: OpenAI-compatible chat, with context size from /props or /v1/models meta. */

import type { AdapterContext, InferenceRequest, ModelInfo, ProviderAdapter, ProviderCredential, ProviderTestResult, StreamEvent } from '@quantz/shared';
import { errorMessage } from '@quantz/shared';
import { buildModel } from '../capabilities';
import type { ModelDraft } from '../capabilities';
import { asArray, asNumber, asRecord, asString, fetchJson, getFetch, joinUrl } from '../http';
import { buildHeaders, createOpenAiCompatAdapter, resolveBase } from '../openai-compat';
import { PROVIDERS } from '../registry';
import { separateThinkTags, upgradeModel } from '../think-tags';

const meta = PROVIDERS.llamacpp;

async function listModels(cred: ProviderCredential, ctx: AdapterContext = {}): Promise<ModelInfo[]> {
  const fetchFn = getFetch(ctx);
  const base = resolveBase(meta, cred);
  const headers = buildHeaders(meta, cred);
  const payload = await fetchJson<unknown>(fetchFn, { url: joinUrl(base, '/models'), method: 'GET', headers }, meta.label);

  // llama-server /props reports the context size the server was actually started with.
  let serverCtx: number | undefined;
  try {
    const origin = base.replace(/\/v1$/, '');
    const props = await fetchJson<unknown>(fetchFn, { url: joinUrl(origin, '/props'), method: 'GET', headers }, meta.label);
    const settings = asRecord(asRecord(props).default_generation_settings);
    serverCtx = asNumber(settings.n_ctx);
  } catch {
    // /props is optional (older builds or reverse proxies may not expose it).
  }

  const rows = asArray(asRecord(payload).data);
  const models: ModelInfo[] = [];
  for (const row of rows) {
    const raw = asRecord(row);
    const id = asString(raw.id);
    if (!id) continue;
    const info = asRecord(raw.meta);
    const contextWindow = serverCtx ?? asNumber(info.n_ctx_train) ?? asNumber(info.n_ctx);
    const facts: NonNullable<ModelDraft['provider']> = {};
    if (contextWindow) facts.contextWindow = contextWindow;
    const model = buildModel('llamacpp', {
      id,
      name: id.split(/[\\/]/).pop() || id,
      provider: Object.keys(facts).length ? facts : undefined,
      raw,
    });
    models.push(upgradeModel(model, { tools: true }));
  }
  return models;
}

const base = createOpenAiCompatAdapter(meta);

export const llamacppAdapter: ProviderAdapter = {
  meta,
  listModels,
  streamChat(cred: ProviderCredential, request: InferenceRequest, ctx: AdapterContext = {}): AsyncGenerator<StreamEvent, void, unknown> {
    return separateThinkTags(base.streamChat(cred, request, ctx));
  },
  async testConnection(cred, ctx = {}): Promise<ProviderTestResult> {
    const started = Date.now();
    try {
      const models = await listModels(cred, ctx);
      return { ok: true, message: `Connected. ${models.length} model${models.length === 1 ? '' : 's'} served by llama.cpp.`, latencyMs: Date.now() - started, modelCount: models.length };
    } catch (error) {
      return { ok: false, message: errorMessage(error), latencyMs: Date.now() - started };
    }
  },
};
