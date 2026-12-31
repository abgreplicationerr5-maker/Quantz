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
 *  - Anonymous free allowances shrink on busy queues: requests over them get 403 KudosUpfront with the served
 *    output/input token allowances in the message, so the client lowers max_tokens and trims the prompt, then retries.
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
/** AI Horde's free output floor: 512 generated tokens stay free under any queue load (and it is the API default). */
export const AI_HORDE_FREE_OUTPUT_FLOOR = 512;
/** AI Horde's free input floor: 4096 prompt tokens stay free when the queue is backed up. */
export const AI_HORDE_FREE_INPUT_FLOOR = 4096;
/** Maximum automatic retries when AI Horde refuses a request for exceeding a free allowance. */
export const AI_HORDE_MAX_FREE_RETRIES = 3;
/** AI Horde estimates prompt tokens as characters divided by 3. */
const AI_HORDE_CHARS_PER_TOKEN = 3;
/** Extra headroom for chat-template markers and for allowances that fall between attempts. */
const AI_HORDE_PROMPT_SAFETY = 0.9;
/** Leave the output allowance some room too: on a growing queue the served tokens fall between attempts. */
const AI_HORDE_OUTPUT_SAFETY = 0.9;
const AI_HORDE_TRIM_MARKER = '\n… [truncated to fit the AI Horde free limit]';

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

/** Free allowances AI Horde applies to anonymous text requests. */
export interface AiHordeFreeAllowance {
  /** Generated tokens (max_tokens) that stay free right now. */
  outputTokens?: number;
  /** Prompt tokens that stay free right now. */
  inputTokens?: number;
  /** Prompt tokens AI Horde measured for the refused request. */
  promptTokens?: number;
}

/**
 * Parse the free allowances from an AI Horde 403 KudosUpfront message such as:
 * "The workers eligible for this request currently serve up to 3987 tokens without kudos held upfront.
 *  For more, the client needs to already have the required kudos. This request needs … kudos held upfront, …"
 * Returns null for other errors.
 */
export function parseAiHordeFreeAllowance(message: string): AiHordeFreeAllowance | null {
  if (!/kudos/i.test(message)) return null;
  const output = /serve up to (\d+) tokens/.exec(message);
  const input = /(?:from )?prompts of up to (\d+) tokens/.exec(message);
  if (!output && !input) return null;
  const prompt = /prompt is about (\d+) tokens/i.exec(message);
  const allowance: AiHordeFreeAllowance = {};
  const outputTokens = output ? Number(output[1]) : NaN;
  const inputTokens = input ? Number(input[1]) : NaN;
  const promptTokens = prompt ? Number(prompt[1]) : NaN;
  if (Number.isFinite(outputTokens) && outputTokens > 0) allowance.outputTokens = outputTokens;
  if (Number.isFinite(inputTokens) && inputTokens > 0) allowance.inputTokens = inputTokens;
  if (Number.isFinite(promptTokens) && promptTokens > 0) allowance.promptTokens = promptTokens;
  return allowance;
}

/** Estimate the prompt characters AI Horde counts for one OpenAI chat message. */
function openAiMessageChars(message: Record<string, unknown>): number {
  let chars = 24;
  const content = message.content;
  if (typeof content === 'string') {
    chars += content.length;
  } else if (Array.isArray(content)) {
    for (const part of content) {
      if (!part || typeof part !== 'object') continue;
      const p = part as Record<string, unknown>;
      if (typeof p.text === 'string') chars += p.text.length;
      else if (p.type === 'image_url') chars += AI_HORDE_CHARS_PER_TOKEN * 1024;
    }
  }
  if (Array.isArray(message.tool_calls)) chars += JSON.stringify(message.tool_calls).length;
  return chars;
}

function openAiPromptChars(messages: Array<Record<string, unknown>>, tools?: unknown): number {
  let chars = tools === undefined || tools === null ? 0 : JSON.stringify(tools).length;
  for (const message of messages) chars += openAiMessageChars(message);
  return chars;
}

