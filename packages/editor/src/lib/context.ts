import type { HttpFetch, HttpRequest, HttpResponse } from '@quantz/shared';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { QuantzApiClient, WorkerClient } from '@quantz/environments';
import type { DesktopBridge } from './desktop';
import { isTauri, desktop as desktopBridge } from './desktop';
import { FsError, type FsProvider } from './fs';
import { useEnvStore, type EnvironmentEntry } from '../state/env-store';

/** Direct browser fetch adapted to the HttpFetch contract used by provider adapters. */
export const directHttp: HttpFetch = async (req: HttpRequest): Promise<HttpResponse> => {
  let res: Response;
  try {
    res = await fetch(req.url, { method: req.method, headers: req.headers, body: req.body, signal: req.signal });
  } catch (error) {
    if ((error as { name?: string })?.name === 'AbortError') throw error;
    throw new Error(`Network request failed: ${error instanceof Error ? error.message : String(error)}`);
  }
  const headers: Record<string, string> = {};
  res.headers.forEach((value, key) => {
    headers[key.toLowerCase()] = value;
  });
  return {
    status: res.status,
    statusText: res.statusText,
    headers,
    body: res.body,
    text: () => res.text(),
  };
};

/**
 * Stateless proxy transport for the public deployment. The Vercel function forwards the request
 * (including the caller's own Authorization / x-api-key header) to an allowlisted provider host and
 * streams the response back. Local endpoints always go direct because the proxy rejects localhost.
 */
export function makeProxyHttp(proxyUrl: string): HttpFetch {
  return async (req: HttpRequest): Promise<HttpResponse> => {
    let host = '';
    try {
      host = new URL(req.url).hostname;
    } catch {
      throw new Error(`Invalid provider URL: ${req.url}`);
    }
    const isLocal = host === 'localhost' || host === '127.0.0.1' || host === '::1' || host.endsWith('.local');
    if (isLocal) return directHttp(req);
    let res: Response;
    try {
      res = await fetch(proxyUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ url: req.url, method: req.method, headers: req.headers, body: req.body }),
        signal: req.signal,
      });
    } catch (error) {
      if ((error as { name?: string })?.name === 'AbortError') throw error;
      throw new Error(`Could not reach the Quantz inference proxy: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (!res.ok && res.headers.get('content-type')?.includes('application/json')) {
      // Proxy-level errors (for example a host that is not allowlisted). Surface them like a provider error.
      const text = await res.text();
      let message = text;
      try {
        const parsed = JSON.parse(text) as { error?: string | { message?: string } };
        message = typeof parsed.error === 'string' ? parsed.error : parsed.error?.message ?? text;
      } catch {
        // keep raw text
      }
      const headers: Record<string, string> = {};
      res.headers.forEach((value, key) => {
        headers[key.toLowerCase()] = value;
      });
      return { status: res.status === 400 ? 502 : res.status, statusText: message, headers, body: null, text: async () => JSON.stringify({ error: { message } }) };
    }
    const headers: Record<string, string> = {};
    res.headers.forEach((value, key) => {
      headers[key.toLowerCase()] = value;
    });
    return {
      status: res.status,
      statusText: res.statusText,
      headers,
      body: res.body,
      text: () => res.text(),
    };
  };
}

export interface QuantzContext {
  platform: 'browser' | 'desktop';
  desktop: DesktopBridge | null;
  fs: FsProvider | null;
  workerClients: Map<string, WorkerClient>;
  supabase: SupabaseClient | null;
  api: QuantzApiClient | null;
  aiHttp: HttpFetch;
  /** GitHub personal access token or OAuth token for the current session (in memory only unless remembered in the vault). */
  githubToken: string | null;
  /** Current preview URL exposed to agent tools. */
  previewUrl: string | null;
  desktopApiBase: string;
}

const proxyUrl = (import.meta.env?.VITE_QUANTZ_PROXY_URL as string | undefined)?.trim();

export const QZ: QuantzContext = {
  platform: isTauri() ? 'desktop' : 'browser',
  desktop: desktopBridge,
  fs: null,
  workerClients: new Map(),
  supabase: null,
  api: null,
  aiHttp: proxyUrl ? makeProxyHttp(proxyUrl) : directHttp,
  githubToken: null,
  previewUrl: null,
  desktopApiBase: ((import.meta.env?.VITE_QUANTZ_API_URL as string | undefined) ?? '').replace(/\/+$/, ''),
};

export function requireFs(): FsProvider {
  if (!QZ.fs) throw new FsError('No workspace is open', 'not_found');
  return QZ.fs;
}

export function getWorkerClient(envId: string | null | undefined): WorkerClient | null {
  if (!envId) return null;
  return QZ.workerClients.get(envId) ?? null;
}

/** The connected worker for the active environment, if it is ready. */
export function activeWorker(): { env: EnvironmentEntry; client: WorkerClient } | null {
  const s = useEnvStore.getState();
  const env = s.environments.find((e) => e.id === s.activeEnvironmentId) ?? null;
  if (!env || (env.status !== 'ready' && env.status !== 'connected')) return null;
  const client = QZ.workerClients.get(env.id) ?? null;
  if (!client) return null;
  return { env, client };
}

export function canExec(): boolean {
  return Boolean(QZ.desktop) || Boolean(activeWorker());
}

export function platformLabel(): string {
  if (QZ.platform === 'desktop') return 'Quantz Desktop';
  return 'Quantz for the web';
}

export const isDesktop = QZ.platform === 'desktop';
