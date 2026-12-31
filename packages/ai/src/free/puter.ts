/**
 * Puter.js — separately labeled, account-based option for Free API mode.
 *
 * Puter.js is NOT anonymous inference. It requires a Puter account and is subject to Puter's
 * current usage terms. The script is loaded from Puter only after the user explicitly selects
 * this option and asks to connect.
 */
import { estimateTokens } from '@quantz/shared';
import type { InferenceRequest, StreamEvent } from '@quantz/shared';
import { createAbortError } from './openai-stream';
import type { FreeStreamOptions } from './types';

export const PUTER_SCRIPT_URL = 'https://js.puter.com/v2/';
export const PUTER_PROVIDER_LABEL = 'Puter (account-based)';
export const PUTER_NOTICE =
  'Puter is account-based, not anonymous inference. Sign in to a Puter account and follow the current Puter usage terms. Requests are handled by Puter and its model providers.';

export interface PuterChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface PuterGlobal {
  ai?: {
    chat?: (messages: PuterChatMessage[] | string, options?: Record<string, unknown>) => Promise<unknown> | AsyncIterable<unknown>;
  };
  auth?: {
    signIn?: () => Promise<unknown>;
    isSignedIn?: () => boolean;
    signOut?: () => unknown;
    getUser?: () => Promise<{ username?: string; email?: string } | undefined>;
  };
}

type PuterHost = { puter?: PuterGlobal; document?: Document };

function host(): PuterHost {
  return globalThis as unknown as PuterHost;
}

export function getPuter(): PuterGlobal | undefined {
  return host().puter;
}

export function isPuterLoaded(): boolean {
  return typeof host().puter?.ai?.chat === 'function';
}

let loaderPromise: Promise<PuterGlobal> | null = null;

/** Reset the loader state. Only for tests. */
export function resetPuterLoaderForTests(): void {
  loaderPromise = null;
  const h = host();
  if (h.puter) delete h.puter;
}

/** Load the Puter.js script into the current browser window. Never runs outside a browser. */
export function loadPuter(timeoutMs = 15_000): Promise<PuterGlobal> {
  const h = host();
  if (h.puter?.ai?.chat) return Promise.resolve(h.puter);
  if (loaderPromise) return loaderPromise;
  const doc = h.document;
  if (!doc || typeof doc.createElement !== 'function') {
    return Promise.reject(new Error('Puter.js can only run in a browser window. Use the Quantz web or desktop app, or choose another Free API provider.'));
  }
  loaderPromise = new Promise<PuterGlobal>((resolve, reject) => {
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      script.removeEventListener('load', onLoad);
      script.removeEventListener('error', onError);
      fn();
    };
    const script = doc.createElement('script');
    script.src = PUTER_SCRIPT_URL;
    script.async = true;
    script.setAttribute('data-quantz-provider', 'puter');
    const onLoad = () => {
      finish(() => {
        if (h.puter?.ai?.chat) resolve(h.puter);
        else {
          loaderPromise = null;
          reject(new Error('Puter.js loaded but did not provide puter.ai.chat. The service may have changed.'));
        }
      });
    };
    const onError = () => {
      finish(() => {
        loaderPromise = null;
        reject(new Error('Could not load Puter.js. Check your network connection or content blockers, then try again.'));
      });
    };
    const timer = setTimeout(() => {
      finish(() => {
        loaderPromise = null;
        reject(new Error('Timed out loading Puter.js. Check your network connection and try again.'));
      });
    }, timeoutMs);
    script.addEventListener('load', onLoad, { once: true });
    script.addEventListener('error', onError, { once: true });
    (doc.head ?? doc.body ?? doc.documentElement).appendChild(script);
  });
  return loaderPromise;
}

/** Open the Puter sign-in flow. Returns true when a session is present. */
export async function puterSignIn(): Promise<boolean> {
  const puter = await loadPuter();
  if (puter.auth?.isSignedIn?.()) return true;
  if (typeof puter.auth?.signIn !== 'function') {
    throw new Error('Puter sign-in is not available in the loaded script. Open puter.com to sign in, then try again.');
  }
  await puter.auth.signIn();
  return puter.auth.isSignedIn?.() === true;
}

export async function puterSignOut(): Promise<void> {
  getPuter()?.auth?.signOut?.();
}

