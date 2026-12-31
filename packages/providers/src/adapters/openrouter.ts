import type { AdapterContext, ModelInfo, ProviderCredential, ProviderTestResult } from '@quantz/shared';
import { errorMessage } from '@quantz/shared';
import { buildModel, perTokenToPerMTok, prettyModelName } from '../capabilities';
import type { ModelDraft } from '../capabilities';
import { asArray, asNumber, asRecord, asString, fetchJson, getFetch, joinUrl } from '../http';
import { buildHeaders, createOpenAiCompatAdapter, resolveBase } from '../openai-compat';
import { PROVIDERS } from '../registry';

const meta = PROVIDERS.openrouter;

function openRouterHeaders(cred: ProviderCredential): Record<string, string> {
  return buildHeaders(meta, cred, {
    'http-referer': 'https://github.com/abgreplicationerr5-maker/Quantz',
    'x-title': 'Quantz',
  });
}

function toModel(raw: Record<string, unknown>): ModelInfo | null {
  const id = asString(raw.id);
  if (!id) return null;
  const pricing = asRecord(raw.pricing);
  const arch = asRecord(raw.architecture);
  const top = asRecord(raw.top_provider);
  const params = asArray(raw.supported_parameters).map((p) => String(p));
  const inputModalities = asArray(arch.input_modalities).map((m) => String(m));
  const outputModalities = asArray(arch.output_modalities).map((m) => String(m));
  if (outputModalities.length && !outputModalities.includes('text')) return null;

  const facts: NonNullable<ModelDraft['provider']> = {
    tools: params.includes('tools'),
    vision: inputModalities.includes('image'),
    reasoning: params.includes('reasoning') || params.includes('include_reasoning') || params.includes('reasoning_effort'),
  };
  const context = asNumber(top.context_length) ?? asNumber(raw.context_length);
  if (context) facts.contextWindow = context;
  const maxOut = asNumber(top.max_completion_tokens);
  if (maxOut) facts.maxOutputTokens = maxOut;
  const inCost = perTokenToPerMTok(pricing.prompt);
  const outCost = perTokenToPerMTok(pricing.completion);
  if (inCost !== undefined) facts.inputCostPerMTok = inCost;
  if (outCost !== undefined) facts.outputCostPerMTok = outCost;

  return buildModel('openrouter', {
    id,
    name: asString(raw.name) || prettyModelName(id),
    description: asString(raw.description) || undefined,
    provider: facts,
    raw,
  });
}

async function testConnection(cred: ProviderCredential, ctx: AdapterContext = {}): Promise<ProviderTestResult> {
  const started = Date.now();
  const fetchFn = getFetch(ctx);
  const base = resolveBase(meta, cred);
  if (!cred.secret || !cred.secret.trim()) {
    // The catalog endpoint is public, so probe it to give a useful reachability answer.
    try {
      const payload = await fetchJson<unknown>(fetchFn, { url: joinUrl(base, '/models'), method: 'GET', headers: openRouterHeaders(cred) }, meta.label);
      const rows = asArray(asRecord(payload).data);
      return {
        ok: false,
        message: `OpenRouter is reachable (${rows.length} models), but an API key is required for inference.`,
        latencyMs: Date.now() - started,
        modelCount: rows.length,
      };
    } catch (error) {
      return { ok: false, message: errorMessage(error), latencyMs: Date.now() - started };
    }
  }
  try {
    const json = await fetchJson<unknown>(fetchFn, { url: joinUrl(base, '/key'), method: 'GET', headers: openRouterHeaders(cred) }, meta.label);
    const data = asRecord(asRecord(json).data);
    const label = asString(data.label) || 'API key';
    const limit = data.limit;
    const limitText = limit === null || limit === undefined ? 'no spending limit' : `limit ${String(limit)}`;
    return { ok: true, message: `Connected as ${label} (${limitText}).`, latencyMs: Date.now() - started };
  } catch (error) {
    return { ok: false, message: errorMessage(error), latencyMs: Date.now() - started };
  }
}

export const openrouterAdapter = createOpenAiCompatAdapter(meta, {
  includeUsageInStream: true,
  buildHeaders: openRouterHeaders,
  mapModels(payload) {
    const rows = asArray(asRecord(payload).data);
    const models: ModelInfo[] = [];
    for (const row of rows) {
      const model = toModel(asRecord(row));
      if (model) models.push(model);
    }
    return models;
  },
  augmentBody(body, request) {
    // OpenRouter exposes a unified reasoning object instead of OpenAI's reasoning_effort.
    if (request.reasoningEffort && request.reasoningEffort !== 'none') {
      body.reasoning = { effort: request.reasoningEffort };
    }
  },
  testConnection,
});
