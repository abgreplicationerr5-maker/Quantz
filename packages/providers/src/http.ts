/** HTTP helpers shared by provider adapters. */

import type { AdapterContext, HttpFetch, HttpRequest, HttpResponse, StreamEvent } from '@quantz/shared';
import { isAbortError } from '@quantz/shared';

export class ProviderHttpError extends Error {
  status: number;
  retryable: boolean;
  detail?: string;

  constructor(message: string, status: number, detail?: string) {
    super(message);
    this.name = 'ProviderHttpError';
    this.status = status;
    this.detail = detail;
    this.retryable = status === 408 || status === 409 || status === 425 || status === 429 || status >= 500;
  }
}

/** Transport that calls the provider directly with the global fetch. */
export const defaultFetch: HttpFetch = async (request: HttpRequest): Promise<HttpResponse> => {
  const response = await fetch(request.url, {
    method: request.method,
    headers: request.headers,
    body: request.body,
    signal: request.signal,
  });
  const headers: Record<string, string> = {};
  response.headers.forEach((value, key) => {
    headers[key.toLowerCase()] = value;
  });
  let textPromise: Promise<string> | null = null;
  return {
    status: response.status,
    statusText: response.statusText,
    headers,
    body: response.body,
    text: () => {
      if (!textPromise) textPromise = response.text();
      return textPromise;
    },
  };
};

export function getFetch(ctx?: AdapterContext): HttpFetch {
  return ctx?.fetch ?? defaultFetch;
}

export function joinUrl(base: string, path: string): string {
  const b = base.replace(/\/+$/, '');
  const p = path.startsWith('/') ? path : `/${path}`;
  return `${b}${p}`;
}

/** Parse an error payload from common provider shapes into a short human message. */
export function parseErrorMessage(bodyText: string, fallback: string): string {
  const text = (bodyText || '').trim();
  if (!text) return fallback;
  try {
    const json = JSON.parse(text) as Record<string, unknown>;
    const pick = (v: unknown): string | undefined => {
      if (typeof v === 'string' && v.trim()) return v.trim();
      if (Array.isArray(v)) return v.map((item) => pick(item)).filter(Boolean).join('; ') || undefined;
      if (v && typeof v === 'object') {
        const obj = v as Record<string, unknown>;
        return pick(obj.message) ?? pick(obj.error) ?? pick(obj.detail) ?? pick(obj.msg) ?? undefined;
      }
      return undefined;
    };
    const msg = pick(json.error) ?? pick(json.message) ?? pick(json.detail) ?? pick(json);
    if (msg) return msg.slice(0, 600);
  } catch {
    // Not JSON: fall through to plain text.
  }
  const condensed = text.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  return (condensed || fallback).slice(0, 600);
}

/** Convert a non-2xx response into a ProviderHttpError. */
export async function ensureOk(res: HttpResponse, providerLabel: string): Promise<HttpResponse> {
  if (res.status >= 200 && res.status < 300) return res;
  let bodyText = '';
  try {
    bodyText = await res.text();
  } catch {
    // Body may be unavailable.
  }
  const detail = parseErrorMessage(bodyText, res.statusText || `HTTP ${res.status}`);
  throw new ProviderHttpError(`${providerLabel}: ${detail}`, res.status, detail);
}

export async function fetchOk(fetchFn: HttpFetch, request: HttpRequest, providerLabel: string): Promise<HttpResponse> {
  let res: HttpResponse;
  try {
    res = await fetchFn(request);
  } catch (error) {
    if (isAbortError(error)) throw error;
    const msg = error instanceof Error ? error.message : String(error);
    const err = new ProviderHttpError(`Network error contacting ${providerLabel}: ${msg}`, 0);
    err.retryable = true;
    throw err;
  }
  return ensureOk(res, providerLabel);
}

export async function fetchJson<T = unknown>(fetchFn: HttpFetch, request: HttpRequest, providerLabel: string): Promise<T> {
  const res = await fetchOk(fetchFn, request, providerLabel);
  const text = await res.text();
  if (!text.trim()) return {} as T;
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new ProviderHttpError(`${providerLabel}: provider returned a non-JSON response (${text.slice(0, 120)})`, res.status);
  }
}

export function toErrorEvent(error: unknown): StreamEvent {
  if (error instanceof ProviderHttpError) {
    return { type: 'error', message: error.message, status: error.status || undefined, retryable: error.retryable };
  }
  // Transport failures are wrapped in ProviderHttpError (retryable). Other errors are validation or protocol
  // problems raised before any request was sent, so retrying them is not useful.
  const message = error instanceof Error ? error.message : String(error);
  return { type: 'error', message, retryable: false };
}

/**
 * Wrap an adapter stream so every failure becomes a normalized error event.
 * Aborts end the stream silently.
 */
export async function* guardStream(fn: () => AsyncGenerator<StreamEvent>): AsyncGenerator<StreamEvent> {
  try {
    yield* fn();
  } catch (error) {
    if (isAbortError(error)) return;
    yield toErrorEvent(error);
  }
}

/** Parse an SSE `data:` payload as JSON. Returns `null` for `[DONE]` and malformed keep-alive lines. */
export function parseSseJson(data: string): unknown | null {
  const trimmed = data.trim();
  if (!trimmed || trimmed === '[DONE]') return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    return null;
  }
}

export function generateCallId(index: number, name: string): string {
  const safe = name.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 24) || 'tool';
  return `call_${index}_${safe}`;
}

export function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

export function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

export function asString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

export function asNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) return Number(value);
  return undefined;
}
