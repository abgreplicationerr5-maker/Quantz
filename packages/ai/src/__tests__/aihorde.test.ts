import { describe, expect, it, vi } from 'vitest';
import type { InferenceRequest, StreamEvent } from '@quantz/shared';
import {
  AI_HORDE_BASE_URL,
  AI_HORDE_CLIENT_AGENT,
  AI_HORDE_MIN_MAX_TOKENS,
  AiHordeClient,
  fitOpenAiMessagesToAllowance,
  parseAiHordeFreeAllowance,
  parseAiHordeModel,
  parseQueueComment,
} from '../free/aihorde';
import type { FreeFetch } from '../free/openai-stream';
import type { FreeRequestStatus } from '../free/types';

interface Call {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
}

function sseResponse(lines: string[], status = 200, headers: Record<string, string> = {}): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const line of lines) controller.enqueue(encoder.encode(line));
      controller.close();
    },
  });
  return new Response(body, { status, headers: { 'content-type': 'text/event-stream', ...headers } });
}

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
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

// Shapes captured from the live AI Horde OpenAI-compatible endpoint on 2026-12-31.
const modelsPayload = {
  object: 'list',
  data: [
    {
      id: 'koboldcpp/Qwen3.5-4B',
      object: 'model',
      created: 1797187644,
      owned_by: 'aihorde',
      context_length: 4096,
      architecture: { modality: 'text->text', input_modalities: ['text'], output_modalities: ['text'] },
      top_provider: { context_length: 4096, max_completion_tokens: 256 },
      supported_parameters: ['max_tokens', 'temperature', 'top_p', 'stop', 'seed', 'reasoning_effort', 'tools'],
      x_horde: { workers: 1, queued: 512 },
    },
    {
      id: 'someone/vision-7b',
      owned_by: 'aihorde',
      context_length: 32768,
      architecture: { input_modalities: ['text', 'image'] },
      top_provider: { max_completion_tokens: 1024 },
      supported_parameters: ['temperature', 'tools'],
      x_horde: { workers: 4, queued: 2 },
    },
    { id: 'no-worker/model', x_horde: { workers: 0, queued: 0 }, supported_parameters: [] },
    { not_a_model: true },
  ],
};

const chatBody = (overrides: Record<string, unknown> = {}) => ({
  model: 'koboldcpp/Qwen3.5-4B',
  messages: [{ role: 'user', content: 'Count from 1 to 5.' }],
  maxTokens: 24,
  temperature: 0,
  ...overrides,
});

const streamLines = [
  ': horde queue_position=1 wait_time=8\r\n\r\n',
  ': horde queue_position=0 wait_time=0\r\n\r\n',
  'data: {"id":"chatcmpl-c3b6","object":"chat.completion.chunk","model":"koboldcpp/Qwen3.5-4B","choices":[{"index":0,"delta":{"role":"assistant"},"finish_reason":null}]}\r\n\r\n',
  'data: {"id":"chatcmpl-c3b6","choices":[{"index":0,"delta":{"content":"1"},"finish_reason":null}]}\r\n\r\n',
  ': horde queue_position=0 wait_time=0\r\n\r\n',
  'data: {"id":"chatcmpl-c3b6","choices":[{"index":0,"delta":{"content":", 2"},"finish_reason":null}]}\r\n\r\n',
  'data: {"id":"chatcmpl-c3b6","choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":20,"completion_tokens":3,"total_tokens":23}}\r\n\r\n',
  'data: [DONE]\r\n\r\n',
];

