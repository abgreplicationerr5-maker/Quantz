import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronDown,
  CircleAlert,
  Download,
  Eye,
  EyeOff,
  GitBranch,
  Globe,
  Minus,
  Plus,
  RefreshCw,
  X,
} from 'lucide-react';
import {
  Badge,
  Button,
  EmptyState,
  IconButton,
  Input,
  Modal,
  Popover,
  SectionTitle,
  Spinner,
  cn,
  menuPanelClass,
} from '@quantz/ui';
import type { GitBranchInfo, GitFileChange, GitLogEntry, GitStatusResult } from '@quantz/shared';
import { GitHubClient, type GitHubRepo, type GitHubUser } from '@quantz/git';
import { QZ } from '../lib/context';
import {
  GitUnavailableError,
  gitBranches,
  gitCheckout,
  gitClone,
  gitCommit,
  gitCreateBranch,
  gitDiff,
  gitFetch,
  gitInit,
  gitLog,
  gitPull,
  gitPush,
  gitStage,
  gitStatus,
  gitUnstage,
} from '../lib/environments';
import { refreshRoot } from '../lib/workspace';
import { getVaultExtra, setVaultExtra } from '../lib/credentials';
import { toast } from '../lib/toast-bridge';
import { useAppStore } from '../state/app-store';
import { useEnvStore } from '../state/env-store';

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function timeAgo(ts: number): string {
  const diff = Math.max(0, Date.now() - ts);
  const sec = Math.round(diff / 1000);
  if (sec < 45) return 'just now';
  const min = Math.round(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.round(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const day = Math.round(hr / 24);
  if (day < 30) return `${day}d ago`;
  return new Date(ts).toLocaleDateString();
}

function formatGitDate(iso: string): string {
  const ts = Date.parse(iso);
  return Number.isFinite(ts) ? timeAgo(ts) : iso;
}

function lastLine(text: string): string | undefined {
  const lines = text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  const line = lines[lines.length - 1];
  return line ? line.slice(0, 220) : undefined;
}

function statusLetter(status: string): string {
  if (status === 'untracked' || status === '?') return 'U';
  return status.charAt(0).toUpperCase() || '•';
}

function statusColor(status: string): string {
  switch (status) {
    case 'untracked':
    case '?':
    case 'A':
      return 'text-added';
    case 'M':
    case 'T':
      return 'text-warn';
    case 'D':
      return 'text-danger';
    case 'R':
    case 'C':
      return 'text-info';
    default:
      return 'text-muted';
  }
}

function deriveCloneDir(url: string): string {
  const clean = url.trim().replace(/\/+$/, '').replace(/\.git$/i, '');
  const segment = clean.split(/[/:]/).filter(Boolean).pop() ?? '';
  return segment.replace(/[^A-Za-z0-9._-]/g, '-');
}

const COMMIT_HINT_ID = 'quantz-git-commit-hint';

interface DiffState {
  path: string;
  staged: boolean;
  text: string;
  loading: boolean;
  error?: string;
}

/* ------------------------------------------------------------------ */
/* Panel                                                               */
/* ------------------------------------------------------------------ */

export function SourceControlPanel() {
  const workspaceName = useAppStore((s) => s.workspaceName);
  const desktop = QZ.desktop != null;
  const activeEnvId = useEnvStore((s) => s.activeEnvironmentId);
  const envStatus = useEnvStore((s) => s.environments.find((e) => e.id === s.activeEnvironmentId)?.status);
  const hasRuntime = desktop || (Boolean(activeEnvId) && (envStatus === 'ready' || envStatus === 'connected'));

  /* git state */
  const [status, setStatus] = useState<GitStatusResult | null>(null);
  const [branches, setBranches] = useState<GitBranchInfo[]>([]);
  const [logEntries, setLogEntries] = useState<GitLogEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notRepo, setNotRepo] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  const messageRef = useRef<HTMLTextAreaElement>(null);

  /* branch popover */
  const branchAnchorRef = useRef<HTMLButtonElement>(null);
  const [branchOpen, setBranchOpen] = useState(false);
  const [newBranch, setNewBranch] = useState('');

  /* clone */
  const [showClone, setShowClone] = useState(false);
  const [cloneUrl, setCloneUrl] = useState('');
  const [cloneDir, setCloneDir] = useState('');

  /* diff modal */
  const [diff, setDiff] = useState<DiffState | null>(null);

  /* github */
  const [ghToken, setGhToken] = useState('');
  const [showToken, setShowToken] = useState(false);
  const [ghUser, setGhUser] = useState<GitHubUser | null>(null);
  const [ghRepos, setGhRepos] = useState<GitHubRepo[]>([]);
  const [ghLoading, setGhLoading] = useState(false);
  const [ghError, setGhError] = useState<string | null>(null);
  const [ghBusy, setGhBusy] = useState<string | null>(null);
  const [ghNewOpen, setGhNewOpen] = useState(false);
  const [ghRepoName, setGhRepoName] = useState('');
  const [ghPrivate, setGhPrivate] = useState(true);
  const [ghCloning, setGhCloning] = useState<string | null>(null);

  const refresh = useCallback(
    async (opts: { silent?: boolean } = {}) => {
      if (!hasRuntime) return;
      if (!opts.silent) setLoading(true);
      try {
        const nextStatus = await gitStatus();
        let nextBranches: GitBranchInfo[] = [];
        try {
          nextBranches = await gitBranches();
        } catch {
          nextBranches = [];
        }
        // On desktop the git fallback parses empty output as a clean "HEAD" status; probe explicitly to detect a missing repo.
        if (QZ.platform === 'desktop' && QZ.desktop && nextStatus.branch === 'HEAD' && nextStatus.clean && nextStatus.changes.length === 0 && nextBranches.length === 0) {
          const root = useAppStore.getState().workspaceRoot || undefined;
          const probe = await QZ.desktop.runProgram('git', ['-C', root ?? '.', 'rev-parse', '--is-inside-work-tree'], { cwd: root, timeoutMs: 10_000 });
          if (probe.exitCode !== 0) {
            setStatus(null);
            setBranches([]);
            setLogEntries([]);
            setNotRepo(true);
            setError(null);
            return;
          }
        }
        let entries: GitLogEntry[] = [];
        try {
          entries = await gitLog(12);
        } catch {
          entries = [];
        }
        setStatus(nextStatus);
        setBranches(nextBranches);
        setLogEntries(entries);
        setNotRepo(false);
        setError(null);
      } catch (err) {
        const msg = errorText(err);
        setStatus(null);
        setBranches([]);
        setLogEntries([]);
        if (err instanceof GitUnavailableError || /needs a connected environment/i.test(msg)) {
          setError(msg);
          setNotRepo(false);
        } else if (/not a git repository|not a git repo|does not exist and is not a git/i.test(msg)) {
          setNotRepo(true);
          setError(null);
        } else {
          setError(msg);
          setNotRepo(false);
        }
      } finally {
        setLoading(false);
      }
    },
    [hasRuntime, workspaceName],
  );

  useEffect(() => {
    if (!hasRuntime) {
      setStatus(null);
      setBranches([]);
      setLogEntries([]);
      setError(null);
      setNotRepo(false);
      setLoading(false);
      return;
    }
    void refresh();
  }, [hasRuntime, refresh]);

  useEffect(() => {
    const onGitRefresh = () => {
      void refresh();
    };
    const onGitCommit = () => {
      messageRef.current?.focus();
    };
    window.addEventListener('quantz:git-refresh', onGitRefresh);
    window.addEventListener('quantz:git-commit', onGitCommit);
    return () => {
      window.removeEventListener('quantz:git-refresh', onGitRefresh);
      window.removeEventListener('quantz:git-commit', onGitCommit);
    };
  }, [refresh]);

  /* ---------------- generic action runner ---------------- */

  const runAction = async (key: string, label: string, fn: () => Promise<void>) => {
    setBusy(key);
    setActionError(null);
    try {
      await fn();
    } catch (err) {
      const msg = errorText(err);
      setActionError(msg);
      toast({ title: label, description: msg, tone: 'error' });
    } finally {
      setBusy((cur) => (cur === key ? null : cur));
    }
  };

  /* ---------------- git handlers ---------------- */

  const handleInit = () =>
    runAction('init', 'Could not initialize repository', async () => {
      await gitInit('main');
      toast({ title: 'Repository initialized', description: 'Created a new Git repository on branch main.', tone: 'success' });
      await refresh();
    });

  const handlePull = () =>
    runAction('pull', 'Pull failed', async () => {
      const out = await gitPull();
      toast({ title: 'Pulled from upstream', description: lastLine(out) ?? 'Already up to date.', tone: 'success' });
      await refresh({ silent: true });
    });

  const handlePush = () =>
    runAction('push', 'Push failed', async () => {
      if (!status) return;
      let out: string;
      if (status.upstream) {
        out = await gitPush();
      } else {
        const branch = status.branch && status.branch !== 'HEAD' ? status.branch : undefined;
        out = await gitPush('origin', branch, true);
      }
      toast({ title: 'Pushed to remote', description: lastLine(out) ?? undefined, tone: 'success' });
      await refresh({ silent: true });
    });

  const handleFetch = () =>
    runAction('fetch', 'Fetch failed', async () => {
      const out = await gitFetch();
      toast({ title: 'Fetched from remotes', description: lastLine(out) ?? undefined, tone: 'success' });
      await refresh({ silent: true });
    });

  const handleCommit = () => {
    const text = message.trim();
    if (!text) {
      setActionError('Write a commit message first.');
      messageRef.current?.focus();
      return;
    }
    if (!status || status.changes.length === 0) {
      setActionError('Nothing to commit.');
      return;
    }
    const snapshot = status;
    void runAction('commit', 'Commit failed', async () => {
      const staged = snapshot.changes.filter((c) => c.staged);
      const unstaged = snapshot.changes.filter((c) => !c.staged);
      let count: number;
      if (staged.length === 0) {
        await gitStage(unstaged.map((c) => c.path));
        await gitCommit(text, true);
        count = unstaged.length;
      } else {
        await gitCommit(text, false);
        count = staged.length;
      }
      setMessage('');
      toast({ title: 'Committed', description: `${count} file${count === 1 ? '' : 's'} committed.`, tone: 'success' });
      await refresh({ silent: true });
    });
  };

  const stageFiles = (paths: string[], key: string) =>
    runAction(key, 'Could not stage files', async () => {
      if (paths.length === 0) return;
      await gitStage(paths);
      await refresh({ silent: true });
    });

  const unstageFiles = (paths: string[], key: string) =>
    runAction(key, 'Could not unstage files', async () => {
      if (paths.length === 0) return;
      await gitUnstage(paths);
      await refresh({ silent: true });
    });

  const openDiff = async (change: GitFileChange) => {
    if (change.status === 'untracked' && !change.staged) {
      setDiff({
        path: change.path,
        staged: false,
        text: '',
        loading: false,
        error: 'This file is untracked. Stage it to see the diff of its contents against the empty file.',
      });
      return;
    }
    setDiff({ path: change.path, staged: change.staged, text: '', loading: true });
    try {
      const res = await gitDiff({ path: change.path, staged: change.staged });
      setDiff({
        path: change.path,
        staged: change.staged,
        text: res.diff || '(No text differences — this may be a mode change or a binary file.)',
        loading: false,
      });
    } catch (err) {
      setDiff({ path: change.path, staged: change.staged, text: '', loading: false, error: errorText(err) });
    }
  };

  const switchBranch = (name: string) => {
    setBranchOpen(false);
    if (status?.branch === name) return;
    void runAction(`checkout:${name}`, 'Could not switch branch', async () => {
      await gitCheckout(name);
      toast({ title: `Switched to ${name}`, tone: 'success' });
      await refresh({ silent: true });
    });
  };

  const createBranch = () => {
    const name = newBranch.trim();
    if (!name) return;
    if (/\s/.test(name)) {
      setActionError('Branch names cannot contain spaces.');
      return;
    }
    void runAction('create-branch', 'Could not create branch', async () => {
      await gitCreateBranch(name, true);
      setNewBranch('');
      setBranchOpen(false);
      toast({ title: `Created and checked out ${name}`, tone: 'success' });
      await refresh({ silent: true });
    });
  };

  const handleClone = () =>
    runAction('clone', 'Clone failed', async () => {
      const url = cloneUrl.trim();
      if (!url) throw new Error('Enter a repository URL to clone.');
      const dir = cloneDir.trim() || deriveCloneDir(url);
      if (!dir) throw new Error('Enter a target folder name.');
      if (QZ.fs && (await QZ.fs.exists(dir))) throw new Error(`Folder “${dir}” already exists in this workspace.`);
      await gitClone(url, dir);
      setCloneUrl('');
      setCloneDir('');
      setShowClone(false);
      await refreshRoot();
      toast({ title: 'Repository cloned', description: `Cloned into ./${dir} in the workspace.`, tone: 'success' });
      await refresh({ silent: true });
    });

  /* ---------------- github handlers ---------------- */

  const connectGitHub = useCallback(
    async (saveToken: boolean, tokenOverride?: string) => {
      const token = (tokenOverride ?? ghToken).trim();
      if (!token) {
        setGhError('Enter a GitHub personal access token.');
        return;
      }
      setGhLoading(true);
      setGhError(null);
      try {
        const client = new GitHubClient({ token });
        const user = await client.getUser();
        const repos = await client.listRepos({ perPage: 50, sort: 'updated' });
        setGhUser(user);
        setGhRepos(repos);
        if (saveToken) {
          await setVaultExtra('githubToken', token);
          toast({ title: `Connected to GitHub as @${user.login}`, tone: 'success' });
        }
      } catch (err) {
        const msg = errorText(err);
        setGhUser(null);
        setGhRepos([]);
        setGhError(/bad credentials|401|requires authentication/i.test(msg) ? 'GitHub rejected this token (401 Bad credentials). Check that it is valid and has not expired.' : msg);
      } finally {
        setGhLoading(false);
      }
    },
    [ghToken],
  );

  useEffect(() => {
    const stored = getVaultExtra('githubToken');
    if (stored) {
      setGhToken(stored);
      void connectGitHub(false, stored);
    }
    // Run once when the panel mounts; connectGitHub reads the passed token override.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const disconnectGitHub = async () => {
    setGhToken('');
    setGhUser(null);
    setGhRepos([]);
    setGhError(null);
    setGhNewOpen(false);
    try {
      await setVaultExtra('githubToken', null);
    } catch {
      // clearing in-memory state is enough
    }
    toast({ title: 'GitHub disconnected', tone: 'info' });
  };

  const createRepo = async () => {
    const name = ghRepoName.trim();
    if (!name) {
      setGhError('Enter a repository name.');
      return;
    }
    if (/\s/.test(name)) {
      setGhError('Repository names cannot contain spaces.');
      return;
    }
    setGhBusy('create');
    setGhError(null);
    try {
      const client = new GitHubClient({ token: ghToken.trim() });
      const repo = await client.createRepo({ name, private: ghPrivate });
      setGhRepos((prev) => [repo, ...prev.filter((r) => r.id !== repo.id)]);
      setGhRepoName('');
      setGhNewOpen(false);
      toast({ title: 'Repository created on GitHub', description: repo.full_name, tone: 'success' });
    } catch (err) {
      setGhError(errorText(err));
    } finally {
      setGhBusy(null);
    }
  };

  const cloneRepo = async (repo: GitHubRepo) => {
    setActionError(null);
    const dir = repo.name;
    try {
      if (!hasRuntime) throw new Error('Connect an environment to clone repositories into the workspace.');
      if (QZ.fs && (await QZ.fs.exists(dir))) throw new Error(`Folder “${dir}” already exists in this workspace. Rename or remove it before cloning.`);
      setGhCloning(repo.full_name);
      await gitClone(repo.clone_url.replace(/\/+$/, ''), dir);
      await refreshRoot();
      toast({ title: `Cloned ${repo.full_name}`, description: `Into ./${dir} in the workspace.`, tone: 'success' });
      await refresh({ silent: true });
    } catch (err) {
      const msg = errorText(err);
      setActionError(msg);
      toast({ title: 'Clone failed', description: msg, tone: 'error' });
    } finally {
      setGhCloning(null);
    }
  };

  /* ---------------- pieces ---------------- */

  const renderChangeSection = (title: string, items: GitFileChange[], staged: boolean): ReactNode => {
    if (items.length === 0) return null;
    const paths = items.map((c) => c.path);
    return (
      <section className="mb-1">
        <SectionTitle
          actions={
            <IconButton
              label={staged ? 'Unstage all' : 'Stage all'}
              size="sm"
              disabled={busy !== null}
              onClick={() => (staged ? void unstageFiles(paths, 'unstage-all') : void stageFiles(paths, 'stage-all'))}
            >
              {staged ? <Minus className="h-3 w-3" /> : <Plus className="h-3 w-3" />}
            </IconButton>
          }
        >
          {title} <span className="ml-1 text-faint">{items.length}</span>
        </SectionTitle>
        {items.map((change) => (
          <div
            key={`${staged ? 's' : 'u'}:${change.path}`}
            role="button"
            tabIndex={0}
            title={change.path}
            onClick={() => void openDiff(change)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void openDiff(change);
            }}
            className="qz-row group flex h-[26px] w-full cursor-pointer items-center gap-1.5 pl-3 pr-1 hover:bg-hover"
          >
            <span className={cn('w-3 shrink-0 text-center font-code text-[11px] font-semibold', statusColor(change.status))}>{statusLetter(change.status)}</span>
            <span className="min-w-0 flex-1 truncate text-[12px] text-ink/90">{change.oldPath ? `${change.oldPath} → ${change.path}` : change.path}</span>
            <IconButton
              label={staged ? `Unstage ${change.path}` : `Stage ${change.path}`}
              size="sm"
              disabled={busy !== null}
              onClick={(e) => {
                e.stopPropagation();
                if (staged) void unstageFiles([change.path], `unstage:${change.path}`);
                else void stageFiles([change.path], `stage:${change.path}`);
              }}
            >
              {staged ? <Minus className="h-3 w-3" /> : <Plus className="h-3 w-3" />}
            </IconButton>
          </div>
        ))}
      </section>
    );
  };

  const cloneForm = showClone ? (
    <div className="mx-2 mb-2 space-y-1.5 rounded border border-line-soft bg-bg/40 p-2">
      <Input
        value={cloneUrl}
        onChange={(e) => setCloneUrl(e.target.value)}
        placeholder="https://github.com/owner/repo.git"
        aria-label="Repository URL"
        spellCheck={false}
        autoComplete="off"
        className="font-code text-[11.5px]"
      />
      <Input
        value={cloneDir}
        onChange={(e) => setCloneDir(e.target.value)}
        placeholder="Target folder (default: repository name)"
        aria-label="Target folder"
        spellCheck={false}
        autoComplete="off"
        className="font-code text-[11.5px]"
      />
      <div className="flex justify-end gap-1.5">
        <Button size="xs" variant="ghost" disabled={busy === 'clone'} onClick={() => setShowClone(false)}>
          Cancel
        </Button>
        <Button size="xs" variant="primary" loading={busy === 'clone'} onClick={() => void handleClone()}>
          Clone
        </Button>
      </div>
    </div>
  ) : null;

  const stagedChanges = status?.changes.filter((c) => c.staged) ?? [];
  const unstagedChanges = status?.changes.filter((c) => !c.staged) ?? [];
  const isDetached = status?.branch === 'HEAD';

  let repoBody: ReactNode;
  if (!hasRuntime) {
    repoBody = (
      <EmptyState
        icon={<GitBranch className="h-7 w-7" />}
        title="No Git runtime"
        description="Source control runs commands on a connected environment or in the Quantz desktop app."
        actions={
          <Button variant="primary" size="sm" onClick={() => useAppStore.getState().setConnectDialogOpen(true)}>
            Connect environment
          </Button>
        }
      />
    );
  } else if (loading && !status && !notRepo && !error) {
    repoBody = (
      <div className="flex items-center gap-2 px-3 py-4 text-xs text-muted">
        <Spinner className="h-3.5 w-3.5" /> Checking repository…
      </div>
    );
  } else if (error) {
    repoBody = (
      <div className="mx-2 mb-2 rounded border border-danger/25 bg-danger/10 px-2.5 py-2 text-xs leading-[17px] text-danger">
        <div className="flex items-start gap-1.5">
          <CircleAlert className="mt-[1px] h-3.5 w-3.5 shrink-0" />
          <span className="min-w-0 flex-1 break-words">{error}</span>
        </div>
        <div className="mt-2">
          <Button size="xs" variant="secondary" onClick={() => void refresh()}>
            Retry
          </Button>
        </div>
      </div>
    );
  } else if (notRepo) {
    repoBody = (
      <>
        <div className="px-1">
          <EmptyState
            compact
            icon={<GitBranch className="h-6 w-6" />}
            title="No Git repository here"
            description="Initialize a repository in this workspace, or clone one from a URL or GitHub."
            actions={
              <>
                <Button variant="primary" size="sm" loading={busy === 'init'} onClick={() => void handleInit()}>
                  Initialize repository
                </Button>
                <Button size="sm" onClick={() => setShowClone((v) => !v)}>
                  Clone from URL
                </Button>
              </>
            }
          />
        </div>
        {cloneForm}
      </>
    );
  } else if (status) {
    repoBody = (
      <>
        {/* Branch + remote toolbar */}
        <div className="flex items-center gap-1 px-2 pb-1.5 pt-2">
          <button
            ref={branchAnchorRef}
            type="button"
            title="Switch branch"
            disabled={!status}
            onClick={() => setBranchOpen((v) => !v)}
            className="flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded border border-line bg-bg px-2 text-ink transition-colors duration-fast hover:bg-hover disabled:opacity-50"
          >
            <GitBranch className="h-3.5 w-3.5 shrink-0 text-muted" />
            <span className="min-w-0 flex-1 truncate text-left text-[12.5px]">{isDetached ? 'detached HEAD' : status.branch}</span>
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-faint" />
          </button>
          <IconButton label="Refresh status" size="sm" disabled={busy !== null} onClick={() => void refresh()}>
            <RefreshCw className={cn('h-3.5 w-3.5', loading && 'animate-spin')} />
          </IconButton>
          <IconButton label="Pull" size="sm" disabled={busy !== null} onClick={() => void handlePull()}>
            <ArrowDown className={cn('h-3.5 w-3.5', busy === 'pull' && 'animate-pulse')} />
          </IconButton>
          <IconButton label="Push" size="sm" disabled={busy !== null} onClick={() => void handlePush()}>
            <ArrowUp className={cn('h-3.5 w-3.5', busy === 'push' && 'animate-pulse')} />
          </IconButton>
          <IconButton label="Fetch" size="sm" disabled={busy !== null} onClick={() => void handleFetch()}>
            <Download className={cn('h-3.5 w-3.5', busy === 'fetch' && 'animate-pulse')} />
          </IconButton>
        </div>
        <div className="flex items-center gap-2 px-3 pb-2 text-[11px] text-faint">
          <span className="min-w-0 flex-1 truncate" title={status.upstream ?? undefined}>
            {status.upstream ? `→ ${status.upstream}` : 'No upstream branch'}
          </span>
          {status.ahead > 0 && (
            <span className="flex items-center gap-0.5 text-accent" title={`${status.ahead} commit(s) ahead`}>
              <ArrowUp className="h-3 w-3" />
              {status.ahead}
            </span>
          )}
          {status.behind > 0 && (
            <span className="flex items-center gap-0.5 text-warn" title={`${status.behind} commit(s) behind`}>
              <ArrowDown className="h-3 w-3" />
              {status.behind}
            </span>
          )}
        </div>

        {/* Commit box */}
        <div className="space-y-1.5 px-2 pb-2">
          <textarea
            ref={messageRef}
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            onKeyDown={(e) => {
              if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                e.preventDefault();
                handleCommit();
              }
            }}
            rows={3}
            placeholder="Message (Ctrl+Enter to commit)"
            aria-label="Commit message"
            spellCheck={false}
            className="h-[62px] w-full resize-none rounded border border-line bg-bg px-2 py-1.5 text-[12.5px] leading-[18px] text-ink placeholder:text-faint transition-colors duration-fast hover:border-faint/50 focus:border-accent/60 focus:outline-none"
          />
          <div className="flex items-center gap-1.5">
            <Button
              size="sm"
              variant="secondary"
              className="flex-1"
              disabled={busy !== null || unstagedChanges.length === 0 || !status}
              loading={busy === 'stage-all'}
              onClick={() => void stageFiles(unstagedChanges.map((c) => c.path), 'stage-all')}
              title="Stage every change in the working tree"
            >
              Stage All
            </Button>
            <Button
              size="sm"
              variant="primary"
              className="flex-1"
              disabled={busy !== null || !message.trim() || status.changes.length === 0}
              loading={busy === 'commit'}
              onClick={handleCommit}
            >
              Commit
            </Button>
          </div>
          <p className="text-[11px] leading-4 text-faint" id={COMMIT_HINT_ID}>
            {status.changes.length === 0
              ? 'Working tree is clean.'
              : stagedChanges.length === 0
                ? `Nothing staged — Commit stages all ${status.changes.length} changed file${status.changes.length === 1 ? '' : 's'} first.`
                : `${stagedChanges.length} staged · ${unstagedChanges.length} not staged.`}
          </p>
        </div>

        {actionError && (
          <div className="mx-2 mb-2 flex items-start gap-1.5 rounded border border-danger/25 bg-danger/10 px-2 py-1.5 text-[11.5px] leading-4 text-danger">
            <CircleAlert className="mt-[1px] h-3.5 w-3.5 shrink-0" />
            <span className="min-w-0 flex-1 break-words">{actionError}</span>
            <button type="button" aria-label="Dismiss error" className="shrink-0 text-danger/70 hover:text-danger" onClick={() => setActionError(null)}>
              <X className="h-3 w-3" />
            </button>
          </div>
        )}

        {status.clean ? (
          <div className="mx-2 mb-2 flex items-center gap-2 rounded border border-line-soft px-2.5 py-2 text-[12px] text-muted">
            <Check className="h-3.5 w-3.5 shrink-0 text-added" />
            Working tree clean — nothing to commit.
          </div>
        ) : (
          <>
            {renderChangeSection('Staged changes', stagedChanges, true)}
            {renderChangeSection('Changes', unstagedChanges, false)}
          </>
        )}

        {logEntries.length > 0 && (
          <section className="mb-2 border-t border-line-soft pt-1">
            <SectionTitle>Recent commits</SectionTitle>
            {logEntries.map((commit) => (
              <div key={commit.hash} className="flex items-start gap-2 px-3 py-0.5" title={`${commit.hash}\n${commit.author} · ${commit.date}`}>
                <span className="mt-[3px] shrink-0 font-code text-[10.5px] text-accent/80">{commit.shortHash}</span>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[12px] text-ink/90">{commit.subject}</div>
                  <div className="truncate text-[10.5px] text-faint">
                    {commit.author} · {formatGitDate(commit.date)}
                  </div>
                </div>
              </div>
            ))}
          </section>
        )}

        <div className="mb-2 px-3">
          <button type="button" className="text-[11px] text-faint hover:text-ink" onClick={() => setShowClone((v) => !v)}>
            {showClone ? 'Hide clone form' : 'Clone a repository from URL…'}
          </button>
        </div>
        {cloneForm}
      </>
    );
  } else {
    repoBody = null;
  }

  return (
    <div className="flex h-full min-h-0 flex-col bg-sidebar text-sm">
      <div className="flex h-[35px] shrink-0 items-center justify-between border-b border-line-soft pl-3 pr-1.5">
        <span className="truncate text-[11px] font-semibold uppercase tracking-[0.07em] text-muted">Source Control</span>
        {status && (
          <span className="flex items-center gap-1 text-[10.5px] text-faint" title={workspaceName}>
            {status.changes.length > 0 ? `${status.changes.length} change${status.changes.length === 1 ? '' : 's'}` : 'clean'}
          </span>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto pb-2">
        {repoBody}

        {/* GitHub */}
        <div className="mt-2 border-t border-line-soft pt-1">
          <SectionTitle
            actions={
              ghUser ? (
                <button type="button" className="text-[11px] text-faint transition-colors hover:text-ink" onClick={() => void disconnectGitHub()}>
                  Disconnect
                </button>
              ) : undefined
            }
          >
            GitHub
          </SectionTitle>
          <div className="space-y-2 px-3">
            {!ghUser ? (
              <>
                <div className="flex items-center gap-1">
                  <Input
                    type={showToken ? 'text' : 'password'}
                    value={ghToken}
                    onChange={(e) => setGhToken(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        void connectGitHub(true);
                      }
                    }}
                    placeholder="GitHub personal access token"
                    aria-label="GitHub personal access token"
                    spellCheck={false}
                    autoComplete="off"
                    className="min-w-0 flex-1 font-code text-[11.5px]"
                  />
                  <IconButton label={showToken ? 'Hide token' : 'Show token'} size="sm" onClick={() => setShowToken((v) => !v)}>
                    {showToken ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                  </IconButton>
                </div>
                <Button size="sm" variant="secondary" className="w-full" loading={ghLoading} onClick={() => void connectGitHub(true)}>
                  <Globe className="h-3.5 w-3.5" />
                  Connect GitHub
                </Button>
                <p className="text-[11px] leading-4 text-faint">
                  Use a personal access token with <span className="font-code text-muted">repo</span> scope. With an unlocked vault the token is saved encrypted; otherwise it lasts for this session.
                </p>
              </>
            ) : (
              <>
                <div className="flex items-center gap-2">
                  {ghUser.avatar_url ? (
                    <img src={ghUser.avatar_url} alt="" className="h-5 w-5 shrink-0 rounded-full border border-line" />
                  ) : (
                    <Globe className="h-4 w-4 shrink-0 text-muted" />
                  )}
                  <span className="min-w-0 flex-1 truncate text-[12px] text-ink">@{ghUser.login}</span>
                  <Button
                    size="xs"
                    variant="ghost"
                    onClick={() => {
                      setGhNewOpen((v) => !v);
                      setGhError(null);
                    }}
                  >
                    <Plus className="h-3 w-3" />
                    New repo
                  </Button>
                </div>

                {ghNewOpen && (
                  <div className="space-y-1.5 rounded border border-line-soft bg-bg/40 p-2">
                    <Input
                      value={ghRepoName}
                      onChange={(e) => setGhRepoName(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          void createRepo();
                        }
                      }}
                      placeholder="repository-name"
                      aria-label="New repository name"
                      spellCheck={false}
                      autoComplete="off"
                      className="h-[26px] font-code text-[11.5px]"
                    />
                    <label className="flex cursor-pointer items-center justify-between text-[11.5px] text-muted">
                      <span>Private repository</span>
                      <input
                        type="checkbox"
                        checked={ghPrivate}
                        onChange={(e) => setGhPrivate(e.target.checked)}
                        className="h-3.5 w-3.5 accent-[rgb(var(--qz-accent))]"
                      />
                    </label>
                    <div className="flex justify-end gap-1.5">
                      <Button size="xs" variant="ghost" disabled={ghBusy === 'create'} onClick={() => setGhNewOpen(false)}>
                        Cancel
                      </Button>
                      <Button size="xs" variant="primary" loading={ghBusy === 'create'} disabled={!ghRepoName.trim()} onClick={() => void createRepo()}>
                        Create repository
                      </Button>
                    </div>
                  </div>
                )}

                <div className="max-h-56 overflow-y-auto rounded border border-line-soft">
                  {ghRepos.length === 0 ? (
                    <div className="px-2.5 py-2 text-[11.5px] text-faint">No repositories in this account yet.</div>
                  ) : (
                    ghRepos.map((repo) => (
                      <div key={repo.id} className="qz-row flex h-[28px] items-center gap-1.5 border-b border-line-soft/60 px-2 last:border-b-0 hover:bg-hover">
                        <span className="min-w-0 flex-1 truncate text-[12px] text-ink" title={repo.full_name}>
                          {repo.name}
                        </span>
                        {repo.private && <Badge tone="outline">private</Badge>}
                        <IconButton
                          label={`Clone ${repo.full_name}`}
                          size="sm"
                          disabled={ghCloning !== null || !hasRuntime}
                          onClick={() => void cloneRepo(repo)}
                        >
                          {ghCloning === repo.full_name ? <Spinner className="h-3 w-3" /> : <Download className="h-3 w-3" />}
                        </IconButton>
                      </div>
                    ))
                  )}
                </div>
                {!hasRuntime && <p className="text-[11px] leading-4 text-faint">Connect an environment to clone repositories into the workspace.</p>}
                <p className="text-[11px] leading-4 text-faint">
                  {ghRepos.length} repositor{ghRepos.length === 1 ? 'y' : 'ies'} · clone into the workspace as a subfolder.
                </p>
              </>
            )}
            {ghError && <div className="break-words rounded border border-danger/25 bg-danger/10 px-2 py-1.5 text-[11.5px] leading-4 text-danger">{ghError}</div>}
          </div>
        </div>
      </div>

      {/* Branch popover */}
      <Popover open={branchOpen} onClose={() => setBranchOpen(false)} anchorRef={branchAnchorRef} width={270} className={menuPanelClass}>
        <div className="px-2 pb-1 pt-1 text-[10.5px] font-semibold uppercase tracking-[0.07em] text-faint">Branches</div>
        <div className="max-h-52 overflow-y-auto">
          {branches.length === 0 ? (
            <div className="px-2 py-1 text-xs text-faint">No branches found.</div>
          ) : (
            branches.map((branch) => (
              <button
                key={branch.name}
                type="button"
                onClick={() => switchBranch(branch.name)}
                className="flex h-[26px] w-full items-center gap-2 rounded px-2 text-left text-[12.5px] text-ink hover:bg-hover"
              >
                {branch.current ? <Check className="h-3.5 w-3.5 shrink-0 text-accent" /> : <span className="h-3.5 w-3.5 shrink-0" />}
                <span className="min-w-0 flex-1 truncate">{branch.name}</span>
                {branch.current && <span className="text-[10.5px] text-faint">current</span>}
              </button>
            ))
          )}
        </div>
        <div className="my-1 h-px bg-line-soft" />
        <div className="flex items-center gap-1 px-1 pb-1">
          <Input
            value={newBranch}
            onChange={(e) => setNewBranch(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                createBranch();
              }
            }}
            placeholder="New branch name"
            aria-label="New branch name"
            spellCheck={false}
            autoComplete="off"
            className="h-[26px] min-w-0 flex-1 text-[12px]"
          />
          <Button size="xs" variant="secondary" loading={busy === 'create-branch'} disabled={!newBranch.trim()} onClick={createBranch}>
            Create
          </Button>
        </div>
      </Popover>

      {/* Diff modal */}
      <Modal
        open={diff !== null}
        onClose={() => setDiff(null)}
        title={
          <span className="flex items-center gap-2">
            <span>Diff</span>
            {diff && <span className="truncate font-code text-[12px] font-normal text-muted">{diff.path.split('/').pop()}</span>}
          </span>
        }
        description={diff ? `${diff.path}${diff.staged ? ' · staged' : ''}` : undefined}
        width="lg"
      >
        {diff?.loading ? (
          <div className="flex items-center gap-2 py-6 text-xs text-muted">
            <Spinner className="h-3.5 w-3.5" /> Loading diff…
          </div>
        ) : diff?.error ? (
          <div className="rounded border border-line-soft bg-bg px-3 py-4 text-xs leading-5 text-muted">{diff.error}</div>
        ) : diff ? (
          <div className="max-h-[60vh] overflow-auto rounded border border-line-soft bg-bg p-2 font-code text-[11.5px] leading-[17px]">
            {diff.text.split('\n').slice(0, 3000).map((line, i) => {
              const cls =
                line.startsWith('+++') || line.startsWith('---')
                  ? 'text-faint'
                  : line.startsWith('+')
                    ? 'bg-added/10 text-added'
                    : line.startsWith('-')
                      ? 'bg-removed/10 text-removed'
                      : line.startsWith('@@')
                        ? 'text-info'
                        : line.startsWith('diff ') || line.startsWith('index ') || line.startsWith('new file') || line.startsWith('deleted file')
                          ? 'text-faint'
                          : 'text-muted';
              return (
                <div key={i} className={cn('whitespace-pre', cls)}>
                  {line || ' '}
                </div>
              );
            })}
            {diff.text.split('\n').length > 3000 && (
              <div className="mt-2 text-[11px] text-faint">Diff truncated at 3000 lines.</div>
            )}
          </div>
        ) : null}
      </Modal>
    </div>
  );
}
