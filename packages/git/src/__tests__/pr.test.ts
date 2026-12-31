import { describe, expect, it } from 'vitest';
import { GitHubClient, PrWorkflow, buildBranchName, buildPrBody, buildPrTitle, issueToTask, type FetchLike, type GitHubIssue } from '../index';

const issue: GitHubIssue = {
  number: 12,
  title: 'Add dark mode to the settings panel',
  body: 'The settings panel ignores the theme.',
  state: 'open',
  html_url: 'https://github.com/me/Quantz/issues/12',
  labels: [{ name: 'enhancement' }],
  user: { login: 'octocat' },
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
};

function mockFetch(handler: (url: string, method: string, body?: string) => { status?: number; body?: unknown }): { fetch: FetchLike; calls: Array<{ url: string; method: string; body?: string }> } {
  const calls: Array<{ url: string; method: string; body?: string }> = [];
  const fetch: FetchLike = async (url, init) => {
    const method = init?.method ?? 'GET';
    calls.push({ url, method, body: init?.body });
    const res = handler(url, method, init?.body);
    const status = res.status ?? 200;
    const text = res.body === undefined ? '' : JSON.stringify(res.body);
    return { ok: status >= 200 && status < 300, status, headers: { get: () => null }, text: async () => text };
  };
  return { fetch, calls };
}

describe('PR workflow helpers', () => {
  it('slugifies issue titles into branch names and titles', () => {
    expect(buildBranchName(12, 'Add dark mode to the settings panel')).toBe('quantz/issue-12-add-dark-mode-to-the-settings-panel');
    expect(buildBranchName(3, '!!!')).toBe('quantz/issue-3-task');
    expect(buildPrTitle(issueToTask(issue))).toBe('Add dark mode to the settings panel');
    expect(issueToTask(issue)).toMatchObject({ number: 12, labels: ['enhancement'] });
    const body = buildPrBody({ issue: issueToTask(issue), summary: 'Wires theme tokens.', files: ['src/settings.tsx'], tests: 'All 12 tests pass.' });
    expect(body).toContain('Closes #12');
    expect(body).toContain('src/settings.tsx');
    expect(body).toContain('All 12 tests pass.');
  });
});

