import { describe, expect, it } from 'vitest';
import { GitHubClient, GitHubError, decodeGitHubFile, encodeBase64Utf8, parseRepoUrl, type FetchLike } from '../index';

interface Recorded {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
}

function mockFetch(responses: Array<{ status?: number; body?: unknown; headers?: Record<string, string> }>): { fetch: FetchLike; calls: Recorded[] } {
  const calls: Recorded[] = [];
  let i = 0;
  const fetch: FetchLike = async (url, init) => {
    calls.push({ url, method: init?.method, headers: init?.headers, body: init?.body });
    const res = responses[Math.min(i, responses.length - 1)];
    i++;
    const status = res.status ?? 200;
    const text = res.body === undefined ? '' : typeof res.body === 'string' ? res.body : JSON.stringify(res.body);
    return {
      ok: status >= 200 && status < 300,
      status,
      headers: { get: (name: string) => res.headers?.[name.toLowerCase()] ?? null },
      text: async () => text,
    };
  };
  return { fetch, calls };
}

describe('parseRepoUrl', () => {
  it('parses https, ssh and shorthand forms', () => {
    expect(parseRepoUrl('https://github.com/abgreplicationerr5-maker/Quantz')).toEqual({ owner: 'abgreplicationerr5-maker', repo: 'Quantz' });
    expect(parseRepoUrl('https://github.com/acme/app.git')).toEqual({ owner: 'acme', repo: 'app' });
    expect(parseRepoUrl('git@github.com:acme/app.git')).toEqual({ owner: 'acme', repo: 'app' });
    expect(parseRepoUrl('acme/app')).toEqual({ owner: 'acme', repo: 'app' });
    expect(parseRepoUrl('not a repo')).toBeNull();
    expect(parseRepoUrl('https://gitlab.com/acme/app')).toBeNull();
  });
});

describe('base64 helpers', () => {
  it('round-trips unicode text', () => {
    const text = 'const greeting = "héllo 世界 🚀";\n';
    expect(decodeGitHubFile(encodeBase64Utf8(text))).toEqual({ text, binary: false });
  });
  it('flags NUL bytes as binary', () => {
    const b64 = btoa('\x00\x01\x02PNG');
    expect(decodeGitHubFile(b64).binary).toBe(true);
  });
});

