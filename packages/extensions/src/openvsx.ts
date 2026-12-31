/** Open VSX registry client for discovering and downloading VS Code-compatible extensions. */

export const OPEN_VSX_BASE = 'https://open-vsx.org/api';

export type FetchLike = (input: string, init?: { method?: string; headers?: Record<string, string>; signal?: AbortSignal }) => Promise<ResponseLike>;

export interface ResponseLike {
  ok: boolean;
  status: number;
  headers?: { get?(name: string): string | null };
  text(): Promise<string>;
  arrayBuffer?(): Promise<ArrayBuffer>;
  json?(): Promise<unknown>;
}

export class OpenVsxError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'OpenVsxError';
    this.status = status;
  }
}

export interface OpenVsxFileLinks {
  download?: string;
  manifest?: string;
  icon?: string;
  readme?: string;
  [key: string]: string | undefined;
}

export interface OpenVsxExtension {
  namespace: string;
  name: string;
  /** Fully qualified id, e.g. `zhuangtongfa.Material-theme`. */
  id?: string;
  version: string;
  targetPlatform?: string;
  displayName?: string;
  description?: string;
  publisher?: string;
  engines?: Record<string, string>;
  categories?: string[];
  tags?: string[];
  license?: string;
  repository?: string | { url?: string };
  homepage?: string;
  downloadCount?: number;
  averageRating?: number;
  reviewCount?: number;
  timestamp?: string;
  verified?: boolean;
  files?: OpenVsxFileLinks;
  allVersions?: Record<string, string>;
  downloads?: Record<string, string>;
}

export interface OpenVsxSearchResult {
  totalSize: number;
  offset: number;
  extensions: OpenVsxExtension[];
}

export interface OpenVsxClientOptions {
  baseUrl?: string;
  fetch?: FetchLike;
  /** Optional `X-Market-Client-Id` header recommended by Open VSX. */
  clientId?: string;
}

export function parseNamespaceName(input: string): { namespace: string; name: string } | null {
  const text = input.trim();
  if (!text) return null;
  const url = /open-vsx\.org\/extension\/([^/\s]+)\/([^/\s]+)/i.exec(text);
  if (url) return { namespace: url[1], name: url[2] };
  const dotted = /^([A-Za-z0-9][A-Za-z0-9_-]*)(?:\.)([A-Za-z0-9][A-Za-z0-9._-]*)$/.exec(text);
  if (dotted) return { namespace: dotted[1], name: dotted[2] };
  return null;
}

/** Open VSX targets are optional; map a browser user agent to a platform target when possible. */
export function detectVsxTarget(userAgent: string): string | undefined {
  const arm = /arm64|aarch64|\barm\b/i.test(userAgent);
  if (/windows/i.test(userAgent)) return arm ? 'win32-arm64' : 'win32-x64';
  if (/macintosh|mac os x|macintosh/i.test(userAgent)) return arm ? 'darwin-arm64' : 'darwin-x64';
  if (/linux/i.test(userAgent)) return arm ? 'linux-arm64' : 'linux-x64';
  return undefined;
}

export class OpenVsxClient {
  private baseUrl: string;
  private fetchFn: FetchLike;
  private clientId?: string;

  constructor(options: OpenVsxClientOptions = {}) {
    this.baseUrl = (options.baseUrl ?? OPEN_VSX_BASE).replace(/\/+$/, '');
    const globalFetch = (globalThis as { fetch?: unknown }).fetch as FetchLike | undefined;
    if (options.fetch) this.fetchFn = options.fetch;
    else if (globalFetch) this.fetchFn = (input, init) => globalFetch(input, init) as unknown as Promise<ResponseLike>;
    else throw new Error('No fetch implementation available');
    this.clientId = options.clientId;
  }

