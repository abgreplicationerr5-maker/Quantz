/** Anthropic Messages API adapter (native request/response format, including extended thinking). */

import type {
  AdapterContext,
  InferenceRequest,
  ModelInfo,
  ProviderAdapter,
  ProviderCredential,
  StreamEvent,
  TokenUsage,
} from '@quantz/shared';
import { errorMessage } from '@quantz/shared';
import { prettyModelName, buildModel } from '../capabilities';
import type { ModelDraft } from '../capabilities';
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
  parseErrorMessage,
  parseSseJson,
  ProviderHttpError,
} from '../http';
import { buildHeaders, requireSecret, resolveBase } from '../openai-compat';
import { PROVIDERS } from '../registry';
import { parseSSE, streamFromString } from '../sse';

const meta = PROVIDERS.anthropic;
const ANTHROPIC_VERSION = '2023-06-01';
const BROWSER_HEADER = 'anthropic-dangerous-direct-browser-access';

function anthropicHeaders(cred: ProviderCredential): Record<string, string> {
  return buildHeaders(meta, cred, {
    'anthropic-version': ANTHROPIC_VERSION,
    [BROWSER_HEADER]: 'true',
  });
}

function parseDataUrl(url: string): { mediaType: string; data: string } | null {
  const match = /^data:([^;,]+);base64,(.*)$/s.exec(url);
  if (!match) return null;
  return { mediaType: match[1], data: match[2] };
}

/** Extended thinking is only enabled for models that support it. */
function supportsExtendedThinking(model: string): boolean {
  return /claude-(3[-.]?7|(sonnet|opus|haiku)-4|4)/i.test(model);
}

async function listModels(cred: ProviderCredential, ctx: AdapterContext = {}): Promise<ModelInfo[]> {
  requireSecret(meta, cred, 'Anthropic API key');
  const fetchFn = getFetch(ctx);
  const base = resolveBase(meta, cred);
  const models: ModelInfo[] = [];
  let afterId: string | undefined;

  for (let page = 0; page < 10; page++) {
    const url = new URL(joinUrl(base, '/models'));
    url.searchParams.set('limit', '1000');
    if (afterId) url.searchParams.set('after_id', afterId);
    const json = await fetchJson<unknown>(fetchFn, { url: url.toString(), method: 'GET', headers: anthropicHeaders(cred) }, meta.label);
    const obj = asRecord(json);
    for (const row of asArray(obj.data)) {
      const raw = asRecord(row);
      const id = asString(raw.id);
      if (!id) continue;
      const facts: NonNullable<ModelDraft['provider']> = {};
      const context = asNumber(raw.max_input_tokens) ?? asNumber(raw.context_window);
      if (context) facts.contextWindow = context;
      models.push(
        buildModel('anthropic', {
          id,
          name: asString(raw.display_name) || prettyModelName(id),
          provider: Object.keys(facts).length ? facts : undefined,
          raw,
        }),
      );
    }
    const hasMore = obj.has_more === true;
    const lastId = asString(obj.last_id);
    if (!hasMore || !lastId || lastId === afterId) break;
    afterId = lastId;
  }
  return models;
}

interface AnthropicMessage {
  role: 'user' | 'assistant';
  content: unknown[];
}

function buildAnthropicMessages(request: InferenceRequest): { system?: string; messages: AnthropicMessage[] } {
  const systemParts: string[] = [];
  if (request.system && request.system.trim()) systemParts.push(request.system.trim());
  const out: AnthropicMessage[] = [];

  const push = (role: 'user' | 'assistant', blocks: unknown[]) => {
    if (!blocks.length) return;
    const last = out[out.length - 1];
    if (last && last.role === role) last.content.push(...blocks);
    else out.push({ role, content: [...blocks] });
  };

  for (const m of request.messages) {
    if (m.role === 'system') {
      if (m.content.trim()) systemParts.push(m.content.trim());
      continue;
    }
    if (m.role === 'user') {
      const blocks: unknown[] = [];
      if (m.content) blocks.push({ type: 'text', text: m.content });
      for (const image of m.images ?? []) {
        const parsed = parseDataUrl(image);
        if (parsed) blocks.push({ type: 'image', source: { type: 'base64', media_type: parsed.mediaType, data: parsed.data } });
      }
      if (!blocks.length) blocks.push({ type: 'text', text: '' });
      push('user', blocks);
      continue;
    }
    if (m.role === 'assistant') {
      const blocks: unknown[] = [];
      if (m.content) blocks.push({ type: 'text', text: m.content });
      for (const tc of m.toolCalls ?? []) {
        let input: unknown = {};
        try {
          input = tc.arguments ? JSON.parse(tc.arguments) : {};
        } catch {
          input = {};
        }
        blocks.push({ type: 'tool_use', id: tc.id, name: tc.name, input });
      }
      if (blocks.length) push('assistant', blocks);
      continue;
    }
    if (m.role === 'tool') {
      // tool_result blocks must be carried by a user message right after the assistant tool_use turn.
      push('user', [
        {
          type: 'tool_result',
          tool_use_id: m.toolCallId ?? '',
          content: m.content || '(no output)',
        },
      ]);
    }
  }
  return { system: systemParts.length ? systemParts.join('\n\n') : undefined, messages: out };
}

