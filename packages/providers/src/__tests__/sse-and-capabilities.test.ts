import { describe, expect, it } from 'vitest';
import { parseSSE, sseDataFromText, streamFromString } from '../sse';
import { buildModel, formatContext, inferFamilyCapabilities, perMTok, perTokenToPerMTok, prettyModelName } from '../capabilities';
import { PROVIDER_LIST, PROVIDERS } from '../registry';
import { createAdapter, listModels, streamChat, testConnection } from '../index';
import { separateThinkTags } from '../think-tags';
import type { StreamEvent } from '@quantz/shared';
import { makeCredential } from './helpers';

describe('SSE parser', () => {
  it('parses events split across awkward chunk boundaries', async () => {
    const body =
      ': keep-alive\n\n' +
      'event: message\ndata: {"a":1}\n\n' +
      'data: line one\ndata: line two\r\n\r\n' +
      'data: [DONE]\n\n';
    const messages = [];
    for await (const msg of parseSSE(streamFromString(body, 3))) messages.push(msg);
    expect(messages).toHaveLength(3);
    expect(messages[0]).toEqual({ event: 'message', data: '{"a":1}' });
    expect(messages[1]).toEqual({ data: 'line one\nline two' });
    expect(messages[2]).toEqual({ data: '[DONE]' });
    expect(sseDataFromText(body)).toEqual(['{"a":1}', 'line one\nline two', '[DONE]']);
  });

  it('flushes trailing data without a final blank line', async () => {
    const messages = [];
    for await (const msg of parseSSE(streamFromString('data: {"last":true}'))) messages.push(msg);
    expect(messages).toEqual([{ data: '{"last":true}' }]);
  });

  it('accepts async iterable sources', async () => {
    async function* chunks() {
      yield new TextEncoder().encode('data: a\n');
      yield new TextEncoder().encode('\ndata: b\n\n');
    }
    const messages = [];
    for await (const msg of parseSSE(chunks())) messages.push(msg.data);
    expect(messages).toEqual(['a', 'b']);
  });
});

describe('capabilities registry', () => {
  it('formats context windows', () => {
    expect(formatContext(131072)).toBe('128K');
    expect(formatContext(128000)).toBe('128K');
    expect(formatContext(32768)).toBe('32K');
    expect(formatContext(200000)).toBe('200K');
    expect(formatContext(1048576)).toBe('1M');
    expect(formatContext(2000000)).toBe('2M');
    expect(formatContext(undefined)).toBeUndefined();
  });

  it('converts pricing units without inventing values', () => {
    expect(perTokenToPerMTok('0.0000025')).toBeCloseTo(2.5);
    expect(perTokenToPerMTok('0')).toBeUndefined();
    expect(perTokenToPerMTok('-1')).toBeUndefined();
    expect(perMTok(0.88)).toBe(0.88);
    expect(perMTok(0)).toBeUndefined();
  });

  it('infers well-known families conservatively', () => {
    const claude = inferFamilyCapabilities('claude-sonnet-4-5');
    expect(claude).toMatchObject({ tools: true, vision: true, contextWindow: 200000 });
    const qwen = inferFamilyCapabilities('Qwen/Qwen2.5-Coder-7B-Instruct');
    expect(qwen.tools).toBe(true);
    expect(qwen.contextWindow).toBe(32768);
    const embed = inferFamilyCapabilities('text-embedding-3-large');
    expect(embed).toEqual({ tools: false, vision: false, reasoning: false });
    expect(prettyModelName('Qwen/Qwen2.5-Coder-7B-Instruct')).toBe('Qwen2.5-Coder-7B-Instruct');
  });

  it('tags provider facts vs inferred facts', () => {
    const fromProvider = buildModel('openrouter', { id: 'acme/x', provider: { contextWindow: 64000, tools: true, inputCostPerMTok: 1 } });
    expect(fromProvider.capabilities.source).toBe('provider');
    expect(fromProvider.badges).toContain('Tools');
    const unknown = buildModel('custom-openai', { id: 'my-custom-model' });
    expect(unknown.capabilities.source).toBe('unknown');
    const inferred = buildModel('ollama', { id: 'qwen2.5-coder:7b' });
    expect(inferred.capabilities.source).toBe('inferred');
    expect(inferred.capabilities.tools).toBe(true);
  });
});

describe('registry and entry points', () => {
  it('exposes all 19 providers with matching metadata', () => {
    expect(PROVIDER_LIST).toHaveLength(19);
    for (const meta of PROVIDER_LIST) {
      expect(meta.id in PROVIDERS).toBe(true);
      expect(createAdapter(meta.id).meta).toBe(meta);
    }
    const ids = PROVIDER_LIST.map((p) => p.id);
    for (const id of ['openai', 'anthropic', 'google', 'openrouter', 'deepseek', 'groq', 'mistral', 'xai', 'together', 'fireworks', 'cerebras', 'cohere', 'huggingface', 'azure-openai', 'amazon-bedrock', 'cloudflare-workers-ai', 'ollama', 'llamacpp', 'custom-openai'] as const) {
      expect(ids).toContain(id);
    }
  });

  it('wires module-level helpers to the adapters', async () => {
    const offline = createAdapter('custom-openai');
    const result = await testConnection('custom-openai', makeCredential('custom-openai', { baseUrl: 'https://offline.example.test/v1' }), {
      fetch: async () => {
        throw new TypeError('connect ECONNREFUSED');
      },
    });
    expect(result.ok).toBe(false);
    expect(result.message).toContain('Network error');
    expect(offline.meta.label).toBe('Custom OpenAI-compatible');
    await expect(listModels('custom-openai', makeCredential('custom-openai', { secret: '' }))).rejects.toThrow(/base URL is required/);
    const events: StreamEvent[] = [];
    for await (const ev of streamChat('custom-openai', makeCredential('custom-openai', { secret: '' }), { model: 'm', messages: [{ role: 'user', content: 'hi' }] })) events.push(ev);
    expect(events[0]).toMatchObject({ type: 'error' });
  });

  it('separates inline think tags across chunk boundaries', async () => {
    async function* source(): AsyncGenerator<StreamEvent> {
      for (const delta of ['Hello ', '<think', '>', 'abc', ' more', '</think', '>', 'world']) {
        yield { type: 'text', delta };
      }
      yield { type: 'done', finishReason: 'stop' };
    }
    const out: StreamEvent[] = [];
    for await (const ev of separateThinkTags(source())) out.push(ev);
    const text = out.filter((e): e is Extract<StreamEvent, { type: 'text' }> => e.type === 'text').map((e) => e.delta).join('');
    const reasoning = out.filter((e): e is Extract<StreamEvent, { type: 'reasoning' }> => e.type === 'reasoning').map((e) => e.delta).join('');
    expect(reasoning).toBe('abc more');
    expect(text).toBe('Hello world');
    expect(out[out.length - 1]).toEqual({ type: 'done', finishReason: 'stop' });
  });
});
