/** Google Gemini (Generative Language API) adapter: native contents/parts format + SSE streaming. */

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
import { buildModel, prettyModelName } from '../capabilities';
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
import { buildHeaders, requireSecret, resolveBase } from '../openai-compat';
import { PROVIDERS } from '../registry';
import { parseSSE, streamFromString } from '../sse';

const meta = PROVIDERS.google;

function parseDataUrl(url: string): { mediaType: string; data: string } | null {
  const match = /^data:([^;,]+);base64,(.*)$/s.exec(url);
  if (!match) return null;
  return { mediaType: match[1], data: match[2] };
}

/** Gemini rejects JSON Schema keywords such as additionalProperties in function declarations. */
function stripJsonSchema(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(stripJsonSchema);
  if (!schema || typeof schema !== 'object') return schema;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(schema as Record<string, unknown>)) {
    if (key === 'additionalProperties' || key === '$schema' || key === 'default' || key === 'title') continue;
    out[key] = stripJsonSchema(value);
  }
  return out;
}

function googleHeaders(cred: ProviderCredential): Record<string, string> {
  return buildHeaders(meta, cred);
}

async function listModels(cred: ProviderCredential, ctx: AdapterContext = {}): Promise<ModelInfo[]> {
  requireSecret(meta, cred, 'Gemini API key');
  const fetchFn = getFetch(ctx);
  const base = resolveBase(meta, cred);
  const models: ModelInfo[] = [];
  let pageToken: string | undefined;

  for (let page = 0; page < 10; page++) {
    const url = new URL(joinUrl(base, '/models'));
    url.searchParams.set('pageSize', '1000');
    if (pageToken) url.searchParams.set('pageToken', pageToken);
    const json = await fetchJson<unknown>(fetchFn, { url: url.toString(), method: 'GET', headers: googleHeaders(cred) }, meta.label);
    const obj = asRecord(json);
    for (const row of asArray(obj.models)) {
      const raw = asRecord(row);
      const fullName = asString(raw.name);
      if (!fullName) continue;
      const methods = asArray(raw.supportedGenerationMethods).map((m) => String(m));
      if (methods.length && !methods.includes('generateContent')) continue;
      const id = fullName.replace(/^models\//, '');
      const facts: NonNullable<ModelDraft['provider']> = {};
      const inputLimit = asNumber(raw.inputTokenLimit);
      if (inputLimit) facts.contextWindow = inputLimit;
      const outputLimit = asNumber(raw.outputTokenLimit);
      if (outputLimit) facts.maxOutputTokens = outputLimit;
      models.push(
        buildModel('google', {
          id,
          name: asString(raw.displayName) || prettyModelName(id),
          description: asString(raw.description) || undefined,
          provider: Object.keys(facts).length ? facts : undefined,
          raw,
        }),
      );
    }
    pageToken = asString(obj.nextPageToken) || undefined;
    if (!pageToken) break;
  }
  return models;
}

function buildGoogleBody(request: InferenceRequest): Record<string, unknown> {
  const systemParts: string[] = [];
  if (request.system && request.system.trim()) systemParts.push(request.system.trim());
  const contents: Array<{ role: 'user' | 'model'; parts: unknown[] }> = [];
  const push = (role: 'user' | 'model', parts: unknown[]) => {
    if (!parts.length) return;
    const last = contents[contents.length - 1];
    if (last && last.role === role) last.parts.push(...parts);
    else contents.push({ role, parts: [...parts] });
  };

  for (const m of request.messages) {
    if (m.role === 'system') {
      if (m.content.trim()) systemParts.push(m.content.trim());
      continue;
    }
    if (m.role === 'user') {
      const parts: unknown[] = [];
      if (m.content) parts.push({ text: m.content });
      for (const image of m.images ?? []) {
        const parsed = parseDataUrl(image);
        if (parsed) parts.push({ inlineData: { mimeType: parsed.mediaType, data: parsed.data } });
      }
      if (!parts.length) parts.push({ text: '' });
      push('user', parts);
      continue;
    }
    if (m.role === 'assistant') {
      const parts: unknown[] = [];
      if (m.content) parts.push({ text: m.content });
      for (const tc of m.toolCalls ?? []) {
        let args: Record<string, unknown> = {};
        try {
          args = asRecord(JSON.parse(tc.arguments || '{}'));
        } catch {
          args = {};
        }
        parts.push({ functionCall: { name: tc.name, args } });
      }
      if (parts.length) push('model', parts);
      continue;
    }
    if (m.role === 'tool') {
      // functionResponse.response must be an object; pass JSON output through when it is one.
      let responseObj: unknown = { result: m.content || '' };
      try {
        const parsed = JSON.parse(m.content);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) responseObj = parsed;
      } catch {
        // keep { result }
      }
      push('user', [{ functionResponse: { name: m.name || 'tool', response: responseObj } }]);
    }
  }

  const body: Record<string, unknown> = { contents };
  if (systemParts.length) body.systemInstruction = { parts: [{ text: systemParts.join('\n\n') }] };

  const generationConfig: Record<string, unknown> = {};
  if (request.temperature !== undefined) generationConfig.temperature = request.temperature;
  if (request.topP !== undefined) generationConfig.topP = request.topP;
  if (request.maxTokens !== undefined && request.maxTokens > 0) generationConfig.maxOutputTokens = request.maxTokens;
  if (request.stop && request.stop.length) generationConfig.stopSequences = request.stop;
  if (request.reasoningEffort && /gemini-(2\.5|3)/i.test(request.model)) {
    const budgets: Record<string, number> = { none: 0, minimal: 512, low: 2048, medium: 8192, high: 24576 };
    const budget = budgets[request.reasoningEffort];
    if (budget !== undefined) {
      generationConfig.thinkingConfig = { thinkingBudget: budget, includeThoughts: request.reasoningEffort !== 'none' };
    }
  }
  if (Object.keys(generationConfig).length) body.generationConfig = generationConfig;

  if (request.tools && request.tools.length) {
    body.tools = [
      {
        functionDeclarations: request.tools.map((t) => ({
          name: t.name,
          description: t.description,
          parameters: stripJsonSchema(t.parameters),
        })),
      },
    ];
    const choice = request.toolChoice;
    if (choice !== undefined) {
      const functionCallingConfig: Record<string, unknown> = {};
      if (choice === 'none') functionCallingConfig.mode = 'NONE';
      else if (choice === 'required') functionCallingConfig.mode = 'ANY';
      else if (choice === 'auto') functionCallingConfig.mode = 'AUTO';
      else if (typeof choice === 'object') {
        functionCallingConfig.mode = 'ANY';
        functionCallingConfig.allowedFunctionNames = [choice.name];
      }
      body.toolConfig = { functionCallingConfig };
    }
  }
  return body;
}

