/**
 * OpenAI-compatible chat engine.
 *
 * Most providers speak a variant of the OpenAI Chat Completions protocol. This module
 * implements the shared request/response/stream mapping once, with small per-provider hooks.
 */

import type {
  AdapterContext,
  HttpFetch,
  HttpRequest,
  InferenceRequest,
  ModelCapabilities,
  ModelInfo,
  ProviderAdapter,
  ProviderCredential,
  ProviderId,
  ProviderMeta,
  ProviderMessage,
  ProviderTestResult,
  StreamEvent,
  TokenUsage,
  ToolChoice,
} from '@quantz/shared';
import { errorMessage } from '@quantz/shared';
import { buildModel, prettyModelName } from './capabilities';
import type { ModelDraft } from './capabilities';
import {
  asArray,
  asNumber,
  asRecord,
  asString,
  fetchJson,
  fetchOk,
  generateCallId,
  getFetch,
  guardStream,
  joinUrl,
  ProviderHttpError,
  parseErrorMessage,
  parseSseJson,
} from './http';
import { parseSSE, streamFromString } from './sse';

/* ------------------------------------------------------------------ */
/* Shared header / URL helpers                                         */
/* ------------------------------------------------------------------ */

export function resolveBase(meta: ProviderMeta, cred: ProviderCredential): string {
  const raw = (cred.baseUrl?.trim() || meta.apiBase || '').trim();
  if (!raw) {
    throw new Error(`${meta.label}: a base URL is required. Set it in the credential settings.`);
  }
  return raw.replace(/\/+$/, '');
}

/** Default headers for a provider credential: auth by meta.authStyle, then user custom headers. */
export function buildHeaders(meta: ProviderMeta, cred: ProviderCredential, extra: Record<string, string> = {}): Record<string, string> {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
    ...extra,
  };
  if (cred.secret) {
    switch (meta.authStyle) {
      case 'bearer':
        headers.authorization = `Bearer ${cred.secret}`;
        break;
      case 'x-api-key':
        headers['x-api-key'] = cred.secret;
        break;
      case 'x-goog-api-key':
        headers['x-goog-api-key'] = cred.secret;
        break;
      case 'api-key':
        headers['api-key'] = cred.secret;
        break;
      default:
        break;
    }
  }
  if (cred.headers) {
    for (const [key, value] of Object.entries(cred.headers)) {
      if (key.trim()) headers[key.trim().toLowerCase()] = value;
    }
  }
  return headers;
}

export function requireSecret(meta: ProviderMeta, cred: ProviderCredential, what = 'API key'): string {
  if (!cred.secret || !cred.secret.trim()) {
    throw new Error(`${meta.label}: ${what} is missing. Add a credential in Settings → AI Providers.`);
  }
  return cred.secret.trim();
}

/* ------------------------------------------------------------------ */
/* Request mapping                                                     */
/* ------------------------------------------------------------------ */

export function mapToolChoice(choice: ToolChoice): unknown {
  if (choice === 'auto' || choice === 'none' || choice === 'required') return choice;
  return { type: 'function', function: { name: choice.name } };
}

export function mapOpenAiMessages(messages: ProviderMessage[], system: string | undefined, allowImages = true): unknown[] {
  const out: Record<string, unknown>[] = [];
  if (system && system.trim()) out.push({ role: 'system', content: system });
  for (const m of messages) {
    if (m.role === 'system') {
      out.push({ role: 'system', content: m.content });
      continue;
    }
    if (m.role === 'user') {
      if (allowImages && m.images && m.images.length) {
        const parts: unknown[] = [];
        if (m.content) parts.push({ type: 'text', text: m.content });
        for (const url of m.images) parts.push({ type: 'image_url', image_url: { url } });
        out.push({ role: 'user', content: parts });
      } else {
        out.push({ role: 'user', content: m.content });
      }
      continue;
    }
    if (m.role === 'assistant') {
      const msg: Record<string, unknown> = { role: 'assistant', content: m.content || '' };
      if (m.toolCalls && m.toolCalls.length) {
        msg.tool_calls = m.toolCalls.map((tc) => ({
          id: tc.id,
          type: 'function',
          function: { name: tc.name, arguments: tc.arguments },
        }));
        if (!m.content) msg.content = null;
      }
      out.push(msg);
      continue;
    }
    if (m.role === 'tool') {
      const msg: Record<string, unknown> = {
        role: 'tool',
        tool_call_id: m.toolCallId ?? '',
        content: m.content,
      };
      if (m.name) msg.name = m.name;
      out.push(msg);
    }
  }
  return out;
}

