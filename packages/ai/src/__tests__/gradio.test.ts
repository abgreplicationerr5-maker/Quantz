import { describe, expect, it } from 'vitest';
import type { InferenceRequest, StreamEvent } from '@quantz/shared';
import {
  GradioSpaceError,
  buildGradioPayload,
  extractGradioText,
  normalizeSpaceReference,
  pickChatEndpoint,
  probeGradioSpace,
  splitConversation,
  streamGradioChat,
  type GradioEndpointInfo,
  type GradioParameterInfo,
} from '../free/gradio';

function param(name: string, extra: Partial<GradioParameterInfo> = {}): GradioParameterInfo {
  return { name, hasDefault: false, ...extra };
}

function endpoint(name: string, parameters: GradioParameterInfo[]): GradioEndpointInfo {
  return { name, parameters, returns: [], score: 0 };
}

const chatRequest: InferenceRequest = {
  model: 'gradio',
  system: 'Be concise.',
  temperature: 0.3,
  maxTokens: 256,
  messages: [
    { role: 'user', content: 'First question' },
    { role: 'assistant', content: 'First answer' },
    { role: 'user', content: 'Second question' },
  ],
};

describe('normalizeSpaceReference', () => {
  it.each([
    ['gradio/hello_world', 'gradio/hello_world'],
    ['https://huggingface.co/spaces/Qwen/Qwen2.5-Coder-Demo', 'Qwen/Qwen2.5-Coder-Demo'],
    ['https://huggingface.co/spaces/Qwen/Qwen2.5-Coder-Demo/', 'Qwen/Qwen2.5-Coder-Demo'],
    ['https://www.huggingface.co/spaces/Qwen/Qwen2.5-Coder-Demo/tree/main?foo=bar', 'Qwen/Qwen2.5-Coder-Demo'],
    ['https://qwen-demo.hf.space', 'https://qwen-demo.hf.space'],
    ['qwen-demo.hf.space', 'https://qwen-demo.hf.space'],
    ['https://my-gradio.example.com/app', 'https://my-gradio.example.com/app'],
  ])('%s -> %s', (input, expected) => {
    expect(normalizeSpaceReference(input)).toBe(expected);
  });

  it('rejects empty or malformed references', () => {
    expect(() => normalizeSpaceReference('')).toThrow(GradioSpaceError);
    expect(() => normalizeSpaceReference('justoneword')).toThrow(/Enter a Hugging Face Space/);
  });
});

describe('pickChatEndpoint', () => {
  it('chooses the endpoint that takes a message or is named like chat', () => {
    const picked = pickChatEndpoint([
      endpoint('/load_examples', [param('examples', { hasDefault: true })]),
      endpoint('/reset', []),
      endpoint('/chat', [param('message', { type: 'string' }), param('history', { type: 'object' })]),
      endpoint('/predict', [param('a', { type: 'number' }), param('b', { type: 'number' })]),
    ]);
    expect(picked?.name).toBe('/chat');
  });

  it('skips endpoints without parameters', () => {
    expect(pickChatEndpoint([endpoint('/status', [])])).toBeUndefined();
    expect(pickChatEndpoint([])).toBeUndefined();
  });

  it('prefers generation endpoints with few parameters', () => {
    const picked = pickChatEndpoint([
      endpoint('/generate', [param('prompt', { type: 'string' })]),
      endpoint('/generate_long', [param('prompt'), param('a'), param('b'), param('c'), param('d'), param('e'), param('f')]),
      endpoint('/cleanup', [param('prompt')]),
    ]);
    expect(picked?.name).toBe('/generate');
  });
});

describe('splitConversation', () => {
  it('splits history into user/assistant pairs', () => {
    const parts = splitConversation(chatRequest);
    expect(parts.lastUser).toBe('Second question');
    // History contains completed turns only; the current message is passed separately.
    expect(parts.history).toEqual([['First question', 'First answer']]);
    expect(parts.system).toBe('Be concise.');
  });
});

