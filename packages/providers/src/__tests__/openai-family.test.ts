import { describe, expect, it } from 'vitest';
import type { StreamEvent } from '@quantz/shared';
import { listModels, streamChat, testConnection } from '../index';
import { collect, createMockFetch, makeCredential, parseBody, sseLine } from './helpers';

const TOOLS = [
  {
    name: 'read_file',
    description: 'Read a file',
    parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
  },
];

describe('OpenAI adapter', () => {
  it('streams text, reasoning, tool calls and usage with the correct request shape', async () => {
    const mock = createMockFetch((req) => {
      if (req.url.endsWith('/models')) {
        return { json: { object: 'list', data: [{ id: 'gpt-4o', object: 'model' }, { id: 'o3', object: 'model' }] } };
      }
      return {
        sse: [
          sseLine({ choices: [{ index: 0, delta: { role: 'assistant', reasoning_content: 'Think ' } }] }),
          sseLine({ choices: [{ index: 0, delta: { content: 'Hel' } }] }),
          sseLine({ choices: [{ index: 0, delta: { content: 'lo' } }] }),
          sseLine({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call_abc', type: 'function', function: { name: 'read_file', arguments: '' } }] } }] }),
          sseLine({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: '{"path":' } }] } }] }),
          sseLine({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: '"a.ts"}' } }] } }] }),
          sseLine({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] }),
          sseLine({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }),
          'data: [DONE]\n\n',
        ],
      };
    });

    const cred = makeCredential('openai', { secret: 'sk-test', headers: { 'X-Custom': 'yes' } });
    const events = await collect(
      streamChat(
        'openai',
        cred,
        {
          model: 'gpt-4o',
          system: 'You are Quantz.',
          maxTokens: 256,
          temperature: 0.2,
          tools: TOOLS,
          toolChoice: 'auto',
          messages: [
            { role: 'user', content: 'Open a.ts' },
            { role: 'assistant', content: '', toolCalls: [{ id: 'call_1', name: 'read_file', arguments: '{"path":"a.ts"}' }] },
            { role: 'tool', toolCallId: 'call_1', name: 'read_file', content: 'export const a = 1;' },
          ],
        },
        { fetch: mock },
      ),
    );

    expect(events).toEqual([
      { type: 'reasoning', delta: 'Think ' },
      { type: 'text', delta: 'Hel' },
      { type: 'text', delta: 'lo' },
      { type: 'tool_call_start', index: 0, id: 'call_abc', name: 'read_file' },
      { type: 'tool_call_delta', index: 0, argumentsDelta: '{"path":' },
      { type: 'tool_call_delta', index: 0, argumentsDelta: '"a.ts"}' },
      { type: 'tool_call_end', index: 0 },
      { type: 'usage', usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 } },
      { type: 'done', finishReason: 'tool_calls' },
    ]);

    const req = mock.requests[0];
    expect(req.url).toBe('https://api.openai.com/v1/chat/completions');
    expect(req.headers.authorization).toBe('Bearer sk-test');
    expect(req.headers['x-custom']).toBe('yes');
    const body = parseBody(req);
    expect(body.model).toBe('gpt-4o');
    expect(body.stream).toBe(true);
    expect(body.max_completion_tokens).toBe(256);
    expect(body.max_tokens).toBeUndefined();
    expect(body.temperature).toBe(0.2);
    expect(body.stream_options).toEqual({ include_usage: true });
    expect(body.tool_choice).toBe('auto');
    const messages = body.messages as Array<Record<string, unknown>>;
    expect(messages[0]).toEqual({ role: 'system', content: 'You are Quantz.' });
    expect(messages[1]).toEqual({ role: 'user', content: 'Open a.ts' });
    expect(messages[2]).toMatchObject({ role: 'assistant', content: null, tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'read_file', arguments: '{"path":"a.ts"}' } }] });
    expect(messages[3]).toEqual({ role: 'tool', tool_call_id: 'call_1', name: 'read_file', content: 'export const a = 1;' });
    expect((body.tools as Array<Record<string, unknown>>)[0]).toMatchObject({ type: 'function', function: { name: 'read_file' } });
  });

  it('does not send tools when none are provided and supports non-streaming JSON responses', async () => {
    const mock = createMockFetch(() => ({
      json: {
        choices: [
          {
            message: {
              role: 'assistant',
              content: 'Done',
              tool_calls: [{ id: 'call_2', type: 'function', function: { name: 'list_dir', arguments: '{"path":"src"}' } }],
            },
            finish_reason: 'tool_calls',
          },
        ],
        usage: { prompt_tokens: 4, completion_tokens: 2, total_tokens: 6 },
      },
    }));
    const events = await collect(
      streamChat('openai', makeCredential('openai'), { model: 'gpt-4o', messages: [{ role: 'user', content: 'hi' }] }, { fetch: mock }),
    );
    expect(events).toEqual([
      { type: 'text', delta: 'Done' },
      { type: 'tool_call_start', index: 0, id: 'call_2', name: 'list_dir' },
      { type: 'tool_call_delta', index: 0, argumentsDelta: '{"path":"src"}' },
      { type: 'tool_call_end', index: 0 },
      { type: 'usage', usage: { inputTokens: 4, outputTokens: 2, totalTokens: 6 } },
      { type: 'done', finishReason: 'tool_calls' },
    ]);
    const body = parseBody(mock.requests[0]);
    expect(body.tools).toBeUndefined();
    expect(body.stream).toBe(true);
  });

  it('omits stream_options when streaming is disabled', async () => {
    const mock = createMockFetch(() => ({ json: { choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] } }));
    await collect(streamChat('openai', makeCredential('openai'), { model: 'gpt-4o', stream: false, messages: [{ role: 'user', content: 'hi' }] }, { fetch: mock }));
    const body = parseBody(mock.requests[0]);
    expect(body.stream).toBe(false);
    expect(body.stream_options).toBeUndefined();
  });

  it('maps HTTP errors to non-throwing error events with retryable flags', async () => {
    const rateLimited = createMockFetch(() => ({ status: 429, json: { error: { message: 'Rate limit reached for requests' } } }));
    const events = await collect(streamChat('openai', makeCredential('openai'), { model: 'gpt-4o', messages: [{ role: 'user', content: 'hi' }] }, { fetch: rateLimited }));
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: 'error', status: 429, retryable: true });
    expect((events[0] as { message: string }).message).toContain('Rate limit reached');

    const unauthorized = createMockFetch(() => ({ status: 401, json: { error: { message: 'Incorrect API key provided' } } }));
    const events2 = await collect(streamChat('openai', makeCredential('openai'), { model: 'gpt-4o', messages: [{ role: 'user', content: 'hi' }] }, { fetch: unauthorized }));
    expect(events2[0]).toMatchObject({ type: 'error', status: 401, retryable: false });

    const offline = createMockFetch(() => ({ error: new TypeError('Failed to fetch') }));
    const events3 = await collect(streamChat('openai', makeCredential('openai'), { model: 'gpt-4o', messages: [{ role: 'user', content: 'hi' }] }, { fetch: offline }));
    expect(events3[0]).toMatchObject({ type: 'error', retryable: true });
    expect((events3[0] as { message: string }).message).toContain('Network error');
  });

  it('ends silently when aborted', async () => {
    const mock = createMockFetch(() => ({ error: new DOMException('Aborted', 'AbortError') }));
    const events = await collect(streamChat('openai', makeCredential('openai'), { model: 'gpt-4o', messages: [{ role: 'user', content: 'hi' }] }, { fetch: mock }));
    expect(events).toEqual([]);
  });

  it('discovers models with provider auth', async () => {
    const mock = createMockFetch(() => ({ json: { data: [{ id: 'gpt-4o' }, { id: 'o3' }] } }));
    const models = await listModels('openai', makeCredential('openai', { secret: 'sk-test' }), { fetch: mock });
    expect(mock.requests[0].url).toBe('https://api.openai.com/v1/models');
    expect(mock.requests[0].headers.authorization).toBe('Bearer sk-test');
    expect(models.map((m) => m.id)).toEqual(['gpt-4o', 'o3']);
    expect(models[0].capabilities).toMatchObject({ contextWindow: 128000, tools: true, vision: true, source: 'inferred' });
    expect(models[1].capabilities.reasoning).toBe(true);
  });
});

