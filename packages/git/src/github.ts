/**
 * GitHub REST API client used by the editor's Source Control panel and the autonomous PR workflow.
 * Every Quantz user connects their own GitHub account (OAuth or a personal access token).
 */
import { decodeBase64Utf8, encodeBase64Utf8 } from './base64';

export const GITHUB_API_BASE = 'https://api.github.com';

export type FetchLike = (input: string, init?: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<ResponseLike>;

export interface ResponseLike {
  ok: boolean;
  status: number;
  headers: { get(name: string): string | null };
  text(): Promise<string>;
}

export class GitHubError extends Error {
  status: number;
  documentationUrl?: string;
  rateLimitRemaining?: number;
  rateLimitReset?: number;
  retryAfterSeconds?: number;

  constructor(message: string, status: number, meta: { documentationUrl?: string; rateLimitRemaining?: number; rateLimitReset?: number; retryAfterSeconds?: number } = {}) {
    super(message);
    this.name = 'GitHubError';
    this.status = status;
    this.documentationUrl = meta.documentationUrl;
    this.rateLimitRemaining = meta.rateLimitRemaining;
    this.rateLimitReset = meta.rateLimitReset;
    this.retryAfterSeconds = meta.retryAfterSeconds;
  }

  get isRateLimit(): boolean {
    return this.status === 429 || (this.status === 403 && this.rateLimitRemaining === 0);
  }
}

export interface GitHubClientOptions {
  token?: string;
  baseUrl?: string;
  fetch?: FetchLike;
  userAgent?: string;
  /** Optional AbortSignal applied to every request. */
  signal?: AbortSignal;
}

export interface GitHubUser {
  login: string;
  id: number;
  name: string | null;
  avatar_url: string;
  html_url: string;
  email?: string | null;
}

export interface GitHubRepo {
  id: number;
  name: string;
  full_name: string;
  owner: { login: string; avatar_url?: string };
  private: boolean;
  fork?: boolean;
  description: string | null;
  default_branch: string;
  html_url: string;
  clone_url: string;
  ssh_url?: string;
  language?: string | null;
  stargazers_count?: number;
  open_issues_count?: number;
  pushed_at?: string | null;
  updated_at?: string | null;
}

export interface GitHubBranch {
  name: string;
  commit: { sha: string; url?: string };
  protected?: boolean;
}

export interface GitHubCommitListItem {
  sha: string;
  commit: {
    message: string;
    author: { name: string; email: string; date: string } | null;
    committer?: { name: string; email: string; date: string } | null;
  };
  author?: { login: string; avatar_url?: string } | null;
  html_url?: string;
}

export interface GitHubContentEntry {
  type: 'file' | 'dir' | 'symlink' | 'submodule';
  name: string;
  path: string;
  sha: string;
  size: number;
  download_url?: string | null;
}

export interface GitHubFileContent {
  type: 'file';
  name: string;
  path: string;
  sha: string;
  size: number;
  /** Decoded UTF-8 text. */
  content: string;
  /** True when the file contains bytes that are not valid UTF-8 (best effort). */
  binary: boolean;
}

export interface GitHubPullRequest {
  number: number;
  title: string;
  body: string | null;
  state: 'open' | 'closed';
  draft?: boolean;
  merged?: boolean;
  html_url: string;
  head: { ref: string; sha: string; label?: string };
  base: { ref: string; sha: string };
  user: { login: string; avatar_url?: string } | null;
  created_at: string;
  updated_at: string;
  mergeable?: boolean | null;
  mergeable_state?: string;
  comments?: number;
  commits?: number;
  additions?: number;
  deletions?: number;
  changed_files?: number;
}

export interface GitHubIssue {
  number: number;
  title: string;
  body: string | null;
  state: 'open' | 'closed';
  html_url: string;
  labels: Array<{ name: string; color?: string } | string>;
  user: { login: string; avatar_url?: string } | null;
  created_at: string;
  updated_at: string;
  pull_request?: unknown;
}

export interface GitHubWorkflowRun {
  id: number;
  name: string | null;
  display_title?: string;
  head_branch: string | null;
  head_sha: string;
  status: string | null;
  conclusion: string | null;
  event: string;
  html_url: string;
  created_at: string;
  updated_at: string;
  run_number?: number;
}

export interface GitHubReleaseAsset {
  id: number;
  name: string;
  size: number;
  content_type: string;
  browser_download_url: string;
  download_count?: number;
}

export interface GitHubRelease {
  id: number;
  tag_name: string;
  name: string | null;
  body: string | null;
  draft: boolean;
  prerelease: boolean;
  html_url: string;
  published_at: string | null;
  created_at: string;
  assets: GitHubReleaseAsset[];
}

export interface GitHubReviewComment {
  path: string;
  line?: number;
  side?: 'LEFT' | 'RIGHT';
  body: string;
}

export type GitHubContentResult = GitHubFileContent | { type: 'dir'; entries: GitHubContentEntry[] };

export interface ParsedRepoUrl {
  owner: string;
  repo: string;
}

/** Accepts https://github.com/owner/repo(.git), git@github.com:owner/repo.git and owner/repo. */
export function parseRepoUrl(input: string): ParsedRepoUrl | null {
  const text = input.trim();
  if (!text) return null;
  const clean = (owner: string, repo: string): ParsedRepoUrl | null => {
    const r = repo.replace(/\.git$/i, '');
    if (!/^[A-Za-z0-9_.-]+$/.test(owner) || !/^[A-Za-z0-9_.-]+$/.test(r)) return null;
    return { owner, repo: r };
  };
  let m = /^(?:https?:\/\/)?(?:www\.)?github\.com\/([^/\s]+)\/([^/\s#?]+)/i.exec(text);
  if (m) return clean(m[1], m[2]);
  m = /^git@github\.com:([^/\s]+)\/([^/\s]+?)(?:\.git)?$/i.exec(text);
  if (m) return clean(m[1], m[2]);
  m = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/.exec(text);
  if (m) return clean(m[1], m[2]);
  return null;
}

/** Decode a GitHub file payload; GitHub returns base64 with embedded newlines. */
export function decodeGitHubFile(content: string): { text: string; binary: boolean } {
  const text = decodeBase64Utf8(content);
  // U+FFFD replacement characters indicate invalid UTF-8 (NUL bytes also mark binary files).
  const binary = text.includes('\u0000') || text.includes('\uFFFD');
  return { text, binary };
}

type Query = Record<string, string | number | boolean | undefined | null>;

function buildQuery(query?: Query): string {
  if (!query) return '';
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null || value === '') continue;
    params.set(key, String(value));
  }
  const s = params.toString();
  return s ? `?${s}` : '';
}

function encodePath(path: string): string {
  return path
    .split('/')
    .filter((part) => part.length > 0)
    .map((part) => encodeURIComponent(part))
    .join('/');
}

export class GitHubClient {
  private token: string;
  private baseUrl: string;
  private fetchFn: FetchLike;
  private userAgent: string;
  private signal?: AbortSignal;

  constructor(options: GitHubClientOptions = {}) {
    this.token = options.token ?? '';
    this.baseUrl = (options.baseUrl ?? GITHUB_API_BASE).replace(/\/+$/, '');
    const globalFetch = (globalThis as { fetch?: unknown }).fetch as FetchLike | undefined;
    if (options.fetch) this.fetchFn = options.fetch;
    else if (globalFetch) this.fetchFn = (input, init) => globalFetch(input, init) as unknown as Promise<ResponseLike>;
    else throw new Error('No fetch implementation available');
    this.userAgent = options.userAgent ?? 'Quantz/0.1.0';
    this.signal = options.signal;
  }

  private async request<T>(method: string, path: string, opts: { query?: Query; body?: unknown; absoluteUrl?: string; expectNoContent?: boolean } = {}): Promise<T> {
    const url = opts.absoluteUrl ?? `${this.baseUrl}${path}${buildQuery(opts.query)}`;
    const headers: Record<string, string> = {
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': this.userAgent,
    };
    if (this.token) headers.Authorization = `Bearer ${this.token}`;
    if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
    const response = await this.fetchFn(url, {
      method,
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      signal: this.signal,
    });
    const raw = await response.text();
    if (!response.ok) {
      let message = raw || `GitHub request failed with ${response.status}`;
      let documentationUrl: string | undefined;
      try {
        const parsed = JSON.parse(raw) as { message?: string; documentation_url?: string; errors?: Array<{ message?: string }> };
        if (parsed.message) message = parsed.message;
        documentationUrl = parsed.documentation_url;
        if (parsed.errors?.length) {
          message += ` (${parsed.errors.map((e) => e.message).filter(Boolean).join('; ')})`;
        }
      } catch {
        // Keep raw text.
      }
      const remaining = response.headers.get('x-ratelimit-remaining');
      const reset = response.headers.get('x-ratelimit-reset');
      const retryAfter = response.headers.get('retry-after');
      if (response.status === 404) message = `${message} (HTTP 404)`;
      throw new GitHubError(message, response.status, {
        documentationUrl,
        rateLimitRemaining: remaining != null ? Number(remaining) : undefined,
        rateLimitReset: reset != null ? Number(reset) : undefined,
        retryAfterSeconds: retryAfter != null ? Number(retryAfter) : undefined,
      });
    }
    if (response.status === 204 || opts.expectNoContent || raw.trim() === '') return undefined as T;
    return JSON.parse(raw) as T;
  }

  /* ------------------------------ Account ------------------------------ */

  getUser(): Promise<GitHubUser> {
    return this.request<GitHubUser>('GET', '/user');
  }

  async listRepos(opts: { affiliation?: string; visibility?: 'all' | 'public' | 'private'; sort?: 'created' | 'updated' | 'pushed' | 'full_name'; perPage?: number; page?: number; type?: 'all' | 'owner' | 'public' | 'private' | 'member' } = {}): Promise<GitHubRepo[]> {
    return this.request<GitHubRepo[]>('GET', '/user/repos', {
      query: {
        affiliation: opts.affiliation,
        visibility: opts.visibility,
        sort: opts.sort ?? 'updated',
        per_page: opts.perPage ?? 30,
        page: opts.page ?? 1,
        type: opts.type,
      },
    });
  }

  searchRepositories(query: string, opts: { perPage?: number; page?: number; sort?: 'stars' | 'forks' | 'help-wanted-issues' | 'updated'; order?: 'asc' | 'desc' } = {}): Promise<{ total_count: number; items: GitHubRepo[] }> {
    return this.request('GET', '/search/repositories', { query: { q: query, per_page: opts.perPage ?? 20, page: opts.page ?? 1, sort: opts.sort, order: opts.order } });
  }

  getRepo(owner: string, repo: string): Promise<GitHubRepo> {
    return this.request<GitHubRepo>('GET', `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`);
  }

  createRepo(input: { name: string; description?: string; private?: boolean; autoInit?: boolean; homepage?: string; gitignoreTemplate?: string; licenseTemplate?: string }): Promise<GitHubRepo> {
    return this.request<GitHubRepo>('POST', '/user/repos', {
      body: {
        name: input.name,
        description: input.description,
        private: input.private ?? false,
        auto_init: input.autoInit ?? false,
        homepage: input.homepage,
        gitignore_template: input.gitignoreTemplate,
        license_template: input.licenseTemplate,
      },
    });
  }

  /* ------------------------------ Branches / refs ------------------------------ */

  listBranches(owner: string, repo: string, opts: { perPage?: number; page?: number } = {}): Promise<GitHubBranch[]> {
    return this.request('GET', `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/branches`, { query: { per_page: opts.perPage ?? 30, page: opts.page ?? 1 } });
  }

  getBranch(owner: string, repo: string, branch: string): Promise<GitHubBranch> {
    return this.request('GET', `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/branches/${encodePath(branch)}`);
  }

  /** Create a branch from a source branch (default: repository default branch). */
  async createBranch(owner: string, repo: string, name: string, opts: { fromBranch?: string; fromSha?: string } = {}): Promise<{ ref: string; sha: string }> {
    let sha = opts.fromSha;
    if (!sha) {
      const base = opts.fromBranch ?? (await this.getRepo(owner, repo)).default_branch;
      sha = (await this.getBranch(owner, repo, base)).commit.sha;
    }
    const created = await this.request<{ ref: string; object: { sha: string } }>('POST', `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/refs`, {
      body: { ref: `refs/heads/${name}`, sha },
    });
    return { ref: created.ref, sha: created.object.sha };
  }

  /* ------------------------------ Contents ------------------------------ */

  async getContent(owner: string, repo: string, path: string, ref?: string): Promise<GitHubContentResult> {
    const clean = path.replace(/^\/+/, '');
    const url = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents${clean ? `/${encodePath(clean)}` : ''}`;
    const data = await this.request<GitHubContentEntry | GitHubContentEntry[] | (GitHubContentEntry & { content?: string; encoding?: string })>('GET', url, { query: { ref } });
    if (Array.isArray(data)) {
      return { type: 'dir', entries: data.map((e) => ({ type: e.type, name: e.name, path: e.path, sha: e.sha, size: e.size, download_url: e.download_url })) };
    }
    const entry = data as GitHubContentEntry & { content?: string; encoding?: string };
    if (entry.type !== 'file') {
      throw new GitHubError(`Unsupported content type: ${entry.type}`, 422);
    }
    const decoded = decodeGitHubFile(entry.content ?? '');
    return { type: 'file', name: entry.name, path: entry.path, sha: entry.sha, size: entry.size, content: decoded.text, binary: decoded.binary };
  }

  getFileSha(owner: string, repo: string, path: string, ref?: string): Promise<string | null> {
    return this.getContent(owner, repo, path, ref).then(
      (res) => (res.type === 'file' ? res.sha : null),
      (err: unknown) => {
        if (err instanceof GitHubError && err.status === 404) return null;
        throw err;
      },
    );
  }

  /** Create or update a file. Fetches the existing sha automatically when `sha` is not supplied. */
  async putFile(
    owner: string,
    repo: string,
    path: string,
    input: { message: string; content: string; branch?: string; sha?: string; author?: { name: string; email: string }; committer?: { name: string; email: string } },
  ): Promise<{ content: { path: string; sha: string; html_url?: string }; commit: { sha: string; html_url?: string } }> {
    let sha = input.sha;
    if (sha === undefined) {
      sha = (await this.getFileSha(owner, repo, path, input.branch)) ?? undefined;
    }
    const clean = path.replace(/^\/+/, '');
    return this.request('PUT', `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodePath(clean)}`, {
      body: {
        message: input.message,
        content: encodeBase64Utf8(input.content),
        branch: input.branch,
        sha,
        author: input.author,
        committer: input.committer,
      },
    });
  }

  async deleteFile(owner: string, repo: string, path: string, input: { message: string; sha?: string; branch?: string }): Promise<{ commit: { sha: string } }> {
    let sha = input.sha;
    if (!sha) {
      sha = (await this.getFileSha(owner, repo, path, input.branch)) ?? undefined;
    }
    if (!sha) throw new GitHubError(`File not found: ${path}`, 404);
    const clean = path.replace(/^\/+/, '');
    return this.request('DELETE', `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodePath(clean)}`, {
      body: { message: input.message, sha, branch: input.branch },
    });
  }

  /* ------------------------------ Commits ------------------------------ */

  listCommits(owner: string, repo: string, opts: { sha?: string; path?: string; perPage?: number; page?: number } = {}): Promise<GitHubCommitListItem[]> {
    return this.request('GET', `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/commits`, {
      query: { sha: opts.sha, path: opts.path, per_page: opts.perPage ?? 30, page: opts.page ?? 1 },
    });
  }

  getCommit(owner: string, repo: string, ref: string): Promise<GitHubCommitListItem & { files?: Array<{ filename: string; status: string; additions: number; deletions: number; patch?: string }> }> {
    return this.request('GET', `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/commits/${encodeURIComponent(ref)}`);
  }

  /* ------------------------------ Pull requests ------------------------------ */

  listPullRequests(owner: string, repo: string, opts: { state?: 'open' | 'closed' | 'all'; head?: string; base?: string; perPage?: number; page?: number } = {}): Promise<GitHubPullRequest[]> {
    return this.request('GET', `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls`, {
      query: { state: opts.state ?? 'open', head: opts.head, base: opts.base, per_page: opts.perPage ?? 30, page: opts.page ?? 1 },
    });
  }

  getPullRequest(owner: string, repo: string, number: number): Promise<GitHubPullRequest> {
    return this.request('GET', `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${number}`);
  }

  createPullRequest(owner: string, repo: string, input: { title: string; head: string; base: string; body?: string; draft?: boolean; issue?: number; maintainerCanModify?: boolean }): Promise<GitHubPullRequest> {
    return this.request('POST', `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls`, {
      body: {
        title: input.title,
        head: input.head,
        base: input.base,
        body: input.body,
        draft: input.draft,
        issue: input.issue,
        maintainer_can_modify: input.maintainerCanModify,
      },
    });
  }

  listPullRequestFiles(owner: string, repo: string, number: number, opts: { perPage?: number; page?: number } = {}): Promise<Array<{ filename: string; status: string; additions: number; deletions: number; changes: number; patch?: string; previous_filename?: string }>> {
    return this.request('GET', `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${number}/files`, { query: { per_page: opts.perPage ?? 100, page: opts.page ?? 1 } });
  }

  createPullRequestReview(owner: string, repo: string, number: number, input: { event: 'APPROVE' | 'REQUEST_CHANGES' | 'COMMENT'; body?: string; comments?: GitHubReviewComment[] }): Promise<{ id: number; state: string; html_url?: string }> {
    return this.request('POST', `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${number}/reviews`, {
      body: { event: input.event, body: input.body, comments: input.comments?.map((c) => ({ path: c.path, line: c.line, side: c.side, body: c.body })) },
    });
  }

  /* ------------------------------ Issues ------------------------------ */

  listIssues(owner: string, repo: string, opts: { state?: 'open' | 'closed' | 'all'; labels?: string; perPage?: number; page?: number } = {}): Promise<GitHubIssue[]> {
    return this.request('GET', `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues`, {
      query: { state: opts.state ?? 'open', labels: opts.labels, per_page: opts.perPage ?? 30, page: opts.page ?? 1 },
    });
  }

  getIssue(owner: string, repo: string, number: number): Promise<GitHubIssue> {
    return this.request('GET', `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues/${number}`);
  }

  createIssue(owner: string, repo: string, input: { title: string; body?: string; labels?: string[]; assignees?: string[] }): Promise<GitHubIssue> {
    return this.request('POST', `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues`, { body: input });
  }

  updateIssue(owner: string, repo: string, number: number, input: { title?: string; body?: string; state?: 'open' | 'closed'; labels?: string[]; stateReason?: 'completed' | 'not_planned' | 'reopened' }): Promise<GitHubIssue> {
    return this.request('PATCH', `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues/${number}`, {
      body: { title: input.title, body: input.body, state: input.state, labels: input.labels, state_reason: input.stateReason },
    });
  }

  createIssueComment(owner: string, repo: string, number: number, body: string): Promise<{ id: number; html_url?: string }> {
    return this.request('POST', `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues/${number}/comments`, { body: { body } });
  }

  /* ------------------------------ Actions / releases ------------------------------ */

  async listWorkflowRuns(owner: string, repo: string, opts: { branch?: string; status?: string; perPage?: number; page?: number } = {}): Promise<GitHubWorkflowRun[]> {
    const res = await this.request<{ workflow_runs: GitHubWorkflowRun[] }>('GET', `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/runs`, {
      query: { branch: opts.branch, status: opts.status, per_page: opts.perPage ?? 20, page: opts.page ?? 1 },
    });
    return res.workflow_runs ?? [];
  }

  listReleases(owner: string, repo: string, opts: { perPage?: number; page?: number } = {}): Promise<GitHubRelease[]> {
    return this.request('GET', `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/releases`, { query: { per_page: opts.perPage ?? 20, page: opts.page ?? 1 } });
  }

  /** Returns the current rate limit status without throwing on failure. */
  async validateToken(token?: string): Promise<{ ok: boolean; login?: string; message?: string; scopes?: string[] }> {
    const client = token !== undefined && token !== this.token ? new GitHubClient({ token, baseUrl: this.baseUrl, fetch: this.fetchFn, userAgent: this.userAgent, signal: this.signal }) : this;
    try {
      const user = await client.getUser();
      return { ok: true, login: user.login };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) };
    }
  }
}
