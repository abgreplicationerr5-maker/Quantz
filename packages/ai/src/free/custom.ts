/**
 * Custom Free Endpoint — user-supplied anonymous or self-hosted inference endpoint.
 *
 * Supports the OpenAI chat-completions format and the legacy OpenAI completions format.
 * No API key is required. Optional headers, bearer token, extra body fields, a custom model discovery URL
 * and configurable streaming/timeout are supported.
 */
import type { InferenceRequest, ModelCapabilities, StreamEvent, TokenUsage } from '@quantz/shared';
import {
  OpenAiStreamAccumulator,
  createAbortError,
  createDeadline,
  defaultFreeFetch,
  eventsFromOpenAiCompletion,
  extractApiErrorMessage,
  isAbortLike,
  normalizeOpenAiUsage,
  readSseLines,
  safeParseJson,
  toOpenAiMessages,
  toOpenAiToolChoice,
  toOpenAiTools,
  type FreeFetch,
} from './openai-stream';
import {
  DEFAULT_CUSTOM_ENDPOINT,
  buildFreeBadges,
  createFreeModel,
  type FreeEndpointConfig,
  type FreeModelInfo,
  type FreeStreamOptions,
} from './types';

export const CUSTOM_MODEL_DISCOVERY_TIMEOUT_MS = 15_000;

export interface CustomTestResult {
  ok: boolean;
  message: string;
  latencyMs: number;
  modelCount?: number;
}

/* ------------------------------------------------------------------ */
/* URL helpers                                                         */
/* ------------------------------------------------------------------ */

export function normalizeEndpointUrl(input: string): string {
  const raw = (input ?? '').trim();
  if (!raw) throw new Error('Enter the endpoint URL.');
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error('Enter a valid URL, for example https://host.example/v1.');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error('The endpoint URL must start with https:// or http://.');
  }
  return raw.replace(/\/+$/, '');
}

function isLocalHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  return h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === '0.0.0.0' || h.endsWith('.local') || h.endsWith('.internal');
}

export interface EndpointValidation {
  ok: boolean;
  error?: string;
  warning?: string;
}