describe('OpenRouter adapter', () => {
  it('maps provider-reported pricing, context, tools and vision', async () => {
    const mock = createMockFetch(() => ({
      json: {
        data: [
          {
            id: 'openai/gpt-4o',
            name: 'OpenAI: GPT-4o',
            context_length: 128000,
            pricing: { prompt: '0.0000025', completion: '0.00001' },
            architecture: { input_modalities: ['text', 'image'], output_modalities: ['text'] },
            supported_parameters: ['tools', 'reasoning'],
            top_provider: { context_length: 128000, max_completion_tokens: 16384 },
          },
          {
            id: 'acme/free-model',
            name: 'Acme: Free',
            context_length: 32768,
            pricing: { prompt: '0', completion: '-1' },
            architecture: { input_modalities: ['text'], output_modalities: ['text'] },
            supported_parameters: ['tools'],
          },
          { id: 'image/only-image', architecture: { output_modalities: ['image'] }, pricing: { prompt: '0.00001' } },
        ],
      },
    }));
    const models = await listModels('openrouter', makeCredential('openrouter', { secret: 'sk-or-test' }), { fetch: mock });
    expect(models).toHaveLength(2);
    const gpt = models[0];
    expect(gpt.name).toBe('OpenAI: GPT-4o');
    expect(gpt.capabilities).toMatchObject({
      contextWindow: 128000,
      maxOutputTokens: 16384,
      tools: true,
      vision: true,
      reasoning: true,
      inputCostPerMTok: 2.5,
      outputCostPerMTok: 10,
      source: 'provider',
    });
    expect(gpt.badges).toEqual(['128K', 'Tools', 'Vision', 'Reasoning']);
    const free = models[1];
    expect(free.capabilities).toMatchObject({ contextWindow: 32768, tools: true, vision: false, reasoning: false, source: 'provider' });
    expect(free.capabilities.inputCostPerMTok).toBeUndefined();
    expect(free.capabilities.outputCostPerMTok).toBeUndefined();
    expect(mock.requests[0].headers['http-referer']).toBe('https://github.com/abgreplicationerr5-maker/Quantz');
    expect(mock.requests[0].headers['x-title']).toBe('Quantz');
  });

  it('validates API keys through /key', async () => {
    const mock = createMockFetch((req) => {
      if (req.url.endsWith('/key')) return { json: { data: { label: 'sk-or-...abcd', limit: 25, usage: 1.5 } } };
      return { json: { data: [] } };
    });
    const result = await testConnection('openrouter', makeCredential('openrouter', { secret: 'sk-or-test' }), { fetch: mock });
    expect(result.ok).toBe(true);
    expect(result.message).toContain('limit 25');
    expect(mock.requests[0].url).toBe('https://openrouter.ai/api/v1/key');

    const noKey = createMockFetch(() => ({ json: { data: [{ id: 'a' }, { id: 'b' }] } }));
    const result2 = await testConnection('openrouter', makeCredential('openrouter', { secret: '' }), { fetch: noKey });
    expect(result2.ok).toBe(false);
    expect(result2.message).toContain('API key is required');
  });

  it('adds reasoning effort as OpenRouter reasoning object', async () => {
    const mock = createMockFetch(() => ({ sse: [sseLine({ choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] }), 'data: [DONE]\n\n'] }));
    await collect(streamChat('openrouter', makeCredential('openrouter'), { model: 'openai/gpt-4o', reasoningEffort: 'high', messages: [{ role: 'user', content: 'hi' }] }, { fetch: mock }));
    const body = parseBody(mock.requests[0]);
    expect(body.reasoning).toEqual({ effort: 'high' });
    expect(body.reasoning_effort).toBeUndefined();
  });
});

