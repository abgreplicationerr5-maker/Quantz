/**
 * Shared helpers for OpenAI-compatible free endpoints (AI Horde OAI and Custom Free Endpoints).
 * Handles deadline/abort signals, SSE line reading, streamed deltas, tool calls and usage.
 */
import type {
  InferenceRequest,
  ProviderMessage,
  StreamEvent,
  TokenUsage,
  ToolChoice,
  ToolDefinition,
} from '@quantz/shared';

export type FreeFetch = (
  input: string,
  init?: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal },
) => Promise<Response>;

export function defaultFreeFetch(input: string, init?: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal }): Promise<Response> {
  return fetch(input, init);
}

export function createAbortError(message = 'The request was cancelled.'): DOMException {
  return new DOMException(message, 'AbortError');
}

export function isAbortLike(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const name = (error as { name?: string }).name;
  return name === 'AbortError' || name === 'TimeoutError';
}

export interface Deadline {
  signal: AbortSignal;
  didTimeout: () => boolean;
  cleanup: () => void;
}

/** Abort signal that fires on timeout or when the external signal aborts. Call cleanup() in a finally block. */
export function createDeadline(timeoutMs: number, external?: AbortSignal): Deadline {
  const controller = new AbortController();
  let timedOut = false;
  const ms = Math.max(1, timeoutMs);
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new DOMException(`Request timed out after ${Math.round(ms / 1000)}s`, 'TimeoutError'));
  }, ms);
  const onAbort = () => controller.abort(external?.reason ?? createAbortError());
  if (external) {
    if (external.aborted) onAbort();
    else external.addEventListener('abort', onAbort, { once: true });
  }
  return {
    signal: controller.signal,
    didTimeout: () => timedOut,
    cleanup: () => {
      clearTimeout(timer);
      external?.removeEventListener('abort', onAbort);
    },
  };
}

/** Read a response body as Server-Sent Events lines, including comment lines that start with ':'. */
export async function* readSseLines(body: ReadableStream<Uint8Array>, signal?: AbortSignal): AsyncGenerator<string, void, unknown> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const onAbort = () => {
    // Cancel the underlying stream so a pending read() resolves promptly.
    reader.cancel(signal?.reason).catch(() => undefined);
  };
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    while (true) {
      if (signal?.aborted) throw createAbortError();
      const { value, done } = await reader.read();
      if (signal?.aborted) throw createAbortError();
      if (done) break;
      if (value) buffer += decoder.decode(value, { stream: true });
      let index = buffer.indexOf('\n');
      while (index !== -1) {
        const line = buffer.slice(0, index).replace(/\r$/, '');
        buffer = buffer.slice(index + 1);
        yield line;
        index = buffer.indexOf('\n');
      }
    }
    if (signal?.aborted) throw createAbortError();
    buffer += decoder.decode();
    if (buffer.trim().length > 0) {
      for (const line of buffer.split('\n')) yield line.replace(/\r$/, '');
    }
  } finally {
    signal?.removeEventListener('abort', onAbort);
    try {
      reader.releaseLock();
    } catch {
      // ignore
    }
  }
}

function pickString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

export function normalizeOpenAiUsage(raw: unknown): TokenUsage | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const u = raw as Record<string, unknown>;
  const input = typeof u.prompt_tokens === 'number' ? u.prompt_tokens : typeof u.input_tokens === 'number' ? u.input_tokens : 0;
  const output = typeof u.completion_tokens === 'number' ? u.completion_tokens : typeof u.output_tokens === 'number' ? u.output_tokens : 0;
  if (!input && !output) return undefined;
  const details = (u.completion_tokens_details ?? u.output_tokens_details) as Record<string, unknown> | undefined;
  const reasoning = details && typeof details.reasoning_tokens === 'number' ? details.reasoning_tokens : undefined;
  return {
    inputTokens: input,
    outputTokens: output,
    totalTokens: typeof u.total_tokens === 'number' ? u.total_tokens : input + output,
    ...(reasoning !== undefined && reasoning > 0 ? { reasoningTokens: reasoning } : {}),
  };
}

