/** Hugging Face Hub API client (models search, repository details, GGUF file discovery). */
import { huggingFaceResolveUrl } from './planner';
import {
  detectQuantization,
  isGgufFilename,
  isMmproj,
  isSplitGguf,
  parseParameterCount,
  sortGgufFiles,
} from './gguf';
import type {
  FetchLike,
  GatedState,
  GgufFile,
  HfModelDetail,
  HfModelSummary,
  ModelsSearchResult,
  SearchModelsParams,
} from './types';

export const HF_BASE_URL = 'https://huggingface.co';

export class HuggingFaceError extends Error {
  status?: number;
  url?: string;
  constructor(message: string, opts: { status?: number; url?: string } = {}) {
    super(message);
    this.name = 'HuggingFaceError';
    this.status = opts.status;
    this.url = opts.url;
  }
}

export interface HuggingFaceClientOptions {
  /** Override the API origin (for tests or proxies). Defaults to https://huggingface.co. */
  baseUrl?: string;
  /** Optional Hugging Face access token. Not required for public ungated models. */
  token?: string;
  /** Injectable fetch implementation. */
  fetch?: FetchLike;
  /** Timeout per request. Defaults to 20000 ms. */
  timeoutMs?: number;
}

const REPO_ID_RE = /^[\w.-]+\/[\w.-]+$/;

export function isValidRepoId(repoId: string): boolean {
  return REPO_ID_RE.test(repoId);
}

function defaultFetch(input: string, init?: { method?: string; headers?: Record<string, string>; signal?: AbortSignal }): Promise<Response> {
  return fetch(input, init);
}

function normalizeGated(value: unknown): GatedState {
  if (value === false || value === undefined || value === null) return false;
  if (value === true) return true;
  if (value === 'auto' || value === 'manual') return value;
  if (typeof value === 'string' && value.length > 0) return 'manual';
  return false;
}

function normalizeLicense(raw: Record<string, unknown>): string | undefined {
  const cardData = raw.cardData as Record<string, unknown> | undefined;
  if (cardData && typeof cardData.license === 'string' && cardData.license) return cardData.license;
  const tags = Array.isArray(raw.tags) ? (raw.tags as string[]) : [];
  const fromTag = tags.find((t) => typeof t === 'string' && t.startsWith('license:'));
  if (fromTag) return fromTag.slice('license:'.length);
  return undefined;
}

function normalizeSiblings(raw: Record<string, unknown>): Array<Record<string, unknown>> {
  return Array.isArray(raw.siblings) ? (raw.siblings as Array<Record<string, unknown>>) : [];
}

function normalizeSummary(raw: Record<string, unknown>): HfModelSummary {
  const id = String(raw.id ?? raw.modelId ?? '');
  const siblings = normalizeSiblings(raw);
  const ggufSiblings = siblings.filter((s) => isGgufFilename(String(s.rfilename ?? '')));
  const ggufMeta = raw.gguf as Record<string, unknown> | undefined;
  const params = parseParameterCount(id);
  return {
    id,
    author: typeof raw.author === 'string' ? raw.author : id.includes('/') ? id.split('/')[0] : undefined,
    downloads: typeof raw.downloads === 'number' ? raw.downloads : 0,
    likes: typeof raw.likes === 'number' ? raw.likes : 0,
    gated: normalizeGated(raw.gated),
    pipelineTag: typeof raw.pipeline_tag === 'string' ? raw.pipeline_tag : undefined,
    tags: Array.isArray(raw.tags) ? (raw.tags as string[]).filter((t) => typeof t === 'string') : [],
    license: normalizeLicense(raw),
    lastModified: typeof raw.lastModified === 'string' ? raw.lastModified : undefined,
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : undefined,
    sha: typeof raw.sha === 'string' ? raw.sha : undefined,
    ggufFilesCount: ggufSiblings.length,
    parametersBillion: params.parametersBillion,
    parametersLabel: params.label,
    contextLength: ggufMeta && typeof ggufMeta.contextLength === 'number' ? ggufMeta.contextLength : typeof ggufMeta?.context_length === 'number' ? (ggufMeta.context_length as number) : undefined,
    architecture: ggufMeta && typeof ggufMeta.architecture === 'string' ? ggufMeta.architecture : undefined,
  };
}

function parseNextCursor(linkHeader: string | null): string | undefined {
  if (!linkHeader) return undefined;
  // <https://huggingface.co/api/models?...&cursor=...&limit=20>; rel="next"
  const nextPart = linkHeader
    .split(',')
    .map((p) => p.trim())
    .find((p) => /rel="?next"?/.test(p));
  if (!nextPart) return undefined;
  const urlMatch = nextPart.match(/<([^>]+)>/);
  if (!urlMatch) return undefined;
  try {
    const url = new URL(urlMatch[1]);
    return url.searchParams.get('cursor') ?? undefined;
  } catch {
    const m = nextPart.match(/[?&]cursor=([^&>]+)/);
    return m ? decodeURIComponent(m[1]) : undefined;
  }
}

