/** Cloudflare Workers AI adapter: OpenAI-compatible chat + model search discovery. */

import type { AdapterContext, ModelInfo, ProviderCredential, ProviderTestResult } from '@quantz/shared';
import { errorMessage } from '@quantz/shared';
import { buildModel } from '../capabilities';
import type { ModelDraft } from '../capabilities';
import { asArray, asNumber, asRecord, asString, fetchJson, getFetch, joinUrl } from '../http';
import { buildHeaders, createOpenAiCompatAdapter } from '../openai-compat';
import { PROVIDERS } from '../registry';

const meta = PROVIDERS['cloudflare-workers-ai'];

function accountIdOf(cred: ProviderCredential): string {
  const id = cred.extra?.accountId?.trim();
  if (!id) throw new Error('Cloudflare Workers AI: Account ID is required (credential settings).');
  return id;
}

function compatBase(cred: ProviderCredential): string {
  const explicit = cred.baseUrl?.trim();
  if (explicit) return explicit.replace(/\/+$/, '');
  return `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountIdOf(cred))}/ai/v1`;
}

function propertyValue(raw: Record<string, unknown>, propertyId: string): unknown {
  for (const item of asArray(raw.properties)) {
    const prop = asRecord(item);
    if (asString(prop.property_id) === propertyId) return prop.value;
  }
  return undefined;
}

async function listModels(cred: ProviderCredential, ctx: AdapterContext = {}): Promise<ModelInfo[]> {
  const fetchFn = getFetch(ctx);
  const accountId = accountIdOf(cred);
  const url = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/ai/models/search?task=Text%20Generation&per_page=100`;
  const payload = await fetchJson<unknown>(fetchFn, { url, method: 'GET', headers: buildHeaders(meta, cred) }, meta.label);
  const results = asArray(asRecord(payload).result);
  const models: ModelInfo[] = [];
  for (const row of results) {
    const raw = asRecord(row);
    const id = asString(raw.name) || asString(raw.id);
    if (!id) continue;
    const task = asString(asRecord(raw.task).name);
    if (task && task !== 'Text Generation') continue;
    const facts: NonNullable<ModelDraft['provider']> = {};
    const context = asNumber(propertyValue(raw, 'context_window')) ?? asNumber(asRecord(raw.properties).context_window);
    if (context) facts.contextWindow = context;
    const mapped = buildModel('cloudflare-workers-ai', {
      id,
      name: id,
      description: asString(raw.description) || undefined,
      provider: Object.keys(facts).length ? facts : undefined,
      raw,
    });
    models.push(mapped);
  }
  return models;
}

const base = createOpenAiCompatAdapter(meta, {
  buildUrl(cred, path) {
    return joinUrl(compatBase(cred), path);
  },
  buildHeaders(cred) {
    return buildHeaders(meta, cred);
  },
  augmentBody(body, request) {
    body.model = request.model;
  },
});

async function testConnection(cred: ProviderCredential, ctx: AdapterContext = {}): Promise<ProviderTestResult> {
  const started = Date.now();
  try {
    const models = await listModels(cred, ctx);
    return { ok: true, message: `Connected. ${models.length} text generation models available.`, latencyMs: Date.now() - started, modelCount: models.length };
  } catch (error) {
    return { ok: false, message: errorMessage(error), latencyMs: Date.now() - started };
  }
}

export const cloudflareAdapter = {
  meta,
  listModels,
  testConnection,
  streamChat: base.streamChat,
};
