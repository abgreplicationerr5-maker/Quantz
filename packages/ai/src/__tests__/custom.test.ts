import { describe, expect, it } from 'vitest';
import type { InferenceRequest, StreamEvent } from '@quantz/shared';
import {
  buildCompletionsPrompt,
  chatEndpointUrl,
  completionsEndpointUrl,
  discoverCustomModels,
  modelsEndpointUrl,
  normalizeEndpointUrl,
  parseModelListItem,
  streamCustomEndpointChat,
  testCustomEndpoint,
  validateEndpointUrl,
} from '../free/custom';
import type { FreeFetch } from '../free/openai-stream';
import { DEFAULT_CUSTOM_ENDPOINT, type FreeEndpointConfig } from '../free/types';

function config(overrides: Partial<FreeEndpointConfig> = {}): FreeEndpointConfig {
  return { ...DEFAULT_CUSTOM_ENDPOINT, url: 'https://free.example.test', modelId: 'llama-free', ...overrides };
}

function sseResponse(lines: string[], status = 200, headers: Record<string, string> = {}): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      for (const line of lines) c.enqueue(encoder.encode(line));
      c.close();
    },
  });
  return new Response(body, { status, headers: { 'content-type': 'text/event-stream', ...headers } });
}

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
}

interface Call {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
}

function mockFetch(handler: (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal }) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const fetchImpl: FreeFetch = async (url, init) => {
    calls.push({ url, method: init?.method, headers: init?.headers, body: init?.body });
    return handler(url, init);
  };
  return { fetchImpl, calls };
}

async function collect(gen: AsyncGenerator<StreamEvent>): Promise<StreamEvent[]> {
  const events: StreamEvent[] = [];
  for await (const e of gen) events.push(e);
  return events;
}

const request = (overrides: Partial<InferenceRequest> = {}): InferenceRequest => ({
  model: 'endpoint-model',
  messages: [
    { role: 'system', content: 'Be helpful.' },
    { role: 'user', content: 'Hello' },
  ],
  temperature: 0.4,
  maxTokens: 128,
  ...overrides,
});

describe('endpoint URL helpers', () => {
  it('normalizes base URLs', () => {
    expect(normalizeEndpointUrl(' https://host.example/v1/ ')).toBe('https://host.example/v1');
    expect(() => normalizeEndpointUrl('')).toThrow(/Enter the endpoint URL/);
    expect(() => normalizeEndpointUrl('not a url')).toThrow(/valid URL/);
    expect(() => normalizeEndpointUrl('ftp://host.example')).toThrow(/https/);
  });

  it('derives chat, completions and models URLs', () => {
    expect(chatEndpointUrl({ url: 'https://host.example' })).toBe('https://host.example/v1/chat/completions');
    expect(chatEndpointUrl({ url: 'https://host.example/v1' })).toBe('https://host.example/v1/chat/completions');
    expect(chatEndpointUrl({ url: 'https://host.example/api/v1/chat/completions' })).toBe('https://host.example/api/v1/chat/completions');
    expect(chatEndpointUrl({ url: 'https://host.example/v1/completions' })).toBe('https://host.example/v1/chat/completions');

    expect(completionsEndpointUrl({ url: 'https://host.example' })).toBe('https://host.example/v1/completions');
    expect(completionsEndpointUrl({ url: 'https://host.example/v1' })).toBe('https://host.example/v1/completions');
    expect(completionsEndpointUrl({ url: 'https://host.example/v1/chat/completions' })).toBe('https://host.example/v1/completions');
    expect(completionsEndpointUrl({ url: 'https://host.example/v1/completions' })).toBe('https://host.example/v1/completions');

    expect(modelsEndpointUrl({ url: 'https://host.example' })).toBe('https://host.example/v1/models');
    expect(modelsEndpointUrl({ url: 'https://host.example/v1' })).toBe('https://host.example/v1/models');
    expect(modelsEndpointUrl({ url: 'https://host.example/v1/chat/completions' })).toBe('https://host.example/v1/models');
    expect(modelsEndpointUrl({ url: 'https://host.example/custom/models' })).toBe('https://host.example/custom/models');
    expect(modelsEndpointUrl({ url: 'https://host.example/v1', modelsUrl: 'https://host.example/catalog/list' })).toBe('https://host.example/catalog/list');
  });

  it('validates URLs and warns about unencrypted remote endpoints', () => {
    expect(validateEndpointUrl('https://host.example/v1')).toEqual({ ok: true });
    expect(validateEndpointUrl('http://localhost:8080/v1')).toEqual({ ok: true });
    expect(validateEndpointUrl('http://127.0.0.1:8080/v1')).toEqual({ ok: true });
    const remote = validateEndpointUrl('http://free.example.test/v1');
    expect(remote.ok).toBe(true);
    expect(remote.warning).toContain('not encrypted');
    expect(validateEndpointUrl('nope').ok).toBe(false);
  });
});