export interface OpenAiBodyOptions {
  maxTokensField?: 'max_tokens' | 'max_completion_tokens';
  includeUsageInStream?: boolean;
  supportsTools?: boolean;
  supportsReasoningEffort?: boolean;
  allowImages?: boolean;
}

export function buildOpenAiBody(request: InferenceRequest, opts: OpenAiBodyOptions = {}): Record<string, unknown> {
  const streaming = request.stream !== false;
  const body: Record<string, unknown> = {
    model: request.model,
    messages: mapOpenAiMessages(request.messages, request.system, opts.allowImages !== false),
    stream: streaming,
  };
  const maxField = opts.maxTokensField ?? 'max_tokens';
  if (request.maxTokens !== undefined && request.maxTokens > 0) body[maxField] = request.maxTokens;
  if (request.temperature !== undefined) body.temperature = request.temperature;
  if (request.topP !== undefined) body.top_p = request.topP;
  if (request.stop && request.stop.length) body.stop = request.stop;
  if (opts.supportsTools !== false && request.tools && request.tools.length) {
    body.tools = request.tools.map((t) => ({
      type: 'function',
      function: { name: t.name, description: t.description, parameters: t.parameters },
    }));
    if (request.toolChoice !== undefined) body.tool_choice = mapToolChoice(request.toolChoice);
  }
  if (opts.supportsReasoningEffort && request.reasoningEffort && request.reasoningEffort !== 'none') {
    body.reasoning_effort = request.reasoningEffort;
  }
  if (streaming && opts.includeUsageInStream) body.stream_options = { include_usage: true };
  return body;
}

/* ------------------------------------------------------------------ */
/* Response mapping                                                    */
/* ------------------------------------------------------------------ */

export function extractText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    let out = '';
    for (const part of content) {
      const p = asRecord(part);
      if (typeof p.text === 'string') out += p.text;
      else if (typeof p.content === 'string') out += p.content;
    }
    return out;
  }
  return '';
}

export function extractReasoning(obj: Record<string, unknown>): string {
  const direct = asString(obj.reasoning_content) || asString(obj.reasoning) || asString(obj.thinking);
  if (direct) return direct;
  const details = obj.reasoning_details;
  if (Array.isArray(details)) {
    let out = '';
    for (const item of details) {
      const d = asRecord(item);
      const text = asString(d.text) || asString(d.summary);
      if (text) out += text;
    }
    return out;
  }
  return '';
}

export function extractUsage(raw: unknown): TokenUsage | undefined {
  const u = asRecord(raw);
  if (!Object.keys(u).length) return undefined;
  const input = asNumber(u.prompt_tokens) ?? asNumber(u.input_tokens);
  const output = asNumber(u.completion_tokens) ?? asNumber(u.output_tokens);
  if (input === undefined && output === undefined) return undefined;
  const usage: TokenUsage = { inputTokens: input ?? 0, outputTokens: output ?? 0 };
  const total = asNumber(u.total_tokens);
  if (total !== undefined) usage.totalTokens = total;
  const completionDetails = asRecord(u.completion_tokens_details);
  const outputDetails = asRecord(u.output_tokens_details);
  const reasoning = asNumber(completionDetails.reasoning_tokens) ?? asNumber(outputDetails.reasoning_tokens);
  if (reasoning !== undefined) usage.reasoningTokens = reasoning;
  return usage;
}