function buildAnthropicBody(request: InferenceRequest, stream: boolean): Record<string, unknown> {
  const { system, messages } = buildAnthropicMessages(request);
  const body: Record<string, unknown> = {
    model: request.model,
    max_tokens: request.maxTokens && request.maxTokens > 0 ? request.maxTokens : 4096,
    messages,
    stream,
  };
  if (system) body.system = system;
  if (request.temperature !== undefined) body.temperature = request.temperature;
  if (request.topP !== undefined) body.top_p = request.topP;
  if (request.stop && request.stop.length) body.stop_sequences = request.stop;

  if (request.tools && request.tools.length) {
    body.tools = request.tools.map((t) => ({
      name: t.name,
      description: t.description,
      input_schema: t.parameters,
    }));
    const choice = request.toolChoice;
    if (choice === 'none') body.tool_choice = { type: 'none' };
    else if (choice === 'required') body.tool_choice = { type: 'any' };
    else if (choice === 'auto') body.tool_choice = { type: 'auto' };
    else if (choice && typeof choice === 'object') body.tool_choice = { type: 'tool', name: choice.name };
  }

  if (request.reasoningEffort && request.reasoningEffort !== 'none' && supportsExtendedThinking(request.model)) {
    const budgets: Record<string, number> = { minimal: 1024, low: 2048, medium: 4096, high: 8192 };
    const budget = budgets[request.reasoningEffort] ?? 4096;
    // Extended thinking requires max_tokens > budget_tokens and no temperature/top_p/stop_sequences.
    body.max_tokens = Math.max(Number(body.max_tokens), budget + 2048);
    body.thinking = { type: 'enabled', budget_tokens: budget };
    delete body.temperature;
    delete body.top_p;
    delete body.stop_sequences;
  }
  return body;
}

function* mapAnthropicResponse(json: unknown): Generator<StreamEvent> {
  const obj = asRecord(json);
  if (obj.type === 'error' || obj.error) {
    const err = asRecord(obj.error);
    yield {
      type: 'error',
      message: `Anthropic: ${asString(err.message) || parseErrorMessage(JSON.stringify(json), 'request failed')}`,
      retryable: false,
    };
    return;
  }
  let toolIndex = 0;
  for (const blockRaw of asArray(obj.content)) {
    const block = asRecord(blockRaw);
    const type = asString(block.type);
    if (type === 'text' && asString(block.text)) yield { type: 'text', delta: asString(block.text) };
    else if (type === 'thinking' && asString(block.thinking)) yield { type: 'reasoning', delta: asString(block.thinking) };
    else if (type === 'tool_use') {
      const index = toolIndex++;
      const name = asString(block.name) || 'tool';
      yield { type: 'tool_call_start', index, id: asString(block.id) || generateCallId(index, name), name };
      yield { type: 'tool_call_delta', index, argumentsDelta: JSON.stringify(block.input ?? {}) };
      yield { type: 'tool_call_end', index };
    }
  }
  const usage = asRecord(obj.usage);
  const inputTokens = asNumber(usage.input_tokens);
  const outputTokens = asNumber(usage.output_tokens);
  if (inputTokens !== undefined || outputTokens !== undefined) {
    yield {
      type: 'usage',
      usage: { inputTokens: inputTokens ?? 0, outputTokens: outputTokens ?? 0, totalTokens: (inputTokens ?? 0) + (outputTokens ?? 0) },
    };
  }
  yield { type: 'done', finishReason: asString(obj.stop_reason) || undefined };
}

