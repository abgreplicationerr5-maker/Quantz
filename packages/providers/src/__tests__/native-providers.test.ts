import { describe, expect, it } from 'vitest';
import { listModels, streamChat, testConnection } from '../index';
import { signAwsV4 } from '../sigv4';
import { collect, createMockFetch, makeCredential, parseBody, sseLine } from './helpers';

describe('Anthropic adapter', () => {
  it('discovers models with the required headers', async () => {
    const mock = createMockFetch(() => ({
      json: { data: [{ id: 'claude-sonnet-4-5', display_name: 'Claude Sonnet 4.5', type: 'model' }], has_more: false, first_id: 'claude-sonnet-4-5', last_id: 'claude-sonnet-4-5' },
    }));
    const models = await listModels('anthropic', makeCredential('anthropic', { secret: 'sk-ant-test' }), { fetch: mock });
    expect(mock.requests[0].url).toBe('https://api.anthropic.com/v1/models?limit=1000');
    expect(mock.requests[0].headers['x-api-key']).toBe('sk-ant-test');
    expect(mock.requests[0].headers['anthropic-version']).toBe('2023-06-01');
    expect(mock.requests[0].headers['anthropic-dangerous-direct-browser-access']).toBe('true');
    expect(models).toHaveLength(1);
    expect(models[0]).toMatchObject({ id: 'claude-sonnet-4-5', name: 'Claude Sonnet 4.5' });
    expect(models[0].capabilities).toMatchObject({ contextWindow: 200000, tools: true, vision: true, source: 'inferred' });
    const result = await testConnection('anthropic', makeCredential('anthropic'), { fetch: mock });
    expect(result.ok).toBe(true);
    expect(result.modelCount).toBe(1);
  });

  it('maps messages, tools and tool results to the Messages API format', async () => {
    const mock = createMockFetch(() => ({
      sse: [
        sseLine({ type: 'message_start', message: { id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-sonnet-4-5', usage: { input_tokens: 12, output_tokens: 1 } } }),
        sseLine({ type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } }),
        sseLine({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'hmm' } }),
        sseLine({ type: 'content_block_stop', index: 0 }),
        sseLine({ type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } }),
        sseLine({ type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Hel' } }),
        sseLine({ type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'lo' } }),
        sseLine({ type: 'content_block_stop', index: 1 }),
        sseLine({ type: 'content_block_start', index: 2, content_block: { type: 'tool_use', id: 'toolu_9', name: 'run_command', input: {} } }),
        sseLine({ type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: '{"cmd":' } }),
        sseLine({ type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: '"ls"}' } }),
        sseLine({ type: 'content_block_stop', index: 2 }),
        sseLine({ type: 'message_delta', delta: { stop_reason: 'tool_use', stop_sequence: null }, usage: { output_tokens: 34 } }),
        sseLine({ type: 'message_stop' }),
      ],
    }));

    const events = await collect(
      streamChat(
        'anthropic',
        makeCredential('anthropic', { secret: 'sk-ant-test' }),
        {
          model: 'claude-sonnet-4-5',
          system: 'Sys',
          maxTokens: 1000,
          temperature: 0.3,
          toolChoice: 'auto',
          tools: [{ name: 'read_file', description: 'Read', parameters: { type: 'object', properties: { path: { type: 'string' } } } }],
          messages: [
            { role: 'user', content: 'Hi' },
            { role: 'assistant', content: '', toolCalls: [{ id: 'toolu_1', name: 'read_file', arguments: '{"path":"a.ts"}' }] },
            { role: 'tool', toolCallId: 'toolu_1', name: 'read_file', content: 'file body' },
            { role: 'user', content: 'Thanks' },
          ],
        },
        { fetch: mock },
      ),
    );

    expect(events).toEqual([
      { type: 'reasoning', delta: 'hmm' },
      { type: 'text', delta: 'Hel' },
      { type: 'text', delta: 'lo' },
      { type: 'tool_call_start', index: 2, id: 'toolu_9', name: 'run_command' },
      { type: 'tool_call_delta', index: 2, argumentsDelta: '{"cmd":' },
      { type: 'tool_call_delta', index: 2, argumentsDelta: '"ls"}' },
      { type: 'tool_call_end', index: 2 },
      { type: 'usage', usage: { inputTokens: 12, outputTokens: 34, totalTokens: 46 } },
      { type: 'done', finishReason: 'tool_use' },
    ]);

    const req = mock.requests[0];
    expect(req.url).toBe('https://api.anthropic.com/v1/messages');
    const body = parseBody(req);
    expect(body.model).toBe('claude-sonnet-4-5');
    expect(body.system).toBe('Sys');
    expect(body.max_tokens).toBe(1000);
    expect(body.temperature).toBe(0.3);
    expect(body.stream).toBe(true);
    expect(body.tool_choice).toEqual({ type: 'auto' });
    expect(body.tools).toEqual([{ name: 'read_file', description: 'Read', input_schema: { type: 'object', properties: { path: { type: 'string' } } } }]);
    expect(body.messages).toEqual([
      { role: 'user', content: [{ type: 'text', text: 'Hi' }] },
      { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_1', name: 'read_file', input: { path: 'a.ts' } }] },
      {
        role: 'user',
        content: [
          { type: 'tool_result', tool_use_id: 'toolu_1', content: 'file body' },
          { type: 'text', text: 'Thanks' },
        ],
      },
    ]);
  });

  it('enables extended thinking only for supporting models when reasoning effort is set', async () => {
    const mock = createMockFetch(() => ({ sse: [sseLine({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: 'ok' } }), sseLine({ type: 'message_stop' })] }));
    await collect(streamChat('anthropic', makeCredential('anthropic'), { model: 'claude-sonnet-4-5', reasoningEffort: 'medium', maxTokens: 1024, temperature: 0.5, messages: [{ role: 'user', content: 'hi' }] }, { fetch: mock }));
    const body = parseBody(mock.requests[0]);
    expect(body.thinking).toEqual({ type: 'enabled', budget_tokens: 4096 });
    expect(body.max_tokens).toBe(6144);
    expect(body.temperature).toBeUndefined();

    const mock2 = createMockFetch(() => ({ sse: [sseLine({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: 'ok' } }), sseLine({ type: 'message_stop' })] }));
    await collect(streamChat('anthropic', makeCredential('anthropic'), { model: 'claude-3-5-haiku-20241022', reasoningEffort: 'medium', messages: [{ role: 'user', content: 'hi' }] }, { fetch: mock2 }));
    const body2 = parseBody(mock2.requests[0]);
    expect(body2.thinking).toBeUndefined();
    expect(body2.max_tokens).toBe(4096);
  });

  it('maps stream errors and HTTP failures into error events', async () => {
    const streamError = createMockFetch(() => ({ sse: [sseLine({ type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } })] }));
    const events = await collect(streamChat('anthropic', makeCredential('anthropic'), { model: 'claude-sonnet-4-5', messages: [{ role: 'user', content: 'hi' }] }, { fetch: streamError }));
    expect(events).toEqual([{ type: 'error', message: 'Anthropic: Overloaded', retryable: true }]);

    const unauthorized = createMockFetch(() => ({ status: 401, json: { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } } }));
    const events2 = await collect(streamChat('anthropic', makeCredential('anthropic'), { model: 'claude-sonnet-4-5', messages: [{ role: 'user', content: 'hi' }] }, { fetch: unauthorized }));
    expect(events2[0]).toMatchObject({ type: 'error', status: 401, retryable: false });
    expect((events2[0] as { message: string }).message).toContain('invalid x-api-key');
  });

  it('handles non-streaming JSON responses', async () => {
    const mock = createMockFetch(() => ({
      json: { content: [{ type: 'text', text: 'Hello' }, { type: 'tool_use', id: 'toolu_5', name: 'read_file', input: { path: 'a.ts' } }], stop_reason: 'tool_use', usage: { input_tokens: 2, output_tokens: 3 } },
    }));
    const events = await collect(streamChat('anthropic', makeCredential('anthropic'), { model: 'claude-sonnet-4-5', stream: false, messages: [{ role: 'user', content: 'hi' }] }, { fetch: mock }));
    expect(events).toEqual([
      { type: 'text', delta: 'Hello' },
      { type: 'tool_call_start', index: 0, id: 'toolu_5', name: 'read_file' },
      { type: 'tool_call_delta', index: 0, argumentsDelta: '{"path":"a.ts"}' },
      { type: 'tool_call_end', index: 0 },
      { type: 'usage', usage: { inputTokens: 2, outputTokens: 3, totalTokens: 5 } },
      { type: 'done', finishReason: 'tool_use' },
    ]);
    expect(parseBody(mock.requests[0]).stream).toBe(false);
  });
});