/** Convert a complete (non-streaming) OpenAI-style chat response into normalized events. */
export function* mapOpenAiResponse(json: unknown, providerLabel: string): Generator<StreamEvent> {
  const obj = asRecord(json);
  if (obj.error) {
    const message = parseErrorMessage(JSON.stringify(obj), 'Provider returned an error');
    yield { type: 'error', message: `${providerLabel}: ${message}`, retryable: false };
    return;
  }
  const choices = asArray(obj.choices);
  if (!choices.length) {
    yield { type: 'error', message: `${providerLabel}: the response contained no choices.`, retryable: false };
    return;
  }
  let finishReason: string | undefined;
  for (const choiceRaw of choices) {
    const choice = asRecord(choiceRaw);
    const message = asRecord(choice.message ?? choice.delta);
    const reasoning = extractReasoning(message);
    if (reasoning) yield { type: 'reasoning', delta: reasoning };
    const text = extractText(message.content) || asString(choice.text);
    if (text) yield { type: 'text', delta: text };
    const calls = asArray(message.tool_calls);
    for (let index = 0; index < calls.length; index++) {
      const tc = asRecord(calls[index]);
      const fn = asRecord(tc.function);
      const name = asString(fn.name) || asString(tc.name) || 'tool';
      const id = asString(tc.id) || generateCallId(index, name);
      let args = '';
      if (typeof fn.arguments === 'string') args = fn.arguments;
      else if (tc.arguments !== undefined) args = typeof tc.arguments === 'string' ? tc.arguments : JSON.stringify(tc.arguments);
      yield { type: 'tool_call_start', index, id, name };
      if (args) yield { type: 'tool_call_delta', index, argumentsDelta: args };
      yield { type: 'tool_call_end', index };
    }
    const fr = asString(choice.finish_reason);
    if (fr) finishReason = fr;
  }
  const usage = extractUsage(obj.usage);
  if (usage) yield { type: 'usage', usage };
  yield { type: 'done', finishReason };
}

export interface OpenAiStreamOptions {
  providerLabel: string;
  fetchFn: HttpFetch;
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
  stream: boolean;
  signal?: AbortSignal;
}

/** Send a chat request and yield normalized events. Throws ProviderHttpError on transport/HTTP errors. */
export async function* streamOpenAiStyle(opts: OpenAiStreamOptions): AsyncGenerator<StreamEvent> {
  const label = opts.providerLabel;
  const request: HttpRequest = {
    url: opts.url,
    method: 'POST',
    headers: opts.headers,
    body: JSON.stringify(opts.body),
    signal: opts.signal,
  };
  const res = await fetchOk(opts.fetchFn, request, label);
  const contentType = (res.headers['content-type'] ?? '').toLowerCase();

  // Non-streaming response, or a server that ignored stream:true and returned JSON.
  if (!opts.stream || contentType.includes('application/json')) {
    const text = await res.text();
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      throw new ProviderHttpError(`${label}: provider returned a non-JSON response (${text.slice(0, 120)})`, res.status);
    }
    yield* mapOpenAiResponse(json, label);
    return;
  }

  const source: ReadableStream<Uint8Array> | AsyncIterable<Uint8Array> = res.body ?? streamFromString(await res.text());
  const toolState = new Map<number, { id: string; name: string; started: boolean }>();
  const order: number[] = [];
  let finishReason: string | undefined;
  let sawContent = false;
  let usage: TokenUsage | undefined;

  for await (const msg of parseSSE(source)) {
    const data = msg.data.trim();
    if (!data) continue;
    if (data === '[DONE]') break;
    const parsed = parseSseJson(data);
    if (parsed == null) continue;
    const obj = asRecord(parsed);
    if (obj.error) {
      const message = parseErrorMessage(JSON.stringify(obj), 'stream error');
      yield { type: 'error', message: `${label}: ${message}`, retryable: false };
      return;
    }
    // Groq puts usage under x_groq.usage on the final chunk in addition to the OpenAI field.
    const chunkUsage = extractUsage(obj.usage) ?? extractUsage(asRecord(obj.x_groq).usage);
    if (chunkUsage) usage = chunkUsage;

    for (const choiceRaw of asArray(obj.choices)) {
      const choice = asRecord(choiceRaw);
      const delta = asRecord(choice.delta ?? choice.message);

      const reasoning = extractReasoning(delta);
      if (reasoning) {
        sawContent = true;
        yield { type: 'reasoning', delta: reasoning };
      }
      const text = extractText(delta.content);
      if (text) {
        sawContent = true;
        yield { type: 'text', delta: text };
      }
      if (!delta.content && typeof choice.text === 'string' && choice.text) {
        sawContent = true;
        yield { type: 'text', delta: choice.text };
      }

      for (const tcRaw of asArray(delta.tool_calls)) {
        const tc = asRecord(tcRaw);
        const index = asNumber(tc.index) ?? 0;
        const fn = asRecord(tc.function);
        const namePart = asString(fn.name);
        const idPart = asString(tc.id);
        let state = toolState.get(index);
        if (!state) {
          state = { id: idPart || generateCallId(index, namePart || 'tool'), name: namePart, started: false };
          toolState.set(index, state);
          order.push(index);
        } else {
          if (idPart && !state.started) state.id = idPart;
          if (namePart && !state.name) state.name = namePart;
        }
        if (!state.started && state.name) {
          state.started = true;
          sawContent = true;
          yield { type: 'tool_call_start', index, id: state.id, name: state.name };
        }
        let argsDelta = '';
        if (typeof fn.arguments === 'string') argsDelta = fn.arguments;
        else if (fn.arguments !== undefined && fn.arguments !== null) argsDelta = JSON.stringify(fn.arguments);
        if (argsDelta) {
          if (!state.started) {
            state.started = true;
            sawContent = true;
            yield { type: 'tool_call_start', index, id: state.id, name: state.name || 'tool' };
          }
          yield { type: 'tool_call_delta', index, argumentsDelta: argsDelta };
        }
      }

      const fr = asString(choice.finish_reason);
      if (fr) finishReason = fr;
    }
  }

  for (const index of order) {
    const state = toolState.get(index);
    if (state?.started) {
      state.started = false;
      yield { type: 'tool_call_end', index };
    }
  }
  if (usage) yield { type: 'usage', usage };
  if (!sawContent && !finishReason) {
    yield { type: 'error', message: `${label}: the stream ended before any content arrived.`, retryable: true };
    return;
  }
  yield { type: 'done', finishReason };
}

