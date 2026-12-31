/**
 * Autonomous pull request workflow helpers. Works on top of GitHubClient so every Quantz user
 * acts with their own GitHub credentials (never shared infrastructure credentials).
 */
import type { GitHubBranch, GitHubClient, GitHubIssue, GitHubPullRequest, GitHubRepo } from './github';

export interface IssueTask {
  number: number;
  title: string;
  body: string;
  labels: string[];
  url?: string;
}

export interface PrPlan {
  owner: string;
  repo: string;
  baseBranch: string;
  branchName: string;
  title: string;
  body: string;
  issueNumber: number;
}

export interface FileChange {
  path: string;
  /** Full new file content, or null to delete the file. */
  content: string | null;
}

export interface PrWorkflowOptions {
  client: GitHubClient;
  owner: string;
  repo: string;
  baseBranch?: string;
  branchPrefix?: string;
  /** When true, no write requests are sent; methods return the plan they would execute. */
  dryRun?: boolean;
}

export interface PrRunResult {
  plan: PrPlan;
  dryRun: boolean;
  branchCreated: boolean;
  commitShas: string[];
  committedFiles: string[];
  pullRequest?: { number: number; htmlUrl: string; title: string };
}

function slugify(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/g, '') || 'task';
}

export function issueToTask(issue: GitHubIssue): IssueTask {
  return {
    number: issue.number,
    title: issue.title,
    body: issue.body ?? '',
    labels: (issue.labels ?? []).map((l) => (typeof l === 'string' ? l : l.name)).filter(Boolean),
    url: issue.html_url,
  };
}

export function buildBranchName(issueNumber: number, title: string, prefix = 'quantz'): string {
  return `${prefix.replace(/\/+$/, '')}/issue-${issueNumber}-${slugify(title)}`;
}

export function buildPrTitle(issue: IssueTask): string {
  const title = issue.title.trim().replace(/\.$/, '');
  return title.length > 0 ? title.charAt(0).toUpperCase() + title.slice(1) : `Resolve issue #${issue.number}`;
}

export function buildPrBody(input: { issue: IssueTask; summary?: string; files?: string[]; tests?: string; checks?: string[] }): string {
  const parts: string[] = [];
  parts.push(`Closes #${input.issue.number}`);
  parts.push('');
  parts.push('## Summary');
  parts.push(input.summary?.trim() || `Implements the change requested in #${input.issue.number}.`);
  if (input.files?.length) {
    parts.push('');
    parts.push('## Files changed');
    for (const f of input.files) parts.push(`- \`${f}\``);
  }
  if (input.tests || input.checks?.length) {
    parts.push('');
    parts.push('## Verification');
    if (input.tests) parts.push(input.tests);
    for (const c of input.checks ?? []) parts.push(`- ${c}`);
  }
  parts.push('');
  parts.push('---');
  parts.push('Prepared with Quantz.');
  return parts.join('\n');
}

export class PrWorkflow {
  private client: GitHubClient;
  readonly owner: string;
  readonly repo: string;
  private baseBranch?: string;
  private branchPrefix: string;
  private dryRun: boolean;

  constructor(options: PrWorkflowOptions) {
    this.client = options.client;
    this.owner = options.owner;
    this.repo = options.repo;
    this.baseBranch = options.baseBranch;
    this.branchPrefix = options.branchPrefix ?? 'quantz';
    this.dryRun = options.dryRun ?? false;
  }

  /** Resolve the base branch (explicit option, otherwise the repository default branch). */
  async resolveBaseBranch(): Promise<string> {
    if (this.baseBranch) return this.baseBranch;
    const repo: GitHubRepo = await this.client.getRepo(this.owner, this.repo);
    this.baseBranch = repo.default_branch;
    return this.baseBranch;
  }

  /** Build a deterministic plan for an issue without touching GitHub. */
  async plan(issue: IssueTask | GitHubIssue, extra: { summary?: string; files?: string[]; tests?: string; checks?: string[] } = {}): Promise<PrPlan> {
    const task = 'url' in issue && 'labels' in issue && Array.isArray(issue.labels) && typeof issue.labels[0] === 'object' ? issueToTask(issue as GitHubIssue) : (issue as IssueTask);
    const baseBranch = await this.resolveBaseBranch();
    return {
      owner: this.owner,
      repo: this.repo,
      baseBranch,
      branchName: buildBranchName(task.number, task.title, this.branchPrefix),
      title: buildPrTitle(task),
      body: buildPrBody({ issue: task, ...extra }),
      issueNumber: task.number,
    };
  }

