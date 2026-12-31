/**
 * Public Hugging Face Gradio Spaces — Free API provider.
 *
 * Uses @gradio/client to discover the published API schema (`view_api()`) and to call
 * compatible public inference apps. Users can supply any Hugging Face Space or Gradio app URL.
 */
import { Client } from '@gradio/client';
import { estimateTokens } from '@quantz/shared';
import type { InferenceRequest, StreamEvent } from '@quantz/shared';
import { createAbortError, isAbortLike } from './openai-stream';
import type { FreeStreamOptions } from './types';

export const GRADIO_DEFAULT_CONNECT_TIMEOUT_MS = 30_000;
export const GRADIO_DEFAULT_TIMEOUT_MS = 120_000;

export interface GradioParameterInfo {
  name: string;
  label?: string;
  type?: string;
  pythonType?: string;
  hasDefault: boolean;
  defaultValue?: unknown;
  description?: string;
}

export interface GradioEndpointInfo {
  name: string;
  parameters: GradioParameterInfo[];
  returns: Array<{ label?: string; type?: string }>;
  /** Higher means more likely to be a chat/generation endpoint. */
  score: number;
}

export interface GradioSpaceInfo {
  reference: string;
  endpoints: GradioEndpointInfo[];
  chatEndpoint?: string;
  chatParameters: GradioParameterInfo[];
  connectMs: number;
}

export class GradioSpaceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GradioSpaceError';
  }
}

/**
 * Normalize user input into a reference accepted by @gradio/client.
 * Accepts `owner/name`, `https://huggingface.co/spaces/owner/name`, `owner-name.hf.space`, or any Gradio app URL.
 */