describe('parseAiHordeModel', () => {
  it('parses live model shapes into capabilities, workers and queue length', () => {
    const model = parseAiHordeModel(modelsPayload.data[0])!;
    expect(model).toMatchObject({
      id: 'koboldcpp/Qwen3.5-4B',
      provider: 'aihorde',
      providerLabel: 'AI Horde',
      contextLength: 4096,
      maxOutputTokens: 256,
      workers: 1,
      queued: 512,
    });
    expect(model.capabilities).toMatchObject({ tools: true, vision: false, streaming: true, reasoning: true, source: 'provider' });
    expect(model.badges).toContain('Tools');
    expect(model.badges).toContain('Reasoning');
    expect(model.badges).toContain('4K');
    expect(model.badges).toContain('1 worker');
  });

  it('detects vision capability and handles missing fields', () => {
    const vision = parseAiHordeModel(modelsPayload.data[1])!;
    expect(vision.capabilities.vision).toBe(true);
    expect(vision.badges).toContain('Vision');
    const sparse = parseAiHordeModel(modelsPayload.data[2])!;
    expect(sparse.capabilities.tools).toBe(false);
    expect(sparse.badges).toContain('No workers');
  });

  it('returns null when the id is missing', () => {
    expect(parseAiHordeModel({ not_a_model: true })).toBeNull();
    expect(parseAiHordeModel({ id: '' })).toBeNull();
  });
});

describe('parseQueueComment', () => {
  it('parses AI Horde queue comments', () => {
    expect(parseQueueComment(': horde queue_position=1 wait_time=8')).toEqual({ position: 1, waitSeconds: 8 });
    expect(parseQueueComment(': horde queue_position=0 wait_time=0')).toEqual({ position: 0, waitSeconds: 0 });
    expect(parseQueueComment(': keep-alive')).toBeNull();
  });
});

describe('parseAiHordeFreeAllowance', () => {
  it('parses the output allowance from the live KudosUpfront 403 message', () => {
    const message =
      'Request failed (403 Forbidden): The workers eligible for this request currently serve up to 3987 tokens without kudos held upfront. For more, the client needs to already have the required kudos. This request needs 3804.11 kudos held upfront, the most it can cost.';
    expect(parseAiHordeFreeAllowance(message)).toEqual({ outputTokens: 3987 });
  });

  it('parses input and combined allowances with the measured prompt size', () => {
    const inputOnly =
      "The workers eligible for this request currently serve prompts of up to 4096 tokens without kudos held upfront. This request's prompt is about 6120 tokens. For more, the client needs to already have the required kudos. This request needs 200 kudos held upfront, the most it can cost.";
    expect(parseAiHordeFreeAllowance(inputOnly)).toEqual({ inputTokens: 4096, promptTokens: 6120 });
    const both =
      "The workers eligible for this request currently serve up to 2048 tokens, from prompts of up to 8192 tokens, without kudos held upfront. This request's prompt is about 9000 tokens. For more, the client needs to already have the required kudos. This request needs 300 kudos held upfront, the most it can cost.";
    expect(parseAiHordeFreeAllowance(both)).toEqual({ outputTokens: 2048, inputTokens: 8192, promptTokens: 9000 });
  });

  it('ignores errors that are not about the free allowances', () => {
    expect(parseAiHordeFreeAllowance('Request failed (400 Bad Request): Invalid max_tokens')).toBeNull();
    expect(parseAiHordeFreeAllowance('This shared key does not have enough remaining kudos (0) to fulfill this reques (12).')).toBeNull();
    expect(parseAiHordeFreeAllowance('A request that does not allow slow workers needs the client to already have the required kudos.')).toBeNull();
  });
});