/** Cut the longest text with a marker until the messages fit maxChars. Returns false when fixed overhead alone is too large. */
function truncateOpenAiMessages(messages: Array<Record<string, unknown>>, maxChars: number): boolean {
  for (let guard = 0; guard < 256; guard++) {
    const chars = openAiPromptChars(messages);
    if (chars <= maxChars) return true;
    let bestMessage: Record<string, unknown> | null = null;
    let bestPart = -1;
    let bestLength = 0;
    for (const message of messages) {
      const content = message.content;
      if (typeof content === 'string') {
        if (content.length > bestLength) {
          bestMessage = message;
          bestPart = -1;
          bestLength = content.length;
        }
      } else if (Array.isArray(content)) {
        content.forEach((part, index) => {
          const text = part && typeof part === 'object' ? (part as Record<string, unknown>).text : undefined;
          if (typeof text === 'string' && text.length > bestLength) {
            bestMessage = message;
            bestPart = index;
            bestLength = text.length;
          }
        });
      }
    }
    if (!bestMessage || bestLength <= 8) return false;
    const overflow = chars - maxChars;
    const target = Math.max(8, bestLength - overflow - AI_HORDE_TRIM_MARKER.length);
    if (target >= bestLength) return false;
    const content = bestMessage.content;
    if (bestPart === -1 && typeof content === 'string') {
      bestMessage.content = `${content.slice(0, target).replace(/\s+$/, '')}${AI_HORDE_TRIM_MARKER}`;
    } else if (Array.isArray(content) && bestPart >= 0) {
      const part = content[bestPart] as Record<string, unknown>;
      content[bestPart] = {
        ...part,
        text: `${String(part.text ?? '').slice(0, target).replace(/\s+$/, '')}${AI_HORDE_TRIM_MARKER}`,
      };
    } else {
      return false;
    }
  }
  return openAiPromptChars(messages) <= maxChars;
}

/**
 * Trim OpenAI-style chat messages so the prompt (messages plus tool schemas) fits AI Horde's free input
 * allowance. System messages, the latest user request and the newest turns stay; older turns are dropped
 * and oversized text is cut with a marker. Assistant tool calls always keep their tool results.
 * Returns null when the tool schemas alone do not fit.
 */
export function fitOpenAiMessagesToAllowance(
  messages: Array<Record<string, unknown>>,
  tools: unknown,
  inputTokenBudget: number,
): Array<Record<string, unknown>> | null {
  const budgetChars = Math.floor(inputTokenBudget * AI_HORDE_CHARS_PER_TOKEN * AI_HORDE_PROMPT_SAFETY);
  const toolsChars = tools === undefined || tools === null ? 0 : JSON.stringify(tools).length;
  if (toolsChars + 24 > budgetChars) return null;
  if (openAiPromptChars(messages, tools) <= budgetChars) return messages;

  const cloned = messages.map((m) => ({ ...m }));
  const pinned = cloned.filter((m) => m.role === 'system' || m.role === 'developer');
  const rest = cloned.filter((m) => m.role !== 'system' && m.role !== 'developer');

  interface Unit {
    messages: Array<Record<string, unknown>>;
    chars: number;
  }
  const units: Unit[] = [];
  for (let i = 0; i < rest.length; i++) {
    const m = rest[i]!;
    if (m.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length > 0) {
      const group = [m];
      let j = i + 1;
      while (j < rest.length && rest[j]!.role === 'tool') {
        group.push(rest[j]!);
        j++;
      }
      units.push({ messages: group, chars: openAiPromptChars(group) });
      i = j - 1;
    } else if (m.role === 'tool') {
      // A tool result whose assistant call is gone would be rejected by the API, so leave it out.
      continue;
    } else {
      units.push({ messages: [m], chars: openAiMessageChars(m) });
    }
  }

  const available = budgetChars - toolsChars - openAiPromptChars(pinned);
  let keepFrom = units.length;
  let keptChars = 0;
  for (let u = units.length - 1; u >= 0; u--) {
    const unit = units[u]!;
    if (keptChars + unit.chars <= available) {
      keptChars += unit.chars;
      keepFrom = u;
    } else {
      break;
    }
  }
  let lastUserUnit = -1;
  for (let u = units.length - 1; u >= 0; u--) {
    if (units[u]!.messages.some((m) => m.role === 'user')) {
      lastUserUnit = u;
      break;
    }
  }
  // The user's latest request matters more than old history, even when space is very tight.
  if (lastUserUnit >= 0) keepFrom = Math.min(keepFrom, lastUserUnit);
  else if (keepFrom === units.length && units.length > 0) keepFrom = units.length - 1;

  const kept = units.slice(keepFrom).flatMap((unit) => unit.messages);
  const result = [...pinned, ...kept];
  if (result.length === 0) return null;
  if (!truncateOpenAiMessages(result, budgetChars - toolsChars)) return null;
  return result;
}