/* ------------------------------------------------------------------ */
/* Generic model mapping                                               */
/* ------------------------------------------------------------------ */

function boolField(raw: Record<string, unknown>, keys: string[]): boolean | undefined {
  for (const key of keys) {
    if (typeof raw[key] === 'boolean') return raw[key] as boolean;
  }
  return undefined;
}

/** Map a provider model payload onto ModelInfo using only fields the provider actually returned. */
export function modelFromRaw(provider: ProviderId, raw: Record<string, unknown>): ModelInfo | null {
  const id = asString(raw.id) || asString(raw.name) || asString(raw.model);
  if (!id) return null;
  const top = asRecord(raw.top_provider);
  const contextWindow =
    asNumber(raw.context_window) ??
    asNumber(raw.context_length) ??
    asNumber(raw.contextLength) ??
    asNumber(raw.max_context_length) ??
    asNumber(raw.max_model_len) ??
    asNumber(top.context_length);
  const maxOutputTokens =
    asNumber(raw.max_completion_tokens) ??
    asNumber(raw.max_output_tokens) ??
    asNumber(raw.maxOutputTokens) ??
    asNumber(top.max_completion_tokens);
  const tools = boolField(raw, ['supports_tools', 'supportsTools', 'supports_function_calling', 'function_calling']);
  const vision = boolField(raw, ['supports_vision', 'supportsVision', 'supportsImageInput']);
  const reasoning = boolField(raw, ['supports_reasoning', 'supportsReasoning', 'reasoning']);
  const providerFacts: NonNullable<ModelDraft['provider']> = {};
  if (contextWindow !== undefined) providerFacts.contextWindow = contextWindow;
  if (maxOutputTokens !== undefined) providerFacts.maxOutputTokens = maxOutputTokens;
  if (tools !== undefined) providerFacts.tools = tools;
  if (vision !== undefined) providerFacts.vision = vision;
  if (reasoning !== undefined) providerFacts.reasoning = reasoning;

  return buildModel(provider, {
    id,
    name: asString(raw.display_name) || asString(raw.name) || prettyModelName(id),
    description: asString(raw.description) || undefined,
    provider: Object.keys(providerFacts).length ? providerFacts : undefined,
    deprecated: raw.deprecated === true || raw.deprecation === true ? true : undefined,
    raw,
  });
}

/* ------------------------------------------------------------------ */
/* Adapter factory                                                     */
/* ------------------------------------------------------------------ */

