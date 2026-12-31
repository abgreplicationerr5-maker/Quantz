/** Cohere v2 Chat adapter (native request/response and streaming events). */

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
import { buildModel } from '../capabilities';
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
  parseSseJson,
  ProviderHttpError,
} from '../http';
import { buildHeaders, resolveBase } from '../openai-compat';
import { PROVIDERS } from '../registry';
import { parseSSE, streamFromString } from '../sse';

const meta = PROVIDERS.cohere;

function cohereHeaders(cred: ProviderCredential): Record<string, string> {
  return buildHeaders(meta, cred);
}

async function listModels(cred: ProviderCredential, ctx: AdapterContext = {}): Promise<ModelInfo[]> {
  const fetchFn = getFetch(ctx);
  const base = resolveBase(meta, cred);
  const models: ModelInfo[] = [];
  let pageToken: string | undefined;

  for (let page = 0; page < 10; page++) {
    const url = new URL(joinUrl(base, '/v1/models'));
    url.searchParams.set('page_size', '1000');
    if (pageToken) url.searchParams.set('page_token', pageToken);
    const json = await fetchJson<unknown>(fetchFn, { url: url.toString(), method: 'GET', headers: cohereHeaders(cred) }, meta.label);
    const obj = asRecord(json);
    for (const row of asArray(obj.models)) {
      const raw = asRecord(row);
      const id = asString(raw.name) || asString(raw.id);
      if (!id) continue;
      const endpoints = asArray(raw.endpoints).map((e) => String(e).toLowerCase());
      if (endpoints.length && !endpoints.includes('chat')) continue;
      const facts: NonNullable<ModelDraft['provider']> = {};
      const context = asNumber(raw.context_length);
      if (context) facts.contextWindow = context;
      models.push(
        buildModel('cohere', {
          id,
          name: id,
          provider: Object.keys(facts).length ? facts : undefined,
          raw,
        }),
      );
    }
    pageToken = asString(obj.next_page_token) || undefined;
    if (!pageToken) break;
  }
  return models;
}

function toolResultContent(content: string): unknown[] {
  let data = content;
  try {
    const parsed = JSON.parse(content);
    data = JSON.stringify(parsed);
  } catch {
    data = JSON.stringify({ result: content });
  }
  return [{ type: 'document', document: { data } }];
}

function buildCohereBody(request: InferenceRequest, stream: boolean): Record<string, unknown> {
  const messages: Record<string, unknown>[] = [];
  if (request.system && request.system.trim()) messages.push({ role: 'system', content: request.system.trim() });

  for (const m of request.messages) {
    if (m.role === 'system') {
      messages.push({ role: 'system', content: m.content });
      continue;
    }
    if (m.role === 'user') {
      if (m.images && m.images.length) {
        const parts: unknown[] = [];
        if (m.content) parts.push({ type: 'text', text: m.content });
        for (const image of m.images) parts.push({ type: 'image_url', image_url: { url: image } });
        messages.push({ role: 'user', content: parts });
      } else {
        messages.push({ role: 'user', content: m.content });
      }
      continue;
    }
    if (m.role === 'assistant') {
      const msg: Record<string, unknown> = { role: 'assistant' };
      if (m.content) msg.content = [{ type: 'text', text: m.content }];
      if (m.toolCalls && m.toolCalls.length) {
        msg.tool_calls = m.toolCalls.map((tc) => ({
          id: tc.id,
          type: 'function',
          function: { name: tc.name, arguments: tc.arguments },
        }));
      }
      messages.push(msg);
      continue;
    }
    if (m.role === 'tool') {
      messages.push({
        role: 'tool',
        tool_call_id: m.toolCallId ?? '',
        content: toolResultContent(m.content || ''),
      });
    }
  }

  const body: Record<string, unknown> = {
    model: request.model,
    messages,
    stream,
  };
  if (request.temperature !== undefined) body.temperature = request.temperature;
  if (request.maxTokens !== undefined && request.maxTokens > 0) body.max_tokens = request.maxTokens;
  if (request.topP !== undefined) body.p = request.topP;
  if (request.stop && request.stop.length) body.stop_sequences = request.stop;

  if (request.tools && request.tools.length) {
    body.tools = request.tools.map((t) => ({
      type: 'function',
      function: { name: t.name, description: t.description, parameters: t.parameters },
    }));
    if (request.toolChoice === 'required') body.tool_choice = 'REQUIRED';
    else if (request.toolChoice === 'none') body.tool_choice = 'NONE';
  }
  return body;
}