describe('Other OpenAI-compatible providers', () => {
  it('Groq: filters audio models and reads x_groq usage', async () => {
    const mock = createMockFetch((req) => {
      if (req.url.endsWith('/models')) {
        return {
          json: {
            data: [
              { id: 'llama-3.3-70b-versatile', context_window: 131072, max_completion_tokens: 32768 },
              { id: 'whisper-large-v3', context_window: 448 },
            ],
          },
        };
      }
      return {
        sse: [
          sseLine({ choices: [{ index: 0, delta: { content: 'Hi' } }] }),
          sseLine({ choices: [], x_groq: { usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 } } }),
          'data: [DONE]\n\n',
        ],
      };
    });
    const models = await listModels('groq', makeCredential('groq'), { fetch: mock });
    expect(models.map((m) => m.id)).toEqual(['llama-3.3-70b-versatile']);
    expect(models[0].capabilities).toMatchObject({ contextWindow: 131072, maxOutputTokens: 32768, source: 'provider' });
    const events = await collect(streamChat('groq', makeCredential('groq'), { model: 'llama-3.3-70b-versatile', messages: [{ role: 'user', content: 'hi' }] }, { fetch: mock }));
    expect(events).toContainEqual({ type: 'usage', usage: { inputTokens: 3, outputTokens: 2, totalTokens: 5 } });
    expect(mock.requests[1].url).toBe('https://api.groq.com/openai/v1/chat/completions');
    expect(parseBody(mock.requests[1]).stream_options).toEqual({ include_usage: true });
  });

  it('Together: keeps chat models with per-million pricing', async () => {
    const mock = createMockFetch(() => ({
      json: {
        data: [
          { id: 'deepseek-ai/DeepSeek-V4.1-Flash', display_name: 'DeepSeek V4.1 Flash', type: 'chat', context_length: 1000000, pricing: { input: 0.3, output: 1.2 } },
          { id: 'togethercomputer/m2-bert-80M-8k-retrieval', type: 'embedding', context_length: 8192, pricing: { input: 0.008 } },
          { id: 'black-forest-labs/FLUX.1-schnell', type: 'image' },
        ],
      },
    }));
    const models = await listModels('together', makeCredential('together'), { fetch: mock });
    expect(models).toHaveLength(1);
    expect(models[0]).toMatchObject({ id: 'deepseek-ai/DeepSeek-V4.1-Flash', name: 'DeepSeek V4.1 Flash' });
    expect(models[0].capabilities).toMatchObject({ contextWindow: 1000000, inputCostPerMTok: 0.3, outputCostPerMTok: 1.2, source: 'provider' });
  });

  it('Mistral: reads capability flags from /models', async () => {
    const mock = createMockFetch(() => ({
      json: {
        data: [
          { id: 'mistral-large-latest', name: 'mistral-large-latest', capabilities: { completion_chat: true, function_calling: true, vision: false, reasoning: false }, max_context_length: 131072 },
          { id: 'mistral-embed', capabilities: { completion_chat: false } },
        ],
      },
    }));
    const models = await listModels('mistral', makeCredential('mistral'), { fetch: mock });
    expect(models).toHaveLength(1);
    expect(models[0].capabilities).toMatchObject({ contextWindow: 131072, tools: true, vision: false, reasoning: false, source: 'provider' });
    expect(models[0].badges).toEqual(['128K', 'Tools']);
  });

  it('Hugging Face: splits inline think tags from streamed text', async () => {
    const chunks = ['Hello ', '<think', '>', 'abc', ' more', '</think', '>', 'world'];
    const mock = createMockFetch(() => ({ sse: [...chunks.map((content) => sseLine({ choices: [{ index: 0, delta: { content } }] })), sseLine({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }), 'data: [DONE]\n\n'] }));
    const events = await collect(streamChat('huggingface', makeCredential('huggingface', { secret: 'hf_test' }), { model: 'Qwen/Qwen3-8B', messages: [{ role: 'user', content: 'hi' }] }, { fetch: mock }));
    const text = events.filter((e): e is Extract<StreamEvent, { type: 'text' }> => e.type === 'text').map((e) => e.delta).join('');
    const reasoning = events.filter((e): e is Extract<StreamEvent, { type: 'reasoning' }> => e.type === 'reasoning').map((e) => e.delta).join('');
    expect(text).toBe('Hello world');
    expect(reasoning).toBe('abc more');
    expect(mock.requests[0].url).toBe('https://router.huggingface.co/v1/chat/completions');
    expect(mock.requests[0].headers.authorization).toBe('Bearer hf_test');
  });
});