  private async request<T>(path: string, binary = false): Promise<T> {
    const headers: Record<string, string> = { Accept: binary ? '*/*' : 'application/json', 'User-Agent': 'Quantz/0.1.0' };
    if (this.clientId) headers['X-Market-Client-Id'] = this.clientId;
    const response = await this.fetchFn(`${this.baseUrl}${path}`, { method: 'GET', headers });
    if (!response.ok) {
      throw new OpenVsxError(`Open VSX request failed (${response.status})`, response.status);
    }
    if (binary) {
      if (response.arrayBuffer) return new Uint8Array(await response.arrayBuffer()) as unknown as T;
      throw new Error('Binary downloads are not supported by the configured fetch implementation');
    }
    return JSON.parse(await response.text()) as T;
  }

  async search(query: string, opts: { size?: number; offset?: number; category?: string; sortBy?: 'downloads' | 'averageRating' | 'timestamp' | 'relevance'; sortOrder?: 'asc' | 'desc' } = {}): Promise<OpenVsxSearchResult> {
    const params = new URLSearchParams();
    params.set('query', query);
    params.set('size', String(Math.min(100, Math.max(1, opts.size ?? 20))));
    params.set('offset', String(Math.max(0, opts.offset ?? 0)));
    if (opts.category) params.set('category', opts.category);
    if (opts.sortBy) params.set('sortBy', opts.sortBy);
    if (opts.sortOrder) params.set('sortOrder', opts.sortOrder);
    const raw = await this.request<{
      totalSize?: number;
      offset?: number;
      extensions?: Array<OpenVsxExtension & { files?: { download?: string }; download?: string }>;
    }>(`/-/search?${params.toString()}`);
    const extensions = (raw.extensions ?? []).map((ext) => ({
      ...ext,
      id: ext.id ?? `${ext.namespace}.${ext.name}`,
      files: ext.files ?? (ext.download ? { download: ext.download } : undefined),
    }));
    return { totalSize: raw.totalSize ?? extensions.length, offset: raw.offset ?? opts.offset ?? 0, extensions };
  }

  getExtension(namespace: string, name: string, version?: string): Promise<OpenVsxExtension> {
    const ns = encodeURIComponent(namespace);
    const nm = encodeURIComponent(name);
    return this.request<OpenVsxExtension>(version ? `/${ns}/${nm}/${encodeURIComponent(version)}` : `/${ns}/${nm}`);
  }

  /** Direct download URL of the VSIX package for a version. Prefers the registry-provided link. */
  async getDownloadUrl(namespace: string, name: string, version?: string): Promise<string> {
    const meta = await this.getExtension(namespace, name, version);
    if (meta.files?.download) return meta.files.download;
    const v = meta.version;
    return `${this.baseUrl}/${encodeURIComponent(namespace)}/${encodeURIComponent(name)}/${encodeURIComponent(v)}/file/${encodeURIComponent(namespace)}.${encodeURIComponent(name)}-${encodeURIComponent(v)}.vsix`;
  }

  /** Download the VSIX bytes. */
  async downloadVsix(namespace: string, name: string, version?: string): Promise<{ bytes: Uint8Array; extension: OpenVsxExtension }> {
    const meta = await this.getExtension(namespace, name, version);
    const v = meta.version;
    const url = meta.files?.download ?? `${this.baseUrl}/${encodeURIComponent(namespace)}/${encodeURIComponent(name)}/${encodeURIComponent(v)}/file/${encodeURIComponent(namespace)}.${encodeURIComponent(name)}-${encodeURIComponent(v)}.vsix`;
    const headers: Record<string, string> = { Accept: '*/*', 'User-Agent': 'Quantz/0.1.0' };
    if (this.clientId) headers['X-Market-Client-Id'] = this.clientId;
    const response = await this.fetchFn(url, { method: 'GET', headers });
    if (!response.ok) throw new OpenVsxError(`Failed to download ${namespace}.${name} (${response.status})`, response.status);
    let bytes: Uint8Array;
    if (response.arrayBuffer) bytes = new Uint8Array(await response.arrayBuffer());
    else {
      // Fallback for minimal fetch mocks: base64 text body.
      const text = await response.text();
      const bin = atob(text);
      bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    }
    return { bytes, extension: meta };
  }
}