describe('Google Gemini adapter', () => {
  it('lists generateContent models with limits from the provider', async () => {
    const mock = createMockFetch(() => ({
      json: {
        models: [
          { name: 'models/gemini-2.5-pro', displayName: 'Gemini 2.5 Pro', inputTokenLimit: 1048576, outputTokenLimit: 65536, supportedGenerationMethods: ['generateContent', 'countTokens'] },
          { name: 'models/text-embedding-004', supportedGenerationMethods: ['embedContent'] },
        ],
      },
    }));
    const models = await listModels('google', makeCredential('google', { secret: 'g-key' }), { fetch: mock });
    expect(mock.requests[0].url).toBe('https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000');
    expect(mock.requests[0].headers['x-goog-api-key']).toBe('g-key');
    expect(models).toHaveLength(1);
    expect(models[0]).toMatchObject({ id: 'gemini-2.5-pro', name: 'Gemini 2.5 Pro' });
    expect(models[0].capabilities).toMatchObject({ contextWindow: 1048576, maxOutputTokens: 65536, tools: true, vision: true, reasoning: true, source: 'provider' });
    expect(models[0].badges).toEqual(['1M', 'Tools', 'Vision', 'Reasoning']);
  });

  it('streams text, thoughts, function calls and usage', async () => {
    const mock = createMockFetch(() => ({
      sse: [
        sseLine({ candidates: [{ content: { parts: [{ text: 'Plan:', thought: true }] } }] }),
        sseLine({ candidates: [{ content: { parts: [{ text: 'Hello' }] } }] }),
        sseLine({ candidates: [{ content: { parts: [{ functionCall: { name: 'read_file', args: { path: 'b.ts' } } }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 20, candidatesTokenCount: 9, totalTokenCount: 29, thoughtsTokenCount: 4 } }),
      ],
    }));
    const events = await collect(
      streamChat(
        'google',
        makeCredential('google', { secret: 'g-key' }),
        {
          model: 'models/gemini-2.5-pro',
          system: 'Be brief.',
          temperature: 0.4,
          maxTokens: 2048,
          tools: [{ name: 'read_file', description: 'Read', parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'], additionalProperties: false } }],
          toolChoice: { name: 'read_file' },
          messages: [
            { role: 'user', content: 'Read b.ts' },
            { role: 'assistant', content: '', toolCalls: [{ id: 'call_1', name: 'read_file', arguments: '{"path":"b.ts"}' }] },
            { role: 'tool', toolCallId: 'call_1', name: 'read_file', content: '{"ok":true}' },
          ],
        },
        { fetch: mock },
      ),
    );
    expect(events).toEqual([
      { type: 'reasoning', delta: 'Plan:' },
      { type: 'text', delta: 'Hello' },
      { type: 'tool_call_start', index: 0, id: 'call_0_read_file', name: 'read_file' },
      { type: 'tool_call_delta', index: 0, argumentsDelta: '{"path":"b.ts"}' },
      { type: 'tool_call_end', index: 0 },
      { type: 'usage', usage: { inputTokens: 20, outputTokens: 9, totalTokens: 29, reasoningTokens: 4 } },
      { type: 'done', finishReason: 'STOP' },
    ]);
    const req = mock.requests[0];
    expect(req.url).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-pro:streamGenerateContent?alt=sse');
    expect(req.headers['x-goog-api-key']).toBe('g-key');
    const body = parseBody(req);
    expect(body.systemInstruction).toEqual({ parts: [{ text: 'Be brief.' }] });
    expect(body.generationConfig).toEqual({ temperature: 0.4, maxOutputTokens: 2048 });
    expect(body.toolConfig).toEqual({ functionCallingConfig: { mode: 'ANY', allowedFunctionNames: ['read_file'] } });
    const decl = (body.tools as Array<{ functionDeclarations: Array<{ parameters: Record<string, unknown> }> }>)[0].functionDeclarations[0];
    expect(decl.parameters.additionalProperties).toBeUndefined();
    expect(decl.parameters.required).toEqual(['path']);
    expect(body.contents).toEqual([
      { role: 'user', parts: [{ text: 'Read b.ts' }] },
      { role: 'model', parts: [{ functionCall: { name: 'read_file', args: { path: 'b.ts' } } }] },
      { role: 'user', parts: [{ functionResponse: { name: 'read_file', response: { ok: true } } }] },
    ]);
  });

  it('maps API errors in the stream', async () => {
    const mock = createMockFetch(() => ({ status: 400, json: { error: { code: 400, message: 'API key not valid. Please pass a valid API key.', status: 'INVALID_ARGUMENT' } } }));
    const events = await collect(streamChat('google', makeCredential('google'), { model: 'gemini-2.5-pro', messages: [{ role: 'user', content: 'hi' }] }, { fetch: mock }));
    expect(events[0]).toMatchObject({ type: 'error', status: 400, retryable: false });
    expect((events[0] as { message: string }).message).toContain('API key not valid');
  });
});

describe('Cohere adapter', () => {
  it('lists chat models with provider context length', async () => {
    const mock = createMockFetch(() => ({
      json: {
        models: [
          { name: 'command-a-03-2025', endpoints: ['chat', 'classify'], context_length: 256000 },
          { name: 'embed-v4.0', endpoints: ['embed'] },
        ],
        next_page_token: null,
      },
    }));
    const models = await listModels('cohere', makeCredential('cohere', { secret: 'co-key' }), { fetch: mock });
    expect(mock.requests[0].url).toBe('https://api.cohere.com/v1/models?page_size=1000');
    expect(models).toHaveLength(1);
    expect(models[0]).toMatchObject({ id: 'command-a-03-2025', name: 'command-a-03-2025' });
    expect(models[0].capabilities).toMatchObject({ contextWindow: 256000, tools: true, source: 'provider' });
  });

  it('streams v2 chat events and maps tool messages', async () => {
    const mock = createMockFetch(() => ({
      sse: [
        sseLine({ type: 'message-start', id: 'm1', delta: { message: { role: 'assistant', content: [] } } }),
        sseLine({ type: 'tool-plan-delta', delta: { message: { tool_plan: 'I will read.' } } }),
        sseLine({ type: 'content-delta', index: 0, delta: { message: { content: { text: 'Hel' } } } }),
        sseLine({ type: 'content-delta', index: 0, delta: { message: { content: { text: 'lo' } } } }),
        sseLine({ type: 'tool-call-start', index: 1, delta: { message: { tool_calls: { id: 'tc1', type: 'function', function: { name: 'read_file', arguments: '' } } } } }),
        sseLine({ type: 'tool-call-delta', index: 1, delta: { message: { tool_calls: { function: { arguments: '{"path":"c.ts"}' } } } } }),
        sseLine({ type: 'tool-call-end', index: 1 }),
        sseLine({ type: 'message-end', delta: { finish_reason: 'COMPLETE', usage: { tokens: { input_tokens: 7, output_tokens: 3 } } } }),
      ],
    }));
    const events = await collect(
      streamChat(
        'cohere',
        makeCredential('cohere', { secret: 'co-key' }),
        {
          model: 'command-a-03-2025',
          maxTokens: 512,
          temperature: 0.1,
          toolChoice: 'required',
          tools: [{ name: 'read_file', description: 'Read', parameters: { type: 'object', properties: { path: { type: 'string' } } } }],
          messages: [
            { role: 'user', content: 'Read c.ts' },
            { role: 'assistant', content: '', toolCalls: [{ id: 'tc0', name: 'read_file', arguments: '{"path":"c.ts"}' }] },
            { role: 'tool', toolCallId: 'tc0', name: 'read_file', content: '{"ok":true}' },
          ],
        },
        { fetch: mock },
      ),
    );
    expect(events).toEqual([
      { type: 'reasoning', delta: 'I will read.' },
      { type: 'text', delta: 'Hel' },
      { type: 'text', delta: 'lo' },
      { type: 'tool_call_start', index: 1, id: 'tc1', name: 'read_file' },
      { type: 'tool_call_delta', index: 1, argumentsDelta: '{"path":"c.ts"}' },
      { type: 'tool_call_end', index: 1 },
      { type: 'usage', usage: { inputTokens: 7, outputTokens: 3, totalTokens: 10 } },
      { type: 'done', finishReason: 'COMPLETE' },
    ]);

    const req = mock.requests[0];
    expect(req.url).toBe('https://api.cohere.com/v2/chat');
    expect(req.headers.authorization).toBe('Bearer co-key');
    const body = parseBody(req);
    expect(body.stream).toBe(true);
    expect(body.max_tokens).toBe(512);
    expect(body.tool_choice).toBe('REQUIRED');
    const messages = body.messages as Array<Record<string, unknown>>;
    expect(messages[1]).toEqual({ role: 'assistant', tool_calls: [{ id: 'tc0', type: 'function', function: { name: 'read_file', arguments: '{"path":"c.ts"}' } }] });
    expect(messages[2]).toEqual({ role: 'tool', tool_call_id: 'tc0', content: [{ type: 'document', document: { data: '{"ok":true}' } }] });
  });
});

describe('Amazon Bedrock adapter', () => {
  const cred = makeCredential('amazon-bedrock', {
    secret: '',
    extra: { region: 'us-east-1', accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY' },
  });

  it('signs requests with AWS Signature Version 4', async () => {
    const headers = await signAwsV4({
      method: 'GET',
      url: 'https://bedrock.us-east-1.amazonaws.com/foundation-models',
      headers: { accept: 'application/json' },
      region: 'us-east-1',
      service: 'bedrock',
      accessKeyId: 'AKIDEXAMPLE',
      secretAccessKey: 'secret',
      now: new Date('2025-01-02T03:04:05Z'),
    });
    expect(headers['x-amz-date']).toBe('20250102T030405Z');
    expect(headers['x-amz-content-sha256']).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    expect(headers.authorization).toMatch(/^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\/20250102\/us-east-1\/bedrock\/aws4_request, SignedHeaders=accept;host;x-amz-content-sha256;x-amz-date, Signature=[0-9a-f]{64}$/);
    expect(headers.host).toBe('bedrock.us-east-1.amazonaws.com');
  });

  it('lists foundation models and filters non-text models', async () => {
    const mock = createMockFetch(() => ({
      json: {
        modelSummaries: [
          { modelId: 'anthropic.claude-3-5-sonnet-20241022-v2:0', modelName: 'Claude 3.5 Sonnet', providerName: 'Anthropic', inputModalities: ['TEXT', 'IMAGE'], outputModalities: ['TEXT'], modelLifecycle: { status: 'ACTIVE' } },
          { modelId: 'amazon.titan-embed-text-v2:0', modelName: 'Titan Embeddings V2', providerName: 'Amazon', inputModalities: ['TEXT'], outputModalities: ['EMBEDDING'] },
        ],
      },
    }));
    const models = await listModels('amazon-bedrock', cred, { fetch: mock });
    expect(mock.requests[0].url).toBe('https://bedrock.us-east-1.amazonaws.com/foundation-models');
    expect(mock.requests[0].headers.authorization).toContain('/us-east-1/bedrock/aws4_request');
    expect(models).toHaveLength(1);
    expect(models[0]).toMatchObject({ id: 'anthropic.claude-3-5-sonnet-20241022-v2:0', name: 'Claude 3.5 Sonnet' });
    expect(models[0].capabilities).toMatchObject({ vision: true, tools: true, contextWindow: 200000, source: 'provider' });
    const result = await testConnection('amazon-bedrock', cred, { fetch: mock });
    expect(result.ok).toBe(true);
    expect(result.modelCount).toBe(1);
  });

  it('calls Converse and maps tool use, text and usage', async () => {
    const mock = createMockFetch(() => ({
      json: {
        output: {
          message: {
            role: 'assistant',
            content: [
              { text: 'Hi' },
              { toolUse: { toolUseId: 'tu1', name: 'read_file', input: { path: 'd.ts' } } },
            ],
          },
        },
        stopReason: 'tool_use',
        usage: { inputTokens: 5, outputTokens: 6, totalTokens: 11 },
      },
    }));
    const events = await collect(
      streamChat(
        'amazon-bedrock',
        cred,
        {
          model: 'anthropic.claude-3-5-sonnet-20241022-v2:0',
          system: 'Be brief.',
          maxTokens: 300,
          temperature: 0.2,
          toolChoice: 'auto',
          tools: [{ name: 'read_file', description: 'Read', parameters: { type: 'object', properties: { path: { type: 'string' } } } }],
          messages: [
            { role: 'user', content: 'Read d.ts' },
            { role: 'assistant', content: '', toolCalls: [{ id: 'tu0', name: 'read_file', arguments: '{"path":"d.ts"}' }] },
            { role: 'tool', toolCallId: 'tu0', name: 'read_file', content: 'export {}' },
          ],
        },
        { fetch: mock },
      ),
    );
    expect(events).toEqual([
      { type: 'text', delta: 'Hi' },
      { type: 'tool_call_start', index: 0, id: 'tu1', name: 'read_file' },
      { type: 'tool_call_delta', index: 0, argumentsDelta: '{"path":"d.ts"}' },
      { type: 'tool_call_end', index: 0 },
      { type: 'usage', usage: { inputTokens: 5, outputTokens: 6, totalTokens: 11 } },
      { type: 'done', finishReason: 'tool_use' },
    ]);
    const req = mock.requests[0];
    expect(req.url).toBe('https://bedrock-runtime.us-east-1.amazonaws.com/model/anthropic.claude-3-5-sonnet-20241022-v2%3A0/converse');
    expect(req.headers.authorization).toContain('/us-east-1/bedrock-runtime/aws4_request');
    const body = parseBody(req);
    expect(body.system).toEqual([{ text: 'Be brief.' }]);
    expect(body.inferenceConfig).toEqual({ temperature: 0.2, maxTokens: 300 });
    expect(body.messages).toEqual([
      { role: 'user', content: [{ text: 'Read d.ts' }] },
      { role: 'assistant', content: [{ toolUse: { toolUseId: 'tu0', name: 'read_file', input: { path: 'd.ts' } } }] },
      { role: 'user', content: [{ toolResult: { toolUseId: 'tu0', content: [{ text: 'export {}' }], status: 'success' } }] },
    ]);
    expect(body.toolConfig).toMatchObject({ tools: [{ toolSpec: { name: 'read_file' } }], toolChoice: { auto: {} } });
  });

  it('reports missing AWS credentials without throwing from streamChat', async () => {
    const events = await collect(streamChat('amazon-bedrock', makeCredential('amazon-bedrock', { secret: '', extra: {} }), { model: 'm', messages: [{ role: 'user', content: 'hi' }] }));
    expect(events[0]).toMatchObject({ type: 'error', retryable: false });
    expect((events[0] as { message: string }).message).toContain('Access key ID');
  });
});