describe('parseModelListItem', () => {
  it('parses strings, OpenAI-style and capability-rich models', () => {
    expect(parseModelListItem('tiny-free')).toEqual({ id: 'tiny-free', name: 'tiny-free' });
    expect(parseModelListItem({ id: 'm1', object: 'model', owned_by: 'anon' })).toEqual({ id: 'm1', name: 'm1', contextLength: undefined, maxOutputTokens: undefined, tools: undefined, vision: undefined, reasoning: undefined });
    const rich = parseModelListItem({
      id: 'm2',
      name: 'Model Two',
      context_length: 32768,
      max_output_tokens: 2048,
      capabilities: { function_calling: true, vision: true, reasoning: true },
    });
    expect(rich).toEqual({ id: 'm2', name: 'Model Two', contextLength: 32768, maxOutputTokens: 2048, tools: true, vision: true, reasoning: true });
    expect(parseModelListItem({ object: 'model' })).toBeNull();
  });
});

describe('discoverCustomModels', () => {
  it('reads an OpenAI-compatible model list anonymously', async () => {
    const { fetchImpl, calls } = mockFetch(() =>
      jsonResponse({ object: 'list', data: [{ id: 'free-coder-7b', context_length: 32768, capabilities: { function_calling: true } }, 'tiny-free'] }),
    );
    const models = await discoverCustomModels(config(), { fetch: fetchImpl });
    expect(calls[0]).toMatchObject({ url: 'https://free.example.test/v1/models', method: 'GET' });
    expect(calls[0].headers?.Authorization).toBeUndefined();
    expect(models.map((m) => m.id)).toEqual(['free-coder-7b', 'tiny-free']);
    expect(models[0]).toMatchObject({ provider: 'custom', contextLength: 32768, providerLabel: 'Custom Free Endpoint' });
    expect(models[0].capabilities.tools).toBe(true);
    expect(models[0].badges).toContain('Tools');
    expect(models[0].badges).toContain('32K');
  });

  it('accepts array and {models} shapes and sends custom headers and bearer tokens', async () => {
    const { fetchImpl, calls } = mockFetch(() => jsonResponse({ models: ['alpha'] }));
    const models = await discoverCustomModels(
      config({ headers: { 'X-Organisation': 'lab', Authorization: 'Token override' }, apiKey: 'secret-key', modelsUrl: 'https://free.example.test/catalog' }),
      { fetch: fetchImpl },
    );
    expect(calls[0].url).toBe('https://free.example.test/catalog');
    // User headers win over the bearer token.
    expect(calls[0].headers?.Authorization).toBe('Token override');
    expect(calls[0].headers?.['X-Organisation']).toBe('lab');
    expect(models.map((m) => m.id)).toEqual(['alpha']);
  });

  it('throws a descriptive error when discovery fails', async () => {
    const { fetchImpl } = mockFetch(() => jsonResponse({ error: { message: 'not found' } }, 404, {}));
    await expect(discoverCustomModels(config(), { fetch: fetchImpl })).rejects.toThrow(/404/);
  });
});