export function validateEndpointUrl(input: string): EndpointValidation {
  try {
    const normalized = normalizeEndpointUrl(input);
    const url = new URL(normalized);
    if (url.protocol === 'http:' && !isLocalHost(url.hostname)) {
      return {
        ok: true,
        warning: 'This endpoint uses http://. Traffic, including prompts and code, is not encrypted. Use https:// when the endpoint is not on your own machine or local network.',
      };
    }
    return { ok: true };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

/** Chat completions URL for the endpoint (accepts a base URL, /v1 URL, or a full endpoint URL). */
export function chatEndpointUrl(config: Pick<FreeEndpointConfig, 'url'>): string {
  const base = normalizeEndpointUrl(config.url);
  if (/\/chat\/completions$/i.test(base)) return base;
  if (/\/completions$/i.test(base)) return base.replace(/\/completions$/i, '/chat/completions');
  if (/\/v1$/i.test(base)) return `${base}/chat/completions`;
  return `${base}/v1/chat/completions`;
}

/** Legacy completions URL for the endpoint. */
export function completionsEndpointUrl(config: Pick<FreeEndpointConfig, 'url'>): string {
  const base = normalizeEndpointUrl(config.url);
  if (/\/completions$/i.test(base) && !/\/chat\/completions$/i.test(base)) return base;
  if (/\/chat\/completions$/i.test(base)) return base.replace(/\/chat\/completions$/i, '/completions');
  if (/\/v1$/i.test(base)) return `${base}/completions`;
  return `${base}/v1/completions`;
}

/** Model discovery URL for the endpoint. */
export function modelsEndpointUrl(config: Pick<FreeEndpointConfig, 'url' | 'modelsUrl'>): string {
  if (config.modelsUrl?.trim()) return normalizeEndpointUrl(config.modelsUrl);
  const base = normalizeEndpointUrl(config.url);
  if (/\/models$/i.test(base)) return base;
  if (/\/(chat\/)?completions$/i.test(base)) return base.replace(/\/(chat\/)?completions$/i, '/models');
  if (/\/v1$/i.test(base)) return `${base}/models`;
  return `${base}/v1/models`;
}

function buildHeaders(config: FreeEndpointConfig, accept: string): Record<string, string> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json', Accept: accept };
  if (config.apiKey?.trim()) headers.Authorization = `Bearer ${config.apiKey.trim()}`;
  // User headers win, so a custom Authorization scheme can be configured.
  return { ...headers, ...(config.headers ?? {}) };
}

function timeoutOf(config: FreeEndpointConfig): number {
  return Number.isFinite(config.timeoutMs) && config.timeoutMs > 0 ? config.timeoutMs : DEFAULT_CUSTOM_ENDPOINT.timeoutMs;
}

/* ------------------------------------------------------------------ */
/* Model discovery                                                     */
/* ------------------------------------------------------------------ */

function numberOrUndefined(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function pickString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

interface ParsedModel {
  id: string;
  name: string;
  contextLength?: number;
  maxOutputTokens?: number;
  tools?: boolean;
  vision?: boolean;
  reasoning?: boolean;
}

export function parseModelListItem(item: unknown): ParsedModel | null {
  if (typeof item === 'string') return item.trim() ? { id: item.trim(), name: item.trim() } : null;
  if (!item || typeof item !== 'object') return null;
  const o = item as Record<string, unknown>;
  const id = pickString(o.id) ?? pickString(o.name) ?? pickString(o.model);
  if (!id) return null;
  const caps = (o.capabilities && typeof o.capabilities === 'object' ? o.capabilities : o) as Record<string, unknown>;
  const contextLength =
    numberOrUndefined(o.context_length) ??
    numberOrUndefined(o.context_window) ??
    numberOrUndefined(o.max_context_length) ??
    numberOrUndefined(caps.context_length) ??
    numberOrUndefined(caps.context_window) ??
    numberOrUndefined(caps.max_context_length);
  const maxOutputTokens =
    numberOrUndefined(o.max_output_tokens) ?? numberOrUndefined(o.max_completion_tokens) ?? numberOrUndefined(caps.max_output_tokens);
  return {
    id,
    name: pickString(o.name) ?? id,
    contextLength,
    maxOutputTokens,
    tools: typeof caps.function_calling === 'boolean' ? caps.function_calling : typeof caps.tools === 'boolean' ? caps.tools : undefined,
    vision: typeof caps.vision === 'boolean' ? caps.vision : Array.isArray(caps.input_modalities) ? (caps.input_modalities as unknown[]).includes('image') : undefined,
    reasoning: typeof caps.reasoning === 'boolean' ? caps.reasoning : undefined,
  };
}

/** Discover models from GET {modelsUrl}. Falls back gracefully when the endpoint has no model list. */
export async function discoverCustomModels(
  config: FreeEndpointConfig,
  options: { fetch?: FreeFetch; signal?: AbortSignal } = {},
): Promise<FreeModelInfo[]> {
  const fetchImpl = options.fetch ?? defaultFreeFetch;
  const url = modelsEndpointUrl(config);
  const deadline = createDeadline(Math.min(timeoutOf(config), CUSTOM_MODEL_DISCOVERY_TIMEOUT_MS), options.signal);
  try {
    const res = await fetchImpl(url, { method: 'GET', headers: buildHeaders(config, 'application/json'), signal: deadline.signal });
    const text = await res.text();
    if (!res.ok) throw new Error(extractApiErrorMessage(text, res.status, res.statusText));
    const parsed = safeParseJson(text);
    const items: unknown[] = Array.isArray(parsed)
      ? parsed
      : parsed && typeof parsed === 'object'
        ? Array.isArray((parsed as { data?: unknown[] }).data)
          ? (parsed as { data: unknown[] }).data
          : Array.isArray((parsed as { models?: unknown[] }).models)
            ? (parsed as { models: unknown[] }).models
            : []
        : [];
    const models: FreeModelInfo[] = [];
    for (const item of items) {
      const parsedItem = parseModelListItem(item);
      if (!parsedItem) continue;
      const capabilities: ModelCapabilities = {
        contextWindow: parsedItem.contextLength,
        maxOutputTokens: parsedItem.maxOutputTokens,
        tools: parsedItem.tools ?? false,
        vision: parsedItem.vision ?? false,
        streaming: config.streaming !== false,
        reasoning: parsedItem.reasoning ?? false,
        source: 'provider',
      };
      const model = createFreeModel({
        id: parsedItem.id,
        name: parsedItem.name,
        provider: 'custom',
        providerLabel: config.name || 'Custom Free Endpoint',
        description: url,
        contextLength: parsedItem.contextLength,
        maxOutputTokens: parsedItem.maxOutputTokens,
        capabilities,
      });
      model.badges = buildFreeBadges(model);
      models.push(model);
    }
    return models;
  } catch (error) {
    if (options.signal?.aborted) throw createAbortError();
    if (deadline.didTimeout()) throw new Error('The endpoint did not answer the model discovery request in time.');
    throw error instanceof Error ? error : new Error(String(error));
  } finally {
    deadline.cleanup();
  }
}

/* ------------------------------------------------------------------ */
/* Connection test                                                     */
/* ------------------------------------------------------------------ */

/** Test an endpoint: model discovery first, then a 1-token chat probe when a model id is configured. */
export async function testCustomEndpoint(
  config: FreeEndpointConfig,
  options: { fetch?: FreeFetch; signal?: AbortSignal } = {},
): Promise<CustomTestResult> {
  const started = Date.now();
  const validation = validateEndpointUrl(config.url);
  if (!validation.ok) return { ok: false, message: validation.error ?? 'Invalid endpoint URL.', latencyMs: 0 };
  const fetchImpl = options.fetch ?? defaultFreeFetch;

  let discoveryError = '';
  try {
    const models = await discoverCustomModels(config, options);
    if (models.length > 0) {
      return {
        ok: true,
        message: `Endpoint reachable. ${models.length} model${models.length === 1 ? '' : 's'} listed.${validation.warning ? ` ${validation.warning}` : ''}`,
        latencyMs: Date.now() - started,
        modelCount: models.length,
      };
    }
    discoveryError = 'The model list is empty.';
    if (!config.modelId.trim()) {
      return {
        ok: true,
        message: 'Endpoint reachable, but it did not list models. Type the model id manually.',
        latencyMs: Date.now() - started,
        modelCount: 0,
      };
    }
  } catch (error) {
    discoveryError = error instanceof Error ? error.message : String(error);
    if (!config.modelId.trim()) {
      return { ok: false, message: `${discoveryError} The endpoint has no model id configured for a chat probe.`, latencyMs: Date.now() - started };
    }
  }

  // Probe with a tiny chat request.
  const deadline = createDeadline(Math.min(timeoutOf(config), CUSTOM_MODEL_DISCOVERY_TIMEOUT_MS), options.signal);
  try {
    const model = config.modelId.trim();
    const isCompletions = config.apiFormat === 'openai-completions';
    const url = isCompletions ? completionsEndpointUrl(config) : chatEndpointUrl(config);
    const body = isCompletions
      ? { model, prompt: 'ping', max_tokens: 1, temperature: 0, stream: false, ...(config.extraBody ?? {}) }
      : { model, messages: [{ role: 'user', content: 'ping' }], max_tokens: 1, temperature: 0, stream: false, ...(config.extraBody ?? {}) };
    const res = await fetchImpl(url, { method: 'POST', headers: buildHeaders(config, 'application/json'), body: JSON.stringify(body), signal: deadline.signal });
    const text = await res.text();
    if (!res.ok) {
      return { ok: false, message: `Model discovery failed (${discoveryError}). Chat probe also failed: ${extractApiErrorMessage(text, res.status, res.statusText)}`, latencyMs: Date.now() - started };
    }
    const payload = safeParseJson(text);
    if (payload && typeof payload === 'object' && (payload as { error?: unknown }).error) {
      return { ok: false, message: `Chat probe returned an error: ${extractApiErrorMessage(text, res.status)}`, latencyMs: Date.now() - started };
    }
    return {
      ok: true,
      message: `Endpoint reachable. Chat probe succeeded with model "${model}".${validation.warning ? ` ${validation.warning}` : ''}`,
      latencyMs: Date.now() - started,
    };
  } catch (error) {
    if (options.signal?.aborted) return { ok: false, message: 'Test cancelled.', latencyMs: Date.now() - started };
    return {
      ok: false,
      message: `Model discovery failed (${discoveryError}). Chat probe failed: ${error instanceof Error ? error.message : String(error)}`,
      latencyMs: Date.now() - started,
    };
  } finally {
    deadline.cleanup();
  }
}

/* ------------------------------------------------------------------ */
/* Chat                                                                */
/* ------------------------------------------------------------------ */

/** Build a plain prompt for legacy completions-format endpoints. */
export function buildCompletionsPrompt(request: Pick<InferenceRequest, 'messages' | 'system'>): string {
  const parts: string[] = [];
  if (request.system) parts.push(`### System\n${request.system}`);
  for (const m of request.messages) {
    if (m.role === 'system') parts.push(`### System\n${m.content}`);
    else if (m.role === 'assistant') parts.push(`### Assistant\n${m.content}`);
    else if (m.role === 'tool') parts.push(`### Tool (${m.name ?? 'tool'})\n${m.content}`);
    else parts.push(`### User\n${m.content}`);
  }
  parts.push('### Assistant\n');
  return parts.join('\n\n');
}

async function* readCompletionsResponse(res: Response, useStream: boolean, signal: AbortSignal): AsyncGenerator<StreamEvent, void, unknown> {
  const contentType = (res.headers.get('content-type') ?? '').toLowerCase();
  if (!useStream || contentType.includes('application/json') || !res.body) {
    const payload = safeParseJson(await res.text()) as Record<string, unknown> | undefined;
    if (!payload) {
      yield { type: 'error', message: 'The endpoint returned an unreadable response.', retryable: true };
      return;
    }
    if (payload.error) {
      yield { type: 'error', message: extractApiErrorMessage(JSON.stringify(payload), res.status), retryable: false };
      return;
    }
    const choice = (Array.isArray(payload.choices) ? payload.choices[0] : undefined) as Record<string, unknown> | undefined;
    const text = typeof choice?.text === 'string' ? choice.text : '';
    const usage = normalizeOpenAiUsage(payload.usage);
    if (usage) yield { type: 'usage', usage };
    if (text) yield { type: 'text', delta: text };
    const finishReason = typeof choice?.finish_reason === 'string' ? choice.finish_reason : undefined;
    yield { type: 'done', ...(finishReason ? { finishReason } : {}) };
    return;
  }

  let finishReason: string | undefined;
  let usage: TokenUsage | undefined;
  for await (const line of readSseLines(res.body, signal)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('data:')) continue;
    const data = trimmed.slice(5).trim();
    if (!data) continue;
    if (data === '[DONE]') break;
    const chunk = safeParseJson(data) as Record<string, unknown> | undefined;
    if (!chunk) continue;
    if (chunk.error) {
      yield { type: 'error', message: extractApiErrorMessage(data, 200), retryable: false };
      return;
    }
    if (chunk.usage) usage = normalizeOpenAiUsage(chunk.usage);
    const choice = (Array.isArray(chunk.choices) ? chunk.choices[0] : undefined) as Record<string, unknown> | undefined;
    const delta = typeof choice?.text === 'string' ? choice.text : '';
    if (delta) yield { type: 'text', delta };
    if (typeof choice?.finish_reason === 'string' && choice.finish_reason) finishReason = choice.finish_reason;
  }
  if (usage) yield { type: 'usage', usage };
  yield { type: 'done', ...(finishReason ? { finishReason } : {}) };
}

/**
 * Stream a chat completion from a custom free endpoint.
 * External abort throws AbortError so callers can mark the turn as stopped.
 */
export async function* streamCustomEndpointChat(
  config: FreeEndpointConfig,
  request: InferenceRequest,
  options: FreeStreamOptions & { fetch?: FreeFetch } = {},
): AsyncGenerator<StreamEvent, void, unknown> {
  const { signal, onStatus } = options;
  const fetchImpl = options.fetch ?? defaultFreeFetch;
  const validation = validateEndpointUrl(config.url);
  if (!validation.ok) {
    yield { type: 'error', message: validation.error ?? 'Set the endpoint URL in Free API settings.', retryable: false };
    return;
  }
  const model = (request.model || config.modelId || '').trim();
  if (!model) {
    yield { type: 'error', message: 'No model id is configured for this endpoint. Discover models or type a model id in Free API settings.', retryable: false };
    return;
  }
  if (signal?.aborted) throw createAbortError();

  const useStream = config.streaming !== false && request.stream !== false;
  const deadline = createDeadline(timeoutOf(config), signal);
  onStatus?.({ phase: 'connecting' });
  onStatus?.({ phase: 'generating' });

  try {
    if (config.apiFormat === 'openai-completions') {
      const url = completionsEndpointUrl(config);
      const body: Record<string, unknown> = {
        model,
        prompt: buildCompletionsPrompt(request),
        stream: useStream,
        max_tokens: Math.floor(request.maxTokens ?? 1024),
        temperature: request.temperature ?? 0.7,
        ...(request.topP !== undefined ? { top_p: request.topP } : {}),
        ...(request.stop?.length ? { stop: request.stop } : {}),
        ...(config.extraBody ?? {}),
      };
      const res = await fetchImpl(url, {
        method: 'POST',
        headers: buildHeaders(config, useStream ? 'text/event-stream' : 'application/json'),
        body: JSON.stringify(body),
        signal: deadline.signal,
      });
      if (!res.ok) {
        yield { type: 'error', message: extractApiErrorMessage(await res.text().catch(() => ''), res.status, res.statusText), status: res.status, retryable: [408, 425, 429, 500, 502, 503, 504].includes(res.status) };
        return;
      }
      for await (const event of readCompletionsResponse(res, useStream, deadline.signal)) yield event;
      onStatus?.({ phase: 'done' });
      return;
    }

    const url = chatEndpointUrl(config);
    const body: Record<string, unknown> = {
      model,
      messages: toOpenAiMessages(request),
      stream: useStream,
      max_tokens: Math.floor(request.maxTokens ?? 1024),
      temperature: request.temperature ?? 0.7,
      ...(request.topP !== undefined ? { top_p: request.topP } : {}),
      ...(request.stop?.length ? { stop: request.stop } : {}),
    };
    const tools = toOpenAiTools(request.tools);
    if (tools) {
      body.tools = tools;
      const choice = toOpenAiToolChoice(request.toolChoice);
      if (choice !== undefined) body.tool_choice = choice;
    }
    if (useStream) body.stream_options = { include_usage: true };
    Object.assign(body, config.extraBody ?? {});

    const res = await fetchImpl(url, {
      method: 'POST',
      headers: buildHeaders(config, useStream ? 'text/event-stream' : 'application/json'),
      body: JSON.stringify(body),
      signal: deadline.signal,
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      yield { type: 'error', message: extractApiErrorMessage(text, res.status, res.statusText), status: res.status, retryable: [408, 425, 429, 500, 502, 503, 504].includes(res.status) };
      return;
    }
    const contentType = (res.headers.get('content-type') ?? '').toLowerCase();
    if (!useStream || contentType.includes('application/json') || !res.body) {
      const text = await res.text();
      const payload = safeParseJson(text);
      if (payload === undefined) {
        yield { type: 'error', message: 'The endpoint returned an unreadable response.', retryable: true };
        return;
      }
      for (const event of eventsFromOpenAiCompletion(payload)) yield event;
      onStatus?.({ phase: 'done' });
      return;
    }
    const accumulator = new OpenAiStreamAccumulator();
    for await (const line of readSseLines(res.body, deadline.signal)) {
      const events = accumulator.pushLine(line);
      for (const event of events) yield event;
      if (accumulator.sawDone) break;
    }
    for (const event of accumulator.finish()) yield event;
    onStatus?.({ phase: 'done' });
  } catch (error) {
    if (signal?.aborted) throw createAbortError();
    if (deadline.didTimeout()) {
      yield { type: 'error', message: `The endpoint did not answer within ${Math.round(timeoutOf(config) / 1000)}s. Increase the timeout or try again.`, retryable: true };
      return;
    }
    if (isAbortLike(error)) {
      yield { type: 'error', message: error instanceof Error ? error.message : 'The request was aborted.', retryable: true };
      return;
    }
    yield { type: 'error', message: `Could not reach the endpoint: ${error instanceof Error ? error.message : String(error)}`, retryable: true };
  } finally {
    deadline.cleanup();
  }
}