describe('Custom OpenAI-compatible adapter', () => {
  it('requires a base URL and tolerates servers without /models', async () => {
    const missing = makeCredential('custom-openai', { baseUrl: '', secret: '' });
    await expect(listModels('custom-openai', missing)).rejects.toThrow(/base URL is required/);

    const mock = createMockFetch(() => ({ status: 404, json: { error: 'not found' } }));
    const cred = makeCredential('custom-openai', { baseUrl: 'https://llm.example.test/v1', secret: '' });
    expect(await listModels('custom-openai', cred, { fetch: mock })).toEqual([]);
    const test = await testConnection('custom-openai', cred, { fetch: mock });
    expect(test.ok).toBe(true);
    expect(test.message).toContain('Model discovery is not available');
    expect(mock.requests[0].headers.authorization).toBeUndefined();
  });

  it('uses the custom base URL, optional key and custom headers for chat', async () => {
    const mock = createMockFetch(() => ({ sse: [sseLine({ choices: [{ index: 0, delta: { content: 'ok' }, finish_reason: 'stop' }] }), 'data: [DONE]\n\n'] }));
    const cred = makeCredential('custom-openai', { baseUrl: 'https://llm.example.test/v1/', secret: 'local-key', headers: { 'X-Organisation': 'quantz' } });
    const events = await collect(streamChat('custom-openai', cred, { model: 'my-model', messages: [{ role: 'user', content: 'hi' }] }, { fetch: mock }));
    expect(events[events.length - 1]).toEqual({ type: 'done', finishReason: 'stop' });
    const req = mock.requests[0];
    expect(req.url).toBe('https://llm.example.test/v1/chat/completions');
    expect(req.headers.authorization).toBe('Bearer local-key');
    expect(req.headers['x-organisation']).toBe('quantz');
  });
});