describe('testCustomEndpoint', () => {
  it('succeeds when the endpoint lists models', async () => {
    const { fetchImpl } = mockFetch(() => jsonResponse({ data: [{ id: 'a' }, { id: 'b' }] }));
    const result = await testCustomEndpoint(config(), { fetch: fetchImpl });
    expect(result.ok).toBe(true);
    expect(result.modelCount).toBe(2);
    expect(result.message).toContain('2 models listed');
  });

  it('succeeds with manual model entry when the model list is empty', async () => {
    const { fetchImpl } = mockFetch(() => jsonResponse({ data: [] }));
    const result = await testCustomEndpoint(config({ modelId: '' }), { fetch: fetchImpl });
    expect(result.ok).toBe(true);
    expect(result.message).toContain('Type the model id manually');
  });

  it('falls back to a chat probe when model discovery fails and a model id is set', async () => {
    const { fetchImpl, calls } = mockFetch((url) => {
      if (url.endsWith('/models')) return jsonResponse({ error: { message: 'no list' } }, 404);
      return jsonResponse({ choices: [{ index: 0, message: { role: 'assistant', content: 'ok' } }] });
    });
    const result = await testCustomEndpoint(config(), { fetch: fetchImpl });
    expect(result.ok).toBe(true);
    expect(result.message).toContain('Chat probe succeeded');
    expect(calls).toHaveLength(2);
    expect(calls[1].url).toBe('https://free.example.test/v1/chat/completions');
    const probeBody = JSON.parse(calls[1].body!);
    expect(probeBody).toMatchObject({ model: 'llama-free', stream: false, max_tokens: 1 });
  });

  it('reports both failures when the chat probe fails too', async () => {
    const { fetchImpl } = mockFetch((url) => {
      if (url.endsWith('/models')) return jsonResponse({ error: { message: 'no list' } }, 404);
      return jsonResponse({ error: { message: 'model missing' } }, 400);
    });
    const result = await testCustomEndpoint(config(), { fetch: fetchImpl });
    expect(result.ok).toBe(false);
    expect(result.message).toContain('model missing');
  });

  it('rejects invalid URLs without a request', async () => {
    const { fetchImpl, calls } = mockFetch(() => jsonResponse({}));
    const result = await testCustomEndpoint(config({ url: 'bad' }), { fetch: fetchImpl });
    expect(result.ok).toBe(false);
    expect(calls).toHaveLength(0);
  });
});

describe('buildCompletionsPrompt', () => {
  it('formats a plain prompt for completions endpoints', () => {
    const prompt = buildCompletionsPrompt({
      system: 'System A',
      messages: [
        { role: 'user', content: 'Hi' },
        { role: 'assistant', content: 'Hello' },
        { role: 'tool', name: 'grep', content: 'result' },
        { role: 'user', content: 'Next' },
      ],
    });
    expect(prompt).toBe('### System\nSystem A\n\n### User\nHi\n\n### Assistant\nHello\n\n### Tool (grep)\nresult\n\n### User\nNext\n\n### Assistant\n');
  });
});

