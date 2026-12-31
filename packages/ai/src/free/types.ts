/** Shared types for Free API mode (no personal key required). */
import type { ModelCapabilities } from '@quantz/shared';

export type FreeProviderKind = 'aihorde' | 'gradio' | 'custom' | 'puter';

export const FREE_PROVIDER_LABELS: Record<FreeProviderKind, string> = {
  aihorde: 'AI Horde',
  gradio: 'Gradio Space',
  custom: 'Custom Free Endpoint',
  puter: 'Puter (account-based)',
};

export interface FreeModelInfo {
  id: string;
  name: string;
  provider: FreeProviderKind;
  providerLabel: string;
  description?: string;
  contextLength?: number;
  maxOutputTokens?: number;
  /** AI Horde: number of workers currently serving this model. */
  workers?: number;
  /** AI Horde: requests waiting in the queue. */
  queued?: number;
  capabilities: ModelCapabilities;
  badges: string[];
}

export type FreeRequestStatus =
  | { phase: 'connecting' }
  | { phase: 'queued'; position?: number; waitSeconds?: number; message?: string }
  | { phase: 'generating' }
  | { phase: 'done' };

export interface FreeStreamOptions {
  signal?: AbortSignal;
  onStatus?: (status: FreeRequestStatus) => void;
}

/** Configuration for the Custom Free Endpoint provider. No API key is required. */
export interface FreeEndpointConfig {
  id: string;
  /** Display name shown in the provider picker. */
  name: string;
  /** Base URL or full chat endpoint URL. */
  url: string;
  modelId: string;
  apiFormat: 'openai-chat' | 'openai-completions';
  streaming: boolean;
  timeoutMs: number;
  /** Optional extra request headers. */
  headers?: Record<string, string>;
  /** Extra JSON merged into every chat request body (request mapping). */
  extraBody?: Record<string, unknown>;
  /** Optional override for model discovery (defaults to the standard path under `url`). */
  modelsUrl?: string;
  /** Optional bearer token for endpoints that accept one. Leave empty for anonymous endpoints. */
  apiKey?: string;
  /** Display name of the model when the endpoint does not list models. */
  modelName?: string;
}

export const DEFAULT_CUSTOM_ENDPOINT: FreeEndpointConfig = {
  id: 'custom-free-endpoint',
  name: 'Custom Free Endpoint',
  url: '',
  modelId: '',
  apiFormat: 'openai-chat',
  streaming: true,
  timeoutMs: 60_000,
};

export function createFreeModel(partial: Partial<FreeModelInfo> & { id: string; name: string; provider: FreeProviderKind }): FreeModelInfo {
  const capabilities: ModelCapabilities = {
    tools: false,
    vision: false,
    streaming: true,
    reasoning: false,
    source: 'unknown',
    ...(partial.capabilities ?? {}),
  };
  const badges = partial.badges ?? buildFreeBadges({ ...partial, capabilities });
  return {
    providerLabel: FREE_PROVIDER_LABELS[partial.provider],
    ...partial,
    capabilities,
    badges,
  };
}

export function buildFreeBadges(model: Pick<FreeModelInfo, 'capabilities' | 'contextLength' | 'workers'>): string[] {
  const badges: string[] = [];
  const c = model.capabilities;
  if (c.tools) badges.push('Tools');
  if (c.vision) badges.push('Vision');
  if (c.reasoning) badges.push('Reasoning');
  const ctx = model.contextLength ?? c.contextWindow;
  if (ctx) {
    if (ctx >= 1024) badges.push(`${Math.round(ctx / 1024)}K`);
    else badges.push(String(ctx));
  }
  if (model.workers !== undefined) badges.push(model.workers > 0 ? `${model.workers} worker${model.workers === 1 ? '' : 's'}` : 'No workers');
  return badges;
}