/** Lower max_tokens and/or trim messages so the request body fits the allowances AI Horde reported. */
function applyAiHordeFreeAllowance(body: Record<string, unknown>, allowance: AiHordeFreeAllowance): boolean {
  let changed = false;
  if (allowance.outputTokens !== undefined) {
    const current = typeof body.max_tokens === 'number' ? body.max_tokens : AI_HORDE_FREE_OUTPUT_FLOOR;
    const next = Math.max(AI_HORDE_MIN_MAX_TOKENS, Math.min(current, Math.floor(allowance.outputTokens * AI_HORDE_OUTPUT_SAFETY)));
    if (next < current) {
      body.max_tokens = next;
      changed = true;
    }
  }
  if (allowance.inputTokens !== undefined) {
    const messages = Array.isArray(body.messages) ? (body.messages as Array<Record<string, unknown>>) : [];
    const tools = body.tools;
    const fitted = fitOpenAiMessagesToAllowance(messages, tools, allowance.inputTokens);
    if (!fitted) return false;
    if (openAiPromptChars(fitted, tools) < openAiPromptChars(messages, tools)) {
      body.messages = fitted;
      changed = true;
    }
  }
  return changed;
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

    let transientAttempts = 0;
    let freeAllowanceRetries = 0;
    for (;;) {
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
          const message = extractApiErrorMessage(text, res.status, res.statusText);
          // Anonymous AI Horde requests must fit the free output and input allowances. Busy queues lower those
          // allowances, so a request can be refused with 403 KudosUpfront. Lower max_tokens to the served
          // allowance and trim the prompt, then send the request again instead of failing the turn.
          if (res.status === 403) {
            const allowance = parseAiHordeFreeAllowance(message);
            if (allowance && freeAllowanceRetries < AI_HORDE_MAX_FREE_RETRIES && applyAiHordeFreeAllowance(body, allowance)) {
              freeAllowanceRetries++;
              onStatus?.({ phase: 'queued', message: 'AI Horde is busy. Retrying with a smaller free request…' });
              continue;
            }
          }
          const retryable = [408, 425, 429, 500, 502, 503, 504].includes(res.status);
          if (retryable && transientAttempts < this.maxRetries && !signal?.aborted) {
            const retryAfter = Number(res.headers.get('retry-after'));
            const delayMs = Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(retryAfter * 1000, 20_000) : 1200 * Math.pow(2, transientAttempts);
            transientAttempts++;
            onStatus?.({ phase: 'queued', message: `AI Horde is busy. Retrying in ${Math.round(delayMs / 1000)}s…` });
            await sleepAbortable(delayMs, signal);
            continue;
          }
          yield { type: 'error', message, status: res.status, retryable };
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
        if (transientAttempts < this.maxRetries) {
          await sleepAbortable(1000 * Math.pow(2, transientAttempts), signal).catch(() => undefined);
          transientAttempts++;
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