describe('GitHubClient', () => {
  const token = 'ghp_test_token_1234567890';

  it('sends auth and API version headers, lists repos with query', async () => {
    const { fetch, calls } = mockFetch([{ body: [{ id: 1, name: 'Quantz', full_name: 'me/Quantz', owner: { login: 'me' }, private: false, description: null, default_branch: 'main', html_url: 'https://github.com/me/Quantz', clone_url: 'https://github.com/me/Quantz.git' }] }]);
    const client = new GitHubClient({ token, fetch });
    const repos = await client.listRepos({ perPage: 10, sort: 'updated' });
    expect(repos[0].name).toBe('Quantz');
    expect(calls[0].url).toBe('https://api.github.com/user/repos?sort=updated&per_page=10&page=1');
    expect(calls[0].headers?.Authorization).toBe(`Bearer ${token}`);
    expect(calls[0].headers?.['X-GitHub-Api-Version']).toBe('2022-11-28');
  });

  it('does not send Authorization when no token is set (public data)', async () => {
    const { fetch, calls } = mockFetch([{ body: [] }]);
    const client = new GitHubClient({ fetch });
    await client.listReleases('me', 'Quantz');
    expect(calls[0].headers?.Authorization).toBeUndefined();
  });

  it('decodes files and lists directories', async () => {
    const { fetch } = mockFetch([
      { body: { type: 'file', name: 'README.md', path: 'README.md', sha: 'abc', size: 5, content: encodeBase64Utf8('# hi\n') } },
      { body: [{ type: 'file', name: 'a.ts', path: 'src/a.ts', sha: 's1', size: 10 }, { type: 'dir', name: 'lib', path: 'src/lib', sha: 's2', size: 0 }] },
    ]);
    const client = new GitHubClient({ token, fetch });
    const file = await client.getContent('me', 'Quantz', 'README.md');
    expect(file.type).toBe('file');
    if (file.type === 'file') {
      expect(file.content).toBe('# hi\n');
      expect(file.binary).toBe(false);
    }
    const dir = await client.getContent('me', 'Quantz', 'src');
    expect(dir.type).toBe('dir');
    if (dir.type === 'dir') expect(dir.entries.map((e) => e.name)).toEqual(['a.ts', 'lib']);
  });

  it('putFile fetches the existing sha first, then creates or updates', async () => {
    const { fetch, calls } = mockFetch([
      { status: 404, body: { message: 'Not Found' } },
      { body: { content: { path: 'docs/new.md', sha: 'newsha' }, commit: { sha: 'c1' } } },
      { body: { type: 'file', name: 'README.md', path: 'README.md', sha: 'oldsha', size: 1, content: encodeBase64Utf8('x') } },
      { body: { content: { path: 'README.md', sha: 'newsha2' }, commit: { sha: 'c2' } } },
    ]);
    const client = new GitHubClient({ token, fetch });
    const created = await client.putFile('me', 'Quantz', 'docs/new.md', { message: 'Add doc', content: '# Doc', branch: 'quantz/docs' });
    expect(created.commit.sha).toBe('c1');
    expect(calls[1].method).toBe('PUT');
    expect(calls[1].url).toBe('https://api.github.com/repos/me/Quantz/contents/docs/new.md');
    const putBody = JSON.parse(calls[1].body ?? '{}');
    expect(putBody.sha).toBeUndefined();
    expect(putBody.branch).toBe('quantz/docs');
    expect(putBody.content).toBe(encodeBase64Utf8('# Doc'));

    await client.putFile('me', 'Quantz', 'README.md', { message: 'Update readme', content: '## New' });
    const updateBody = JSON.parse(calls[3].body ?? '{}');
    expect(updateBody.sha).toBe('oldsha');
  });

  it('deleteFile requires an existing sha', async () => {
    const { fetch, calls } = mockFetch([
      { body: { type: 'file', name: 'old.ts', path: 'old.ts', sha: 'deadbeef', size: 1, content: encodeBase64Utf8('') } },
      { body: { commit: { sha: 'c3' } } },
    ]);
    const client = new GitHubClient({ token, fetch });
    const res = await client.deleteFile('me', 'Quantz', 'old.ts', { message: 'Remove old', branch: 'main' });
    expect(res.commit.sha).toBe('c3');
    expect(calls[1].method).toBe('DELETE');
    expect(JSON.parse(calls[1].body ?? '{}')).toMatchObject({ sha: 'deadbeef', branch: 'main' });
  });

  it('creates a branch from the default branch head', async () => {
    const { fetch, calls } = mockFetch([
      { body: { default_branch: 'main' } },
      { body: { name: 'main', commit: { sha: 'base123' } } },
      { body: { ref: 'refs/heads/quantz/fix-1', object: { sha: 'base123' } } },
    ]);
    const client = new GitHubClient({ token, fetch });
    const res = await client.createBranch('me', 'Quantz', 'quantz/fix-1');
    expect(res.sha).toBe('base123');
    expect(calls[2].method).toBe('POST');
    expect(calls[2].url).toBe('https://api.github.com/repos/me/Quantz/git/refs');
    expect(JSON.parse(calls[2].body ?? '{}')).toEqual({ ref: 'refs/heads/quantz/fix-1', sha: 'base123' });
  });

  it('creates pull requests with the documented payload', async () => {
    const { fetch, calls } = mockFetch([{ body: { number: 7, title: 'Fix bug', body: 'Closes #3', state: 'open', html_url: 'https://github.com/me/Quantz/pull/7', head: { ref: 'f', sha: 'a' }, base: { ref: 'main', sha: 'b' }, user: null, created_at: '', updated_at: '' } }]);
    const client = new GitHubClient({ token, fetch });
    const pr = await client.createPullRequest('me', 'Quantz', { title: 'Fix bug', head: 'quantz/fix-3', base: 'main', body: 'Closes #3', draft: true, issue: 3 });
    expect(pr.number).toBe(7);
    expect(calls[0].url).toBe('https://api.github.com/repos/me/Quantz/pulls');
    expect(JSON.parse(calls[0].body ?? '{}')).toMatchObject({ title: 'Fix bug', head: 'quantz/fix-3', base: 'main', draft: true, issue: 3 });
  });

  it('maps API errors, rate limits and 404s to GitHubError', async () => {
    const { fetch } = mockFetch([
      { status: 403, body: { message: 'API rate limit exceeded', documentation_url: 'https://docs.github.com/rest' }, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1800000000' } },
      { status: 404, body: { message: 'Not Found' } },
      { status: 422, body: { message: 'Validation Failed', errors: [{ message: 'A pull request already exists' }] } },
    ]);
    const client = new GitHubClient({ token, fetch });
    await expect(client.getUser()).rejects.toMatchObject({ status: 403, isRateLimit: true, rateLimitRemaining: 0 });
    await expect(client.getRepo('me', 'missing')).rejects.toThrow(/HTTP 404/);
    await expect(client.createPullRequest('me', 'q', { title: 't', head: 'h', base: 'main' })).rejects.toThrow(/A pull request already exists/);
    try {
      await client.getRepo('me', 'missing');
    } catch (error) {
      expect(error).toBeInstanceOf(GitHubError);
    }
  });

  it('validateToken never throws', async () => {
    const { fetch } = mockFetch([{ status: 401, body: { message: 'Bad credentials' } }]);
    const client = new GitHubClient({ token: 'bad', fetch });
    const res = await client.validateToken();
    expect(res.ok).toBe(false);
    expect(res.message).toContain('Bad credentials');
  });

  it('lists workflow runs and issues', async () => {
    const { fetch, calls } = mockFetch([{ body: { workflow_runs: [{ id: 1, name: 'CI', head_branch: 'main', head_sha: 'abc', status: 'completed', conclusion: 'success', event: 'push', html_url: 'u', created_at: '', updated_at: '' }] } }, { body: [{ number: 2, title: 'Bug', body: null, state: 'open', html_url: 'h', labels: [{ name: 'bug' }], user: null, created_at: '', updated_at: '' }] }]);
    const client = new GitHubClient({ token, fetch });
    const runs = await client.listWorkflowRuns('me', 'Quantz', { branch: 'main' });
    expect(runs[0].conclusion).toBe('success');
    const issues = await client.listIssues('me', 'Quantz', { labels: 'bug' });
    expect(issues[0].number).toBe(2);
    expect(calls[0].url).toContain('/actions/runs?branch=main&per_page=20');
    expect(calls[1].url).toContain('/issues?state=open&labels=bug');
  });
});