export interface OpenAiCompatConfig {
  maxTokensField?: 'max_tokens' | 'max_completion_tokens';
  includeUsageInStream?: boolean;
  supportsStreaming?: boolean;
  supportsTools?: boolean;
  supportsReasoningEffort?: boolean;
  allowImages?: boolean;
  forceNonStreaming?: boolean;
  modelsPath?: string;
  chatPath?: string;
  buildUrl?: (cred: ProviderCredential, path: string, request?: InferenceRequest) => string;
  buildHeaders?: (cred: ProviderCredential, meta: ProviderMeta) => Record<string, string>;
  mapModels?: (payload: unknown, cred: ProviderCredential, ctx: AdapterContext) => ModelInfo[];
  mapModel?: (raw: Record<string, unknown>, cred: ProviderCredential) => ModelInfo | null;
  filterModel?: (raw: Record<string, unknown>) => boolean;
  postProcessModels?: (models: ModelInfo[], cred: ProviderCredential) => ModelInfo[];
  augmentBody?: (body: Record<string, unknown>, request: InferenceRequest, cred: ProviderCredential) => void;
  testConnection?: (cred: ProviderCredential, ctx: AdapterContext) => Promise<ProviderTestResult>;
}

export function createOpenAiCompatAdapter(meta: ProviderMeta, cfg: OpenAiCompatConfig = {}): ProviderAdapter {
  const buildUrl = (cred: ProviderCredential, path: string, request?: InferenceRequest): string =>
    cfg.buildUrl ? cfg.buildUrl(cred, path, request) : joinUrl(resolveBase(meta, cred), path);

  const headersFor = (cred: ProviderCredential): Record<string, string> =>
    cfg.buildHeaders ? cfg.buildHeaders(cred, meta) : buildHeaders(meta, cred);

  const listModels = async (cred: ProviderCredential, ctx: AdapterContext = {}): Promise<ModelInfo[]> => {
    const fetchFn = getFetch(ctx);
    const url = buildUrl(cred, cfg.modelsPath ?? '/models');
    const payload = await fetchJson<unknown>(fetchFn, { url, method: 'GET', headers: headersFor(cred) }, meta.label);

    if (cfg.mapModels) return cfg.mapModels(payload, cred, ctx);

    let rows: unknown[];
    if (Array.isArray(payload)) rows = payload;
    else {
      const obj = asRecord(payload);
      rows = Array.isArray(obj.data) ? obj.data : Array.isArray(obj.models) ? obj.models : [];
    }
    const models: ModelInfo[] = [];
    for (const row of rows) {
      const raw = asRecord(row);
      if (cfg.filterModel && !cfg.filterModel(raw)) continue;
      const model = cfg.mapModel ? cfg.mapModel(raw, cred) : modelFromRaw(meta.id, raw);
      if (model) models.push(model);
    }
    return cfg.postProcessModels ? cfg.postProcessModels(models, cred) : models;
  };

  const testConnection = async (cred: ProviderCredential, ctx: AdapterContext = {}): Promise<ProviderTestResult> => {
    if (cfg.testConnection) return cfg.testConnection(cred, ctx);
    const started = Date.now();
    try {
      const models = await listModels(cred, ctx);
      return {
        ok: true,
        message: models.length ? `Connected. ${models.length} models available.` : 'Connected. The provider returned no models; enter a model ID manually.',
        latencyMs: Date.now() - started,
        modelCount: models.length,
      };
    } catch (error) {
      return { ok: false, message: errorMessage(error), latencyMs: Date.now() - started };
    }
  };

  const streamChat = (cred: ProviderCredential, request: InferenceRequest, ctx: AdapterContext = {}): AsyncGenerator<StreamEvent, void, unknown> =>
    guardStream(async function* () {
      const fetchFn = getFetch(ctx);
      const url = buildUrl(cred, cfg.chatPath ?? '/chat/completions', request);
      const headers = headersFor(cred);
      const wantStream = request.stream !== false && cfg.supportsStreaming !== false && !cfg.forceNonStreaming;
      const body = buildOpenAiBody(request, {
        maxTokensField: cfg.maxTokensField,
        includeUsageInStream: cfg.includeUsageInStream,
        supportsTools: cfg.supportsTools,
        supportsReasoningEffort: cfg.supportsReasoningEffort,
        allowImages: cfg.allowImages,
      });
      body.stream = wantStream;
      if (!wantStream) delete body.stream_options;
      cfg.augmentBody?.(body, request, cred);
      yield* streamOpenAiStyle({
        providerLabel: meta.label,
        fetchFn,
        url,
        headers,
        body,
        stream: wantStream,
        signal: request.signal,
      });
    });

  return { meta, listModels, streamChat, testConnection };
}

export type { ModelCapabilities };
