import { describe, expect, it } from 'vitest';
import type { StreamEvent } from '@quantz/shared';
import {
  OpenAiStreamAccumulator,
  createAbortError,
  createDeadline,
  eventsFromOpenAiCompletion,
  extractApiErrorMessage,
  normalizeOpenAiUsage,
  readSseLines,
  toOpenAiMessages,
  toOpenAiToolChoice,
  toOpenAiTools,
} from '../free/openai-stream';

function streamOf(chunks: Array<string | Uint8Array>): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(typeof chunk === 'string' ? encoder.encode(chunk) : chunk);
      controller.close();
    },
  });
}

async function collect(gen: AsyncGenerator<StreamEvent>): Promise<StreamEvent[]> {
  const out: StreamEvent[] = [];
  for await (const event of gen) out.push(event);
  return out;
}

describe('readSseLines', () => {
  it('yields complete lines across arbitrary chunk boundaries including multi-byte UTF-8', async () => {
    const text = 'data: {"t":"你好"}\n: comment\r\ndata: [DONE]\n';
    const bytes = new TextEncoder().encode(text);
    // Split in the middle of the multi-byte characters.
    const chunks: Uint8Array[] = [];
    for (let i = 0; i < bytes.length; i += 2) chunks.push(bytes.slice(i, i + 2));
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const c of chunks) controller.enqueue(c);
        controller.close();
      },
    });
    const lines: string[] = [];
    for await (const line of readSseLines(stream)) lines.push(line);
    expect(lines).toEqual(['data: {"t":"你好"}', ': comment', 'data: [DONE]']);
  });

  it('yields a trailing line without a newline', async () => {
    const lines: string[] = [];
    for await (const line of readSseLines(streamOf(['data: a\n', 'data: b']))) lines.push(line);
    expect(lines).toEqual(['data: a', 'data: b']);
  });

  it('throws AbortError and cancels a pending stream when aborted', async () => {
    const controller = new AbortController();
    const hanging = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(new TextEncoder().encode('data: first\n'));
        // Never closes.
      },
    });
    const gen = readSseLines(hanging, controller.signal);
    expect((await gen.next()).value).toBe('data: first');
    const pending = gen.next();
    setTimeout(() => controller.abort(), 5);
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  });
});

describe('createDeadline', () => {
  it('aborts after the timeout and reports didTimeout', async () => {
    const deadline = createDeadline(10);
    expect(deadline.signal.aborted).toBe(false);
    await new Promise((r) => setTimeout(r, 30));
    expect(deadline.signal.aborted).toBe(true);
    expect(deadline.didTimeout()).toBe(true);
    deadline.cleanup();
  });

  it('aborts when the external signal aborts and does not report a timeout', () => {
    const external = new AbortController();
    const deadline = createDeadline(10_000, external.signal);
    external.abort();
    expect(deadline.signal.aborted).toBe(true);
    expect(deadline.didTimeout()).toBe(false);
    deadline.cleanup();
  });

  it('cleanup prevents the timeout', async () => {
    const deadline = createDeadline(10);
    deadline.cleanup();
    await new Promise((r) => setTimeout(r, 30));
    expect(deadline.signal.aborted).toBe(false);
  });
});

describe('normalizeOpenAiUsage', () => {
  it('normalizes chat usage with reasoning details', () => {
    expect(
      normalizeOpenAiUsage({ prompt_tokens: 20, completion_tokens: 8, total_tokens: 28, completion_tokens_details: { reasoning_tokens: 3 } }),
    ).toEqual({ inputTokens: 20, outputTokens: 8, totalTokens: 28, reasoningTokens: 3 });
  });

  it('returns undefined for empty or invalid usage', () => {
    expect(normalizeOpenAiUsage(undefined)).toBeUndefined();
    expect(normalizeOpenAiUsage({})).toBeUndefined();
    expect(normalizeOpenAiUsage({ prompt_tokens: 0, completion_tokens: 0 })).toBeUndefined();
  });
});