function normalizeGgufFile(
  repoId: string,
  sibling: Record<string, unknown>,
  meta: { contextLength?: number; architecture?: string },
): GgufFile | null {
  const filename = String(sibling.rfilename ?? '');
  if (!isGgufFilename(filename)) return null;
  const lfs = (sibling.lfs ?? undefined) as Record<string, unknown> | undefined;
  const rawSize = typeof lfs?.size === 'number' ? lfs.size : typeof sibling.size === 'number' ? sibling.size : 0;
  const sha256 = typeof lfs?.sha256 === 'string' ? lfs.sha256 : typeof sibling.sha256 === 'string' ? sibling.sha256 : undefined;
  const params = parseParameterCount(filename);
  return {
    filename,
    sizeBytes: rawSize,
    sha256,
    quantization: detectQuantization(filename),
    split: isSplitGguf(filename),
    mmproj: isMmproj(filename),
    parametersBillion: params.parametersBillion,
    parametersLabel: params.label,
    contextLength: meta.contextLength,
    architecture: meta.architecture,
    downloadUrl: huggingFaceResolveUrl(repoId, filename),
  };
}

export class HuggingFaceClient {
  readonly baseUrl: string;
  private readonly token?: string;
  private readonly fetchImpl: FetchLike;
  private readonly timeoutMs: number;

  constructor(options: HuggingFaceClientOptions = {}) {
    this.baseUrl = (options.baseUrl ?? HF_BASE_URL).replace(/\/+$/, '');
    this.token = options.token;
    this.fetchImpl = options.fetch ?? defaultFetch;
    this.timeoutMs = options.timeoutMs ?? 20_000;
  }

  private headers(extra: Record<string, string> = {}): Record<string, string> {
    const headers: Record<string, string> = { Accept: 'application/json', ...extra };
    if (this.token) headers.Authorization = `Bearer ${this.token}`;
    return headers;
  }

  private async request(url: string, accept = 'application/json', externalSignal?: AbortSignal): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error('Request timed out')), this.timeoutMs);
    const onAbort = () => controller.abort(externalSignal?.reason);
    externalSignal?.addEventListener('abort', onAbort, { once: true });
    try {
      return await this.fetchImpl(url, {
        method: 'GET',
        headers: this.headers({ Accept: accept }),
        signal: controller.signal,
      });
    } catch (error) {
      if (externalSignal?.aborted) throw error;
      const message = error instanceof Error ? error.message : String(error);
      throw new HuggingFaceError(`Could not reach Hugging Face: ${message}`, { url });
    } finally {
      clearTimeout(timer);
      externalSignal?.removeEventListener('abort', onAbort);
    }
  }

  private async getJson(url: string, signal?: AbortSignal): Promise<unknown> {
    const res = await this.request(url, 'application/json', signal);
    if (!res.ok) {
      throw new HuggingFaceError(await describeHttpError(res, url), { status: res.status, url });
    }
    try {
      return await res.json();
    } catch {
      throw new HuggingFaceError('Hugging Face returned an invalid JSON response.', { status: res.status, url });
    }
  }

  /** Search models on the Hugging Face Hub. Defaults to GGUF repositories, most downloaded first. */
  async searchModels(params: SearchModelsParams = {}, signal?: AbortSignal): Promise<ModelsSearchResult> {
    const search = new URLSearchParams();
    if (params.query?.trim()) search.set('search', params.query.trim());
    if (params.ggufOnly !== false) search.set('filter', 'gguf');
    if (params.pipelineTag) search.set('pipeline_tag', params.pipelineTag);
    if (params.author) search.set('author', params.author);
    search.set('sort', params.sort ?? 'downloads');
    search.set('direction', '-1');
    search.set('limit', String(Math.min(100, Math.max(1, params.limit ?? 20))));
    search.set('full', 'true');
    if (params.cursor) search.set('cursor', params.cursor);
    const url = `${this.baseUrl}/api/models?${search.toString()}`;

    const res = await this.request(url, 'application/json', signal);
    if (!res.ok) {
      throw new HuggingFaceError(await describeHttpError(res, url), { status: res.status, url });
    }
    let raw: unknown;
    try {
      raw = await res.json();
    } catch {
      throw new HuggingFaceError('Hugging Face returned an invalid JSON response.', { status: res.status, url });
    }
    if (!Array.isArray(raw)) {
      throw new HuggingFaceError('Unexpected search response from Hugging Face.', { status: res.status, url });
    }
    const includeGated = params.includeGated === true;
    const models = (raw as Array<Record<string, unknown>>)
      .map(normalizeSummary)
      .filter((m) => m.id && (includeGated || m.gated === false));
    return { models, nextCursor: parseNextCursor(res.headers.get('link')), url };
  }

  /** Fetch repository details, including every GGUF file with sizes and LFS SHA-256 hashes. */
  async getModel(repoId: string, signal?: AbortSignal): Promise<HfModelDetail> {
    if (!isValidRepoId(repoId)) throw new HuggingFaceError(`Invalid repository id: ${repoId}`);
    const url = `${this.baseUrl}/api/models/${repoId}?blobs=true`;
    const raw = (await this.getJson(url, signal)) as Record<string, unknown>;
    const summary = normalizeSummary(raw);
    const cardData = (raw.cardData ?? {}) as Record<string, unknown>;
    const ggufMeta = (raw.gguf ?? {}) as Record<string, unknown>;
    const contextLength =
      typeof ggufMeta.context_length === 'number'
        ? ggufMeta.context_length
        : typeof ggufMeta.contextLength === 'number'
          ? (ggufMeta.contextLength as number)
          : undefined;
    const architecture = typeof ggufMeta.architecture === 'string' ? ggufMeta.architecture : undefined;

    const files = normalizeSiblings(raw)
      .map((s) => normalizeGgufFile(repoId, s, { contextLength, architecture }))
      .filter((f): f is GgufFile => f !== null);
    const sorted = sortGgufFiles(files);

    const baseModelRaw = cardData.base_model ?? cardData.baseModel;
    const baseModel = Array.isArray(baseModelRaw)
      ? (baseModelRaw as unknown[]).map(String)
      : typeof baseModelRaw === 'string'
        ? [baseModelRaw]
        : undefined;

    return {
      ...summary,
      license: typeof cardData.license === 'string' ? cardData.license : summary.license,
      licenseName: typeof cardData.license_name === 'string' ? cardData.license_name : undefined,
      licenseLink: typeof cardData.license_link === 'string' ? cardData.license_link : undefined,
      baseModel,
      quantizedBy: typeof cardData.quantized_by === 'string' ? cardData.quantized_by : undefined,
      description:
        typeof cardData.model_name === 'string'
          ? cardData.model_name
          : typeof raw.description === 'string'
            ? raw.description
            : undefined,
      tags: summary.tags,
      files: sorted,
      hasChatTemplate: typeof ggufMeta.chat_template === 'string' && ggufMeta.chat_template.length > 0,
    };
  }

  /** List GGUF files for a repository, ordered by usefulness (single-file models, preferred quantization first). */
  async listGgufFiles(repoId: string, signal?: AbortSignal): Promise<GgufFile[]> {
    return (await this.getModel(repoId, signal)).files;
  }

  /** Return the exact GGUF file entry (size + SHA-256) for a filename. */
  async resolveFile(repoId: string, filename: string, signal?: AbortSignal): Promise<GgufFile | undefined> {
    const files = await this.listGgufFiles(repoId, signal);
    return files.find((f) => f.filename === filename);
  }

  /** Fetch the model card (README.md) as Markdown. Returns an empty string when no card exists. */
  async getModelCard(repoId: string, signal?: AbortSignal): Promise<string> {
    if (!isValidRepoId(repoId)) throw new HuggingFaceError(`Invalid repository id: ${repoId}`);
    const url = `${this.baseUrl}/${repoId}/raw/main/README.md`;
    const res = await this.request(url, 'text/plain', signal);
    if (res.status === 404) return '';
    if (!res.ok) throw new HuggingFaceError(await describeHttpError(res, url), { status: res.status, url });
    return await res.text();
  }

  /** Download URL for a file inside a repository. */
  downloadUrl(repoId: string, filename: string, revision = 'main'): string {
    return huggingFaceResolveUrl(repoId, filename, revision);
  }
}

