/** Custom OpenAI-compatible endpoint: user-supplied base URL, optional key and custom headers. */

import type { AdapterContext, InferenceRequest, ModelInfo, ProviderCredential, ProviderTestResult } from '@quantz/shared';
import { errorMessage } from '@quantz/shared';
import { ProviderHttpError } from '../http';
import { createOpenAiCompatAdapter } from '../openai-compat';
import { PROVIDERS } from '../registry';

const meta = PROVIDERS['custom-openai'];

function requireBase(cred: ProviderCredential): string {
  const base = cred.baseUrl?.trim();
  if (!base) {
    throw new Error('Custom OpenAI-compatible: a base URL is required (for example https://host/v1).');
  }
  return base.replace(/\/+$/, '');
}

const base = createOpenAiCompatAdapter(meta);

async function listModels(cred: ProviderCredential, ctx: AdapterContext = {}): Promise<ModelInfo[]> {
  requireBase(cred);
  try {
    return await base.listModels(cred, ctx);
  } catch (error) {
    // Many OpenAI-compatible servers do not implement GET /models. Let the user type a model ID instead.
    if (error instanceof ProviderHttpError && (error.status === 404 || error.status === 405 || error.status === 501)) {
      return [];
    }
    throw error;
  }
}

async function testConnection(cred: ProviderCredential, ctx: AdapterContext = {}): Promise<ProviderTestResult> {
  const started = Date.now();
  if (!cred.baseUrl?.trim()) {
    return { ok: false, message: 'Custom OpenAI-compatible: a base URL is required.', latencyMs: 0 };
  }
  try {
    const models = await base.listModels(cred, ctx);
    return { ok: true, message: `Connected. ${models.length} models available.`, latencyMs: Date.now() - started, modelCount: models.length };
  } catch (error) {
    const latencyMs = Date.now() - started;
    if (error instanceof ProviderHttpError && (error.status === 404 || error.status === 405 || error.status === 501)) {
      return {
        ok: true,
        message: 'Endpoint reachable. Model discovery is not available; enter a model ID manually.',
        latencyMs,
      };
    }
    return { ok: false, message: errorMessage(error), latencyMs };
  }
}

export const customAdapter = {
  meta,
  listModels,
  testConnection,
  streamChat(cred: ProviderCredential, request: InferenceRequest, ctx: AdapterContext = {}) {
    if (!cred.baseUrl?.trim()) {
      return (async function* () {
        yield { type: 'error' as const, message: 'Custom OpenAI-compatible: a base URL is required.', retryable: false };
      })();
    }
    return base.streamChat(cred, request, ctx);
  },
};