/** Convert Quantz messages to OpenAI chat message objects. */
export function toOpenAiMessages(request: Pick<InferenceRequest, 'messages' | 'system'>): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [];
  if (request.system) out.push({ role: 'system', content: request.system });
  for (const m of request.messages as ProviderMessage[]) {
    if (m.role === 'system') {
      out.push({ role: 'system', content: m.content });
    } else if (m.role === 'tool') {
      out.push({ role: 'tool', tool_call_id: m.toolCallId ?? 'call_0', content: m.content, ...(m.name ? { name: m.name } : {}) });
    } else if (m.role === 'assistant') {
      const msg: Record<string, unknown> = { role: 'assistant', content: m.content || (m.toolCalls?.length ? null : '') };
      if (m.toolCalls?.length) {
        msg.tool_calls = m.toolCalls.map((tc) => ({ id: tc.id, type: 'function', function: { name: tc.name, arguments: tc.arguments } }));
      }
      out.push(msg);
    } else if (m.images?.length) {
      const parts: Array<Record<string, unknown>> = [];
      if (m.content) parts.push({ type: 'text', text: m.content });
      for (const image of m.images) parts.push({ type: 'image_url', image_url: { url: image } });
      out.push({ role: 'user', content: parts });
    } else {
      out.push({ role: 'user', content: m.content });
    }
  }
  return out;
}

export function toOpenAiTools(tools: ToolDefinition[] | undefined): Array<Record<string, unknown>> | undefined {
  if (!tools || tools.length === 0) return undefined;
  return tools.map((tool) => ({ type: 'function', function: { name: tool.name, description: tool.description, parameters: tool.parameters } }));
}

export function toOpenAiToolChoice(choice: ToolChoice | undefined): unknown {
  if (!choice) return undefined;
  if (choice === 'auto' || choice === 'none' || choice === 'required') return choice;
  return { type: 'function', function: { name: choice.name } };
}

export function extractApiErrorMessage(text: string, status: number, statusText = ''): string {
  let detail = '';
  try {
    const parsed = JSON.parse(text) as Record<string, unknown>;
    const err = parsed.error;
    if (typeof err === 'string') detail = err;
    else if (err && typeof err === 'object') {
      const e = err as Record<string, unknown>;
      detail = String(e.message ?? e.detail ?? '');
      const meta = e.metadata as Record<string, unknown> | undefined;
      if (meta && typeof meta[`message`] === 'string' && !detail) detail = String(meta.message);
    } else if (typeof parsed.message === 'string') detail = parsed.message;
    else if (typeof parsed.detail === 'string') detail = parsed.detail;
  } catch {
    detail = text.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 300);
  }
  const suffix = statusText ? ` ${statusText}` : '';
  return detail ? `Request failed (${status}${suffix}): ${detail}` : `Request failed with status ${status}${suffix}.`;
}

/**
 * Accumulates OpenAI chat-completion chunks. Works for both SSE lines and non-streamed JSON chunks.
 * Tool calls are opened/closed per index so consumers always see start -> deltas -> end.
 */
export class OpenAiStreamAccumulator {
  finishReason?: string;
  usage?: TokenUsage;
  sawDone = false;
  private doneEmitted = false;
  private tools = new Map<number, { id: string; name: string; ended: boolean }>();

  /** Handle one SSE line. Comment lines and unrelated fields are ignored. */
  pushLine(line: string): StreamEvent[] {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith(':')) return [];
    if (!trimmed.startsWith('data:')) return [];
    const data = trimmed.slice(5).trim();
    if (!data) return [];
    if (data === '[DONE]') {
      this.sawDone = true;
      return this.closeTools();
    }
    let payload: unknown;
    try {
      payload = JSON.parse(data);
    } catch {
      return [];
    }
    return this.pushChunk(payload);
  }

  /** Handle one decoded JSON chunk (streamed or complete). */
  pushChunk(payload: unknown): StreamEvent[] {
    const events: StreamEvent[] = [];
    if (!payload || typeof payload !== 'object') return events;
    const p = payload as Record<string, unknown>;
    if (p.error) {
      const err = p.error;
      const message = typeof err === 'string' ? err : String((err as Record<string, unknown>)?.message ?? 'The endpoint returned an error.');
      const code = err && typeof err === 'object' && typeof (err as Record<string, unknown>).code === 'number' ? ((err as Record<string, unknown>).code as number) : undefined;
      events.push({ type: 'error', message, ...(code !== undefined ? { status: code } : {}), retryable: false });
      return events;
    }
    if (p.usage) {
      const usage = normalizeOpenAiUsage(p.usage);
      if (usage) {
        this.usage = usage;
        events.push({ type: 'usage', usage });
      }
    }
    const choices = Array.isArray(p.choices) ? (p.choices as Array<Record<string, unknown>>) : [];
    const choice = choices[0];
    if (!choice) return events;
    const delta = (choice.delta ?? choice.message ?? {}) as Record<string, unknown>;

    const reasoning = pickString(delta.reasoning_content) ?? pickString(delta.reasoning);
    if (reasoning) events.push({ type: 'reasoning', delta: reasoning });

    const content = delta.content;
    if (typeof content === 'string' && content) {
      events.push({ type: 'text', delta: content });
    } else if (Array.isArray(content)) {
      for (const part of content) {
        if (part && typeof part === 'object') {
          const pt = part as Record<string, unknown>;
          if ((pt.type === 'text' || pt.type === 'output_text') && typeof pt.text === 'string' && pt.text) {
            events.push({ type: 'text', delta: pt.text });
          }
        }
      }
    }

    const toolCalls = Array.isArray(delta.tool_calls) ? (delta.tool_calls as Array<Record<string, unknown>>) : [];
    for (const tc of toolCalls) {
      if (!tc || typeof tc !== 'object') continue;
      const index = typeof tc.index === 'number' ? tc.index : 0;
      const fn = (tc.function ?? {}) as Record<string, unknown>;
      let state = this.tools.get(index);
      if (!state) {
        const id = typeof tc.id === 'string' && tc.id ? tc.id : `call_${index}`;
        const name = typeof fn.name === 'string' ? fn.name : '';
        state = { id, name, ended: false };
        this.tools.set(index, state);
        events.push({ type: 'tool_call_start', index, id, name });
      }
      const argsDelta =
        typeof fn.arguments === 'string'
          ? fn.arguments
          : fn.arguments !== undefined && fn.arguments !== null && typeof fn.arguments === 'object'
            ? JSON.stringify(fn.arguments)
            : '';
      if (argsDelta) events.push({ type: 'tool_call_delta', index, argumentsDelta: argsDelta });
    }

    if (typeof choice.finish_reason === 'string' && choice.finish_reason) {
      this.finishReason = choice.finish_reason;
      events.push(...this.closeTools());
    }
    return events;
  }

  closeTools(): StreamEvent[] {
    const events: StreamEvent[] = [];
    for (const [index, state] of this.tools) {
      if (!state.ended) {
        state.ended = true;
        events.push({ type: 'tool_call_end', index });
      }
    }
    return events;
  }

  /** Emit any open tool_call_end events and exactly one done event. */
  finish(): StreamEvent[] {
    const events = this.closeTools();
    if (!this.doneEmitted) {
      this.doneEmitted = true;
      events.push({ type: 'done', ...(this.finishReason ? { finishReason: this.finishReason } : {}) });
    }
    return events;
  }
}