export function normalizeSpaceReference(input: string): string {
  const raw = (input ?? '').trim();
  if (!raw) throw new GradioSpaceError('Enter a Hugging Face Space URL or id, for example gradio/hello_world.');
  const withoutQuery = raw.split(/[?#]/)[0].replace(/\/+$/, '');
  const hf = withoutQuery.match(/^https?:\/\/(?:www\.)?huggingface\.co\/spaces\/([^/]+)\/([^/]+)(?:\/.*)?$/i);
  if (hf) return `${hf[1]}/${hf[2]}`;
  const plain = withoutQuery.match(/^([\w.-]+)\/([\w.-]+)$/);
  if (plain) return `${plain[1]}/${plain[2]}`;
  if (/^https?:\/\//i.test(withoutQuery)) return withoutQuery;
  if (/^[\w-]+\.hf\.space$/i.test(withoutQuery)) return `https://${withoutQuery}`;
  throw new GradioSpaceError('Enter a Hugging Face Space (owner/name or https://huggingface.co/spaces/owner/name) or a Gradio app URL.');
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new GradioSpaceError(message)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

interface RawEndpoint {
  parameters?: Array<Record<string, unknown>>;
  returns?: Array<Record<string, unknown>>;
}

interface RawApiInfo {
  named_endpoints?: Record<string, RawEndpoint>;
  unnamed_endpoints?: Record<string, RawEndpoint>;
}

function mapEndpoint(name: string, raw: RawEndpoint): GradioEndpointInfo {
  const parameters: GradioParameterInfo[] = (raw.parameters ?? []).map((p) => {
    const pythonType = p.python_type as { type?: string } | undefined;
    return {
      name: String(p.parameter_name ?? ''),
      label: typeof p.label === 'string' ? p.label : undefined,
      type: typeof p.type === 'string' ? p.type : undefined,
      pythonType: pythonType?.type,
      hasDefault: p.parameter_has_default === true,
      defaultValue: p.parameter_default,
      description: typeof p.description === 'string' ? p.description : undefined,
    };
  });
  const returns = (raw.returns ?? []).map((r) => ({
    label: typeof r.label === 'string' ? r.label : undefined,
    type: typeof r.type === 'string' ? r.type : undefined,
  }));
  return { name, parameters, returns, score: scoreEndpoint(name, parameters) };
}

const MESSAGE_PARAM_NAMES = ['message', 'prompt', 'query', 'question', 'input', 'input_value', 'text', 'instruction', 'user_message', 'user_input', 'user_query', 'chat_input'];

function scoreEndpoint(name: string, parameters: GradioParameterInfo[]): number {
  let score = 0;
  const lower = name.toLowerCase();
  if (/(chat|respond|generate|predict|infer|complete|answer|reply|ask)/.test(lower)) score += 3;
  if (parameters.some((p) => MESSAGE_PARAM_NAMES.includes(p.name.toLowerCase()))) score += 4;
  if (parameters.some((p) => /history/i.test(p.name))) score += 1;
  if (parameters.length === 0) score -= 10;
  if (parameters.length > 6) score -= Math.min(4, parameters.length - 6);
  if (/^(load|refresh|reset|clear|examples|start|stop|restart|shutdown|login|logout|toggle|add|remove|delete|save|update|open|close|upload|download|set_|render|history|lambda)/.test(lower)) score -= 6;
  return score;
}

/** Pick the most likely chat/generation endpoint from a Space API schema. */
export function pickChatEndpoint(endpoints: GradioEndpointInfo[]): GradioEndpointInfo | undefined {
  const usable = endpoints.filter((e) => e.parameters.length > 0);
  if (usable.length === 0) return undefined;
  // Recompute scores so the picker does not depend on the caller filling `score`.
  const scored = usable.map((e) => ({ ...e, score: scoreEndpoint(e.name, e.parameters) }));
  return scored.sort((a, b) => b.score - a.score || a.parameters.length - b.parameters.length)[0];
}

function mapApi(api: RawApiInfo): GradioEndpointInfo[] {
  const named = api.named_endpoints ?? {};
  const unnamed = api.unnamed_endpoints ?? {};
  const endpoints: GradioEndpointInfo[] = [];
  for (const [name, raw] of Object.entries(named)) endpoints.push(mapEndpoint(name, raw));
  for (const [name, raw] of Object.entries(unnamed)) endpoints.push(mapEndpoint(`unnamed:${name}`, raw));
  return endpoints.sort((a, b) => b.score - a.score);
}

/** Connect to a Space and discover its published API schema. */
export async function probeGradioSpace(
  spaceUrl: string,
  options: { timeoutMs?: number } = {},
): Promise<GradioSpaceInfo> {
  const reference = normalizeSpaceReference(spaceUrl);
  const timeout = options.timeoutMs ?? GRADIO_DEFAULT_CONNECT_TIMEOUT_MS;
  const started = Date.now();
  let client: Client | undefined;
  try {
    client = await withTimeout(
      Client.connect(reference, { events: ['data', 'status'] }),
      timeout,
      'Timed out connecting to the Space. It may be asleep, private, or unavailable.',
    );
    const api = (await withTimeout(client.view_api(), timeout, 'Timed out reading the Space API schema.')) as unknown as RawApiInfo;
    const endpoints = mapApi(api);
    const chat = pickChatEndpoint(endpoints);
    return {
      reference,
      endpoints,
      chatEndpoint: chat?.name,
      chatParameters: chat?.parameters ?? [],
      connectMs: Date.now() - started,
    };
  } catch (error) {
    if (error instanceof GradioSpaceError) throw error;
    const message = error instanceof Error ? error.message : String(error);
    throw new GradioSpaceError(`Could not connect to the Space (${reference}): ${message}`);
  } finally {
    try {
      client?.close();
    } catch {
      // ignore
    }
  }
}

/* ------------------------------------------------------------------ */
/* Payload building                                                    */
/* ------------------------------------------------------------------ */

export interface GradioConversationParts {
  lastUser: string;
  history: Array<[string, string]>;
  system: string;
  lastAssistant: string;
}

/** Split assistant/user turns into the (user, assistant) history format common in Gradio chat apps. */
export function splitConversation(request: Pick<InferenceRequest, 'messages' | 'system'>): GradioConversationParts {
  const systemParts: string[] = [];
  if (request.system) systemParts.push(request.system);
  const turns = request.messages.filter((m) => m.role === 'user' || m.role === 'assistant');
  const history: Array<[string, string]> = [];
  let pendingUser: string | null = null;
  let lastUser = '';
  let lastAssistant = '';
  for (const m of request.messages) {
    if (m.role === 'system') systemParts.push(m.content);
  }
  for (const m of turns) {
    if (m.role === 'user') {
      if (pendingUser !== null) history.push([pendingUser, '']);
      pendingUser = m.content;
      lastUser = m.content;
    } else {
      if (pendingUser !== null) {
        history.push([pendingUser, m.content]);
        pendingUser = null;
      } else {
        history.push(['', m.content]);
      }
      lastAssistant = m.content;
    }
  }
  return { lastUser, history, system: systemParts.join('\n'), lastAssistant };
}

/**
 * Build positional arguments for a Gradio endpoint from the endpoint schema and the chat request.
 */
export function buildGradioPayload(
  endpoint: Pick<GradioEndpointInfo, 'parameters'>,
  request: Pick<InferenceRequest, 'messages' | 'system' | 'temperature' | 'maxTokens' | 'topP'>,
  overrides: Record<string, unknown> = {},
): unknown[] {
  const parts = splitConversation(request);
  let messageAssigned = false;
  return endpoint.parameters.map((p) => {
    const name = p.name.toLowerCase();
    if (p.name in overrides) return overrides[p.name];
    if (MESSAGE_PARAM_NAMES.includes(name)) {
      messageAssigned = true;
      return parts.lastUser;
    }
    if (/history|chat_history/.test(name)) return parts.history;
    if (/system/.test(name)) return parts.system;
    if (/max_new_tokens|max_tokens|max_length/.test(name)) return Math.floor(request.maxTokens ?? 1024);
    if (/temperature/.test(name)) return request.temperature ?? 0.7;
    if (/^top_p$/.test(name)) return request.topP ?? 0.95;
    if (p.hasDefault) return p.defaultValue;
    const type = (p.type ?? '').toLowerCase();
    const py = (p.pythonType ?? '').toLowerCase();
    if (type === 'string' || py === 'str' || type === 'textbox') {
      if (!messageAssigned) {
        messageAssigned = true;
        return parts.lastUser;
      }
      return parts.system;
    }
    if (type === 'number' || py === 'float' || py === 'int' || type === 'slider') return request.temperature ?? 0.7;
    if (type === 'boolean' || py === 'bool' || type === 'checkbox') return false;
    return null;
  });
}

/* ------------------------------------------------------------------ */
/* Output extraction                                                   */
/* ------------------------------------------------------------------ */

function textFromValue(value: unknown, depth = 0): string | null {
  if (depth > 6) return null;
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) {
    if (value.length === 0) return null;
    // Chatbot history: [[user, assistant], ...] → take the last assistant message.
    const last = value[value.length - 1];
    if (Array.isArray(last) && last.length >= 2) return textFromValue(last[last.length - 1], depth + 1);
    if (last && typeof last === 'object' && 'content' in (last as Record<string, unknown>)) {
      return textFromValue((last as Record<string, unknown>).content, depth + 1);
    }
    return textFromValue(last, depth + 1);
  }
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    for (const key of ['content', 'text', 'message', 'value']) {
      if (key in obj) {
        const text = textFromValue(obj[key], depth + 1);
        if (text !== null) return text;
      }
    }
  }
  return null;
}

/** Extract the conversation text from a Gradio `data` event payload. */
export function extractGradioText(data: unknown): string | null {
  if (!Array.isArray(data)) return textFromValue(data);
  // Prefer the last output that yields text (streaming endpoints often return multiple outputs).
  for (let i = data.length - 1; i >= 0; i--) {
    const text = textFromValue(data[i]);
    if (text !== null && text !== '') return text;
  }
  return null;
}

export interface GradioChatOptions extends FreeStreamOptions {
  /** Endpoint name from the Space API schema. Defaults to the best chat-like endpoint. */
  endpoint?: string;
  /** Overall request timeout. Defaults to 120 s. */
  timeoutMs?: number;
  /** Connection/schema timeout. Defaults to 30 s. */
  connectTimeoutMs?: number;
  /** Extra fixed values for named endpoint parameters. */
  parameterOverrides?: Record<string, unknown>;
  /** Optional Hugging Face token for Spaces that allow it. */
  hfToken?: string;
}

/**
 * Run a chat request against a public Gradio Space and stream normalized events.
 * External abort throws AbortError so callers can mark the turn as stopped.
 */
export async function* streamGradioChat(
  spaceUrl: string,
  request: InferenceRequest,
  options: GradioChatOptions = {},
): AsyncGenerator<StreamEvent, void, unknown> {
  const { signal, onStatus } = options;
  if (signal?.aborted) throw createAbortError();
  let reference: string;
  try {
    reference = normalizeSpaceReference(spaceUrl);
  } catch (error) {
    yield { type: 'error', message: error instanceof Error ? error.message : String(error), retryable: false };
    return;
  }
  const connectTimeout = options.connectTimeoutMs ?? GRADIO_DEFAULT_CONNECT_TIMEOUT_MS;
  const requestTimeout = options.timeoutMs ?? GRADIO_DEFAULT_TIMEOUT_MS;
  let client: Client | undefined;
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let submissionCancel: (() => Promise<void>) | undefined;
  const onAbort = () => {
    submissionCancel?.().catch(() => undefined);
  };
  onStatus?.({ phase: 'connecting' });

  try {
    client = await withTimeout(
      Client.connect(reference, { events: ['data', 'status'], ...(options.hfToken ? { token: options.hfToken as `hf_${string}` } : {}) }),
      connectTimeout,
      'Timed out connecting to the Space. It may be asleep, private, or unavailable.',
    );
    const api = (await withTimeout(client.view_api(), connectTimeout, 'Timed out reading the Space API schema.')) as unknown as RawApiInfo;
    const endpoints = mapApi(api);
    let endpoint: GradioEndpointInfo | undefined;
    if (options.endpoint) {
      endpoint = endpoints.find((e) => e.name === options.endpoint);
      if (!endpoint) {
        yield { type: 'error', message: `Endpoint "${options.endpoint}" was not found in the Space API schema.`, retryable: false };
        return;
      }
    } else {
      endpoint = pickChatEndpoint(endpoints);
    }
    if (!endpoint) {
      yield { type: 'error', message: 'This Space does not publish a chat or text generation endpoint in its API schema.', retryable: false };
      return;
    }
    if (signal?.aborted) throw createAbortError();

    const args = buildGradioPayload(endpoint, request, options.parameterOverrides ?? {});
    onStatus?.({ phase: 'queued', message: 'Waiting for the Space to respond…' });
    const submission = client.submit(endpoint.name, args, undefined, undefined, true);
    submissionCancel = () => submission.cancel();
    signal?.addEventListener('abort', onAbort, { once: true });
    timer = setTimeout(() => {
      timedOut = true;
      submission.cancel().catch(() => undefined);
    }, requestTimeout);

    let lastText = '';
    let sawData = false;
    onStatus?.({ phase: 'generating' });

    for await (const message of submission) {
      if (signal?.aborted) throw createAbortError();
      const msg = message as unknown as Record<string, unknown>;
      const type = msg.type;
      if (type === 'status') {
        const stage = msg.stage as string | undefined;
        if (stage === 'error') {
          const rawMessage = msg.message ?? msg.title;
          const text =
            typeof rawMessage === 'string'
              ? rawMessage.trim()
              : Array.isArray(rawMessage)
                ? rawMessage.map((m) => (m && typeof m === 'object' ? String((m as Record<string, unknown>).message ?? '') : String(m))).filter(Boolean).join('; ')
                : '';
          const clean = text && text !== 'The Space reported an error.' ? text : 'The Space could not complete the request. It may be overloaded, asleep, or need a Hugging Face sign-in.';
          yield { type: 'error', message: `The Space reported an error: ${clean}`, retryable: /quota|capacity|busy|rate limit|exceeded|overload/i.test(clean) };
          return;
        }
        if (stage === 'pending') {
          onStatus?.({
            phase: 'queued',
            position: typeof msg.position === 'number' ? msg.position : undefined,
            waitSeconds: typeof msg.eta === 'number' ? msg.eta : undefined,
          });
        } else if (stage === 'generating' || stage === 'streaming') {
          onStatus?.({ phase: 'generating' });
        }
      } else if (type === 'data') {
        const full = extractGradioText(msg.data);
        if (full === null) continue;
        sawData = true;
        if (full === lastText) continue;
        if (lastText && full.startsWith(lastText)) {
          const delta = full.slice(lastText.length);
          lastText = full;
          if (delta) yield { type: 'text', delta };
        } else if (lastText && lastText.endsWith(full)) {
          // Some apps return only the newest delta; ignore duplicates.
          continue;
        } else {
          // Either first chunk (cumulative from empty) or delta-style stream.
          lastText = full;
          if (full) yield { type: 'text', delta: full };
        }
      }
    }

    if (timedOut && !sawData) {
      yield { type: 'error', message: `The Space did not answer within ${Math.round(requestTimeout / 1000)}s. It may be asleep or busy; try again or pick another Space.`, retryable: true };
      return;
    }
    if (!sawData && !lastText) {
      yield { type: 'error', message: 'The Space finished without returning text. It may not be a chat model.', retryable: false };
      return;
    }
    const promptText = request.messages.map((m) => m.content).join('\n');
    yield { type: 'usage', usage: { inputTokens: estimateTokens(promptText), outputTokens: estimateTokens(lastText) } };
    yield { type: 'done', finishReason: 'stop' };
    onStatus?.({ phase: 'done' });
  } catch (error) {
    if (signal?.aborted) throw createAbortError();
    if (error instanceof GradioSpaceError) {
      yield { type: 'error', message: error.message, retryable: true };
      return;
    }
    if (isAbortLike(error) || /abort/i.test(error instanceof Error ? error.name + error.message : String(error))) {
      if (timedOut) {
        yield { type: 'error', message: `The Space did not finish within ${Math.round(requestTimeout / 1000)}s.`, retryable: true };
      } else {
        yield { type: 'error', message: 'The Space request was cancelled.', retryable: true };
      }
      return;
    }
    yield { type: 'error', message: `Gradio Space request failed: ${error instanceof Error ? error.message : String(error)}`, retryable: true };
  } finally {
    if (timer) clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
    // Cancel the pending submission before closing the client. Closing while a submission is
    // still active leaves an unhandled AbortError inside @gradio/client.
    try {
      if (submissionCancel) {
        await Promise.race([
          submissionCancel().catch(() => undefined),
          new Promise<void>((resolve) => setTimeout(resolve, 500)),
        ]);
      }
    } catch {
      // ignore
    }
    try {
      client?.close();
    } catch {
      // ignore
    }
  }
}