async function describeHttpError(res: Response, url: string): Promise<string> {
  let detail = '';
  try {
    const text = await res.text();
    try {
      const parsed = JSON.parse(text) as { error?: string; message?: string };
      detail = parsed.error ?? parsed.message ?? '';
    } catch {
      detail = text.slice(0, 200);
    }
  } catch {
    // ignore body read errors
  }
  if (res.status === 401 || res.status === 403) {
    return `Hugging Face refused the request (${res.status}). The model may be gated or need an access token.${detail ? ` ${detail}` : ''}`;
  }
  if (res.status === 404) {
    return `Hugging Face repository or file not found (${url.replace(HF_BASE_URL, '')}).`;
  }
  if (res.status === 429) {
    return 'Hugging Face rate limit reached. Wait a moment and try again.';
  }
  return `Hugging Face request failed (${res.status} ${res.statusText})${detail ? `: ${detail}` : ''}.`;
}

/** Shared client using the public API and global fetch. */
export const huggingFace = new HuggingFaceClient();

export function searchHuggingFaceModels(params: SearchModelsParams = {}, signal?: AbortSignal): Promise<ModelsSearchResult> {
  return huggingFace.searchModels(params, signal);
}

export function getHuggingFaceModel(repoId: string, signal?: AbortSignal): Promise<HfModelDetail> {
  return huggingFace.getModel(repoId, signal);
}

export function getGgufFiles(repoId: string, signal?: AbortSignal): Promise<GgufFile[]> {
  return huggingFace.listGgufFiles(repoId, signal);
}

export function getModelCard(repoId: string, signal?: AbortSignal): Promise<string> {
  return huggingFace.getModelCard(repoId, signal);
}

export function huggingFaceDownloadUrl(repoId: string, filename: string, revision = 'main'): string {
  return huggingFaceResolveUrl(repoId, filename, revision);
}