describe('OpenAiStreamAccumulator', () => {
  it('streams text, reasoning, usage and done from OpenAI-style chunks', () => {
    const acc = new OpenAiStreamAccumulator();
    const events: StreamEvent[] = [];
    events.push(...acc.pushLine(''));
    events.push(...acc.pushLine(': keep-alive'));
    events.push(...acc.pushLine('event: message'));
    events.push(...acc.pushLine('data: not-json'));
    events.push(...acc.pushLine('data: {"choices":[{"index":0,"delta":{"role":"assistant"}}]}'));
    events.push(...acc.pushLine('data: {"choices":[{"index":0,"delta":{"reasoning_content":"Think "}}]}'));
    events.push(...acc.pushLine('data: {"choices":[{"index":0,"delta":{"reasoning":"more"}}]}'));
    events.push(...acc.pushLine('data: {"choices":[{"index":0,"delta":{"content":"Hello"}}]}'));
    events.push(...acc.pushLine('data: {"choices":[{"index":0,"delta":{"content":" world"},"finish_reason":null}]}'));
    events.push(...acc.pushLine('data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":10,"completion_tokens":2,"total_tokens":12}}'));
    events.push(...acc.pushLine('data: [DONE]'));
    events.push(...acc.finish());
    expect(events).toEqual([
      { type: 'reasoning', delta: 'Think ' },
      { type: 'reasoning', delta: 'more' },
      { type: 'text', delta: 'Hello' },
      { type: 'text', delta: ' world' },
      { type: 'usage', usage: { inputTokens: 10, outputTokens: 2, totalTokens: 12 } },
      { type: 'done', finishReason: 'stop' },
    ]);
    expect(acc.sawDone).toBe(true);
  });

  it('assembles tool calls with start, argument deltas and end', () => {
    const acc = new OpenAiStreamAccumulator();
    const events: StreamEvent[] = [];
    events.push(...acc.pushChunk({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call_a', type: 'function', function: { name: 'read_file', arguments: '' } }] } }] }));
    events.push(...acc.pushChunk({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: '{"path":' } }] } }] }));
    events.push(...acc.pushChunk({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: '"src/a.ts"}' } }] } }] }));
    events.push(...acc.pushChunk({ choices: [{ index: 0, delta: { tool_calls: [{ index: 1, id: 'call_b', function: { name: 'list_dir', arguments: '{}' } }] } }] }));
    events.push(...acc.pushChunk({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] }));
    events.push(...acc.finish());
    expect(events).toEqual([
      { type: 'tool_call_start', index: 0, id: 'call_a', name: 'read_file' },
      { type: 'tool_call_delta', index: 0, argumentsDelta: '{"path":' },
      { type: 'tool_call_delta', index: 0, argumentsDelta: '"src/a.ts"}' },
      { type: 'tool_call_start', index: 1, id: 'call_b', name: 'list_dir' },
      { type: 'tool_call_delta', index: 1, argumentsDelta: '{}' },
      { type: 'tool_call_end', index: 0 },
      { type: 'tool_call_end', index: 1 },
      { type: 'done', finishReason: 'tool_calls' },
    ]);
  });

  it('emits done exactly once even without [DONE] or finish_reason', () => {
    const acc = new OpenAiStreamAccumulator();
    acc.pushChunk({ choices: [{ index: 0, delta: { content: 'partial' } }] });
    const first = acc.finish();
    const second = acc.finish();
    expect(first).toEqual([{ type: 'done' }]);
    expect(second).toEqual([]);
  });

  it('surfaces error chunks as error events', () => {
    const acc = new OpenAiStreamAccumulator();
    expect(acc.pushChunk({ error: { message: 'model overloaded', code: 503 } })).toEqual([
      { type: 'error', message: 'model overloaded', status: 503, retryable: false },
    ]);
  });

  it('reads array-format content parts and message-style chunks', () => {
    const acc = new OpenAiStreamAccumulator();
    const events = acc.pushChunk({ choices: [{ message: { content: [{ type: 'text', text: 'A' }, { type: 'image_url', image_url: { url: 'x' } }, { type: 'text', text: 'B' }] } }] });
    expect(events).toEqual([
      { type: 'text', delta: 'A' },
      { type: 'text', delta: 'B' },
    ]);
  });
});