describe('streamCustomEndpointChat', () => {
  const lines = [
    'data: {"choices":[{"index":0,"delta":{"reasoning_content":"Thinking"}}]}\n\n',
    'data: {"choices":[{"index":0,"delta":{"content":"Hi "}}]}\n\n',
    'data: {"choices":[{"index":0,"delta":{"content":"there"}}]}\n\n',
    'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":9,"completion_tokens":2,"total_tokens":11}}\n\n',
    'data: [DONE]\n\n',
  ];

  it('streams a chat completion anonymously with headers and extra body mapping', async () => {
    const { fetchImpl, calls } = mockFetch(() => sseResponse(lines));
    const events = await collect(
      streamCustomEndpointChat(
        config({ headers: { 'X-Title': 'Quantz' }, extraBody: { guided: true, max_tokens: 64 } }),
        request({ tools: [{ name: 'read_file', description: 'Read', parameters: { type: 'object', properties: {} } }] }),
        { fetch: fetchImpl },
      ),
    );
    expect(events).toEqual([
      { type: 'reasoning', delta: 'Thinking' },
      { type: 'text', delta: 'Hi ' },
      { type: 'text', delta: 'there' },
      { type: 'usage', usage: { inputTokens: 9, outputTokens: 2, totalTokens: 11 } },
      { type: 'done', finishReason: 'stop' },
    ]);
    const call = calls[0];
    expect(call.url).toBe('https://free.example.test/v1/chat/completions');
    expect(call.headers?.Authorization).toBeUndefined();
    expect(call.headers?.['X-Title']).toBe('Quantz');
    expect(call.headers?.Accept).toBe('text/event-stream');
    const body = JSON.parse(call.body!);
    expect(body).toMatchObject({ model: 'endpoint-model', stream: true, guided: true, max_tokens: 64 });
    // extraBody is merged last, so it can override values (request mapping).
    expect(body.messages[0]).toEqual({ role: 'system', content: 'Be helpful.' });
    expect(body.messages[1]).toEqual({ role: 'user', content: 'Hello' });
    expect(body.tools[0].function.name).toBe('read_file');
  });

  it('uses the configured model id when the request does not carry one', async () => {
    const { fetchImpl, calls } = mockFetch(() => sseResponse(lines));
    await collect(streamCustomEndpointChat(config(), request({ model: '' }), { fetch: fetchImpl }));
    expect(JSON.parse(calls[0].body!).model).toBe('llama-free');
  });

  it('supports non-streaming mode', async () => {
    const { fetchImpl, calls } = mockFetch(() =>
      jsonResponse({
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'Complete answer' } }],
        usage: { prompt_tokens: 5, completion_tokens: 2 },
      }),
    );
    const events = await collect(streamCustomEndpointChat(config({ streaming: false }), request({ model: '' }), { fetch: fetchImpl }));
    expect(JSON.parse(calls[0].body!).stream).toBe(false);
    expect(calls[0].headers?.Accept).toBe('application/json');
    expect(events).toEqual([
      { type: 'usage', usage: { inputTokens: 5, outputTokens: 2, totalTokens: 7 } },
      { type: 'text', delta: 'Complete answer' },
      { type: 'done', finishReason: 'stop' },
    ]);
  });

  it('handles a JSON response to a streaming request', async () => {
    const { fetchImpl } = mockFetch(() => jsonResponse({ choices: [{ index: 0, message: { role: 'assistant', content: 'inline' }, finish_reason: 'stop' }] }));
    const events = await collect(streamCustomEndpointChat(config(), request(), { fetch: fetchImpl }));
    expect(events.map((e) => e.type)).toEqual(['text', 'done']);
  });

  it('streams tool calls from custom endpoints', async () => {
    const toolLines = [
      'data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"call_9","function":{"name":"grep","arguments":"{\\"q\\":"}}]}}]}\n\n',
      'data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\\"x\\"}"}}]}}]}\n\n',
      'data: {"choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}\n\n',
      'data: [DONE]\n\n',
    ];
    const { fetchImpl } = mockFetch(() => sseResponse(toolLines));
    const events = await collect(streamCustomEndpointChat(config(), request(), { fetch: fetchImpl }));
    expect(events).toEqual([
      { type: 'tool_call_start', index: 0, id: 'call_9', name: 'grep' },
      { type: 'tool_call_delta', index: 0, argumentsDelta: '{"q":' },
      { type: 'tool_call_delta', index: 0, argumentsDelta: '"x"}' },
      { type: 'tool_call_end', index: 0 },
      { type: 'done', finishReason: 'tool_calls' },
    ]);
  });

  it('streams completions-format endpoints', async () => {
    const completionLines = [
      'data: {"choices":[{"text":"function"}]}\n\n',
      'data: {"choices":[{"text":" add(a, b) {}","finish_reason":"stop"}],"usage":{"prompt_tokens":7,"completion_tokens":4}}\n\n',
      'data: [DONE]\n\n',
    ];
    const { fetchImpl, calls } = mockFetch(() => sseResponse(completionLines));
    const events = await collect(
      streamCustomEndpointChat(config({ apiFormat: 'openai-completions', streaming: true }), request({ maxTokens: 64, topP: 0.9, stop: ['<end>'] }), { fetch: fetchImpl }),
    );
    expect(calls[0].url).toBe('https://free.example.test/v1/completions');
    const body = JSON.parse(calls[0].body!);
    expect(body.prompt).toContain('### User\nHello');
    expect(body).toMatchObject({ model: 'endpoint-model', stream: true, max_tokens: 64, top_p: 0.9, stop: ['<end>'] });
    expect(events).toEqual([
      { type: 'text', delta: 'function' },
      { type: 'text', delta: ' add(a, b) {}' },
      { type: 'usage', usage: { inputTokens: 7, outputTokens: 4, totalTokens: 11 } },
      { type: 'done', finishReason: 'stop' },
    ]);
  });

  it('handles non-streaming completions-format endpoints', async () => {
    const { fetchImpl, calls } = mockFetch(() => jsonResponse({ choices: [{ text: 'done', finish_reason: 'stop' }], usage: { prompt_tokens: 3, completion_tokens: 1 } }));
    const events = await collect(streamCustomEndpointChat(config({ apiFormat: 'openai-completions', streaming: false }), request(), { fetch: fetchImpl }));
    expect(JSON.parse(calls[0].body!).stream).toBe(false);
    expect(events).toEqual([
      { type: 'usage', usage: { inputTokens: 3, outputTokens: 1, totalTokens: 4 } },
      { type: 'text', delta: 'done' },
      { type: 'done', finishReason: 'stop' },
    ]);
  });

  it('surfaces HTTP errors as error events', async () => {
    const { fetchImpl } = mockFetch(() => jsonResponse({ error: { message: 'model overloaded' } }, 503));
    const events = await collect(streamCustomEndpointChat(config(), request(), { fetch: fetchImpl }));
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: 'error', status: 503, retryable: true });
    expect((events[0] as { message: string }).message).toContain('model overloaded');
  });

  it('reports missing configuration without making a request', async () => {
    const { fetchImpl, calls } = mockFetch(() => jsonResponse({}));
    const noUrl = await collect(streamCustomEndpointChat(config({ url: '' }), request(), { fetch: fetchImpl }));
    expect(noUrl[0]).toMatchObject({ type: 'error', retryable: false });
    expect((noUrl[0] as { message: string }).message).toContain('endpoint URL');

    const noModel = await collect(streamCustomEndpointChat(config({ modelId: '' }), request({ model: '' }), { fetch: fetchImpl }));
    expect(noModel[0]).toMatchObject({ type: 'error', retryable: false });
    expect((noModel[0] as { message: string }).message).toContain('No model id');
    expect(calls).toHaveLength(0);
  });

  it('times out with a clear message', async () => {
    const fetchImpl: FreeFetch = (_url, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
      });
    const events = await collect(streamCustomEndpointChat(config({ timeoutMs: 30 }), request(), { fetch: fetchImpl }));
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: 'error', retryable: true });
    expect((events[0] as { message: string }).message).toContain('did not answer within');
  });

  it('throws AbortError when the caller cancels', async () => {
    const controller = new AbortController();
    const fetchImpl: FreeFetch = (_url, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
      });
    const gen = streamCustomEndpointChat(config(), request(), { fetch: fetchImpl, signal: controller.signal });
    const next = gen.next();
    controller.abort();
    await expect(next).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('reports unreachable endpoints', async () => {
    const fetchImpl: FreeFetch = async () => {
      throw new TypeError('fetch failed');
    };
    const events = await collect(streamCustomEndpointChat(config(), request(), { fetch: fetchImpl }));
    expect(events[0]).toMatchObject({ type: 'error', retryable: true });
    expect((events[0] as { message: string }).message).toContain('Could not reach the endpoint');
  });
});