export function extractPuterText(value: unknown, depth = 0): string {
  if (depth > 6 || value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map((v) => extractPuterText(v, depth + 1)).join('');
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    if (typeof obj.text === 'string') return obj.text;
    if (obj.message !== undefined) {
      const fromMessage = extractPuterText(obj.message, depth + 1);
      if (fromMessage) return fromMessage;
    }
    if (obj.content !== undefined) return extractPuterText(obj.content, depth + 1);
    if (obj.choices !== undefined) return extractPuterText(obj.choices, depth + 1);
    if (Array.isArray(obj.choices)) return extractPuterText(obj.choices, depth + 1);
  }
  return '';
}

export interface PuterChatOptions extends FreeStreamOptions {
  /** Optional Puter model id. When omitted, Puter uses its default model. */
  model?: string;
  /** Extra Puter.js chat options. */
  extraOptions?: Record<string, unknown>;
}

function needsSignInMessage(message: string): boolean {
  return /auth|sign[\s-]?in|log[\s-]?in|session|account|permission/i.test(message);
}

/** Reject as soon as the caller aborts, even when the underlying promise is still pending. */
function raceWithAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(createAbortError());
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(createAbortError());
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}

/** Stream a chat response through Puter.js. External abort throws AbortError. */
export async function* streamPuterChat(request: InferenceRequest, options: PuterChatOptions = {}): AsyncGenerator<StreamEvent, void, unknown> {
  const { signal, onStatus } = options;
  if (signal?.aborted) throw createAbortError();
  onStatus?.({ phase: 'connecting' });
  let iterator: AsyncIterator<unknown> | undefined;
  try {
    const puter = await loadPuter();
    const chat = puter.ai?.chat;
    if (typeof chat !== 'function') {
      yield { type: 'error', message: 'Puter.js did not provide puter.ai.chat.', retryable: false };
      return;
    }
    const messages: PuterChatMessage[] = [];
    if (request.system) messages.push({ role: 'system', content: request.system });
    for (const m of request.messages) {
      if (m.role === 'assistant') messages.push({ role: 'assistant', content: m.content });
      else if (m.role === 'tool') messages.push({ role: 'user', content: `Tool result (${m.name ?? 'tool'}):\n${m.content}` });
      else messages.push({ role: 'user', content: m.content });
    }
    const chatOptions: Record<string, unknown> = { stream: true, ...(options.extraOptions ?? {}) };
    if (options.model) chatOptions.model = options.model;
    onStatus?.({ phase: 'generating' });
    const result = await raceWithAbort(
      (async () => chat(messages, chatOptions))(),
      signal,
    );
    let text = '';
    if (result && typeof (result as AsyncIterable<unknown>)[Symbol.asyncIterator] === 'function') {
      iterator = (result as AsyncIterable<unknown>)[Symbol.asyncIterator]();
      while (true) {
        if (signal?.aborted) throw createAbortError();
        const next = await raceWithAbort(iterator.next(), signal);
        if (next.done) break;
        const delta = extractPuterText(next.value);
        if (delta) {
          text += delta;
          yield { type: 'text', delta };
        }
      }
    } else {
      text = extractPuterText(result);
      if (text) yield { type: 'text', delta: text };
    }
    if (!text) {
      yield { type: 'error', message: 'Puter returned no text. Make sure you are signed in to Puter and the selected model is available.', retryable: false };
      return;
    }
    const promptText = request.messages.map((m) => m.content).join('\n');
    yield { type: 'usage', usage: { inputTokens: estimateTokens(promptText), outputTokens: estimateTokens(text) } };
    yield { type: 'done', finishReason: 'stop' };
    onStatus?.({ phase: 'done' });
  } catch (error) {
    if (signal?.aborted) throw createAbortError();
    const message = error instanceof Error ? error.message : String(error);
    yield {
      type: 'error',
      message: needsSignInMessage(message) ? `Puter requires a signed-in account: ${message}` : `Puter request failed: ${message}`,
      retryable: false,
    };
  } finally {
    if (iterator?.return) {
      try {
        // Do not let cleanup hang the cancellation path when the iterator is still busy.
        await Promise.race([iterator.return(), new Promise((resolve) => setTimeout(resolve, 250))]);
      } catch {
        // ignore
      }
    }
  }
}
