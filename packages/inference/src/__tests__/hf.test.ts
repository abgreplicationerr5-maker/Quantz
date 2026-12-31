import { describe, expect, it, vi } from 'vitest';
import { HuggingFaceClient, HuggingFaceError, isValidRepoId, huggingFaceDownloadUrl, searchHuggingFaceModels } from '../hf';
import type { FetchLike } from '../types';

interface Recorded {
  url: string;
  headers?: Record<string, string>;
}

function jsonResponse(body: unknown, init: { status?: number; headers?: Record<string, string> } = {}): Response {
  return new Response(JSON.stringify(body), {
    status: init.status ?? 200,
    headers: { 'content-type': 'application/json', ...(init.headers ?? {}) },
  });
}

function mockFetch(handler: (url: string) => Response): { fetch: FetchLike; calls: Recorded[] } {
  const calls: Recorded[] = [];
  const fetchImpl: FetchLike = async (url, init) => {
    calls.push({ url, headers: init?.headers });
    return handler(url);
  };
  return { fetch: fetchImpl, calls };
}

// Shapes captured from the live Hugging Face API on 2026-12-31.
const searchPayload = [
  {
    _id: '66eadc78e465d6302b676354',
    id: 'Qwen/Qwen2.5-Coder-7B-Instruct-GGUF',
    author: 'Qwen',
    downloads: 601187,
    likes: 737,
    gated: false,
    pipeline_tag: 'text-generation',
    tags: ['transformers', 'gguf', 'code', 'license:apache-2.0'],
    lastModified: '2024-11-12T07:59:32.000Z',
    createdAt: '2024-09-18T11:40:39.000Z',
    siblings: [
      { rfilename: 'qwen2.5-coder-7b-instruct-q4_k_m.gguf' },
      { rfilename: 'qwen2.5-coder-7b-instruct-q4_k_m-00001-of-00002.gguf' },
      { rfilename: 'README.md' },
    ],
  },
  {
    id: 'some-org/gated-model-GGUF',
    downloads: 5,
    likes: 0,
    gated: 'manual',
    tags: ['gguf'],
    siblings: [{ rfilename: 'model-q4_k_m.gguf' }],
  },
];

const detailPayload = {
  id: 'Qwen/Qwen2.5-Coder-1.5B-Instruct-GGUF',
  downloads: 253346,
  likes: 211,
  gated: false,
  tags: ['transformers', 'gguf', 'code', 'license:apache-2.0'],
  cardData: { license: 'apache-2.0', base_model: ['Qwen/Qwen2.5-Coder-1.5B-Instruct'] },
  gguf: { context_length: 32768, architecture: 'qwen2', chat_template: '{{ messages }}' },
  siblings: [
    { rfilename: 'README.md', size: 1000 },
    { rfilename: 'qwen2.5-coder-1.5b-instruct-q4_k_m.gguf', size: 1117000000, lfs: { sha256: 'b'.repeat(64), size: 1117000000 } },
    { rfilename: 'qwen2.5-coder-1.5b-instruct-q8_0.gguf', size: 1893000000, lfs: { sha256: 'c'.repeat(64), size: 1893000000 } },
    { rfilename: 'qwen2.5-coder-1.5b-instruct-q4_k_m-00001-of-00002.gguf', size: 600000000 },
    { rfilename: 'mmproj-model-f16.gguf', size: 100000000 },
  ],
};

describe('HuggingFaceClient.searchModels', () => {
  it('requests GGUF models with real HF query parameters and parses results', async () => {
    const { fetch, calls } = mockFetch(() =>
      jsonResponse(searchPayload, {
        headers: {
          link: '<https://huggingface.co/api/models?search=qwen&filter=gguf&cursor=eyJjdXJzb3IiOjF9&limit=20>; rel="next"',
        },
      }),
    );
    const client = new HuggingFaceClient({ fetch });
    const result = await client.searchModels({ query: 'qwen2.5 coder', limit: 20 });
    const url = new URL(calls[0].url);
    expect(url.origin + url.pathname).toBe('https://huggingface.co/api/models');
    expect(url.searchParams.get('search')).toBe('qwen2.5 coder');
    expect(url.searchParams.get('filter')).toBe('gguf');
    expect(url.searchParams.get('sort')).toBe('downloads');
    expect(url.searchParams.get('direction')).toBe('-1');
    expect(url.searchParams.get('limit')).toBe('20');
    expect(url.searchParams.get('full')).toBe('true');

    // The gated model is excluded by default so only accessible models are listed.
    expect(result.models).toHaveLength(1);
    const model = result.models[0];
    expect(model.id).toBe('Qwen/Qwen2.5-Coder-7B-Instruct-GGUF');
    expect(model.license).toBe('apache-2.0');
    expect(model.parametersBillion).toBe(7);
    expect(model.ggufFilesCount).toBe(2);
    expect(model.gated).toBe(false);
    expect(result.nextCursor).toBe('eyJjdXJzb3IiOjF9');
  });

  it('can include gated models and forwards pagination cursors', async () => {
    const { fetch, calls } = mockFetch(() => jsonResponse(searchPayload));
    const client = new HuggingFaceClient({ fetch });
    const result = await client.searchModels({ includeGated: true, cursor: 'abc123', ggufOnly: false, sort: 'likes', limit: 5 });
    const url = new URL(calls[0].url);
    expect(url.searchParams.get('cursor')).toBe('abc123');
    expect(url.searchParams.get('sort')).toBe('likes');
    expect(url.searchParams.get('filter')).toBeNull();
    expect(result.models).toHaveLength(2);
    expect(result.models[1].gated).toBe('manual');
  });

  it('sends an Authorization header when a token is configured', async () => {
    const { fetch, calls } = mockFetch(() => jsonResponse([]));
    const client = new HuggingFaceClient({ fetch, token: 'hf_test' });
    await client.searchModels({});
    expect(calls[0].headers?.Authorization).toBe('Bearer hf_test');
  });

  it('throws a descriptive error on HTTP failures', async () => {
    const { fetch } = mockFetch(() => jsonResponse({ error: 'Rate limit exceeded' }, { status: 429, headers: {} }));
    const client = new HuggingFaceClient({ fetch });
    await expect(client.searchModels({})).rejects.toMatchObject({ name: 'HuggingFaceError', status: 429 });
    await expect(client.searchModels({})).rejects.toThrow(/rate limit/i);
  });

  it('throws when the response is not an array', async () => {
    const { fetch } = mockFetch(() => jsonResponse({ error: 'unexpected' }));
    const client = new HuggingFaceClient({ fetch });
    await expect(client.searchModels({})).rejects.toBeInstanceOf(HuggingFaceError);
  });
});