describe('fitOpenAiMessagesToAllowance', () => {
  it('drops older turns and keeps the system prompt and the latest user request', () => {
    const messages = [
      { role: 'system', content: 'You are Quantz agent.' },
      { role: 'user', content: 'old message' },
      { role: 'assistant', content: 'x'.repeat(15000) },
      { role: 'user', content: 'Just make a file not plaintext' },
    ];
    const fitted = fitOpenAiMessagesToAllowance(messages, undefined, 4096);
    expect(fitted).not.toBeNull();
    expect(fitted![0]).toEqual({ role: 'system', content: 'You are Quantz agent.' });
    expect(fitted![fitted!.length - 1]).toEqual({ role: 'user', content: 'Just make a file not plaintext' });
    expect(JSON.stringify(fitted)).not.toContain('old message');
    expect(JSON.stringify(fitted).length).toBeLessThanOrEqual(4096 * 3);
    expect(messages).toHaveLength(4);
  });

  it('keeps assistant tool calls and their tool results together', () => {
    const messages = [
      { role: 'system', content: 'sys' },
      { role: 'user', content: 'a'.repeat(3000) },
      { role: 'assistant', content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'read_file', arguments: '{}' } }] },
      { role: 'tool', tool_call_id: 'c1', content: 'result' },
      { role: 'user', content: 'do it' },
    ];
    const fitted = fitOpenAiMessagesToAllowance(messages, undefined, 1000);
    expect(fitted).not.toBeNull();
    expect(fitted![0]).toEqual({ role: 'system', content: 'sys' });
    expect(fitted![fitted!.length - 1]).toEqual({ role: 'user', content: 'do it' });
    const hasCall = fitted!.some((m) => m.role === 'assistant');
    const hasResult = fitted!.some((m) => m.role === 'tool');
    expect(hasCall).toBe(hasResult);
    expect(JSON.stringify(fitted)).not.toContain('aaa');
  });

  it('truncates oversized text with a marker', () => {
    const fitted = fitOpenAiMessagesToAllowance(
      [
        { role: 'system', content: 'sys' },
        { role: 'user', content: 'x'.repeat(20000) },
      ],
      undefined,
      1000,
    );
    expect(fitted).not.toBeNull();
    const text = fitted![fitted!.length - 1]!.content as string;
    expect(text.length).toBeLessThan(2700);
    expect(text).toContain('truncated to fit the AI Horde free limit');
  });
});

describe('AiHordeClient.listModels', () => {
  it('performs live model discovery anonymously without an Authorization header', async () => {
    const { fetchImpl, calls } = mockFetch(() => jsonResponse(modelsPayload));
    const client = new AiHordeClient({ fetch: fetchImpl });
    const models = await client.listModels();
    expect(calls[0].url).toBe(`${AI_HORDE_BASE_URL}/models`);
    expect(calls[0].method).toBe('GET');
    expect(calls[0].headers?.Authorization).toBeUndefined();
    expect(calls[0].headers?.['Client-Agent']).toBe(AI_HORDE_CLIENT_AGENT);
    // Models with more workers come first.
    expect(models.map((m) => m.id)).toEqual(['someone/vision-7b', 'koboldcpp/Qwen3.5-4B', 'no-worker/model']);
  });

  it('sends a bearer token only when a personal key is configured', async () => {
    const { fetchImpl, calls } = mockFetch(() => jsonResponse(modelsPayload));
    const client = new AiHordeClient({ fetch: fetchImpl, apiKey: 'horde-key' });
    await client.listModels();
    expect(client.anonymous).toBe(false);
    expect(calls[0].headers?.Authorization).toBe('Bearer horde-key');
  });

  it('throws a descriptive error on failure', async () => {
    const { fetchImpl } = mockFetch(() => jsonResponse({ error: { message: 'upstream down' } }, 503));
    const client = new AiHordeClient({ fetch: fetchImpl });
    await expect(client.listModels()).rejects.toThrow(/upstream down/);
  });

  it('testConnection reports model counts and anonymity', async () => {
    const { fetchImpl } = mockFetch(() => jsonResponse(modelsPayload));
    const result = await new AiHordeClient({ fetch: fetchImpl }).testConnection();
    expect(result.ok).toBe(true);
    expect(result.anonymous).toBe(true);
    expect(result.modelCount).toBe(3);
    expect(result.message).toContain('anonymously');
    expect(result.message).toContain('2 with active workers');
  });

  it('reports the native heartbeat through health()', async () => {
    const { fetchImpl, calls } = mockFetch(() => jsonResponse({ message: 'OK', version: '6.1.4', queue: 0, active_count: 1 }));
    const result = await new AiHordeClient({ fetch: fetchImpl }).health();
    expect(calls[0].url).toBe('https://aihorde.net/api/v2/status/heartbeat');
    expect(result).toMatchObject({ ok: true, version: '6.1.4', queue: 0, workers: 1 });
  });
});