describe('eventsFromOpenAiCompletion', () => {
  it('converts a complete chat completion with tool calls into events', () => {
    const events = eventsFromOpenAiCompletion({
      choices: [
        {
          index: 0,
          finish_reason: 'tool_calls',
          message: {
            role: 'assistant',
            content: 'Checking the file.',
            reasoning_content: 'Plan',
            tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'read_file', arguments: '{"path":"a.ts"}' } }],
          },
        },
      ],
      usage: { prompt_tokens: 12, completion_tokens: 7, total_tokens: 19 },
    });
    expect(events).toEqual([
      { type: 'usage', usage: { inputTokens: 12, outputTokens: 7, totalTokens: 19 } },
      { type: 'reasoning', delta: 'Plan' },
      { type: 'text', delta: 'Checking the file.' },
      { type: 'tool_call_start', index: 0, id: 'call_1', name: 'read_file' },
      { type: 'tool_call_delta', index: 0, argumentsDelta: '{"path":"a.ts"}' },
      { type: 'tool_call_end', index: 0 },
      { type: 'done', finishReason: 'tool_calls' },
    ]);
  });

  it('handles error payloads, empty payloads and missing choices', () => {
    expect(eventsFromOpenAiCompletion({ error: { message: 'bad key' } })).toEqual([{ type: 'error', message: 'bad key', retryable: false }]);
    expect(eventsFromOpenAiCompletion(null)[0].type).toBe('error');
    expect(eventsFromOpenAiCompletion({ usage: { prompt_tokens: 1, completion_tokens: 1 } })[1]).toEqual({ type: 'error', message: 'The endpoint returned no choices.', retryable: false });
  });
});

describe('message and tool mapping', () => {
  it('maps system, assistant tool calls, tool results and images', () => {
    const messages = toOpenAiMessages({
      system: 'You are Quantz.',
      messages: [
        { role: 'user', content: 'Look at this', images: ['data:image/png;base64,AAAA'] },
        { role: 'assistant', content: '', toolCalls: [{ id: 'call_1', name: 'read_file', arguments: '{"path":"a.ts"}' }] },
        { role: 'tool', content: 'file contents', toolCallId: 'call_1', name: 'read_file' },
        { role: 'assistant', content: 'Done.' },
        { role: 'system', content: 'Extra rule' },
      ],
    });
    expect(messages[0]).toEqual({ role: 'system', content: 'You are Quantz.' });
    expect(messages[1]).toEqual({
      role: 'user',
      content: [
        { type: 'text', text: 'Look at this' },
        { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } },
      ],
    });
    expect(messages[2]).toEqual({
      role: 'assistant',
      content: null,
      tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'read_file', arguments: '{"path":"a.ts"}' } }],
    });
    expect(messages[3]).toEqual({ role: 'tool', tool_call_id: 'call_1', content: 'file contents', name: 'read_file' });
    expect(messages[4]).toEqual({ role: 'assistant', content: 'Done.' });
    expect(messages[5]).toEqual({ role: 'system', content: 'Extra rule' });
  });

  it('maps tool definitions and tool choice', () => {
    const tools = toOpenAiTools([{ name: 'read_file', description: 'Read a file', parameters: { type: 'object', properties: { path: { type: 'string' } } } }]);
    expect(tools).toEqual([{ type: 'function', function: { name: 'read_file', description: 'Read a file', parameters: { type: 'object', properties: { path: { type: 'string' } } } } }]);
    expect(toOpenAiTools([])).toBeUndefined();
    expect(toOpenAiToolChoice('auto')).toBe('auto');
    expect(toOpenAiToolChoice({ name: 'read_file' })).toEqual({ type: 'function', function: { name: 'read_file' } });
    expect(toOpenAiToolChoice(undefined)).toBeUndefined();
  });
});

describe('extractApiErrorMessage', () => {
  it('extracts provider error messages', () => {
    const hordeError = JSON.stringify({
      error: {
        message: "Invalid 'max_tokens': the AI Horde refuses a token limit below 16",
        type: 'invalid_request_error',
        code: 'UnsupportedChatParameter',
      },
    });
    expect(extractApiErrorMessage(hordeError, 400, 'Bad Request')).toContain('refuses a token limit below 16');
    expect(extractApiErrorMessage(hordeError, 400, 'Bad Request')).toContain('(400 Bad Request)');
    expect(extractApiErrorMessage('{"message":"nope"}', 403)).toBe('Request failed (403): nope');
    expect(extractApiErrorMessage('<html><body>Bad gateway</body></html>', 502, 'Bad Gateway')).toBe('Request failed (502 Bad Gateway): Bad gateway');
    expect(extractApiErrorMessage('', 500)).toBe('Request failed with status 500.');
  });
});

// Keep the helper referenced (used by other suites via re-export checks).
void createAbortError;
void collect;
