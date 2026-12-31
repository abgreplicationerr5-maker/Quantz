/** @quantz/providers — multi-provider inference engine with normalized streaming events. */

import type {
  AdapterContext,
  InferenceRequest,
  ModelInfo,
  ProviderAdapter,
  ProviderCredential,
  ProviderId,
  ProviderModule,
  ProviderTestResult,
  StreamEvent,
} from '@quantz/shared';
import { anthropicAdapter } from './adapters/anthropic';
import { azureAdapter } from './adapters/azure';
import { bedrockAdapter } from './adapters/bedrock';
import { cerebrasAdapter } from './adapters/cerebras';
import { cloudflareAdapter } from './adapters/cloudflare';
import { cohereAdapter } from './adapters/cohere';
import { customAdapter } from './adapters/custom';
import { deepseekAdapter } from './adapters/deepseek';
import { fireworksAdapter } from './adapters/fireworks';
import { googleAdapter } from './adapters/google';
import { groqAdapter } from './adapters/groq';
import { huggingfaceAdapter } from './adapters/huggingface';
import { llamacppAdapter } from './adapters/llamacpp';
import { mistralAdapter } from './adapters/mistral';
import { ollamaAdapter } from './adapters/ollama';
import { openaiAdapter } from './adapters/openai';
import { openrouterAdapter } from './adapters/openrouter';
import { togetherAdapter } from './adapters/together';
import { xaiAdapter } from './adapters/xai';
import { getProviderMeta, PROVIDER_LIST, PROVIDERS } from './registry';

const ADAPTERS: Record<ProviderId, ProviderAdapter> = {
  openai: openaiAdapter,
  anthropic: anthropicAdapter as ProviderAdapter,
  google: googleAdapter as ProviderAdapter,
  openrouter: openrouterAdapter,
  deepseek: deepseekAdapter,
  groq: groqAdapter,
  mistral: mistralAdapter as ProviderAdapter,
  xai: xaiAdapter,
  together: togetherAdapter,
  fireworks: fireworksAdapter,
  cerebras: cerebrasAdapter,
  cohere: cohereAdapter as ProviderAdapter,
  huggingface: huggingfaceAdapter as ProviderAdapter,
  'azure-openai': azureAdapter as ProviderAdapter,
  'amazon-bedrock': bedrockAdapter,
  'cloudflare-workers-ai': cloudflareAdapter as ProviderAdapter,
  ollama: ollamaAdapter,
  llamacpp: llamacppAdapter,
  'custom-openai': customAdapter as ProviderAdapter,
};

export function createAdapter(provider: ProviderId): ProviderAdapter {
  const adapter = ADAPTERS[provider];
  if (!adapter) throw new Error(`Unknown provider: ${String(provider)}`);
  return adapter;
}

export function listModels(provider: ProviderId, credential: ProviderCredential, ctx?: AdapterContext): Promise<ModelInfo[]> {
  return createAdapter(provider).listModels(credential, ctx);
}

export function streamChat(
  provider: ProviderId,
  credential: ProviderCredential,
  request: InferenceRequest,
  ctx?: AdapterContext,
): AsyncGenerator<StreamEvent, void, unknown> {
  return createAdapter(provider).streamChat(credential, request, ctx);
}

export function testConnection(provider: ProviderId, credential: ProviderCredential, ctx?: AdapterContext): Promise<ProviderTestResult> {
  return createAdapter(provider).testConnection(credential, ctx);
}

export { PROVIDERS, PROVIDER_LIST, getProviderMeta };
export type { ProviderModule, ProviderAdapter };

export * from './capabilities';
export * from './http';
export * from './sse';
export * from './sigv4';
export * from './think-tags';