interface ParsedGeminiChunk {
  events: StreamEvent[];
  usage?: TokenUsage;
  finishReason?: string;
  error?: { message: string; status?: number; retryable: boolean };
  saw: boolean;
  nextToolIndex: number;
}

function mapGeminiChunk(obj: Record<string, unknown>, startToolIndex: number): ParsedGeminiChunk {
  const events: StreamEvent[] = [];
  let finishReason: string | undefined;
  let usage: TokenUsage | undefined;
  let saw = false;
  let nextToolIndex = startToolIndex;

  if (obj.error) {
    const err = asRecord(obj.error);
    const code = asNumber(err.code);
    return {
      events,
      saw,
      nextToolIndex,
      error: {
        message: `Google Gemini: ${asString(err.message) || 'request failed'}`,
        status: code,
        retryable: code === 429 || (code !== undefined && code >= 500),
      },
    };
  }

  for (const candRaw of asArray(obj.candidates)) {
    const cand = asRecord(candRaw);
    const content = asRecord(cand.content);
    for (const partRaw of asArray(content.parts)) {
      const part = asRecord(partRaw);
      if (typeof part.text === 'string' && part.text) {
        saw = true;
        if (part.thought === true) events.push({ type: 'reasoning', delta: part.text });
        else events.push({ type: 'text', delta: part.text });
      }
      const fc = asRecord(part.functionCall);
      if (Object.keys(fc).length) {
        saw = true;
        const name = asString(fc.name) || 'tool';
        const index = nextToolIndex++;
        const args = fc.args === undefined ? '{}' : JSON.stringify(fc.args);
        events.push({ type: 'tool_call_start', index, id: generateCallId(index, name), name });
        events.push({ type: 'tool_call_delta', index, argumentsDelta: args });
        events.push({ type: 'tool_call_end', index });
      }
    }
    const fr = asString(cand.finishReason);
    if (fr && fr !== 'FINISH_REASON_UNSPECIFIED') finishReason = fr;
  }

  const um = asRecord(obj.usageMetadata);
  const prompt = asNumber(um.promptTokenCount);
  const candidates = asNumber(um.candidatesTokenCount);
  if (prompt !== undefined || candidates !== undefined) {
    usage = {
      inputTokens: prompt ?? 0,
      outputTokens: candidates ?? 0,
      totalTokens: asNumber(um.totalTokenCount),
      reasoningTokens: asNumber(um.thoughtsTokenCount),
    };
  }
  return { events, usage, finishReason, saw, nextToolIndex };
}