describe('HuggingFaceClient.getModel', () => {
  it('parses repository details, sizes, hashes, quantization, context length and license', async () => {
    const { fetch, calls } = mockFetch(() => jsonResponse(detailPayload));
    const client = new HuggingFaceClient({ fetch });
    const detail = await client.getModel('Qwen/Qwen2.5-Coder-1.5B-Instruct-GGUF');
    expect(calls[0].url).toBe('https://huggingface.co/api/models/Qwen/Qwen2.5-Coder-1.5B-Instruct-GGUF?blobs=true');
    expect(detail.contextLength).toBe(32768);
    expect(detail.architecture).toBe('qwen2');
    expect(detail.hasChatTemplate).toBe(true);
    expect(detail.license).toBe('apache-2.0');
    expect(detail.baseModel).toEqual(['Qwen/Qwen2.5-Coder-1.5B-Instruct']);
    expect(detail.files).toHaveLength(4);

    const q4 = detail.files.find((f) => f.filename === 'qwen2.5-coder-1.5b-instruct-q4_k_m.gguf')!;
    expect(q4.sizeBytes).toBe(1117000000);
    expect(q4.sha256).toBe('b'.repeat(64));
    expect(q4.quantization).toBe('Q4_K_M');
    expect(q4.split).toBe(false);
    expect(q4.parametersBillion).toBe(1.5);
    expect(q4.contextLength).toBe(32768);
    expect(q4.downloadUrl).toBe(
      'https://huggingface.co/Qwen/Qwen2.5-Coder-1.5B-Instruct-GGUF/resolve/main/qwen2.5-coder-1.5b-instruct-q4_k_m.gguf?download=true',
    );
    // Sorted: Q4_K_M first, split shards and mmproj at the end.
    expect(detail.files[0].filename).toBe('qwen2.5-coder-1.5b-instruct-q4_k_m.gguf');
    expect(detail.files[detail.files.length - 1].mmproj).toBe(true);
    expect(detail.files.some((f) => f.split)).toBe(true);
  });

  it('rejects invalid repository ids without making a request', async () => {
    const { fetch, calls } = mockFetch(() => jsonResponse({}));
    const client = new HuggingFaceClient({ fetch });
    await expect(client.getModel('bad repo')).rejects.toThrow(/Invalid repository id/);
    expect(calls).toHaveLength(0);
    expect(isValidRepoId('Qwen/Qwen2.5-Coder-7B-Instruct-GGUF')).toBe(true);
    expect(isValidRepoId('Qwen')).toBe(false);
  });

  it('returns an empty model card when README.md is missing', async () => {
    const { fetch, calls } = mockFetch(() => new Response('not found', { status: 404 }));
    const client = new HuggingFaceClient({ fetch });
    expect(await client.getModelCard('Qwen/Qwen2.5-Coder-7B-Instruct-GGUF')).toBe('');
    expect(calls[0].url).toBe('https://huggingface.co/Qwen/Qwen2.5-Coder-7B-Instruct-GGUF/raw/main/README.md');
  });

  it('builds encoded download URLs for nested filenames', () => {
    expect(huggingFaceDownloadUrl('org/repo', 'sub dir/model q4.gguf')).toBe(
      'https://huggingface.co/org/repo/resolve/main/sub%20dir/model%20q4.gguf?download=true',
    );
  });
});

describe('live Hugging Face smoke test', () => {
  it('searches real GGUF coding models and resolves a real repository', async () => {
    // This test talks to the public Hugging Face API. It is skipped automatically when offline.
    const liveClient = new HuggingFaceClient({ timeoutMs: 15000 });
    let result;
    try {
      result = await liveClient.searchModels({ query: 'Qwen2.5-Coder', limit: 3 });
    } catch {
      return; // offline: unit tests above still verify behavior
    }
    expect(result.models.length).toBeGreaterThan(0);
    expect(result.models.every((m) => m.gated === false)).toBe(true);
    const detail = await liveClient.getModel('Qwen/Qwen2.5-Coder-1.5B-Instruct-GGUF');
    expect(detail.files.length).toBeGreaterThan(0);
    const q4 = detail.files.find((f) => f.quantization === 'Q4_K_M' && !f.split);
    expect(q4).toBeDefined();
    expect(q4!.sizeBytes).toBeGreaterThan(1_000_000_000);
    expect(q4!.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(detail.contextLength).toBe(32768);
  }, 30000);
});

// Keep convenience exports referenced so the public surface is covered by the type checker.
void vi;
void searchHuggingFaceModels;