describe('AiHordeClient.streamChat', () => {
  it('streams SSE text, reports queue status and emits done', async () => {
    const { fetchImpl, calls } = mockFetch(() => sseResponse(streamLines));
    const statuses: FreeRequestStatus[] = [];
    const client = new AiHordeClient({ fetch: fetchImpl });
    const events = await collect(client.streamChat(chatBody() as unknown as InferenceRequest, { onStatus: (s) => statuses.push(s) }));

    expect(events).toEqual([
      { type: 'text', delta: '1' },
      { type: 'text', delta: ', 2' },
      { type: 'usage', usage: { inputTokens: 20, outputTokens: 3, totalTokens: 23 } },
      { type: 'done', finishReason: 'stop' },
    ]);
    expect(statuses).toContainEqual({ phase: 'queued', position: 1, waitSeconds: 8, message: 'Queue position 1 · about 8s' });
    expect(statuses.some((s) => s.phase === 'generating')).toBe(true);
    expect(statuses[statuses.length - 1]).toEqual({ phase: 'done' });

    const request = calls[0];
    expect(request.url).toBe(`${AI_HORDE_BASE_URL}/chat/completions`);
    expect(request.headers?.['Content-Type']).toBe('application/json');
    expect(request.headers?.Authorization).toBeUndefined();
    expect(request.headers?.['Client-Agent']).toBe(AI_HORDE_CLIENT_AGENT);
    const body = JSON.parse(request.body!);
    expect(body).toMatchObject({ model: 'koboldcpp/Qwen3.5-4B', stream: true, max_tokens: 24, stream_options: { include_usage: true } });
  });

  it('clamps max_tokens to the AI Horde minimum of 16 and maps tools', async () => {
    const { fetchImpl, calls } = mockFetch(() => sseResponse(streamLines));
    const client = new AiHordeClient({ fetch: fetchImpl });
    await collect(
      client.streamChat({
        model: 'koboldcpp/Qwen3.5-4B',
        messages: [{ role: 'user', content: 'hi' }],
        maxTokens: 4,
        temperature: 0.2,
        system: 'Be brief.',
        reasoningEffort: 'low',
        tools: [{ name: 'read_file', description: 'Read a file', parameters: { type: 'object', properties: { path: { type: 'string' } } } }],
        toolChoice: 'auto',
      }),
    );
    const body = JSON.parse(calls[0].body!);
    expect(body.max_tokens).toBe(AI_HORDE_MIN_MAX_TOKENS);
    expect(body.max_tokens).toBe(16);
    expect(body.temperature).toBe(0.2);
    expect(body.reasoning_effort).toBe('low');
    expect(body.messages[0]).toEqual({ role: 'system', content: 'Be brief.' });
    expect(body.messages[1]).toEqual({ role: 'user', content: 'hi' });
    expect(body.tools).toEqual([
      { type: 'function', function: { name: 'read_file', description: 'Read a file', parameters: { type: 'object', properties: { path: { type: 'string' } } } } },
    ]);
    expect(body.tool_choice).toBe('auto');
  });

  it('parses a non-streamed JSON completion', async () => {
    const { fetchImpl, calls } = mockFetch(() =>
      jsonResponse({
        id: 'chatcmpl-0850',
        object: 'chat.completion',
        model: 'koboldcpp/Qwen3.5-4B',
        choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 20, completion_tokens: 2, total_tokens: 22 },
        x_horde: { request_id: '0850', queue_wait_seconds: 18.1 },
      }),
    );
    const client = new AiHordeClient({ fetch: fetchImpl });
    const events = await collect(client.streamChat({ model: 'koboldcpp/Qwen3.5-4B', messages: [{ role: 'user', content: 'hi' }], stream: false }));
    expect(events).toEqual([
      { type: 'usage', usage: { inputTokens: 20, outputTokens: 2, totalTokens: 22 } },
      { type: 'text', delta: 'ok' },
      { type: 'done', finishReason: 'stop' },
    ]);
    expect(JSON.parse(calls[0].body!).stream).toBe(false);
  });

  it('parses a JSON response even when streaming was requested', async () => {
    const { fetchImpl } = mockFetch(() =>
      jsonResponse({ choices: [{ index: 0, message: { role: 'assistant', content: 'inline' }, finish_reason: 'stop' }] }),
    );
    const events = await collect(new AiHordeClient({ fetch: fetchImpl }).streamChat(chatBody() as never));
    expect(events.map((e) => e.type)).toEqual(['text', 'done']);
  });

  it('retries a 403 KudosUpfront refusal with the output allowance AI Horde reported', async () => {
    const refusal =
      'The workers eligible for this request currently serve up to 3987 tokens without kudos held upfront. For more, the client needs to already have the required kudos. This request needs 3804.11 kudos held upfront, the most it can cost.';
    let call = 0;
    const { fetchImpl, calls } = mockFetch(() => {
      call += 1;
      if (call === 1) return jsonResponse({ error: { message: refusal, type: 'forbidden' } }, 403);
      return sseResponse(streamLines);
    });
    const statuses: FreeRequestStatus[] = [];
    const events = await collect(
      new AiHordeClient({ fetch: fetchImpl }).streamChat(
        { model: 'Qwen/Qwen4-35B-A3B', messages: [{ role: 'user', content: 'Make a file' }], maxTokens: 4096 },
        { onStatus: (s) => statuses.push(s) },
      ),
    );
    expect(calls).toHaveLength(2);
    expect(JSON.parse(calls[0].body!).max_tokens).toBe(4096);
    // 90% of the 3987 served tokens leaves room for an allowance that keeps falling on a busy queue.
    expect(JSON.parse(calls[1].body!).max_tokens).toBe(3588);
    expect(events[events.length - 1]).toEqual({ type: 'done', finishReason: 'stop' });
    expect(statuses.some((s) => s.phase === 'queued' && /smaller free request/.test(s.message ?? ''))).toBe(true);
  });

  it('retries a 403 KudosUpfront refusal for a long prompt with trimmed history', async () => {
    const refusal =
      "The workers eligible for this request currently serve prompts of up to 4096 tokens without kudos held upfront. This request's prompt is about 12345 tokens. For more, the client needs to already have the required kudos. This request needs 200 kudos held upfront, the most it can cost.";
    let call = 0;
    const { fetchImpl, calls } = mockFetch(() => {
      call += 1;
      if (call === 1) return jsonResponse({ error: { message: refusal } }, 403);
      return sseResponse(streamLines);
    });
    const request = {
      model: 'Qwen/Qwen4-35B-A3B',
      messages: [
        { role: 'system', content: 'You are Quantz agent.' },
        { role: 'user', content: 'old message' },
        { role: 'assistant', content: 'x'.repeat(15000) },
        { role: 'user', content: 'Just make a file not plaintext' },
      ],
      maxTokens: 128,
    } as unknown as InferenceRequest;
    const events = await collect(new AiHordeClient({ fetch: fetchImpl }).streamChat(request));
    expect(calls).toHaveLength(2);
    const first = JSON.parse(calls[0].body!);
    const second = JSON.parse(calls[1].body!);
    expect(first.messages).toHaveLength(4);
    expect(second.messages[0]).toEqual({ role: 'system', content: 'You are Quantz agent.' });
    expect(second.messages[second.messages.length - 1]).toEqual({ role: 'user', content: 'Just make a file not plaintext' });
    expect(JSON.stringify(second.messages)).not.toContain('old message');
    expect(second.max_tokens).toBe(128);
    expect(events).toContainEqual({ type: 'text', delta: '1' });
  });

  it('lowers max_tokens and trims history when both allowances are exceeded', async () => {
    const refusal =
      "The workers eligible for this request currently serve up to 2048 tokens, from prompts of up to 4096 tokens, without kudos held upfront. This request's prompt is about 12345 tokens. For more, the client needs to already have the required kudos. This request needs 300 kudos held upfront, the most it can cost.";
    let call = 0;
    const { fetchImpl, calls } = mockFetch(() => {
      call += 1;
      if (call === 1) return jsonResponse({ error: { message: refusal } }, 403);
      return sseResponse(streamLines);
    });
    const request = {
      model: 'Qwen/Qwen4-35B-A3B',
      messages: [
        { role: 'system', content: 'You are Quantz agent.' },
        { role: 'user', content: 'y'.repeat(15000) },
        { role: 'user', content: 'hi' },
      ],
      maxTokens: 4096,
    } as unknown as InferenceRequest;
    const events = await collect(new AiHordeClient({ fetch: fetchImpl }).streamChat(request));
    expect(calls).toHaveLength(2);
    const second = JSON.parse(calls[1].body!);
    expect(second.max_tokens).toBe(1843);
    expect(JSON.stringify(second.messages)).not.toContain('yyyy');
    expect(second.messages[second.messages.length - 1]).toEqual({ role: 'user', content: 'hi' });
    expect(events[events.length - 1]).toEqual({ type: 'done', finishReason: 'stop' });
  });

  it('stops retrying when the reported allowance does not change the request', async () => {
    const refusal =
      'The workers eligible for this request currently serve up to 3987 tokens without kudos held upfront. For more, the client needs to already have the required kudos. This request needs 3804.11 kudos held upfront, the most it can cost.';
    const { fetchImpl, calls } = mockFetch(() => jsonResponse({ error: { message: refusal } }, 403));
    const events = await collect(
      new AiHordeClient({ fetch: fetchImpl }).streamChat({
        model: 'Qwen/Qwen4-35B-A3B',
        messages: [{ role: 'user', content: 'hi' }],
        maxTokens: 4096,
      }),
    );
    expect(calls).toHaveLength(2);
    expect(JSON.parse(calls[0].body!).max_tokens).toBe(4096);
    expect(JSON.parse(calls[1].body!).max_tokens).toBe(3588);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: 'error', status: 403, retryable: false });
    expect((events[0] as { message: string }).message).toContain('kudos held upfront');
  });

  it('yields the AI Horde error message for a 400 response', async () => {
    const { fetchImpl } = mockFetch(() =>
      jsonResponse({ error: { message: "Invalid 'max_tokens': the AI Horde refuses a token limit below 16", type: 'invalid_request_error' } }, 400),
    );
    const events = await collect(new AiHordeClient({ fetch: fetchImpl }).streamChat(chatBody() as never));
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: 'error', status: 400, retryable: false });
    expect((events[0] as { message: string }).message).toContain('refuses a token limit below 16');
  });

  it('retries transient 503 responses and then succeeds', async () => {
    let call = 0;
    const { fetchImpl, calls } = mockFetch(() => {
      call += 1;
      if (call === 1) return jsonResponse({ error: { message: 'busy' } }, 503, { 'retry-after': '0.01' });
      return sseResponse(streamLines);
    });
    const events = await collect(new AiHordeClient({ fetch: fetchImpl, maxRetries: 2 }).streamChat(chatBody() as never));
    expect(calls).toHaveLength(2);
    expect(events.some((e) => e.type === 'text' && e.delta === '1')).toBe(true);
    expect(events[events.length - 1]).toEqual({ type: 'done', finishReason: 'stop' });
  });

  it('gives up after the retry budget and reports the error', async () => {
    const { fetchImpl, calls } = mockFetch(() => jsonResponse({ error: { message: 'still busy' } }, 503, { 'retry-after': '0.005' }));
    const events = await collect(new AiHordeClient({ fetch: fetchImpl, maxRetries: 1 }).streamChat(chatBody() as never));
    expect(calls).toHaveLength(2);
    expect(events[0]).toMatchObject({ type: 'error', status: 503, retryable: true });
  });

  it('returns an error event on timeout', async () => {
    const fetchImpl: FreeFetch = (_url, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
      });
    const events = await collect(new AiHordeClient({ fetch: fetchImpl, timeoutMs: 20, maxRetries: 0 }).streamChat(chatBody() as never));
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: 'error', retryable: true });
    expect((events[0] as { message: string }).message).toContain('did not finish in time');
  });

  it('throws AbortError when the caller cancels', async () => {
    const controller = new AbortController();
    const fetchImpl: FreeFetch = (_url, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
      });
    const gen = new AiHordeClient({ fetch: fetchImpl }).streamChat(chatBody() as never, { signal: controller.signal });
    const next = gen.next();
    controller.abort();
    await expect(next).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('throws AbortError immediately when the signal is already aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    const { fetchImpl, calls } = mockFetch(() => sseResponse(streamLines));
    const gen = new AiHordeClient({ fetch: fetchImpl }).streamChat(chatBody() as never, { signal: controller.signal });
    await expect(gen.next()).rejects.toMatchObject({ name: 'AbortError' });
    expect(calls).toHaveLength(0);
  });

  it('requires a model', async () => {
    const events = await collect(new AiHordeClient().streamChat({ model: '', messages: [{ role: 'user', content: 'hi' }] }));
    expect(events[0]).toMatchObject({ type: 'error', retryable: false });
    expect((events[0] as { message: string }).message).toContain('Select an AI Horde model');
  });

  it('reports unreachable networks as retryable errors', async () => {
    const fetchImpl: FreeFetch = async () => {
      throw new TypeError('fetch failed');
    };
    const events = await collect(new AiHordeClient({ fetch: fetchImpl, maxRetries: 0 }).streamChat(chatBody() as never));
    expect(events[0]).toMatchObject({ type: 'error', retryable: true });
    expect((events[0] as { message: string }).message).toContain('Could not reach AI Horde');
  });
});

