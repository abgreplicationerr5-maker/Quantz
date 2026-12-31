/** Azure OpenAI adapter: api-key auth, deployment routing and api-version query parameter. */

import type { AdapterContext, InferenceRequest, ModelInfo, ProviderCredential, ProviderTestResult } from '@quantz/shared';
import { errorMessage } from '@quantz/shared';
import { buildModel } from '../capabilities';
import { asArray, asRecord, asString, fetchJson, getFetch, joinUrl } from '../http';
import { createOpenAiCompatAdapter, modelFromRaw } from '../openai-compat';
import { PROVIDERS } from '../registry';

const meta = PROVIDERS['azure-openai'];
const DEFAULT_API_VERSION = '2024-10-21';

/** Resolve the `/openai` base of the Azure resource from baseUrl or extra.resource. */
function openaiBase(cred: ProviderCredential): string {
  const explicit = cred.baseUrl?.trim();
  const resource = cred.extra?.resource?.trim();
  let root = explicit || (resource ? `https://${resource}.openai.azure.com` : '');
  if (!root) {
    throw new Error('Azure OpenAI: set a resource name or a base URL (https://<resource>.openai.azure.com).');
  }
  root = root.replace(/\/+$/, '');
  if (/\/openai$/i.test(root)) return root;
  return `${root}/openai`;
}

function apiVersion(cred: ProviderCredential): string {
  return cred.extra?.apiVersion?.trim() || DEFAULT_API_VERSION;
}

function deploymentName(cred: ProviderCredential, request?: InferenceRequest): string {
  const deployment = cred.extra?.deployment?.trim();
  if (deployment) return deployment;
  return request?.model ?? '';
}

function buildUrl(cred: ProviderCredential, path: string, request?: InferenceRequest): string {
  const base = openaiBase(cred);
  if (path === '/models') {
    return `${joinUrl(base, '/models')}?api-version=${encodeURIComponent(apiVersion(cred))}`;
  }
  const deployment = deploymentName(cred, request);
  if (!deployment) {
    throw new Error('Azure OpenAI: choose a deployment (or a model ID to use as the deployment name).');
  }
  return `${joinUrl(base, `/deployments/${encodeURIComponent(deployment)}/chat/completions`)}?api-version=${encodeURIComponent(apiVersion(cred))}`;
}

async function fetchRawModels(cred: ProviderCredential, ctx: AdapterContext = {}): Promise<ModelInfo[]> {
  const fetchFn = getFetch(ctx);
  const url = buildUrl(cred, '/models');
  const headers: Record<string, string> = {
    accept: 'application/json',
    'api-key': cred.secret || '',
  };
  const payload = await fetchJson<unknown>(fetchFn, { url, method: 'GET', headers }, meta.label);
  const rows = asArray(asRecord(payload).data);
  const models: ModelInfo[] = [];
  for (const row of rows) {
    const raw = asRecord(row);
    const id = asString(raw.id);
    if (!id) continue;
    const mapped = modelFromRaw('azure-openai', raw);
    if (mapped) models.push(mapped);
  }
  return models;
}

const base = createOpenAiCompatAdapter(meta, {
  buildUrl,
});

async function listModels(cred: ProviderCredential, ctx: AdapterContext = {}): Promise<ModelInfo[]> {
  if (!cred.secret || !cred.secret.trim()) {
    throw new Error('Azure OpenAI: API key is missing.');
  }
  const deployment = cred.extra?.deployment?.trim();
  if (deployment) {
    // All chat requests are routed to the configured deployment, so expose it as the selectable model.
    const inferred = buildModel('azure-openai', { id: deployment, name: deployment });
    return [inferred];
  }
  return fetchRawModels(cred, ctx);
}

async function testConnection(cred: ProviderCredential, ctx: AdapterContext = {}): Promise<ProviderTestResult> {
  const started = Date.now();
  if (!cred.secret || !cred.secret.trim()) {
    return { ok: false, message: 'Azure OpenAI: API key is missing.', latencyMs: 0 };
  }
  try {
    // Always probe the service even when a deployment is configured, so the key and endpoint are verified.
    const models = await fetchRawModels(cred, ctx);
    return {
      ok: true,
      message: models.length ? `Connected. ${models.length} models available.` : 'Connected. The service returned no models; enter a deployment name.',
      latencyMs: Date.now() - started,
      modelCount: models.length,
    };
  } catch (error) {
    return { ok: false, message: errorMessage(error), latencyMs: Date.now() - started };
  }
}

export const azureAdapter = {
  meta,
  listModels,
  testConnection,
  streamChat(cred: ProviderCredential, request: InferenceRequest, ctx: AdapterContext = {}) {
    // If a deployment is configured, it overrides the selected model for routing.
    const effectiveModel = cred.extra?.deployment?.trim() || request.model;
    return base.streamChat(cred, { ...request, model: effectiveModel }, ctx);
  },
};
