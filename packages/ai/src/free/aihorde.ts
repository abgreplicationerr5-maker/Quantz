/**
 * AI Horde — Free API provider (no personal key required).
 *
 * Uses the OpenAI-compatible endpoint at https://oai.aihorde.net/v1.
 * Anonymous requests send no Authorization header (the service applies its anonymous identity).
 * Optional personal keys are sent as `Authorization: Bearer <key>`.
 *
 * Verified live 2026-12-31:
 *  - GET /v1/models returns context_length, top_provider.max_completion_tokens, supported_parameters, x_horde.workers/queued.
 *  - POST /v1/chat/completions requires max_tokens >= 16 and supports stream:true with SSE ``: horde queue_position=N wait_time=S`` comments.
 */
import type { InferenceRequest, ModelCapabilities, StreamEvent } from '@quantz/shared';
import {
  OpenAiStreamAccumulator,
  createAbortError,
  createDeadline,
  defaultFreeFetch,
  eventsFromOpenAiCompletion,
  extractApiErrorMessage,
  isAbortLike,
  readSseLines,
  safeParseJson,
  toOpenAiMessages,
  toOpenAiToolChoice,
  toOpenAiTools,
  type FreeFetch,
} from './openai-stream';
import { buildFreeBadges, createFreeModel, type FreeModelInfo, type FreeStreamOptions } from './types';

export const AI_HORDE_BASE_URL = 'https://oai.aihorde.net/v1';
export const AI_HORDE_HEALTH_URL = 'https://aihorde.net/api/v2/status/heartbeat';
export const AI_HORDE_CLIENT_AGENT = 'quantz:0.1.0:github.com/abgreplicationerr5-maker/Quantz';
/** AI Horde refuses token limits below 16. */
export const AI_HORDE_MIN_MAX_TOKENS = 16;
export const AI_HORDE_DEFAULT_TIMEOUT_MS = 240_000;

export interface AiHordeClientOptions {
  baseUrl?: string;
  healthUrl?: string;
  /** Optional personal AI Horde key. Leave empty for anonymous requests. */
  apiKey?: string;
  fetch?: FreeFetch;
  timeoutMs?: number;
  /** Max automatic retries for transient failures (default 2). */
  maxRetries?: number;
  clientAgent?: string;
}

export interface AiHordeTestResult {
  ok: boolean;
  message: string;
  latencyMs: number;
  modelCount?: number;
  anonymous: boolean;
}

export interface AiHordeHealth {
  ok: boolean;
  version?: string;
  queue?: number;
  workers?: number;
  latencyMs: number;
  message?: string;
}

interface RawHordeModel {
  id?: unknown;
  owned_by?: unknown;
  context_length?: unknown;
  top_provider?: { context_length?: unknown; max_completion_tokens?: unknown };
  architecture?: { input_modalities?: unknown; output_modalities?: unknown };
  supported_parameters?: unknown;
  x_horde?: { workers?: unknown; queued?: unknown };
}

