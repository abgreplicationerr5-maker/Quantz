import { useCallback, useEffect, useState } from 'react';
import { RELEASES_API } from './site';

export interface GitHubAsset {
  id: number;
  name: string;
  size: number;
  content_type: string;
  browser_download_url: string;
  download_count: number;
  label?: string | null;
}

export interface GitHubRelease {
  id: number;
  tag_name: string;
  name: string | null;
  body: string | null;
  draft: boolean;
  prerelease: boolean;
  created_at: string;
  published_at: string | null;
  html_url: string;
  target_commitish?: string;
  assets: GitHubAsset[];
}

export type LoadState = 'loading' | 'ready' | 'error';

export interface ReleasesResult {
  state: LoadState;
  releases: GitHubRelease[];
  error?: string;
  reload: () => void;
}

export function useReleases(): ReleasesResult {
  const [releases, setReleases] = useState<GitHubRelease[]>([]);
  const [state, setState] = useState<LoadState>('loading');
  const [error, setError] = useState<string | undefined>();
  const [nonce, setNonce] = useState(0);

  const reload = useCallback(() => setNonce((n) => n + 1), []);

  useEffect(() => {
    const controller = new AbortController();
    setState('loading');
    setError(undefined);
    fetch(RELEASES_API, {
      headers: { Accept: 'application/vnd.github+json' },
      signal: controller.signal,
      cache: 'no-store',
    })
      .then(async (res) => {
        if (!res.ok) {
          if (res.status === 403) throw new Error('GitHub API rate limit reached. Try again in a few minutes.');
          throw new Error(`GitHub returned HTTP ${res.status}.`);
        }
        return (await res.json()) as GitHubRelease[];
      })
      .then((list) => {
        const published = (Array.isArray(list) ? list : []).filter((r) => !r.draft);
        setReleases(published);
        setState('ready');
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setError(err instanceof Error ? err.message : 'Could not load releases.');
        setState('error');
      });
    return () => controller.abort();
  }, [nonce]);

  return { state, releases, error, reload };
}

export type AssetKind = 'windows' | 'macos' | 'linux' | 'worker' | 'checksum' | 'other';

export function classifyAsset(name: string): AssetKind {
  const n = name.toLowerCase();
  if (n.includes('sha256') || n.endsWith('.sha256') || n.endsWith('.sig')) return 'checksum';
  if (n.includes('worker')) return 'worker';
  if (n.endsWith('.exe') || n.endsWith('.msi')) return 'windows';
  if (n.endsWith('.dmg') || n.endsWith('.app.tar.gz') || n.includes('macos') || n.includes('darwin')) return 'macos';
  if (n.endsWith('.appimage') || n.endsWith('.deb') || n.endsWith('.rpm')) return 'linux';
  return 'other';
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const value = bytes / 1024 ** i;
  return `${value.toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

export function formatDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

/** Pick the best desktop asset for the visitor's OS. Returns null when nothing matches. */
export function pickAssetForOs(release: GitHubRelease | undefined, os: 'windows' | 'macos' | 'linux' | 'unknown', arch: 'arm64' | 'x64' | 'unknown'): GitHubAsset | null {
  if (!release) return null;
  const desktop = release.assets.filter((a) => {
    const kind = classifyAsset(a.name);
    return kind === 'windows' || kind === 'macos' || kind === 'linux';
  });
  const n = (a: GitHubAsset) => a.name.toLowerCase();
  if (os === 'windows') {
    return desktop.find((a) => n(a).endsWith('.msi')) || desktop.find((a) => n(a).endsWith('.exe')) || null;
  }
  if (os === 'macos') {
    const mac = desktop.filter((a) => n(a).endsWith('.dmg'));
    if (arch === 'x64') return mac.find((a) => n(a).includes('x64') || n(a).includes('x86') || n(a).includes('intel')) || mac[0] || null;
    return mac.find((a) => n(a).includes('aarch64') || n(a).includes('arm64') || n(a).includes('apple')) || mac[0] || null;
  }
  if (os === 'linux') {
    const linux = desktop.filter((a) => n(a).endsWith('.appimage') || n(a).endsWith('.deb') || n(a).endsWith('.rpm'));
    return linux.find((a) => n(a).endsWith('.appimage') && n(a).includes('x86_64')) || linux.find((a) => n(a).endsWith('.appimage')) || linux.find((a) => n(a).endsWith('.deb')) || linux[0] || null;
  }
  return null;
}

/** Choose the likely asset label for a platform row. */
export function assetLabel(name: string): string {
  const n = name.toLowerCase();
  if (n.includes('worker')) return 'Quantz worker';
  if (n.endsWith('.msi')) return 'Windows installer (MSI)';
  if (n.endsWith('.exe')) return 'Windows installer (EXE)';
  if (n.endsWith('.dmg')) return n.includes('aarch64') || n.includes('arm64') ? 'macOS disk image (Apple Silicon)' : n.includes('x64') || n.includes('x86') || n.includes('intel') ? 'macOS disk image (Intel)' : 'macOS disk image (DMG)';
  if (n.endsWith('.appimage')) return 'Linux AppImage';
  if (n.endsWith('.deb')) return 'Debian package (DEB)';
  if (n.endsWith('.rpm')) return 'Red Hat package (RPM)';
  if (n.includes('sha256')) return 'SHA-256 checksums';
  if (n.includes('source') || n.includes('src')) return 'Source archive';
  return name;
}