  /** Create the working branch from the base branch head. Returns the branch and its head sha. */
  async createWorkBranch(plan: PrPlan): Promise<{ branch: GitHubBranch; created: boolean }> {
    const base = await this.client.getBranch(this.owner, this.repo, plan.baseBranch);
    if (this.dryRun) {
      return { branch: { name: plan.branchName, commit: { sha: base.commit.sha } }, created: false };
    }
    try {
      const existing = await this.client.getBranch(this.owner, this.repo, plan.branchName);
      return { branch: existing, created: false };
    } catch (error) {
      if (!(error instanceof Error) || !('status' in error) || (error as { status?: number }).status !== 404) throw error;
    }
    await this.client.createBranch(this.owner, this.repo, plan.branchName, { fromSha: base.commit.sha });
    return { branch: { name: plan.branchName, commit: { sha: base.commit.sha } }, created: true };
  }

  /**
   * Commit a set of file changes on a branch using the GitHub contents API (one commit per file).
   * In dry-run mode nothing is written and the planned files are returned.
   */
  async commitChanges(branch: string, message: string, changes: FileChange[]): Promise<{ commitShas: string[]; files: string[] }> {
    const commitShas: string[] = [];
    const files: string[] = [];
    for (const change of changes) {
      const path = change.path.replace(/^\/+/, '');
      if (!path) continue;
      files.push(change.content === null ? `${path} (delete)` : path);
      if (this.dryRun) continue;
      if (change.content === null) {
        const result = await this.client.deleteFile(this.owner, this.repo, path, { message: `${message} (remove ${path})`, branch });
        if (result?.commit?.sha) commitShas.push(result.commit.sha);
      } else {
        const result = await this.client.putFile(this.owner, this.repo, path, { message, content: change.content, branch });
        if (result?.commit?.sha) commitShas.push(result.commit.sha);
      }
    }
    return { commitShas, files };
  }

  /** Open a pull request for a branch. Returns the existing open PR when one already exists. */
  async openPullRequest(plan: PrPlan, opts: { branch?: string; draft?: boolean } = {}): Promise<GitHubPullRequest> {
    const head = opts.branch ?? plan.branchName;
    if (!this.dryRun) {
      const existing = await this.client.listPullRequests(this.owner, this.repo, { state: 'open', head: `${this.owner}:${head}` });
      if (existing.length > 0) return existing[0];
    }
    if (this.dryRun) {
      return {
        number: 0,
        title: plan.title,
        body: plan.body,
        state: 'open',
        draft: opts.draft ?? false,
        html_url: '',
        head: { ref: head, sha: '' },
        base: { ref: plan.baseBranch, sha: '' },
        user: null,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
    }
    return this.client.createPullRequest(this.owner, this.repo, {
      title: plan.title,
      head,
      base: plan.baseBranch,
      body: plan.body,
      draft: opts.draft,
      issue: plan.issueNumber,
    });
  }

  /**
   * Full workflow: plan → branch → commit changes → open PR.
   * Callers are expected to run tests before invoking this (see `checks`).
   */
  async run(issue: IssueTask | GitHubIssue, changes: FileChange[], opts: { summary?: string; tests?: string; checks?: string[]; draft?: boolean; commitMessage?: string } = {}): Promise<PrRunResult> {
    const plan = await this.plan(issue, { summary: opts.summary, files: changes.map((c) => c.path), tests: opts.tests, checks: opts.checks });
    const { created } = await this.createWorkBranch(plan);
    const message = opts.commitMessage ?? plan.title;
    const { commitShas, files } = await this.commitChanges(plan.branchName, message, changes);
    plan.body = buildPrBody({
      issue: { number: plan.issueNumber, title: plan.title, body: '', labels: [] },
      summary: opts.summary,
      files,
      tests: opts.tests,
      checks: opts.checks,
    });
    const pr = await this.openPullRequest(plan, { draft: opts.draft });
    return {
      plan,
      dryRun: this.dryRun,
      branchCreated: created,
      commitShas,
      committedFiles: files,
      pullRequest: { number: pr.number, htmlUrl: pr.html_url, title: pr.title },
    };
  }
}
