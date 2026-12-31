import { useEffect, useState, type ReactNode } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ChevronRight,
  Clock,
  ExternalLink,
  GitBranch,
  Play,
  RefreshCw,
  Triangle,
  XCircle,
} from 'lucide-react';
import {
  Badge,
  Button,
  CopyButton,
  Field,
  IconButton,
  Input,
  Spinner,
  StatusDot,
  cn,
} from '@quantz/ui';
import { canExec } from '../lib/context';
import { runShellCommand } from '../lib/environments';
import { getVaultExtra, setVaultExtra } from '../lib/credentials';
import { toast } from '../lib/toast-bridge';

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function relativeTime(ts: number): string {
  if (!Number.isFinite(ts)) return '—';
  const diff = Date.now() - ts;
  if (diff < 45_000) return 'just now';
  const minutes = Math.round(diff / 60_000);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}

function openExternal(url: string): void {
  if (!/^https?:\/\//i.test(url)) return;
  window.dispatchEvent(new CustomEvent('quantz:open-external', { detail: { url } }));
}

function readSession(key: string): string {
  try {
    return sessionStorage.getItem(key) ?? '';
  } catch {
    return '';
  }
}

function writeSession(key: string, value: string): void {
  try {
    if (value) sessionStorage.setItem(key, value);
    else sessionStorage.removeItem(key);
  } catch {
    // sessionStorage may be unavailable; the value stays in memory.
  }
}

function ErrorBox({ message }: { message?: string | null }) {
  if (!message) return null;
  return (
    <div className="flex items-start gap-1.5 rounded border border-danger/25 bg-danger/10 px-2 py-1.5 text-xs leading-[17px] text-danger">
      <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
      <span className="min-w-0 break-words">{message}</span>
    </div>
  );
}

function Section({
  title,
  icon,
  actions,
  children,
  defaultOpen = true,
}: {
  title: string;
  icon?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <section className="border-b border-line-soft last:border-b-0">
      <div className="flex h-7 items-center justify-between px-3">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="flex items-center gap-1 text-[11px] font-semibold uppercase tracking-[0.07em] text-faint hover:text-muted"
        >
          <ChevronRight className={cn('h-3 w-3 transition-transform', open && 'rotate-90')} />
          {icon}
          {title}
        </button>
        {actions && <div className="flex items-center gap-0.5">{actions}</div>}
      </div>
      {open && <div className="space-y-2.5 px-3 pb-3">{children}</div>}
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* GitHub Actions                                                      */
/* ------------------------------------------------------------------ */

interface GithubUser {
  login: string;
  name?: string | null;
}

interface GithubWorkflow {
  id: number;
  name: string;
  path: string;
  state: string;
}

interface GithubRun {
  id: number;
  name: string;
  display_title?: string;
  status: string;
  conclusion: string | null;
  head_branch?: string | null;
  event?: string;
  html_url: string;
  created_at: string;
  run_number?: number;
}

function ghHeaders(token: string): Record<string, string> {
  return {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${token}`,
    'X-GitHub-Api-Version': '2022-11-28',
  };
}

async function ghError(res: Response): Promise<string> {
  let message = res.statusText || `HTTP ${res.status}`;
  try {
    const data = (await res.json()) as { message?: string };
    if (data?.message) message = data.message;
  } catch {
    // non-JSON error body
  }
  if (res.status === 401) return `GitHub rejected the token (401: ${message}). Check that it is valid and not expired.`;
  if (res.status === 403) return `GitHub returned 403 (${message}). The token may be rate-limited, or it lacks workflow permission.`;
  if (res.status === 404) return `GitHub returned 404 (${message}). Check owner/repo, and that the token has repo access.`;
  if (res.status === 422) return `GitHub rejected the request (422: ${message}).`;
  return `GitHub API error ${res.status}: ${message}`;
}

async function ghFetch<T>(token: string, path: string, init: { method?: string; body?: string } = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`https://api.github.com/${path}`, {
      method: init.method ?? 'GET',
      headers: { ...ghHeaders(token), ...(init.body ? { 'Content-Type': 'application/json' } : {}) },
      body: init.body,
    });
  } catch (error) {
    throw new Error(`Could not reach api.github.com: ${errorMessage(error)}`);
  }
  if (!res.ok) throw new Error(await ghError(res));
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

function parseRepoInput(value: string): { owner: string; name: string } | null {
  const parts = value.trim().replace(/^https?:\/\/github\.com\//i, '').replace(/\.git$/i, '').split('/');
  if (parts.length !== 2) return null;
  const [owner, name] = parts.map((p) => p.trim());
  if (!owner || !name) return null;
  if (!/^[A-Za-z0-9_.-]+$/.test(owner) || !/^[A-Za-z0-9_.-]+$/.test(name)) return null;
  return { owner, name };
}

function runBadge(run: GithubRun): { tone: 'accent' | 'danger' | 'warn' | 'info' | 'outline'; label: string } {
  if (run.status !== 'completed') {
    const label = run.status.replace(/_/g, ' ');
    return { tone: run.status === 'in_progress' ? 'warn' : 'info', label };
  }
  const conclusion = (run.conclusion ?? 'unknown').replace(/_/g, ' ');
  if (run.conclusion === 'success') return { tone: 'accent', label: conclusion };
  if (run.conclusion === 'failure' || run.conclusion === 'timed_out' || run.conclusion === 'startup_failure') return { tone: 'danger', label: conclusion };
  return { tone: 'outline', label: conclusion };
}

function RunStatusIcon({ run }: { run: GithubRun }) {
  if (run.status !== 'completed') return <Spinner className="h-3.5 w-3.5" />;
  if (run.conclusion === 'success') return <CheckCircle2 className="h-3.5 w-3.5 text-added" />;
  if (run.conclusion === 'failure' || run.conclusion === 'timed_out') return <XCircle className="h-3.5 w-3.5 text-danger" />;
  return <XCircle className="h-3.5 w-3.5 text-faint" />;
}

function GitHubActionsSection() {
  const [tokenInput, setTokenInput] = useState('');
  const [savedToken, setSavedToken] = useState<string | null>(null);
  const [tokenEditing, setTokenEditing] = useState(false);
  const [tokenBusy, setTokenBusy] = useState(false);
  const [ghUser, setGhUser] = useState<GithubUser | null>(null);
  const [ghUserLoading, setGhUserLoading] = useState(false);
  const [ghUserError, setGhUserError] = useState<string | null>(null);

  const [repo, setRepo] = useState('');
  const [branch, setBranch] = useState('');
  const [defaultBranch, setDefaultBranch] = useState('main');
  const [loadedRepo, setLoadedRepo] = useState<string | null>(null);
  const [workflows, setWorkflows] = useState<GithubWorkflow[] | null>(null);
  const [runs, setRuns] = useState<GithubRun[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [runsLoading, setRunsLoading] = useState(false);
  const [dispatchId, setDispatchId] = useState<number | null>(null);
  const [ghError, setGhError] = useState<string | null>(null);

  // Load a token saved in the vault (unlocked before this panel opened).
  useEffect(() => {
    const stored = getVaultExtra('githubToken');
    if (stored) {
      setSavedToken(stored);
      setTokenEditing(false);
    } else {
      setTokenEditing(true);
    }
  }, []);

  // Validate the saved token and show the signed-in GitHub account.
  useEffect(() => {
    if (!savedToken) {
      setGhUser(null);
      setGhUserError(null);
      setGhUserLoading(false);
      return;
    }
    let cancelled = false;
    setGhUserLoading(true);
    void (async () => {
      try {
        const user = await ghFetch<GithubUser>(savedToken, 'user');
        if (!cancelled) {
          setGhUser(user);
          setGhUserError(null);
        }
      } catch (error) {
        if (!cancelled) {
          setGhUser(null);
          setGhUserError(errorMessage(error));
        }
      } finally {
        if (!cancelled) setGhUserLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [savedToken]);

  // Try reading the GitHub remote of the open workspace (needs a command runtime).
  useEffect(() => {
    if (!canExec()) return;
    let cancelled = false;
    void (async () => {
      try {
        const res = await runShellCommand('git remote get-url origin', { timeoutMs: 10_000 });
        if (cancelled || res.exitCode !== 0) return;
        const match = /github\.com[:/]([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i.exec(res.stdout.trim());
        if (match) setRepo(`${match[1]}/${match[2]}`);
      } catch {
        // No git runtime / not a git repository: the field stays editable.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const saveToken = async () => {
    const value = tokenInput.trim();
    setTokenBusy(true);
    try {
      await setVaultExtra('githubToken', value || null);
      setSavedToken(value || null);
      setTokenInput('');
      setTokenEditing(value === '');
      setGhError(null);
      toast({ title: value ? 'GitHub token saved' : 'GitHub token cleared', tone: 'info' });
    } catch (error) {
      toast({ title: 'Could not save the GitHub token', description: errorMessage(error), tone: 'error' });
    } finally {
      setTokenBusy(false);
    }
  };

  const clearToken = async () => {
    setTokenBusy(true);
    try {
      await setVaultExtra('githubToken', null);
      setSavedToken(null);
      setTokenEditing(true);
      setWorkflows(null);
      setRuns(null);
      setLoadedRepo(null);
      toast({ title: 'GitHub token removed', tone: 'info' });
    } finally {
      setTokenBusy(false);
    }
  };

  const detectRepo = () => {
    if (!canExec()) {
      toast({ title: 'No command runtime', description: 'Enter owner/repo manually, or connect an environment so Quantz can read the git remote.', tone: 'info' });
      return;
    }
    void (async () => {
      try {
        const res = await runShellCommand('git remote get-url origin', { timeoutMs: 10_000 });
        if (res.exitCode !== 0) throw new Error((res.stderr || res.stdout || 'No origin remote found').trim());
        const match = /github\.com[:/]([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i.exec(res.stdout.trim());
        if (!match) throw new Error('The origin remote is not a GitHub repository.');
        setRepo(`${match[1]}/${match[2]}`);
        toast({ title: 'Repository detected', description: `${match[1]}/${match[2]}`, tone: 'success' });
      } catch (error) {
        toast({ title: 'Could not read the git remote', description: errorMessage(error), tone: 'warn' });
      }
    })();
  };

  const load = async () => {
    if (!savedToken) {
      setGhError('Save a GitHub token first.');
      return;
    }
    const parsed = parseRepoInput(repo);
    if (!parsed) {
      setGhError('Enter the repository as owner/repo, for example octocat/hello-world.');
      return;
    }
    setLoading(true);
    setGhError(null);
    const slug = `${parsed.owner}/${parsed.name}`;
    try {
      const info = await ghFetch<{ default_branch?: string }>(savedToken, `repos/${slug}`);
      const [wf, rs] = await Promise.all([
        ghFetch<{ workflows?: GithubWorkflow[] }>(savedToken, `repos/${slug}/actions/workflows`),
        ghFetch<{ workflow_runs?: GithubRun[] }>(savedToken, `repos/${slug}/actions/runs?per_page=10`),
      ]);
      const def = info.default_branch || 'main';
      setDefaultBranch(def);
      setBranch((cur) => cur.trim() || def);
      setWorkflows(wf.workflows ?? []);
      setRuns(rs.workflow_runs ?? []);
      setLoadedRepo(slug);
    } catch (error) {
      setGhError(errorMessage(error));
      setWorkflows(null);
      setRuns(null);
      setLoadedRepo(null);
    } finally {
      setLoading(false);
    }
  };

  const refreshRuns = async () => {
    if (!savedToken || !loadedRepo) return;
    setRunsLoading(true);
    try {
      const rs = await ghFetch<{ workflow_runs?: GithubRun[] }>(savedToken, `repos/${loadedRepo}/actions/runs?per_page=10`);
      setRuns(rs.workflow_runs ?? []);
    } catch (error) {
      setGhError(errorMessage(error));
    } finally {
      setRunsLoading(false);
    }
  };

  const dispatch = async (wf: GithubWorkflow) => {
    if (!savedToken || !loadedRepo) return;
    const ref = branch.trim() || defaultBranch;
    setDispatchId(wf.id);
    setGhError(null);
    try {
      await ghFetch<void>(savedToken, `repos/${loadedRepo}/actions/workflows/${wf.id}/dispatches`, {
        method: 'POST',
        body: JSON.stringify({ ref }),
      });
      toast({ title: `Workflow “${wf.name}” started`, description: `Ref: ${ref}. New runs appear below in a few seconds.`, tone: 'success' });
      window.setTimeout(() => {
        void refreshRuns();
      }, 2500);
    } catch (error) {
      setGhError(errorMessage(error));
    } finally {
      setDispatchId(null);
    }
  };

  return (
    <Section title="GitHub Actions" icon={<GitBranch className="h-3 w-3" />}>
      <div className="space-y-1.5">
        {savedToken && !tokenEditing ? (
          <div className="flex items-center justify-between gap-2 rounded-md border border-line-soft bg-surface/60 px-2.5 py-2">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <StatusDot tone={ghUser ? 'ok' : ghUserError ? 'error' : 'neutral'} pulse={ghUserLoading} />
                <span className="truncate text-[12.5px] font-medium text-ink">{ghUser ? `@${ghUser.login}` : ghUserLoading ? 'Checking token…' : 'GitHub token saved'}</span>
              </div>
              <div className="mt-0.5 truncate text-2xs text-faint">
                {ghUserError ? ghUserError : 'Token is stored in the encrypted vault.'}
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <Button size="xs" variant="secondary" onClick={() => { setTokenEditing(true); setTokenInput(''); }}>
                Change
              </Button>
              <Button size="xs" variant="ghost" disabled={tokenBusy} onClick={() => void clearToken()}>
                Clear
              </Button>
            </div>
          </div>
        ) : (
          <>
            <Field
              label="GitHub token"
              hint="Fine-grained or classic token with repo access and Actions workflow permission (repo + workflow for classic tokens). Stored in the encrypted vault when a passphrase is set."
            >
              <div className="flex gap-1.5">
                <Input
                  type="password"
                  value={tokenInput}
                  onChange={(e) => setTokenInput(e.target.value)}
                  placeholder="github_pat_… or ghp_…"
                  autoComplete="off"
                  spellCheck={false}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void saveToken();
                  }}
                />
                <Button size="sm" variant="primary" loading={tokenBusy} onClick={() => void saveToken()}>
                  Save
                </Button>
              </div>
            </Field>
            {savedToken && (
              <button type="button" className="text-2xs text-faint underline-offset-2 hover:text-muted hover:underline" onClick={() => setTokenEditing(false)}>
                Keep the saved token
              </button>
            )}
          </>
        )}
      </div>

      <Field label="Repository (owner/repo)">
        <div className="flex gap-1.5">
          <Input
            value={repo}
            onChange={(e) => setRepo(e.target.value)}
            placeholder="owner/repo"
            className="font-mono text-xs"
            spellCheck={false}
            autoComplete="off"
          />
          <Button size="sm" variant="secondary" onClick={detectRepo} title="Read the origin remote of the open workspace">
            <RefreshCw className="h-3.5 w-3.5" />
            Detect
          </Button>
        </div>
      </Field>
      <Field label="Branch or tag to run" hint={`Defaults to the repository’s default branch (${defaultBranch}).`}>
        <Input
          value={branch}
          onChange={(e) => setBranch(e.target.value)}
          placeholder={defaultBranch}
          className="font-mono text-xs"
          spellCheck={false}
          autoComplete="off"
        />
      </Field>
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="primary" loading={loading} disabled={!savedToken} onClick={() => void load()}>
          Load workflows &amp; runs
        </Button>
        {loadedRepo && <span className="truncate font-mono text-2xs text-faint">Showing {loadedRepo}</span>}
      </div>
      <ErrorBox message={ghError} />

      {workflows !== null && (
        <div>
          <div className="mb-1 text-2xs font-semibold uppercase tracking-[0.07em] text-faint">Workflows ({workflows.length})</div>
          {workflows.length === 0 ? (
            <div className="text-xs leading-[17px] text-faint">This repository has no GitHub Actions workflows.</div>
          ) : (
            <>
              <div className="space-y-1">
                {workflows.map((wf) => (
                  <div key={wf.id} className="flex items-start gap-2 rounded border border-line-soft bg-surface/60 px-2 py-1.5">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="truncate text-[12.5px] font-medium text-ink">{wf.name}</span>
                        <Badge tone={wf.state === 'active' ? 'accent' : 'outline'}>{wf.state}</Badge>
                      </div>
                      <div className="mt-0.5 truncate font-mono text-2xs text-faint">{wf.path}</div>
                    </div>
                    <Button
                      size="xs"
                      variant="secondary"
                      loading={dispatchId === wf.id}
                      disabled={dispatchId != null || wf.state !== 'active'}
                      onClick={() => void dispatch(wf)}
                      title={wf.state !== 'active' ? 'This workflow is disabled' : `Run on ${branch.trim() || defaultBranch}`}
                    >
                      {dispatchId !== wf.id && <Play className="h-3 w-3" />}
                      Run
                    </Button>
                  </div>
                ))}
              </div>
              <p className="mt-1.5 text-2xs leading-4 text-faint">
                “Run” sends a workflow_dispatch event on the branch above. Only workflows that declare a workflow_dispatch trigger can be started; others return an error from GitHub.
              </p>
            </>
          )}
        </div>
      )}

      {runs !== null && (
        <div>
          <div className="mb-1 flex items-center justify-between">
            <span className="text-2xs font-semibold uppercase tracking-[0.07em] text-faint">Recent runs</span>
            <IconButton label="Refresh runs" size="sm" disabled={runsLoading} onClick={() => void refreshRuns()}>
              <RefreshCw className={cn('h-3 w-3', runsLoading && 'animate-spin')} />
            </IconButton>
          </div>
          {runs.length === 0 ? (
            <div className="text-xs text-faint">No workflow runs yet.</div>
          ) : (
            <div className="divide-y divide-line-soft overflow-hidden rounded border border-line-soft">
              {runs.map((run) => {
                const badge = runBadge(run);
                return (
                  <div key={run.id} className="flex items-start gap-2 bg-surface/40 px-2 py-1.5">
                    <span className="mt-0.5 shrink-0">
                      <RunStatusIcon run={run} />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                        <span className="truncate text-[12.5px] font-medium text-ink">{run.display_title || run.name}</span>
                        <Badge tone={badge.tone}>{badge.label}</Badge>
                      </div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-2xs text-faint">
                        <span className="truncate font-mono">{run.head_branch || '—'}</span>
                        {run.event && (
                          <>
                            <span>·</span>
                            <span>{run.event}</span>
                          </>
                        )}
                        {run.run_number != null && (
                          <>
                            <span>·</span>
                            <span>#{run.run_number}</span>
                          </>
                        )}
                        <span>·</span>
                        <span>{relativeTime(new Date(run.created_at).getTime())}</span>
                      </div>
                    </div>
                    <IconButton label="Open run on GitHub" size="sm" onClick={() => openExternal(run.html_url)}>
                      <ExternalLink className="h-3.5 w-3.5" />
                    </IconButton>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </Section>
  );
}

/* ------------------------------------------------------------------ */
/* Vercel                                                              */
/* ------------------------------------------------------------------ */

class VercelHttpError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'VercelHttpError';
    this.status = status;
  }
}

interface VercelUser {
  username?: string;
  email?: string;
  name?: string;
}

interface VercelProject {
  id: string;
  name: string;
  framework?: string | null;
  link?: { type?: string; org?: string; repo?: string } | null;
}

interface VercelDeployment {
  uid: string;
  name?: string;
  url: string;
  state: string;
  target?: string | null;
  created: number;
  inspectorUrl?: string;
}

async function vercelFetch(token: string, path: string): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(`https://api.vercel.com${path}`, { headers: { Authorization: `Bearer ${token}` } });
  } catch (error) {
    throw new Error(errorMessage(error));
  }
  if (!res.ok) {
    let message = res.statusText || `HTTP ${res.status}`;
    try {
      const data = (await res.json()) as { error?: { message?: string } | string; message?: string };
      if (typeof data?.error === 'string') message = data.error;
      else if (data?.error?.message) message = data.error.message;
      else if (data?.message) message = data.message;
    } catch {
      // non-JSON error body
    }
    if (res.status === 401 || res.status === 403) message = `Vercel rejected the token (${res.status}: ${message}).`;
    throw new VercelHttpError(message, res.status);
  }
  return res;
}

function deploymentTone(state: string): 'accent' | 'danger' | 'warn' | 'info' | 'outline' {
  const s = state.toUpperCase();
  if (s === 'READY') return 'accent';
  if (s === 'ERROR') return 'danger';
  if (s === 'BUILDING' || s === 'INITIALIZING') return 'warn';
  if (s === 'QUEUED') return 'info';
  return 'outline';
}

function VercelSection() {
  const [token, setTokenState] = useState(() => readSession('quantz.vercel.token'));
  const [user, setUser] = useState<VercelUser | null>(null);
  const [projects, setProjects] = useState<VercelProject[] | null>(null);
  const [selected, setSelected] = useState<VercelProject | null>(null);
  const [deployments, setDeployments] = useState<VercelDeployment[] | null>(null);
  const [loadingUser, setLoadingUser] = useState(false);
  const [loadingDeployments, setLoadingDeployments] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [corsBlocked, setCorsBlocked] = useState(false);

  const setToken = (value: string) => {
    setTokenState(value);
    writeSession('quantz.vercel.token', value.trim());
  };

  const load = async () => {
    const t = token.trim();
    if (!t) {
      setError('Enter a Vercel access token first.');
      return;
    }
    setLoadingUser(true);
    setError(null);
    setCorsBlocked(false);
    try {
      const userRes = await vercelFetch(t, '/v2/user');
      const userData = (await userRes.json()) as { user?: VercelUser } & VercelUser;
      const u = userData.user ?? userData;
      setUser({ username: u.username, email: u.email, name: u.name });
      const projRes = await vercelFetch(t, '/v9/projects?limit=30');
      const projData = (await projRes.json()) as { projects?: VercelProject[] };
      setProjects(projData.projects ?? []);
      setSelected(null);
      setDeployments(null);
    } catch (err) {
      setUser(null);
      setProjects(null);
      setSelected(null);
      setDeployments(null);
      if (err instanceof VercelHttpError) {
        setError(err.message);
      } else {
        setCorsBlocked(true);
        setError('The browser could not reach the Vercel API directly (CORS or network error).');
      }
    } finally {
      setLoadingUser(false);
    }
  };

  const openProject = async (project: VercelProject) => {
    const t = token.trim();
    if (!t) return;
    setSelected(project);
    setLoadingDeployments(true);
    setError(null);
    try {
      const res = await vercelFetch(t, `/v6/deployments?projectId=${encodeURIComponent(project.id)}&limit=10`);
      const data = (await res.json()) as { deployments?: VercelDeployment[] };
      setDeployments(data.deployments ?? []);
    } catch (err) {
      setDeployments(null);
      if (err instanceof VercelHttpError) setError(err.message);
      else {
        setCorsBlocked(true);
        setError('The browser could not reach the Vercel API directly (CORS or network error).');
      }
    } finally {
      setLoadingDeployments(false);
    }
  };

  const cliCommand = 'npx vercel deploy --prod';

  return (
    <Section title="Vercel" icon={<Triangle className="h-3 w-3" />}>
      <Field
        label="Vercel access token"
        hint="Create one at vercel.com/account/tokens. Kept in this tab’s session only (never written to localStorage)."
      >
        <div className="flex gap-1.5">
          <Input
            type="password"
            value={token}
            onChange={(e) => setToken(e.target.value)}
            placeholder="Vercel token"
            autoComplete="off"
            spellCheck={false}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void load();
            }}
          />
          <Button size="sm" variant="primary" loading={loadingUser} onClick={() => void load()}>
            Validate
          </Button>
        </div>
      </Field>
      <div className="flex flex-wrap items-center gap-2">
        {token && (
          <Button
            size="xs"
            variant="ghost"
            onClick={() => {
              setToken('');
              setUser(null);
              setProjects(null);
              setSelected(null);
              setDeployments(null);
              setError(null);
              setCorsBlocked(false);
              toast({ title: 'Vercel token forgotten', tone: 'info' });
            }}
          >
            Forget token
          </Button>
        )}
        {user && (
          <span className="inline-flex items-center gap-1.5 text-2xs text-faint">
            <StatusDot tone="ok" />
            <span className="truncate">Connected as {user.username || user.name || user.email || 'Vercel user'}</span>
          </span>
        )}
      </div>
      <ErrorBox message={error} />

      {corsBlocked && (
        <div className="space-y-2 rounded-md border border-line-soft bg-surface/60 p-2.5">
          <p className="text-xs leading-[18px] text-muted">
            Deploy from the terminal instead. In a connected environment or the Quantz desktop app, run:
          </p>
          <div className="flex items-center gap-1.5 rounded border border-line-soft bg-bg px-2 py-1.5">
            <code className="min-w-0 flex-1 truncate font-mono text-[11px] text-ink">{cliCommand}</code>
            <CopyButton text={cliCommand} label="Copy deploy command" />
          </div>
          <p className="text-2xs leading-4 text-faint">
            The Vercel dashboard API does not send CORS headers for browser requests, so direct API access only works in environments that are not subject to browser CORS.
          </p>
        </div>
      )}

      {projects !== null && (
        <div>
          <div className="mb-1 text-2xs font-semibold uppercase tracking-[0.07em] text-faint">Projects ({projects.length})</div>
          {projects.length === 0 ? (
            <div className="text-xs text-faint">This Vercel account has no projects yet.</div>
          ) : (
            <div className="space-y-1">
              {projects.map((p) => {
                const isSelected = selected?.id === p.id;
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => void openProject(p)}
                    className={cn(
                      'flex w-full items-center gap-2 rounded border px-2 py-1.5 text-left transition-colors duration-fast',
                      isSelected ? 'border-accent/30 bg-active/60' : 'border-line-soft bg-surface/60 hover:bg-hover',
                    )}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="truncate text-[12.5px] font-medium text-ink">{p.name}</span>
                        {p.framework && <Badge tone="outline">{p.framework}</Badge>}
                      </div>
                      {p.link?.repo && (
                        <div className="mt-0.5 truncate font-mono text-2xs text-faint">
                          {p.link.org ? `${p.link.org}/` : ''}
                          {p.link.repo}
                        </div>
                      )}
                    </div>
                    {isSelected && loadingDeployments ? <Spinner className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5 shrink-0 text-faint" />}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}

      {selected && deployments !== null && (
        <div>
          <div className="mb-1 text-2xs font-semibold uppercase tracking-[0.07em] text-faint">
            Deployments · <span className="normal-case tracking-normal">{selected.name}</span>
          </div>
          {deployments.length === 0 ? (
            <div className="text-xs text-faint">No deployments found for this project.</div>
          ) : (
            <div className="divide-y divide-line-soft overflow-hidden rounded border border-line-soft">
              {deployments.map((d) => {
                const url = `https://${d.url}`;
                return (
                  <div key={d.uid} className="flex items-start gap-2 bg-surface/40 px-2 py-1.5">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Badge tone={deploymentTone(d.state)}>{d.state.toLowerCase()}</Badge>
                        {d.target && <Badge tone="outline">{d.target}</Badge>}
                      </div>
                      <div className="mt-0.5 truncate font-mono text-2xs text-muted" title={url}>
                        {d.url}
                      </div>
                      <div className="mt-0.5 inline-flex items-center gap-1 text-2xs text-faint">
                        <Clock className="h-2.5 w-2.5" />
                        {relativeTime(d.created)}
                      </div>
                    </div>
                    <IconButton label="Open deployment" size="sm" onClick={() => openExternal(url)}>
                      <ExternalLink className="h-3.5 w-3.5" />
                    </IconButton>
                    {d.inspectorUrl && (
                      <IconButton label="Open build inspector" size="sm" onClick={() => openExternal(d.inspectorUrl as string)}>
                        <Play className="h-3.5 w-3.5" />
                      </IconButton>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </Section>
  );
}

/* ------------------------------------------------------------------ */
/* Panel                                                               */
/* ------------------------------------------------------------------ */

export function DeploymentsPanel() {
  return (
    <div className="flex h-full min-h-0 flex-col bg-sidebar text-sm">
      <div className="flex h-[35px] shrink-0 items-center justify-between border-b border-line-soft px-3">
        <span className="text-[11px] font-semibold uppercase tracking-[0.07em] text-faint">Deployments</span>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <GitHubActionsSection />
        <VercelSection />
      </div>
    </div>
  );
}