describe('PrWorkflow', () => {
  it('dry-run plans without any write requests', async () => {
    const { fetch, calls } = mockFetch((url) => {
      if (url.endsWith('/repos/me/Quantz')) return { body: { default_branch: 'main' } };
      if (url.endsWith('/branches/main')) return { body: { name: 'main', commit: { sha: 'abc123' } } };
      if (url.includes('/branches/quantz/')) return { status: 404, body: { message: 'Not Found' } };
      return { status: 500, body: { message: 'unexpected' } };
    });
    const client = new GitHubClient({ token: 't', fetch });
    const workflow = new PrWorkflow({ client, owner: 'me', repo: 'Quantz', dryRun: true });
    const result = await workflow.run(issue, [{ path: 'src/a.ts', content: 'x' }, { path: 'src/b.ts', content: null }], { summary: 'Done', tests: 'tests ok' });
    expect(result.dryRun).toBe(true);
    expect(result.plan.branchName).toBe('quantz/issue-12-add-dark-mode-to-the-settings-panel');
    expect(result.plan.baseBranch).toBe('main');
    expect(result.committedFiles).toEqual(['src/a.ts', 'src/b.ts (delete)']);
    expect(result.pullRequest?.number).toBe(0);
    expect(calls.every((c) => c.method === 'GET')).toBe(true);
  });

  it('creates a branch, commits files and opens a PR for real', async () => {
    const { fetch, calls } = mockFetch((url, method, body) => {
      if (url.endsWith('/repos/me/Quantz')) return { body: { default_branch: 'main' } };
      if (url.endsWith('/branches/main')) return { body: { name: 'main', commit: { sha: 'base1' } } };
      if (url.includes('/branches/quantz/issue-12')) return { status: 404, body: { message: 'Not Found' } };
      if (url.endsWith('/git/refs') && method === 'POST') {
        expect(JSON.parse(body ?? '{}')).toEqual({ ref: 'refs/heads/quantz/issue-12-add-dark-mode-to-the-settings-panel', sha: 'base1' });
        return { status: 201, body: { ref: 'refs/heads/quantz/issue-12-add-dark-mode-to-the-settings-panel', object: { sha: 'base1' } } };
      }
      if (url.includes('/contents/src/app.tsx') && method === 'GET') {
        return { status: 404, body: { message: 'Not Found' } };
      }
      if (url.includes('/contents/src/app.tsx') && method === 'PUT') {
        const parsed = JSON.parse(body ?? '{}');
        expect(parsed.branch).toBe('quantz/issue-12-add-dark-mode-to-the-settings-panel');
        expect(parsed.sha).toBeUndefined();
        return { status: 201, body: { content: { path: 'src/app.tsx', sha: 'f1' }, commit: { sha: 'commit1' } } };
      }
      if (url.includes('/contents/src/old.ts') && method === 'GET') {
        return { body: { type: 'file', name: 'old.ts', path: 'src/old.ts', sha: 'oldsha', size: 1, content: 'eA==' } };
      }
      if (url.includes('/contents/src/old.ts') && method === 'DELETE') {
        return { body: { commit: { sha: 'commit2' } } };
      }
      if (url.includes('/pulls?state=open')) return { body: [] };
      if (url.endsWith('/pulls') && method === 'POST') {
        const parsed = JSON.parse(body ?? '{}');
        expect(parsed).toMatchObject({ head: 'quantz/issue-12-add-dark-mode-to-the-settings-panel', base: 'main', issue: 12 });
        expect(parsed.body).toContain('Closes #12');
        return { status: 201, body: { number: 42, title: parsed.title, body: parsed.body, state: 'open', html_url: 'https://github.com/me/Quantz/pull/42', head: { ref: parsed.head, sha: 'x' }, base: { ref: 'main', sha: 'y' }, user: null, created_at: '', updated_at: '' } };
      }
      return { status: 500, body: { message: `unexpected ${method} ${url}` } };
    });
    const client = new GitHubClient({ token: 't', fetch });
    const workflow = new PrWorkflow({ client, owner: 'me', repo: 'Quantz' });
    const result = await workflow.run(issue, [{ path: 'src/app.tsx', content: 'export {};' }, { path: 'src/old.ts', content: null }], { summary: 'Adds dark mode', tests: 'Unit tests pass.' });
    expect(result.branchCreated).toBe(true);
    expect(result.commitShas).toEqual(['commit1', 'commit2']);
    expect(result.pullRequest).toEqual({ number: 42, htmlUrl: 'https://github.com/me/Quantz/pull/42', title: 'Add dark mode to the settings panel' });
    const prCreate = calls.find((c) => c.url.endsWith('/pulls') && c.method === 'POST');
    expect(prCreate).toBeDefined();
    expect(JSON.parse(prCreate?.body ?? '{}').body).toContain('src/old.ts (delete)');
  });

  it('reuses an existing open pull request for the same head branch', async () => {
    const { fetch, calls } = mockFetch((url, method) => {
      if (url.endsWith('/repos/me/Quantz')) return { body: { default_branch: 'main' } };
      if (url.endsWith('/branches/main')) return { body: { name: 'main', commit: { sha: 'base1' } } };
      if (url.includes('/branches/quantz/')) return { body: { name: 'quantz/issue-12-add-dark-mode-to-the-settings-panel', commit: { sha: 'base1' } } };
      if (url.includes('/pulls?state=open')) return { body: [{ number: 9, html_url: 'https://github.com/me/Quantz/pull/9', title: 'Existing' }] };
      return { status: 500, body: { message: `unexpected ${method} ${url}` } };
    });
    const client = new GitHubClient({ token: 't', fetch });
    const workflow = new PrWorkflow({ client, owner: 'me', repo: 'Quantz' });
    const result = await workflow.run(issue, [], { summary: 'x' });
    expect(result.branchCreated).toBe(false);
    expect(result.pullRequest?.number).toBe(9);
    expect(calls.some((c) => c.url.endsWith('/pulls') && c.method === 'POST')).toBe(false);
  });
});