/** Convert a non-streamed OpenAI chat completion response into StreamEvents. */
export function eventsFromOpenAiCompletion(payload: unknown): StreamEvent[] {
  const events: StreamEvent[] = [];
  if (!payload || typeof payload !== 'object') {
    events.push({ type: 'error', message: 'The endpoint returned an empty response.', retryable: false });
    return events;
  }
  const p = payload as Record<string, unknown>;
  if (p.error) {
    const err = p.error;
    const message = typeof err === 'string' ? err : String((err as Record<string, unknown>)?.message ?? 'The endpoint returned an error.');
    events.push({ type: 'error', message, retryable: false });
    return events;
  }
  const usage = normalizeOpenAiUsage(p.usage);
  if (usage) events.push({ type: 'usage', usage });
  const choices = Array.isArray(p.choices) ? (p.choices as Array<Record<string, unknown>>) : [];
  const choice = choices[0];
  if (!choice) {
    events.push({ type: 'error', message: 'The endpoint returned no choices.', retryable: false });
    return events;
  }
  const message = (choice.message ?? {}) as Record<string, unknown>;
  const reasoning = pickString(message.reasoning_content) ?? pickString(message.reasoning);
  if (reasoning) events.push({ type: 'reasoning', delta: reasoning });
  const content = message.content;
  if (typeof content === 'string' && content) {
    events.push({ type: 'text', delta: content });
  } else if (Array.isArray(content)) {
    for (const part of content) {
      if (part && typeof part === 'object') {
        const pt = part as Record<string, unknown>;
        if (typeof pt.text === 'string' && pt.text) events.push({ type: 'text', delta: pt.text });
      }
    }
  }
  const toolCalls = Array.isArray(message.tool_calls) ? (message.tool_calls as Array<Record<string, unknown>>) : [];
  toolCalls.forEach((tc, index) => {
    if (!tc || typeof tc !== 'object') return;
    const fn = (tc.function ?? {}) as Record<string, unknown>;
    const id = typeof tc.id === 'string' && tc.id ? tc.id : `call_${index}`;
    const name = typeof fn.name === 'string' ? fn.name : '';
    const args = typeof fn.arguments === 'string' ? fn.arguments : JSON.stringify(fn.arguments ?? {});
    events.push({ type: 'tool_call_start', index, id, name });
    if (args) events.push({ type: 'tool_call_delta', index, argumentsDelta: args });
    events.push({ type: 'tool_call_end', index });
  });
  events.push({ type: 'done', ...(typeof choice.finish_reason === 'string' && choice.finish_reason ? { finishReason: choice.finish_reason } : {}) });
  return events;
}

/** Extract readable text from an arbitrary provider error body. */
export function safeParseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
