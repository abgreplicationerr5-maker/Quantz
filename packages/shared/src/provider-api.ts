/**
 * Contract between the provider adapters (@quantz/providers) and everything that uses them.
 */
import type {
  HttpFetch,
  InferenceRequest,
  ModelInfo,
  ProviderCredential,
  ProviderId,
  ProviderMeta,
  StreamEvent,
} from './types';

export interface AdapterContext {
  /** HTTP transport. Defaults to the global fetch. The editor swaps in a proxy transport when needed. */
  fetch?: HttpFetch;
}

export interface ProviderTestResult {
  ok: boolean;
  message: string;
  latencyMs: number;
  modelCount?: number;
}

export interface ProviderAdapter {
  readonly meta: ProviderMeta;
  /** Discover models dynamically from the provider. Throws a descriptive Error when unavailable. */
  listModels(credential: ProviderCredential, ctx?: AdapterContext): Promise<ModelInfo[]>;
  /** Stream a chat completion as normalized StreamEvents. Must never throw after yielding; yield an error event instead. */
  streamChat(credential: ProviderCredential, request: InferenceRequest, ctx?: AdapterContext): AsyncGenerator<StreamEvent, void, unknown>;
  testConnection(credential: ProviderCredential, ctx?: AdapterContext): Promise<ProviderTestResult>;
}

export type ProviderModule = {
  PROVIDERS: Record<ProviderId, ProviderMeta>;
  PROVIDER_LIST: ProviderMeta[];
  createAdapter(provider: ProviderId): ProviderAdapter;
  listModels(provider: ProviderId, credential: ProviderCredential, ctx?: AdapterContext): Promise<ModelInfo[]>;
  streamChat(provider: ProviderId, credential: ProviderCredential, request: InferenceRequest, ctx?: AdapterContext): AsyncGenerator<StreamEvent, void, unknown>;
  testConnection(provider: ProviderId, credential: ProviderCredential, ctx?: AdapterContext): Promise<ProviderTestResult>;
};
