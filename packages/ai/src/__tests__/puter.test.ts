import { afterEach, describe, expect, it } from 'vitest';
import type { InferenceRequest, StreamEvent } from '@quantz/shared';
import {
  PUTER_NOTICE,
  PUTER_PROVIDER_LABEL,
  PUTER_SCRIPT_URL,
  extractPuterText,
  getPuter,
  isPuterLoaded,
  loadPuter,
  puterSignIn,
  puterSignOut,
  resetPuterLoaderForTests,
  streamPuterChat,
  type PuterGlobal,
} from '../free/puter';

const g = globalThis as unknown as { puter?: PuterGlobal; document?: unknown };

function fakeDocument(puter: PuterGlobal, opts: { failLoad?: boolean } = {}) {
  const listeners: Record<string, Array<() => void>> = {};
  const appended: Array<Record<string, unknown>> = [];
  const script = {
    src: '',
    async: false,
    attrs: {} as Record<string, string>,
    setAttribute(key: string, value: string) {
      this.attrs[key] = value;
    },
    addEventListener(type: string, fn: () => void) {
      (listeners[type] ??= []).push(fn);
    },
    removeEventListener(type: string, fn: () => void) {
      listeners[type] = (listeners[type] ?? []).filter((f) => f !== fn);
    },
  };
  const document = {
    createElement(tag: string) {
      if (tag !== 'script') throw new Error(`unexpected element ${tag}`);
      return script;
    },
    head: {
      appendChild(el: unknown) {
        appended.push(el as Record<string, unknown>);
        queueMicrotask(() => {
          if (opts.failLoad) {
            for (const fn of listeners.error ?? []) fn();
          } else {
            g.puter = puter;
            for (const fn of listeners.load ?? []) fn();
          }
        });
      },
    },
    body: null,
    documentElement: null,
  };
  g.document = document;
  return { script, appended };
}

function cleanupBrowser() {
  delete g.document;
  delete g.puter;
  resetPuterLoaderForTests();
}

async function collect(gen: AsyncGenerator<StreamEvent>): Promise<StreamEvent[]> {
  const events: StreamEvent[] = [];
  for await (const e of gen) events.push(e);
  return events;
}

const request: InferenceRequest = {
  model: 'puter-default',
  messages: [{ role: 'user', content: 'Say hello' }],
  system: 'Be brief.',
};

afterEach(() => {
  cleanupBrowser();
});

describe('Puter labeling', () => {
  it('is clearly labeled as account-based, not anonymous', () => {
    expect(PUTER_PROVIDER_LABEL).toBe('Puter (account-based)');
    expect(PUTER_NOTICE).toContain('account-based');
    expect(PUTER_NOTICE).toContain('not anonymous');
    expect(PUTER_SCRIPT_URL).toBe('https://js.puter.com/v2/');
  });
});

describe('extractPuterText', () => {
  it('reads strings, text fields, message content and choices', () => {
    expect(extractPuterText('hello')).toBe('hello');
    expect(extractPuterText({ text: 'from text' })).toBe('from text');
    expect(extractPuterText({ message: { content: 'from message' } })).toBe('from message');
    expect(extractPuterText({ message: { content: [{ type: 'text', text: 'part' }] } })).toBe('part');
    expect(extractPuterText({ choices: [{ message: { content: 'choice text' } }] })).toBe('choice text');
    expect(extractPuterText([{ text: 'a' }, { text: 'b' }])).toBe('ab');
    expect(extractPuterText(null)).toBe('');
    expect(extractPuterText({})).toBe('');
  });
});

describe('outside a browser', () => {
  it('does not load scripts and explains that Puter.js needs a browser window', async () => {
    expect(getPuter()).toBeUndefined();
    expect(isPuterLoaded()).toBe(false);
    await expect(loadPuter()).rejects.toThrow(/browser window/);
    await expect(puterSignIn()).rejects.toThrow(/browser window/);
    const events = await collect(streamPuterChat(request));
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: 'error', retryable: false });
    expect((events[0] as { message: string }).message).toContain('browser window');
  });
});