async function* streamAnthropicEvents(
  cred: ProviderCredential,
  request: InferenceRequest,
  ctx: AdapterContext,
): AsyncGenerator<StreamEvent> {
  const fetchFn = getFetch(ctx);
  const url = joinUrl(resolveBase(meta, cred), '/messages');
  const wantStream = request.stream !== false;
  const body = buildAnthropicBody(request, wantStream);
  const res = await fetchOk(
    fetchFn,
    { url, method: 'POST', headers: anthropicHeaders(cred), body: JSON.stringify(body), signal: request.signal },
    meta.label,
  );
  const contentType = (res.headers['content-type'] ?? '').toLowerCase();
  if (!wantStream || contentType.includes('application/json')) {
    const text = await res.text();
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      throw new ProviderHttpError(`${meta.label}: provider returned a non-JSON response (${text.slice(0, 120)})`, res.status);
    }
    yield* mapAnthropicResponse(json);
    return;
  }

  const source: ReadableStream<Uint8Array> | AsyncIterable<Uint8Array> = res.body ?? streamFromString(await res.text());
  let inputTokens: number | undefined;
  let outputTokens: number | undefined;
  let finishReason: string | undefined;
  let sawContent = false;
  const openToolBlocks = new Set<number>();

  for await (const message of parseSSE(source)) {
    const parsed = parseSseJson(message.data);
    if (parsed == null) continue;
    const obj = asRecord(parsed);
    const type = asString(obj.type) || message.event || '';
    const index = asNumber(obj.index) ?? 0;

    if (type === 'message_start') {
      const u = asRecord(asRecord(obj.message).usage);
      const input = asNumber(u.input_tokens);
      const output = asNumber(u.output_tokens);
      if (input !== undefined) inputTokens = input;
      if (output !== undefined) outputTokens = output;
    } else if (type === 'content_block_start') {
      const block = asRecord(obj.content_block);
      const blockType = asString(block.type);
      if (blockType === 'tool_use') {
        const name = asString(block.name) || 'tool';
        openToolBlocks.add(index);
        sawContent = true;
        yield { type: 'tool_call_start', index, id: asString(block.id) || generateCallId(index, name), name };
      } else if (blockType === 'text' && asString(block.text)) {
        sawContent = true;
        yield { type: 'text', delta: asString(block.text) };
      } else if (blockType === 'thinking' && asString(block.thinking)) {
        sawContent = true;
        yield { type: 'reasoning', delta: asString(block.thinking) };
      }
    } else if (type === 'content_block_delta') {
      const delta = asRecord(obj.delta);
      const deltaType = asString(delta.type);
      if (deltaType === 'text_delta') {
        const text = asString(delta.text);
        if (text) {
          sawContent = true;
          yield { type: 'text', delta: text };
        }
      } else if (deltaType === 'thinking_delta') {
        const thinking = asString(delta.thinking);
        if (thinking) {
          sawContent = true;
          yield { type: 'reasoning', delta: thinking };
        }
      } else if (deltaType === 'input_json_delta') {
        const partial = asString(delta.partial_json);
        if (partial) {
          sawContent = true;
          yield { type: 'tool_call_delta', index, argumentsDelta: partial };
        }
      }
    } else if (type === 'content_block_stop') {
      if (openToolBlocks.has(index)) {
        openToolBlocks.delete(index);
        yield { type: 'tool_call_end', index };
      }
    } else if (type === 'message_delta') {
      const delta = asRecord(obj.delta);
      const stopReason = asString(delta.stop_reason);
      if (stopReason) finishReason = stopReason;
      const usage = asRecord(obj.usage);
      const output = asNumber(usage.output_tokens);
      const input = asNumber(usage.input_tokens);
      if (output !== undefined) outputTokens = output;
      if (input !== undefined) inputTokens = input;
    } else if (type === 'error') {
      const err = asRecord(obj.error);
      const errType = asString(err.type);
      const retryable = errType === 'overloaded_error' || errType === 'rate_limit_error' || errType === 'api_error';
      yield { type: 'error', message: `Anthropic: ${asString(err.message) || 'stream error'}`, retryable };
      return;
    }
  }

  if (inputTokens !== undefined || outputTokens !== undefined) {
    const usage: TokenUsage = { inputTokens: inputTokens ?? 0, outputTokens: outputTokens ?? 0 };
    usage.totalTokens = usage.inputTokens + usage.outputTokens;
    yield { type: 'usage', usage };
  }
  if (!sawContent && !finishReason) {
    yield { type: 'error', message: 'Anthropic: the stream ended before any content arrived.', retryable: true };
    return;
  }
  yield { type: 'done', finishReason };
}

export const anthropicAdapter: ProviderAdapter = {
  meta,
  listModels,
  streamChat(cred, request, ctx = {}) {
    return guardStream(() => streamAnthropicEvents(cred, request, ctx));
  },
  async testConnection(cred, ctx = {}) {
    const started = Date.now();
    try {
      const models = await listModels(cred, ctx);
      return { ok: true, message: `Connected. ${models.length} models available.`, latencyMs: Date.now() - started, modelCount: models.length };
    } catch (error) {
      return { ok: false, message: errorMessage(error), latencyMs: Date.now() - started };
    }
  },
};