describe('Azure OpenAI adapter', () => {
  const cred = makeCredential('azure-openai', {
    secret: 'az-key',
    extra: { resource: 'my-resource', deployment: 'gpt-4o-deploy', apiVersion: '2024-10-21' },
  });

  it('routes chat to the configured deployment', async () => {
    const mock = createMockFetch(() => ({ sse: [sseLine({ choices: [{ index: 0, delta: { content: 'ok' }, finish_reason: 'stop' }] }), 'data: [DONE]\n\n'] }));
    const events = await collect(streamChat('azure-openai', cred, { model: 'gpt-4o', messages: [{ role: 'user', content: 'hi' }] }, { fetch: mock }));
    expect(events[events.length - 1]).toEqual({ type: 'done', finishReason: 'stop' });
    const req = mock.requests[0];
    expect(req.url).toBe('https://my-resource.openai.azure.com/openai/deployments/gpt-4o-deploy/chat/completions?api-version=2024-10-21');
    expect(req.headers['api-key']).toBe('az-key');
    expect(parseBody(req).model).toBe('gpt-4o-deploy');
  });

  it('lists the deployment without a network call and still probes the service on test', async () => {
    const noCall = createMockFetch(() => ({ error: new Error('should not be called') }));
    const models = await listModels('azure-openai', cred, { fetch: noCall });
    expect(models).toHaveLength(1);
    expect(models[0].id).toBe('gpt-4o-deploy');

    const probe = createMockFetch((req) => {
      if (req.url.includes('/openai/models?api-version=2024-10-21')) return { json: { data: [{ id: 'gpt-4o' }] } };
      return { status: 404, json: {} };
    });
    const result = await testConnection('azure-openai', cred, { fetch: probe });
    expect(result.ok).toBe(true);
    expect(probe.requests[0].headers['api-key']).toBe('az-key');
  });

  it('uses the model id as the deployment when none is configured', async () => {
    const noDeployment = makeCredential('azure-openai', { secret: 'az-key', baseUrl: 'https://res.openai.azure.com', extra: {} });
    const mock = createMockFetch(() => ({ sse: [sseLine({ choices: [{ index: 0, delta: { content: 'x' }, finish_reason: 'stop' }] }), 'data: [DONE]\n\n'] }));
    await collect(streamChat('azure-openai', noDeployment, { model: 'my-deployment', messages: [{ role: 'user', content: 'hi' }] }, { fetch: mock }));
    expect(mock.requests[0].url).toBe('https://res.openai.azure.com/openai/deployments/my-deployment/chat/completions?api-version=2024-10-21');
  });
});