function* mapCohereResponse(json: unknown): Generator<StreamEvent> {
  const obj = asRecord(json);
  if (obj.error) {
    const err = asRecord(obj.error);
    yield { type: 'error', message: `Cohere: ${asString(err.message) || 'request failed'}`, retryable: false };
    return;
  }
  const message = asRecord(obj.message);
  const plan = asString(message.tool_plan);
  if (plan) yield { type: 'reasoning', delta: plan };
  for (const blockRaw of asArray(message.content)) {
    const block = asRecord(blockRaw);
    const text = asString(block.text);
    if (text) yield { type: 'text', delta: text };
  }
  const calls = asArray(message.tool_calls);
  for (let index = 0; index < calls.length; index++) {
    const tc = asRecord(calls[index]);
    const fn = asRecord(tc.function);
    const name = asString(fn.name) || 'tool';
    const id = asString(tc.id) || generateCallId(index, name);
    yield { type: 'tool_call_start', index, id, name };
    const args = typeof fn.arguments === 'string' ? fn.arguments : JSON.stringify(fn.arguments ?? {});
    if (args) yield { type: 'tool_call_delta', index, argumentsDelta: args };
    yield { type: 'tool_call_end', index };
  }
  const tokens = asRecord(asRecord(obj.usage).tokens);
  const input = asNumber(tokens.input_tokens);
  const output = asNumber(tokens.output_tokens);
  if (input !== undefined || output !== undefined) {
    yield { type: 'usage', usage: { inputTokens: input ?? 0, outputTokens: output ?? 0, totalTokens: (input ?? 0) + (output ?? 0) } };
  }
  yield { type: 'done', finishReason: asString(obj.finish_reason) || undefined };
}

async function* streamCohereEvents(cred: ProviderCredential, request: InferenceRequest, ctx: AdapterContext): AsyncGenerator<StreamEvent> {
  const fetchFn = getFetch(ctx);
  const base = resolveBase(meta, cred);
  const wantStream = request.stream !== false;
  const body = buildCohereBody(request, wantStream);
  const url = joinUrl(base, '/v2/chat');
  const res = await fetchOk(
    fetchFn,
    { url, method: 'POST', headers: cohereHeaders(cred), body: JSON.stringify(body), signal: request.signal },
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
    yield* mapCohereResponse(json);
    return;
  }

  const source: ReadableStream<Uint8Array> | AsyncIterable<Uint8Array> = res.body ?? streamFromString(await res.text());
  const openTools = new Set<number>();
  let toolCounter = 0;
  let finishReason: string | undefined;
  let usage: TokenUsage | undefined;
  let saw = false;

  for await (const message of parseSSE(source)) {
    const data = message.data.trim();
    if (!data || data === '[DONE]') continue;
    const parsed = parseSseJson(data);
    if (parsed == null) continue;
    const obj = asRecord(parsed);
    const type = asString(obj.type) || message.event || '';
    const delta = asRecord(obj.delta);
    const msg = asRecord(delta.message);
    const index = asNumber(obj.index);

    if (type === 'content-delta') {
      const text = asString(asRecord(msg.content).text);
      if (text) {
        saw = true;
        yield { type: 'text', delta: text };
      }
    } else if (type === 'tool-plan-delta') {
      const plan = asString(msg.tool_plan);
      if (plan) {
        saw = true;
        yield { type: 'reasoning', delta: plan };
      }
    } else if (type === 'tool-call-start') {
      const rawCalls = msg.tool_calls;
      const list: unknown[] = Array.isArray(rawCalls) ? rawCalls : rawCalls ? [rawCalls] : [];
      for (const tcRaw of list) {
        const tc = asRecord(tcRaw);
        const fn = asRecord(tc.function);
        const toolIndex = index ?? toolCounter++;
        const name = asString(fn.name) || 'tool';
        const id = asString(tc.id) || generateCallId(toolIndex, name);
        openTools.add(toolIndex);
        toolCounter = Math.max(toolCounter, toolIndex + 1);
        saw = true;
        yield { type: 'tool_call_start', index: toolIndex, id, name };
        const initialArgs = asString(fn.arguments);
        if (initialArgs) yield { type: 'tool_call_delta', index: toolIndex, argumentsDelta: initialArgs };
      }
    } else if (type === 'tool-call-delta') {
      const rawCalls = msg.tool_calls;
      const tc = asRecord(Array.isArray(rawCalls) ? rawCalls[0] : rawCalls);
      const fn = asRecord(tc.function);
      const args = asString(fn.arguments);
      const toolIndex = index ?? 0;
      if (args) {
        saw = true;
        yield { type: 'tool_call_delta', index: toolIndex, argumentsDelta: args };
      }
    } else if (type === 'tool-call-end') {
      const toolIndex = index ?? 0;
      if (openTools.delete(toolIndex)) yield { type: 'tool_call_end', index: toolIndex };
    } else if (type === 'message-end') {
      const finish = asString(delta.finish_reason);
      if (finish) finishReason = finish;
      const tokens = asRecord(asRecord(delta.usage).tokens);
      const input = asNumber(tokens.input_tokens);
      const output = asNumber(tokens.output_tokens);
      if (input !== undefined || output !== undefined) {
        usage = { inputTokens: input ?? 0, outputTokens: output ?? 0, totalTokens: (input ?? 0) + (output ?? 0) };
      }
    } else if (type === 'error') {
      const err = asRecord(obj.error);
      yield { type: 'error', message: `Cohere: ${asString(err.message) || 'stream error'}`, retryable: true };
      return;
    }
  }

  for (const toolIndex of [...openTools]) yield { type: 'tool_call_end', index: toolIndex };
  if (usage) yield { type: 'usage', usage };
  if (!saw && !finishReason) {
    yield { type: 'error', message: 'Cohere: the stream ended before any content arrived.', retryable: true };
    return;
  }
  yield { type: 'done', finishReason };
}

export const cohereAdapter: ProviderAdapter = {
  meta,
  listModels,
  streamChat(cred, request, ctx = {}) {
    return guardStream(() => streamCohereEvents(cred, request, ctx));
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
