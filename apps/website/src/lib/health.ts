import { useCallback, useEffect, useRef, useState } from 'react';
import { SITE } from './site';

export type HealthStatus = 'checking' | 'operational' | 'degraded' | 'down' | 'unconfigured';

export interface HealthCheck {
  id: string;
  name: string;
  detail: string;
  url: string;
  status: HealthStatus;
  latencyMs?: number;
  httpStatus?: number;
  error?: string;
  checkedAt?: number;
}

interface Probe {
  id: string;
  name: string;
  detail: string;
  url: string;
  headers?: Record<string, string>;
  /** Optional custom validation in addition to a 2xx status. */
  validate?: (res: Response) => Promise<string | void>;
}

const probes: Probe[] = [
  {
    id: 'github',
    name: 'GitHub Releases API',
    detail: 'Release downloads and source hosting',
    url: `https://api.github.com/repos/${SITE.repo}`,
    headers: { Accept: 'application/vnd.github+json' },
  },
  {
    id: 'supabase',
    name: 'Quantz Cloud auth',
    detail: 'Accounts and sessions (Supabase GoTrue)',
    url: SITE.supabaseUrl ? `${SITE.supabaseUrl}/auth/v1/health` : '',
    headers: SITE.supabaseAnonKey ? { apikey: SITE.supabaseAnonKey, Authorization: `Bearer ${SITE.supabaseAnonKey}` } : undefined,
  },
  {
    id: 'aihorde',
    name: 'AI Horde',
    detail: 'Free community inference (anonymous)',
    url: 'https://aihorde.net/api/v2/status/heartbeat',
    validate: async (res) => {
      const text = await res.text();
      if (!text.toLowerCase().includes('ok')) throw new Error('Unexpected heartbeat response');
    },
  },
  {
    id: 'huggingface',
    name: 'Hugging Face Hub',
    detail: 'Model search and GGUF downloads',
    url: 'https://huggingface.co/api/models?limit=1',
  },
  {
    id: 'vercel',
    name: 'Vercel',
    detail: 'Website, browser IDE and stateless proxy hosting',
    url: 'https://api.vercel.com/v2/user',
  },
];

async function runProbe(probe: Probe): Promise<HealthCheck> {
  const base = { id: probe.id, name: probe.name, detail: probe.detail, url: probe.url };
  if (!probe.url) {
    return { ...base, status: 'unconfigured', error: 'Not configured in this deployment' };
  }
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 9000);
  const started = performance.now();
  try {
    const res = await fetch(probe.url, {
      method: 'GET',
      headers: probe.headers,
      signal: controller.signal,
      cache: 'no-store',
    });
    const latencyMs = Math.round(performance.now() - started);
    if (!res.ok && res.status !== 401 && res.status !== 403) {
      return { ...base, status: 'down', latencyMs, httpStatus: res.status, error: `HTTP ${res.status}`, checkedAt: Date.now() };
    }
    if (probe.validate) await probe.validate(res);
    const status: HealthStatus = latencyMs > 1800 ? 'degraded' : 'operational';
    return { ...base, status, latencyMs, httpStatus: res.status, checkedAt: Date.now() };
  } catch (err) {
    const latencyMs = Math.round(performance.now() - started);
    const message = err instanceof DOMException && err.name === 'AbortError' ? 'Timed out after 9 s' : err instanceof Error ? err.message : 'Request failed';
    return { ...base, status: 'down', latencyMs, error: message, checkedAt: Date.now() };
  } finally {
    clearTimeout(timeout);
  }
}

export function useHealthChecks(intervalMs = 60_000) {
  const [checks, setChecks] = useState<HealthCheck[]>(() =>
    probes.map((p) => ({ id: p.id, name: p.name, detail: p.detail, url: p.url, status: p.url ? 'checking' : 'unconfigured', checkedAt: undefined })),
  );
  const [running, setRunning] = useState(false);
  const [lastRun, setLastRun] = useState<number | null>(null);
  const mounted = useRef(true);

  const run = useCallback(async () => {
    setRunning(true);
    const results = await Promise.all(probes.map(runProbe));
    if (!mounted.current) return;
    setChecks(results);
    setRunning(false);
    setLastRun(Date.now());
  }, []);

  useEffect(() => {
    mounted.current = true;
    // Do not block the first paint; status settles after the probes resolve.
    const kick = setTimeout(() => void run(), 60);
    const timer = setInterval(() => void run(), intervalMs);
    return () => {
      mounted.current = false;
      clearTimeout(kick);
      clearInterval(timer);
    };
  }, [run, intervalMs]);

  return { checks, running, lastRun, refresh: run };
}