describe('with a simulated browser Puter script', () => {
  it('injects the script only when loadPuter is called', async () => {
    const { script, appended } = fakeDocument({ ai: { chat: async () => ({ text: 'ok' }) } });
    expect(appended).toHaveLength(0);
    const puter = await loadPuter(1000);
    expect(appended).toHaveLength(1);
    expect(script.src).toBe(PUTER_SCRIPT_URL);
    expect(script.async).toBe(true);
    expect(script.attrs['data-quantz-provider']).toBe('puter');
    expect(puter.ai?.chat).toBeTypeOf('function');
    expect(isPuterLoaded()).toBe(true);
    expect(getPuter()).toBe(puter);
  });

  it('reports script load failures clearly', async () => {
    fakeDocument({ ai: {} }, { failLoad: true });
    await expect(loadPuter(1000)).rejects.toThrow(/Could not load Puter\.js/);
    expect(isPuterLoaded()).toBe(false);
  });

  it('reports a loaded script that lacks puter.ai.chat', async () => {
    fakeDocument({});
    await expect(loadPuter(1000)).rejects.toThrow(/did not provide puter\.ai\.chat/);
  });

  it('streams text from an async iterable result', async () => {
    let receivedOptions: Record<string, unknown> | undefined;
    let receivedMessages: unknown;
    const puter: PuterGlobal = {
      ai: {
        chat: async (messages, options) => {
          receivedMessages = messages;
          receivedOptions = options;
          return (async function* () {
            yield { text: 'Hel' };
            yield { text: 'lo' };
            yield { message: { content: '!' } };
          })();
        },
      },
    };
    fakeDocument(puter);
    const events = await collect(streamPuterChat(request, { model: 'put-model', extraOptions: { temperature: 0.2 } }));
    expect(events.filter((e) => e.type === 'text')).toEqual([
      { type: 'text', delta: 'Hel' },
      { type: 'text', delta: 'lo' },
      { type: 'text', delta: '!' },
    ]);
    expect(events[events.length - 1]).toEqual({ type: 'done', finishReason: 'stop' });
    expect(events.some((e) => e.type === 'usage')).toBe(true);
    expect(receivedOptions).toMatchObject({ stream: true, model: 'put-model', temperature: 0.2 });
    expect(receivedMessages).toEqual([
      { role: 'system', content: 'Be brief.' },
      { role: 'user', content: 'Say hello' },
    ]);
  });

  it('handles non-streamed results', async () => {
    fakeDocument({ ai: { chat: async () => ({ message: { content: 'single response' } }) } });
    const events = await collect(streamPuterChat(request, { model: 'x' }));
    expect(events.map((e) => e.type)).toEqual(['text', 'usage', 'done']);
    expect(events[0]).toEqual({ type: 'text', delta: 'single response' });
  });

  it('reports auth errors with a sign-in hint and other errors plainly', async () => {
    fakeDocument({
      ai: {
        chat: async () => {
          throw new Error('Authentication required');
        },
      },
    });
    const authEvents = await collect(streamPuterChat(request));
    expect(authEvents[0]).toMatchObject({ type: 'error', retryable: false });
    expect((authEvents[0] as { message: string }).message).toContain('Puter requires a signed-in account');

    cleanupBrowser();
    fakeDocument({
      ai: {
        chat: async () => {
          throw new Error('model unavailable');
        },
      },
    });
    const otherEvents = await collect(streamPuterChat(request));
    expect((otherEvents[0] as { message: string }).message).toBe('Puter request failed: model unavailable');
  });

  it('reports an error when Puter returns no text', async () => {
    fakeDocument({ ai: { chat: async () => ({}) } });
    const events = await collect(streamPuterChat(request));
    expect(events[0]).toMatchObject({ type: 'error', retryable: false });
    expect((events[0] as { message: string }).message).toContain('returned no text');
  });

  it('stops streaming and throws AbortError when the caller cancels', async () => {
    const controller = new AbortController();
    fakeDocument({
      ai: {
        chat: async () =>
          (async function* () {
            yield { text: 'first' };
            await new Promise((r) => setTimeout(r, 30));
            yield { text: 'second' };
          })(),
      },
    });
    const gen = streamPuterChat(request, { signal: controller.signal });
    expect((await gen.next()).value).toEqual({ type: 'text', delta: 'first' });
    const pending = gen.next();
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('signs in and out through puter.auth', async () => {
    let signedIn = false;
    const puter: PuterGlobal = {
      ai: { chat: async () => ({ text: 'ok' }) },
      auth: {
        signIn: async () => {
          signedIn = true;
        },
        isSignedIn: () => signedIn,
        signOut: () => {
          signedIn = false;
        },
      },
    };
    fakeDocument(puter);
    expect(await puterSignIn()).toBe(true);
    expect(signedIn).toBe(true);
    await puterSignOut();
    expect(signedIn).toBe(false);
  });
});