async function* streamGoogleEvents(cred: ProviderCredential, request: InferenceRequest, ctx: AdapterContext): AsyncGenerator<StreamEvent> {
  requireSecret(meta, cred, 'Gemini API key');
  const fetchFn = getFetch(ctx);
  const base = resolveBase(meta, cred);
  const wantStream = request.stream !== false;
  const body = buildGoogleBody(request);
  const modelPath = request.model.replace(/^models\//, '');
  const encoded = modelPath.split('/').map(encodeURIComponent).join('/');
  const method = wantStream ? 'streamGenerateContent' : 'generateContent';
  const url = `${joinUrl(base, `/models/${encoded}:${method}`)}${wantStream ? '?alt=sse' : ''}`;

  const res = await fetchOk(
    fetchFn,
    { url, method: 'POST', headers: googleHeaders(cred), body: JSON.stringify(body), signal: request.signal },
    meta.label,
  );
  const contentType = (res.headers['content-type'] ?? '').toLowerCase();

  let toolIndex = 0;
  let finishReason: string | undefined;
  let usage: TokenUsage | undefined;
  let saw = false;
  let emitted = false;

  const consume = function* (chunk: unknown): Generator<StreamEvent> {
    const parsed = mapGeminiChunk(asRecord(chunk), toolIndex);
    if (parsed.error) {
      yield { type: 'error', message: parsed.error.message, status: parsed.error.status, retryable: parsed.error.retryable };
      return;
    }
    toolIndex = parsed.nextToolIndex;
    for (const ev of parsed.events) {
      emitted = true;
      yield ev;
    }
    if (parsed.usage) usage = parsed.usage;
    if (parsed.finishReason) finishReason = parsed.finishReason;
    if (parsed.saw) saw = true;
  };

  if (!wantStream || contentType.includes('application/json')) {
    const text = await res.text();
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      throw new ProviderHttpError(`${meta.label}: provider returned a non-JSON response (${text.slice(0, 120)})`, res.status);
    }
    // Some deployments return an array of chunks when alt=sse is not honoured.
    for (const chunk of Array.isArray(json) ? json : [json]) {
      for (const ev of consume(chunk)) {
        if (ev.type === 'error') {
          yield ev;
          return;
        }
        yield ev;
      }
    }
  } else {
    const source: ReadableStream<Uint8Array> | AsyncIterable<Uint8Array> = res.body ?? streamFromString(await res.text());
    for await (const message of parseSSE(source)) {
      const data = message.data.trim();
      if (!data || data === '[DONE]') continue;
      const payload = parseSseJson(data);
      if (payload == null) continue;
      for (const chunk of Array.isArray(payload) ? payload : [payload]) {
        for (const ev of consume(chunk)) {
          if (ev.type === 'error') {
            yield ev;
            return;
          }
          yield ev;
        }
      }
    }
  }

  if (usage) yield { type: 'usage', usage };
  if (!saw && !emitted && !finishReason) {
    yield { type: 'error', message: 'Google Gemini: the response contained no content.', retryable: true };
    return;
  }
  yield { type: 'done', finishReason };
}

export const googleAdapter: ProviderAdapter = {
  meta,
  listModels,
  streamChat(cred, request, ctx = {}) {
    return guardStream(() => streamGoogleEvents(cred, request, ctx));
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