describe('live AI Horde smoke tests', () => {
  it('lists live anonymous models from the public endpoint', async () => {
    const client = new AiHordeClient({ timeoutMs: 20_000 });
    let models;
    try {
      models = await client.listModels();
    } catch {
      return; // offline: unit tests still cover behavior
    }
    expect(models.length).toBeGreaterThan(0);
    expect(models[0].provider).toBe('aihorde');
    expect(client.anonymous).toBe(true);
  }, 30_000);

  it('receives a real anonymous streamed completion (or a clear queue-timeout error)', async () => {
    const client = new AiHordeClient({ timeoutMs: 60_000, maxRetries: 0 });
    let models;
    try {
      models = await client.listModels();
    } catch {
      return; // offline
    }
    // Pick a low-parameter model with an active worker to keep the queue wait short.
    const candidate = models.find((m) => (m.workers ?? 0) > 0 && /(0\.5B|1B|1\.5B|2B|3B|4B|7B)/i.test(m.id) && !/image|stable|flux|sdxl/i.test(m.id)) ?? models.find((m) => (m.workers ?? 0) > 0);
    if (!candidate) return;
    const events = await collect(
      client.streamChat({
        model: candidate.id,
        messages: [{ role: 'user', content: 'Reply with the single word: ok' }],
        maxTokens: 16,
        temperature: 0,
      }),
    );
    const errors = events.filter((e): e is Extract<StreamEvent, { type: 'error' }> => e.type === 'error');
    if (errors.length > 0) {
      // A busy queue or timeout is an expected operational state of a community service.
      expect(errors[0].message.length).toBeGreaterThan(0);
      return;
    }
    const text = events.filter((e): e is Extract<StreamEvent, { type: 'text' }> => e.type === 'text').map((e) => e.delta).join('');
    expect(text.trim().length).toBeGreaterThan(0);
    expect(events[events.length - 1]).toMatchObject({ type: 'done' });
  }, 90_000);
});

void vi;