function numberOrUndefined(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/** Parse one raw AI Horde model entry into the UI model shape. */
export function parseAiHordeModel(input: unknown): FreeModelInfo | null {
  if (!input || typeof input !== 'object') return null;
  const raw = input as RawHordeModel;
  if (typeof raw.id !== 'string' || !raw.id) return null;
  const supported = Array.isArray(raw.supported_parameters) ? (raw.supported_parameters as unknown[]).map(String) : [];
  const modalities = Array.isArray(raw.architecture?.input_modalities) ? (raw.architecture!.input_modalities as unknown[]).map(String) : [];
  const contextLength = numberOrUndefined(raw.context_length) ?? numberOrUndefined(raw.top_provider?.context_length);
  const maxOutput = numberOrUndefined(raw.top_provider?.max_completion_tokens);
  const workers = numberOrUndefined(raw.x_horde?.workers);
  const queued = numberOrUndefined(raw.x_horde?.queued);
  const capabilities: ModelCapabilities = {
    contextWindow: contextLength,
    maxOutputTokens: maxOutput,
    tools: supported.includes('tools'),
    vision: modalities.includes('image'),
    streaming: true,
    reasoning: supported.includes('reasoning_effort'),
    source: 'provider',
  };
  const model = createFreeModel({
    id: raw.id,
    name: raw.id,
    provider: 'aihorde',
    description: 'Community-hosted model served by AI Horde volunteers.',
    contextLength,
    maxOutputTokens: maxOutput,
    workers,
    queued,
    capabilities,
  });
  model.badges = buildFreeBadges(model);
  return model;
}

export class AiHordeClient {
  readonly baseUrl: string;
  readonly healthUrl: string;
  readonly anonymous: boolean;
  private readonly apiKey?: string;
  private readonly fetchImpl: FreeFetch;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly clientAgent: string;

  constructor(options: AiHordeClientOptions = {}) {
    this.baseUrl = (options.baseUrl ?? AI_HORDE_BASE_URL).replace(/\/+$/, '');
    this.healthUrl = options.healthUrl ?? AI_HORDE_HEALTH_URL;
    this.apiKey = options.apiKey?.trim() || undefined;
    this.anonymous = !this.apiKey;
    this.fetchImpl = options.fetch ?? defaultFreeFetch;
    this.timeoutMs = options.timeoutMs ?? AI_HORDE_DEFAULT_TIMEOUT_MS;
    this.maxRetries = options.maxRetries ?? 2;
    this.clientAgent = options.clientAgent ?? AI_HORDE_CLIENT_AGENT;
  }

  private authHeaders(): Record<string, string> {
    return this.anonymous ? {} : { Authorization: `Bearer ${this.apiKey}` };
  }

  /** Live model discovery from the OpenAI-compatible model list. */
  async listModels(signal?: AbortSignal): Promise<FreeModelInfo[]> {
    const deadline = createDeadline(30_000, signal);
    try {
      const res = await this.fetchImpl(`${this.baseUrl}/models`, {
        method: 'GET',
        headers: { Accept: 'application/json', 'Client-Agent': this.clientAgent, ...this.authHeaders() },
        signal: deadline.signal,
      });
      const text = await res.text();
      if (!res.ok) throw new Error(extractApiErrorMessage(text, res.status, res.statusText));
      const parsed = safeParseJson(text) as { data?: RawHordeModel[] } | RawHordeModel[] | undefined;
      const data = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.data) ? parsed.data : [];
      const models = data.map(parseAiHordeModel).filter((m): m is FreeModelInfo => m !== null);
      // Available models first, then by worker count and queue length.
      models.sort((a, b) => (b.workers ?? 0) - (a.workers ?? 0) || (a.queued ?? 0) - (b.queued ?? 0) || a.id.localeCompare(b.id));
      return models;
    } catch (error) {
      if (isAbortLike(error) && signal?.aborted) throw createAbortError();
      if (deadline.didTimeout()) throw new Error('AI Horde did not answer in time. Try again in a moment.');
      throw error instanceof Error ? error : new Error(String(error));
    } finally {
      deadline.cleanup();
    }
  }

  /** Check that AI Horde is reachable and that the endpoint lists models. */
  async testConnection(signal?: AbortSignal): Promise<AiHordeTestResult> {
    const started = Date.now();
    try {
      const models = await this.listModels(signal);
      return {
        ok: true,
        message: `Connected to AI Horde${this.anonymous ? ' anonymously' : ' with your key'}. ${models.length} models listed, ${models.filter((m) => (m.workers ?? 0) > 0).length} with active workers.`,
        latencyMs: Date.now() - started,
        modelCount: models.length,
        anonymous: this.anonymous,
      };
    } catch (error) {
      return {
        ok: false,
        message: error instanceof Error ? error.message : String(error),
        latencyMs: Date.now() - started,
        anonymous: this.anonymous,
      };
    }
  }

  /** Native AI Horde heartbeat, used by the status page. */
  async health(signal?: AbortSignal): Promise<AiHordeHealth> {
    const started = Date.now();
    const deadline = createDeadline(10_000, signal);
    try {
      const res = await this.fetchImpl(this.healthUrl, { method: 'GET', headers: { Accept: 'application/json' }, signal: deadline.signal });
      const text = await res.text();
      if (!res.ok) return { ok: false, latencyMs: Date.now() - started, message: extractApiErrorMessage(text, res.status) };
      const parsed = (safeParseJson(text) ?? {}) as Record<string, unknown>;
      return {
        ok: true,
        latencyMs: Date.now() - started,
        version: typeof parsed.version === 'string' ? parsed.version : undefined,
        queue: numberOrUndefined(parsed.queue),
        workers: numberOrUndefined(parsed.active_count) ?? numberOrUndefined(parsed.threads),
      };
    } catch (error) {
      return { ok: false, latencyMs: Date.now() - started, message: error instanceof Error ? error.message : String(error) };
    } finally {
      deadline.cleanup();
    }
  }

  /**
   * Stream a chat completion from AI Horde. Yields normalized StreamEvents.
   * External abort throws AbortError so callers can mark the turn as stopped.
   */
  async *streamChat(request: InferenceRequest, options: FreeStreamOptions = {}): AsyncGenerator<StreamEvent, void, unknown> {
    const { signal, onStatus } = options;
    if (!request.model || !request.model.trim()) {
      yield { type: 'error', message: 'Select an AI Horde model first.', retryable: false };
      return;
    }
    if (signal?.aborted) throw createAbortError();

    const wantStream = request.stream !== false;
    const body: Record<string, unknown> = {
      model: request.model,
      messages: toOpenAiMessages(request),
      stream: wantStream,
      max_tokens: Math.max(AI_HORDE_MIN_MAX_TOKENS, Math.floor(request.maxTokens ?? 512)),
      temperature: request.temperature ?? 0.7,
      ...(request.topP !== undefined ? { top_p: request.topP } : {}),
      ...(request.stop?.length ? { stop: request.stop } : {}),
      ...(request.reasoningEffort && request.reasoningEffort !== 'none' ? { reasoning_effort: request.reasoningEffort } : {}),
    };
    const tools = toOpenAiTools(request.tools);
    if (tools) {
      body.tools = tools;
      const choice = toOpenAiToolChoice(request.toolChoice);
      if (choice !== undefined) body.tool_choice = choice;
    }
    if (wantStream) body.stream_options = { include_usage: true };

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'Client-Agent': this.clientAgent,
      ...this.authHeaders(),
      ...(wantStream ? { Accept: 'text/event-stream' } : { Accept: 'application/json' }),
    };

    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      if (signal?.aborted) throw createAbortError();
      onStatus?.({ phase: 'connecting' });
      const deadline = createDeadline(this.timeoutMs, signal);
      try {
        const res = await this.fetchImpl(`${this.baseUrl}/chat/completions`, {
          method: 'POST',
          headers,
          body: JSON.stringify(body),
          signal: deadline.signal,
        });

        if (!res.ok) {
          const text = await res.text().catch(() => '');
          const retryable = [408, 425, 429, 500, 502, 503, 504].includes(res.status);
          if (retryable && attempt < this.maxRetries && !signal?.aborted) {
            const retryAfter = Number(res.headers.get('retry-after'));
            const delayMs = Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(retryAfter * 1000, 20_000) : 1200 * Math.pow(2, attempt);
            onStatus?.({ phase: 'queued', message: `AI Horde is busy. Retrying in ${Math.round(delayMs / 1000)}s…` });
            await sleepAbortable(delayMs, signal);
            continue;
          }
          yield { type: 'error', message: extractApiErrorMessage(text, res.status, res.statusText), status: res.status, retryable };
          return;
        }

        const contentType = (res.headers.get('content-type') ?? '').toLowerCase();
        // Some gateways answer with JSON even when streaming was requested.
        if (!wantStream || contentType.includes('application/json') || !res.body) {
          const text = await res.text();
          const payload = safeParseJson(text);
          if (payload === undefined) {
            yield { type: 'error', message: 'AI Horde returned an unreadable response.', retryable: true };
            return;
          }
          for (const event of eventsFromOpenAiCompletion(payload)) yield event;
          onStatus?.({ phase: 'done' });
          return;
        }

        const accumulator = new OpenAiStreamAccumulator();
        let sawRole = false;
        onStatus?.({ phase: 'queued', message: 'Waiting for an AI Horde worker…' });
        for await (const line of readSseLines(res.body, deadline.signal)) {
          if (line.startsWith(':')) {
            const queue = parseQueueComment(line);
            if (queue) onStatus?.({ phase: 'queued', position: queue.position, waitSeconds: queue.waitSeconds, message: `Queue position ${queue.position} · about ${queue.waitSeconds}s` });
            continue;
          }
          if (!sawRole && line.startsWith('data:')) {
            const peek = line.slice(5).trim();
            if (peek && peek !== '[DONE]') {
              const chunk = safeParseJson(peek) as { choices?: Array<{ delta?: { role?: string } }> } | undefined;
              if (chunk?.choices?.[0]?.delta?.role) {
                sawRole = true;
                onStatus?.({ phase: 'generating' });
              }
            }
          }
          const events = accumulator.pushLine(line);
          for (const event of events) {
            if (event.type === 'text' || event.type === 'reasoning' || event.type === 'tool_call_start') {
              if (!sawRole) {
                sawRole = true;
                onStatus?.({ phase: 'generating' });
              }
            }
            yield event;
          }
          if (accumulator.sawDone) break;
        }
        for (const event of accumulator.finish()) yield event;
        onStatus?.({ phase: 'done' });
        return;
      } catch (error) {
        if (signal?.aborted) throw createAbortError();
        if (deadline.didTimeout()) {
          yield { type: 'error', message: 'AI Horde did not finish in time. The queue may be busy; try again or pick a model with more workers.', retryable: true };
          return;
        }
        if (isAbortLike(error)) {
          yield { type: 'error', message: error instanceof Error ? error.message : 'The AI Horde request was aborted.', retryable: true };
          return;
        }
        if (attempt < this.maxRetries) {
          await sleepAbortable(1000 * Math.pow(2, attempt), signal).catch(() => undefined);
          continue;
        }
        yield { type: 'error', message: `Could not reach AI Horde: ${error instanceof Error ? error.message : String(error)}`, retryable: true };
        return;
      } finally {
        deadline.cleanup();
      }
    }
  }
}

/** Parse `: horde queue_position=1 wait_time=8` comments. */
export function parseQueueComment(line: string): { position: number; waitSeconds: number } | null {
  const match = line.match(/queue_position=(\d+)\s+wait_time=(\d+)/);
  if (!match) return null;
  return { position: Number(match[1]), waitSeconds: Number(match[2]) };
}

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(createAbortError());
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(createAbortError());
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/** Default anonymous client. */
export const aiHorde = new AiHordeClient();

export function listAiHordeModels(signal?: AbortSignal): Promise<FreeModelInfo[]> {
  return aiHorde.listModels(signal);
}

export function testAiHorde(signal?: AbortSignal): Promise<AiHordeTestResult> {
  return aiHorde.testConnection(signal);
}

export function streamAiHordeChat(request: InferenceRequest, options?: FreeStreamOptions): AsyncGenerator<StreamEvent, void, unknown> {
  return aiHorde.streamChat(request, options);
}