describe('Cloudflare Workers AI adapter', () => {
  const cred = makeCredential('cloudflare-workers-ai', { secret: 'cf-token', extra: { accountId: 'acc123' } });

  it('discovers models through the model search API and chats on the compat endpoint', async () => {
    const mock = createMockFetch((req) => {
      if (req.url.includes('/ai/models/search')) {
        return {
          json: {
            success: true,
            result: [
              {
                name: '@cf/meta/llama-3.1-8b-instruct',
                description: 'Meta Llama 3.1 8B',
                task: { name: 'Text Generation' },
                properties: [{ property_id: 'context_window', value: 8192 }],
              },
            ],
          },
        };
      }
      return { sse: [sseLine({ choices: [{ index: 0, delta: { content: 'ok' }, finish_reason: 'stop' }] }), 'data: [DONE]\n\n'] };
    });
    const models = await listModels('cloudflare-workers-ai', cred, { fetch: mock });
    expect(models).toHaveLength(1);
    expect(models[0]).toMatchObject({ id: '@cf/meta/llama-3.1-8b-instruct', name: '@cf/meta/llama-3.1-8b-instruct' });
    expect(models[0].capabilities.contextWindow).toBe(8192);
    expect(mock.requests[0].url).toBe('https://api.cloudflare.com/client/v4/accounts/acc123/ai/models/search?task=Text%20Generation&per_page=100');
    expect(mock.requests[0].headers.authorization).toBe('Bearer cf-token');

    const events = await collect(streamChat('cloudflare-workers-ai', cred, { model: '@cf/meta/llama-3.1-8b-instruct', messages: [{ role: 'user', content: 'hi' }] }, { fetch: mock }));
    expect(events[events.length - 1]).toEqual({ type: 'done', finishReason: 'stop' });
    expect(mock.requests[1].url).toBe('https://api.cloudflare.com/client/v4/accounts/acc123/ai/v1/chat/completions');
  });

  it('reports a missing account ID', async () => {
    const bad = makeCredential('cloudflare-workers-ai', { secret: 'cf-token', extra: {} });
    await expect(listModels('cloudflare-workers-ai', bad)).rejects.toThrow(/Account ID is required/);
  });
});

describe('Local providers', () => {
  it('Ollama falls back to /api/tags when the OpenAI model list is missing', async () => {
    const mock = createMockFetch((req) => {
      if (req.url.endsWith('/v1/models')) return { status: 404, json: { error: 'not found' } };
      if (req.url.endsWith('/api/tags')) {
        return { json: { models: [{ name: 'qwen2.5-coder:7b', model: 'qwen2.5-coder:7b', details: { family: 'qwen2', parameter_size: '7.6B', quantization_level: 'Q4_K_M' } }] } };
      }
      return { status: 404, json: {} };
    });
    const cred = makeCredential('ollama', { secret: '' });
    const models = await listModels('ollama', cred, { fetch: mock });
    expect(models).toHaveLength(1);
    expect(models[0]).toMatchObject({ id: 'qwen2.5-coder:7b', name: 'qwen2.5-coder:7b' });
    expect(models[0].description).toContain('Q4_K_M');
    expect(models[0].capabilities).toMatchObject({ tools: true, source: 'inferred' });
    expect(mock.requests[0].url).toBe('http://localhost:11434/v1/models');
    expect(mock.requests[1].url).toBe('http://localhost:11434/api/tags');
  });

  it('llama.cpp reads the served context size from /props', async () => {
    const mock = createMockFetch((req) => {
      if (req.url.endsWith('/v1/models')) {
        return { json: { data: [{ id: '/models/qwen2.5-coder-1.5b-instruct-q4_k_m.gguf', meta: { n_ctx_train: 32768 } }] } };
      }
      if (req.url.endsWith('/props')) return { json: { default_generation_settings: { n_ctx: 8192 } } };
      return { status: 404, json: {} };
    });
    const models = await listModels('llamacpp', makeCredential('llamacpp', { secret: '' }), { fetch: mock });
    expect(models).toHaveLength(1);
    expect(models[0].name).toBe('qwen2.5-coder-1.5b-instruct-q4_k_m.gguf');
    expect(models[0].capabilities).toMatchObject({ contextWindow: 8192, tools: true, source: 'provider' });
    expect(mock.requests[1].url).toBe('http://localhost:8080/props');
  });
});