describe('buildGradioPayload', () => {
  it('fills message, history, system and generation parameters', () => {
    const args = buildGradioPayload(
      endpoint('/chat', [
        param('message', { type: 'string' }),
        param('history', { type: 'object', hasDefault: true, defaultValue: [] }),
        param('system_prompt', { type: 'string', hasDefault: true, defaultValue: '' }),
        param('temperature', { type: 'number', hasDefault: true, defaultValue: 0.9 }),
        param('max_new_tokens', { type: 'number', hasDefault: true, defaultValue: 512 }),
        param('top_p', { type: 'number' }),
        param('stream', { type: 'boolean' }),
      ]),
      chatRequest,
    );
    expect(args).toEqual([
      'Second question',
      [['First question', 'First answer']],
      'Be concise.',
      0.3,
      256,
      0.95,
      false,
    ]);
  });

  it('uses defaults for unknown parameters and supports overrides', () => {
    const args = buildGradioPayload(
      endpoint('/respond', [
        param('prompt', { type: 'string' }),
        param('mode', { type: 'string', hasDefault: true, defaultValue: 'fast' }),
        param('use_cache', { type: 'boolean', hasDefault: true, defaultValue: true }),
        param('extra', { type: 'string', hasDefault: true, defaultValue: null }),
      ]),
      chatRequest,
      { mode: 'deep' },
    );
    expect(args).toEqual(['Second question', 'deep', true, null]);
  });

  it('assigns the user message only once when several string parameters are required', () => {
    const args = buildGradioPayload(
      endpoint('/generate', [param('instruction', { type: 'string' }), param('context', { type: 'string' }), param('other', { type: 'string' })]),
      chatRequest,
    );
    expect(args).toEqual(['Second question', 'Be concise.', 'Be concise.']);
  });
});

describe('extractGradioText', () => {
  it('extracts strings and the last useful output', () => {
    expect(extractGradioText(['hello'])).toBe('hello');
    expect(extractGradioText([{ label: 'meta' }, 'answer'])).toBe('answer');
    expect(extractGradioText(['first', 'second'])).toBe('second');
  });

  it('extracts text from chatbot history formats', () => {
    expect(extractGradioText([[['hi', 'hello there']]])).toBe('hello there');
    expect(extractGradioText([[{ role: 'user', content: 'hi' }, { role: 'assistant', content: 'from object' }]])).toBe('from object');
    expect(extractGradioText([{ value: 'value field' }])).toBe('value field');
    expect(extractGradioText([{ message: { content: 'nested content' } }])).toBe('nested content');
  });

  it('returns null when no text exists', () => {
    expect(extractGradioText([])).toBeNull();
    expect(extractGradioText([{}])).toBeNull();
    expect(extractGradioText([null, undefined, 123 as unknown])).toBe('123');
  });
});

describe('gradio error handling (no network)', () => {
  it('rejects invalid space references in probeGradioSpace', async () => {
    await expect(probeGradioSpace('')).rejects.toThrow(GradioSpaceError);
    await expect(probeGradioSpace('bad input!')).rejects.toThrow(/Enter a Hugging Face Space/);
  });

  it('yields an error event for invalid space references in streamGradioChat', async () => {
    const events: StreamEvent[] = [];
    for await (const event of streamGradioChat('bad input!', chatRequest)) events.push(event);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: 'error', retryable: false });
    expect((events[0] as { message: string }).message).toContain('Enter a Hugging Face Space');
  });
});

describe('live Gradio Space probe', () => {
  it('discovers the API schema of a public Space, or reports a clear connection error', async () => {
    try {
      const info = await probeGradioSpace('gradio/hello_world', { timeoutMs: 20_000 });
      expect(info.reference).toBe('gradio/hello_world');
      expect(info.endpoints.length).toBeGreaterThan(0);
      expect(info.endpoints.every((e) => e.name.length > 0)).toBe(true);
    } catch (error) {
      // Offline or the Space is asleep: a GradioSpaceError is the expected failure mode.
      expect(error).toBeInstanceOf(GradioSpaceError);
    }
  }, 40_000);
});
