import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  AlertCircle,
  Cloud,
  LogOut,
  Plug,
  Plus,
  RefreshCw,
  Server,
  Trash2,
  Unplug,
} from 'lucide-react';
import {
  Badge,
  Button,
  CopyButton,
  EmptyState,
  Field,
  IconButton,
  Input,
  SectionTitle,
  Spinner,
  StatusDot,
  cn,
} from '@quantz/ui';
import type { ApiWorkerDevice, ApiWorkspace } from '@quantz/environments';
import { useAppStore } from '../state/app-store';
import { useEnvStore, type EnvironmentEntry } from '../state/env-store';
import {
  connectEnvironment,
  connectPairedWorker,
  createPairingCode,
  directWorkerHint,
  disconnectEnvironment,
  removeEnvironment,
} from '../lib/environments';
import { friendlyApiError, getApiClient, setApiBaseUrl, signOutApi } from '../lib/auth';
import { toast } from '../lib/toast-bridge';

type BusyAction = 'connect' | 'disconnect' | 'remove';

function statusTone(status: EnvironmentEntry['status']): 'ok' | 'accent' | 'error' | 'neutral' {
  switch (status) {
    case 'ready':
    case 'connected':
      return 'ok';
    case 'connecting':
      return 'accent';
    case 'error':
      return 'error';
    default:
      return 'neutral';
  }
}

function statusLabel(status: EnvironmentEntry['status']): string {
  switch (status) {
    case 'ready':
    case 'connected':
      return 'Connected';
    case 'connecting':
      return 'Connecting…';
    case 'error':
      return 'Connection failed';
    default:
      return 'Disconnected';
  }
}

function formatGb(mb: number): string {
  const gb = mb / 1024;
  return gb >= 10 ? gb.toFixed(0) : gb.toFixed(1);
}

function clockTime(ts: number): string {
  try {
    return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  } catch {
    return '';
  }
}

function relativeTime(ts?: number | null): string {
  if (!ts) return 'never';
  const diff = Date.now() - ts;
  if (diff < 45_000) return 'just now';
  const minutes = Math.round(diff / 60_000);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}

function PanelSection({ title, actions, children }: { title: string; actions?: ReactNode; children: ReactNode }) {
  return (
    <section className="border-b border-line-soft pb-1 last:border-b-0">
      <SectionTitle actions={actions}>{title}</SectionTitle>
      <div className="space-y-2.5 px-3 pb-2.5">{children}</div>
    </section>
  );
}

function EnvRow({
  env,
  active,
  busy,
  onConnect,
  onDisconnect,
  onRemove,
}: {
  env: EnvironmentEntry;
  active: boolean;
  busy: BusyAction | null;
  onConnect: () => void;
  onDisconnect: () => void;
  onRemove: () => void;
}) {
  const info = env.info;
  const ready = env.status === 'ready' || env.status === 'connected';
  return (
    <div className={cn('rounded-md border bg-surface/60 p-2.5', env.status === 'error' ? 'border-danger/30' : 'border-line-soft')}>
      <div className="flex items-start gap-2">
        <span className="mt-[5px]">
          <StatusDot tone={statusTone(env.status)} pulse={env.status === 'connecting'} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="truncate text-[12.5px] font-medium text-ink">{env.name}</span>
            <Badge tone="outline">{env.kind === 'relay' ? 'Relay' : 'Direct'}</Badge>
            {active && ready && <Badge tone="accent">Active</Badge>}
            {env.local && <Badge tone="neutral">Local</Badge>}
          </div>
          {info && ready ? (
            <>
              <div className="mt-1 text-xs text-muted">
                {info.os} · {info.arch} · {info.cpuCount} cores · {formatGb(info.totalMemMb)} GB RAM
              </div>
              <div className="mt-0.5 truncate font-mono text-2xs text-faint" title={info.workspaceRoot}>
                {info.workspaceRoot}
              </div>
            </>
          ) : env.kind === 'direct' ? (
            <div className="mt-1 truncate font-mono text-2xs text-faint">{env.url}</div>
          ) : env.deviceId ? (
            <div className="mt-1 truncate font-mono text-2xs text-faint">device {env.deviceId}</div>
          ) : null}
          {env.status === 'error' && !env.error && <div className="mt-1 text-xs text-danger">Connection failed</div>}
          {env.error && (
            <div className="mt-1.5 flex items-start gap-1.5 text-xs leading-[17px] text-danger">
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span className="break-words">{env.error}</span>
            </div>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {ready ? (
            <Button size="xs" variant="secondary" loading={busy === 'disconnect'} disabled={!!busy} onClick={onDisconnect}>
              <Unplug className="h-3 w-3" />
              Disconnect
            </Button>
          ) : (
            <Button size="xs" variant="primary" loading={busy === 'connect'} disabled={!!busy || env.status === 'connecting'} onClick={onConnect}>
              <Plug className="h-3 w-3" />
              Connect
            </Button>
          )}
          <IconButton label="Remove environment" size="sm" tone="danger" disabled={busy === 'remove'} onClick={onRemove}>
            <Trash2 className="h-3.5 w-3.5" />
          </IconButton>
        </div>
      </div>
    </div>
  );
}

export function CloudPanel() {
  const environments = useEnvStore((s) => s.environments);
  const activeEnvironmentId = useEnvStore((s) => s.activeEnvironmentId);
  const timeline = useEnvStore((s) => s.timeline);
  const auth = useAppStore((s) => s.auth);

  // Environment actions
  const [busy, setBusy] = useState<{ id: string; action: BusyAction } | null>(null);

  // Add environment form
  const hint = useMemo(() => directWorkerHint(), []);
  const [formOpen, setFormOpen] = useState(false);
  const [formTab, setFormTab] = useState<'direct' | 'relay'>('direct');
  const [directUrl, setDirectUrl] = useState(hint.url || 'ws://127.0.0.1:8790');
  const [directToken, setDirectToken] = useState('');
  const [directName, setDirectName] = useState('');
  const [addBusy, setAddBusy] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);
  const [pendingEnvId, setPendingEnvId] = useState<string | null>(null);

  // Relay pairing form
  const [workspaces, setWorkspaces] = useState<ApiWorkspace[] | null>(null);
  const [workspacesLoading, setWorkspacesLoading] = useState(false);
  const [workspacesError, setWorkspacesError] = useState<string | null>(null);
  const [pairWorkspaceId, setPairWorkspaceId] = useState('');
  const [pairName, setPairName] = useState('');
  const [newWorkspaceName, setNewWorkspaceName] = useState('');
  const [creatingWorkspace, setCreatingWorkspace] = useState(false);
  const [pairing, setPairing] = useState<{ code: string; expiresAt: number } | null>(null);
  const [pairBusy, setPairBusy] = useState(false);
  const [pairError, setPairError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());

  // Paired workers
  const [workers, setWorkers] = useState<ApiWorkerDevice[] | null>(null);
  const [workersLoading, setWorkersLoading] = useState(false);
  const [workersError, setWorkersError] = useState<string | null>(null);
  const [relayBusyId, setRelayBusyId] = useState<string | null>(null);

  // Self-hosted server URL
  const [apiUrl, setApiUrl] = useState(auth.apiBaseUrl);

  useEffect(() => {
    setApiUrl(auth.apiBaseUrl);
  }, [auth.apiBaseUrl]);

  useEffect(() => {
    if (!pairing) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [pairing]);

  const signedInToServer = Boolean(auth.apiToken && auth.apiUser);

  const loadWorkers = useCallback(async () => {
    if (!useAppStore.getState().auth.apiToken) {
      setWorkers(null);
      return;
    }
    const api = getApiClient();
    if (!api) return;
    setWorkersLoading(true);
    setWorkersError(null);
    try {
      const list = await api.listWorkers();
      setWorkers(list.filter((w) => !w.revokedAt));
    } catch (error) {
      setWorkersError(friendlyApiError(error));
    } finally {
      setWorkersLoading(false);
    }
  }, []);

  const loadWorkspaces = useCallback(async () => {
    if (!useAppStore.getState().auth.apiToken) {
      setWorkspaces(null);
      return;
    }
    const api = getApiClient();
    if (!api) return;
    setWorkspacesLoading(true);
    setWorkspacesError(null);
    try {
      const list = await api.listWorkspaces();
      setWorkspaces(list);
      setPairWorkspaceId((cur) => (cur && list.some((w) => w.id === cur) ? cur : list[0]?.id ?? ''));
    } catch (error) {
      setWorkspacesError(friendlyApiError(error));
    } finally {
      setWorkspacesLoading(false);
    }
  }, []);

  useEffect(() => {
    if (auth.apiToken && auth.apiUser) {
      void loadWorkers();
    } else {
      setWorkers(null);
      setWorkersError(null);
    }
  }, [auth.apiToken, auth.apiUser, auth.apiBaseUrl, loadWorkers]);

  useEffect(() => {
    if (auth.apiToken && auth.apiUser && formOpen && formTab === 'relay') {
      void loadWorkspaces();
    }
  }, [auth.apiToken, auth.apiUser, auth.apiBaseUrl, formOpen, formTab, loadWorkspaces]);

  const handleConnect = async (env: EnvironmentEntry) => {
    setBusy({ id: env.id, action: 'connect' });
    try {
      await connectEnvironment(env.id);
      const fresh = useEnvStore.getState().environments.find((e) => e.id === env.id);
      toast({
        title: `Connected to ${fresh?.name ?? env.name}`,
        description: fresh?.info ? `${fresh.info.os}/${fresh.info.arch} · ${fresh.info.cpuCount} cores` : undefined,
        tone: 'success',
      });
    } catch (error) {
      toast({ title: 'Connection failed', description: friendlyApiError(error), tone: 'error' });
    } finally {
      setBusy(null);
    }
  };

  const handleDisconnect = async (env: EnvironmentEntry) => {
    setBusy({ id: env.id, action: 'disconnect' });
    try {
      await disconnectEnvironment(env.id);
      toast({ title: `Disconnected from ${env.name}`, tone: 'info' });
    } catch (error) {
      toast({ title: 'Could not disconnect', description: friendlyApiError(error), tone: 'error' });
    } finally {
      setBusy(null);
    }
  };

  const handleRemove = async (env: EnvironmentEntry) => {
    setBusy({ id: env.id, action: 'remove' });
    try {
      await removeEnvironment(env.id);
      toast({ title: `Removed ${env.name}`, tone: 'info' });
    } catch (error) {
      toast({ title: 'Could not remove environment', description: friendlyApiError(error), tone: 'error' });
    } finally {
      setBusy(null);
    }
  };

  const addDirect = async () => {
    const rawUrl = directUrl.trim();
    if (!rawUrl) {
      setAddError('Enter the worker WebSocket address, for example ws://127.0.0.1:8790.');
      return;
    }
    try {
      const parsed = new URL(/^wss?:\/\//i.test(rawUrl) ? rawUrl : `ws://${rawUrl}`);
      if (parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') throw new Error('bad protocol');
    } catch {
      setAddError('Enter a valid ws:// or wss:// address, for example ws://127.0.0.1:8790.');
      return;
    }
    setAddError(null);
    setAddBusy(true);
    const fields = {
      name: directName.trim() || 'Local worker',
      kind: 'direct' as const,
      url: rawUrl,
      token: directToken.trim() || undefined,
      local: true,
    };
    // Reuse the environment from a previous failed attempt instead of adding duplicates.
    const existing = pendingEnvId ? useEnvStore.getState().environments.find((e) => e.id === pendingEnvId) : undefined;
    let env: EnvironmentEntry;
    if (existing) {
      useEnvStore.getState().updateEnvironment(existing.id, { ...fields, error: undefined });
      env = useEnvStore.getState().environments.find((e) => e.id === existing.id) ?? existing;
    } else {
      env = useEnvStore.getState().addEnvironment(fields);
      setPendingEnvId(env.id);
    }
    try {
      await connectEnvironment(env.id);
      toast({ title: `Connected to ${env.name}`, tone: 'success' });
      setDirectUrl('ws://127.0.0.1:8790');
      setDirectToken('');
      setDirectName('');
      setPendingEnvId(null);
      setFormOpen(false);
      setAddError(null);
    } catch (error) {
      setAddError(friendlyApiError(error));
    } finally {
      setAddBusy(false);
    }
  };

  /** Close the add form; drop an environment left behind by a failed add attempt. */
  const closeForm = () => {
    if (pendingEnvId) {
      const pending = useEnvStore.getState().environments.find((e) => e.id === pendingEnvId);
      if (pending && pending.status !== 'ready' && pending.status !== 'connected' && pending.status !== 'connecting') {
        useEnvStore.getState().removeEnvironment(pending.id);
      }
    }
    setPendingEnvId(null);
    setFormOpen(false);
    setAddError(null);
    setPairError(null);
  };

  const createWorkspace = async () => {
    const api = getApiClient();
    if (!api) return;
    const name = newWorkspaceName.trim();
    if (name.length < 2) {
      setWorkspacesError('Enter a workspace name with at least 2 characters.');
      return;
    }
    setCreatingWorkspace(true);
    setWorkspacesError(null);
    try {
      const ws = await api.createWorkspace({ name });
      setNewWorkspaceName('');
      await loadWorkspaces();
      setPairWorkspaceId(ws.id);
    } catch (error) {
      setWorkspacesError(friendlyApiError(error));
    } finally {
      setCreatingWorkspace(false);
    }
  };

  const makePairing = async () => {
    if (!pairWorkspaceId) {
      setPairError('Choose or create a workspace on your server first.');
      return;
    }
    setPairBusy(true);
    setPairError(null);
    try {
      const res = await createPairingCode(pairWorkspaceId, pairName.trim() || undefined);
      setPairing({ code: res.code, expiresAt: res.expiresAt });
      setNow(Date.now());
    } catch (error) {
      setPairError(friendlyApiError(error));
    } finally {
      setPairBusy(false);
    }
  };

  const connectWorker = async (w: ApiWorkerDevice) => {
    setRelayBusyId(w.id);
    try {
      await connectPairedWorker(w.id, w.name || 'Paired worker', w.workspaceId ?? pairWorkspaceId ?? null);
      toast({ title: `Connected to ${w.name || 'paired worker'}`, tone: 'success' });
      void loadWorkers();
    } catch (error) {
      toast({ title: 'Could not connect paired worker', description: friendlyApiError(error), tone: 'error' });
    } finally {
      setRelayBusyId(null);
    }
  };

  const saveApiUrl = () => {
    const clean = apiUrl.trim();
    setApiBaseUrl(clean);
    toast({ title: clean ? 'Server URL saved' : 'Server URL cleared', description: clean ? 'Sign in to use cloud workspaces, secrets and worker pairing.' : undefined, tone: 'info' });
  };

  const handleSignOut = async () => {
    try {
      await signOutApi();
      setWorkers(null);
      setWorkspaces(null);
      setPairing(null);
      toast({ title: 'Signed out of the Quantz server', tone: 'info' });
    } catch (error) {
      toast({ title: 'Sign out failed', description: friendlyApiError(error), tone: 'error' });
    }
  };

  const directDefault = useMemo(() => {
    try {
      return new URL(hint.url || 'ws://127.0.0.1:8790').host || '127.0.0.1:8790';
    } catch {
      return '127.0.0.1:8790';
    }
  }, [hint.url]);

  const expiresIn = pairing ? Math.max(0, Math.ceil((pairing.expiresAt - now) / 1000)) : 0;
  const expired = pairing != null && expiresIn <= 0;
  const pad = (n: number) => String(n).padStart(2, '0');
  const pairCommands = pairing
    ? `quantz-worker enroll --api ${auth.apiBaseUrl} --code ${pairing.code} --name "${pairName.trim() || 'Quantz worker'}"\nquantz-worker connect`
    : '';
  const activity = useMemo(() => timeline.slice(-20).reverse(), [timeline]);

  return (
    <div className="flex h-full min-h-0 flex-col bg-sidebar text-sm">
      <div className="flex h-[35px] shrink-0 items-center justify-between border-b border-line-soft px-3">
        <span className="text-[11px] font-semibold uppercase tracking-[0.07em] text-faint">Cloud</span>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        <PanelSection
          title="Environments"
          actions={
            <IconButton
              label={formOpen ? 'Close add environment form' : 'Add environment'}
              size="sm"
              active={formOpen}
              disabled={addBusy}
              onClick={() => {
                if (formOpen) closeForm();
                else setFormOpen(true);
              }}
            >
              <Plus className={cn('h-3.5 w-3.5 transition-transform', formOpen && 'rotate-45')} />
            </IconButton>
          }
        >
          {formOpen && (
            <div className="rounded-md border border-line bg-elevated/60 p-2.5">
              <div className="mb-2.5 flex rounded border border-line bg-bg p-0.5">
                {(['direct', 'relay'] as const).map((tab) => (
                  <button
                    key={tab}
                    type="button"
                    onClick={() => setFormTab(tab)}
                    className={cn(
                      'h-6 flex-1 rounded-[3px] text-xs font-medium transition-colors duration-fast',
                      formTab === tab ? 'bg-active text-ink' : 'text-muted hover:text-ink',
                    )}
                  >
                    {tab === 'direct' ? 'Worker address' : 'Paired worker'}
                  </button>
                ))}
              </div>

              {formTab === 'direct' ? (
                <div className="space-y-2">
                  <Field label="Worker address" hint={`Default: ws://${directDefault}. Start the worker with: quantz-worker serve --listen ${directDefault}`}>
                    <Input
                      value={directUrl}
                      onChange={(e) => setDirectUrl(e.target.value)}
                      placeholder="ws://127.0.0.1:8790"
                      className="font-mono text-xs"
                      spellCheck={false}
                      autoComplete="off"
                    />
                  </Field>
                  <Field label="Access token" hint="The token printed by quantz-worker serve. Leave empty only when the worker runs without a token.">
                    <Input
                      value={directToken}
                      onChange={(e) => setDirectToken(e.target.value)}
                      placeholder="Worker token"
                      type="password"
                      autoComplete="off"
                      spellCheck={false}
                    />
                  </Field>
                  <Field label="Name (optional)">
                    <Input value={directName} onChange={(e) => setDirectName(e.target.value)} placeholder="Local worker" />
                  </Field>
                  {addError && (
                    <div className="flex items-start gap-1.5 rounded border border-danger/25 bg-danger/10 px-2 py-1.5 text-xs leading-[17px] text-danger">
                      <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                      <span className="break-words">{addError}</span>
                    </div>
                  )}
                  <div className="flex items-center justify-end gap-2 pt-1">
                    <Button size="sm" variant="secondary" onClick={closeForm} disabled={addBusy}>
                      Cancel
                    </Button>
                    <Button size="sm" variant="primary" loading={addBusy} onClick={() => void addDirect()}>
                      {addBusy ? 'Connecting…' : 'Add & connect'}
                    </Button>
                  </div>
                </div>
              ) : !signedInToServer ? (
                <div className="space-y-2">
                  <p className="text-xs leading-[18px] text-muted">
                    Paired workers connect through your self-hosted Quantz server using a one-time code. Sign in to a server first, then create a pairing code here and run it on the worker machine.
                  </p>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button size="sm" variant="primary" onClick={() => useAppStore.getState().setAuthDialogOpen(true)}>
                      <Server className="h-3.5 w-3.5" />
                      Sign in to a server
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => setFormTab('direct')}>
                      Use a direct worker instead
                    </Button>
                  </div>
                  {!auth.apiBaseUrl && (
                    <p className="text-2xs leading-4 text-faint">Set your server URL in the “Quantz server” section below, or in the sign-in dialog.</p>
                  )}
                </div>
              ) : (
                <div className="space-y-2.5">
                  <div>
                    <div className="mb-1 flex items-center justify-between">
                      <span className="text-xs font-medium text-muted">Workspace</span>
                      <button
                        type="button"
                        onClick={() => void loadWorkspaces()}
                        disabled={workspacesLoading}
                        className="inline-flex items-center gap-1 text-2xs text-faint hover:text-ink disabled:opacity-50"
                      >
                        {workspacesLoading ? <Spinner className="h-3 w-3" /> : <RefreshCw className="h-3 w-3" />}
                        Refresh
                      </button>
                    </div>
                    {workspaces && workspaces.length > 0 ? (
                      <select
                        value={pairWorkspaceId}
                        onChange={(e) => setPairWorkspaceId(e.target.value)}
                        className="h-7 w-full cursor-pointer rounded border border-line bg-bg px-2 text-sm text-ink outline-none hover:border-faint/50 focus:border-accent/60"
                      >
                        {workspaces.map((w) => (
                          <option key={w.id} value={w.id}>
                            {w.name} ({w.id})
                          </option>
                        ))}
                      </select>
                    ) : (
                      <div className="space-y-1.5">
                        <div className="text-xs text-muted">
                          {workspacesLoading ? 'Loading workspaces…' : 'No workspaces found on this server yet. Create one to pair workers to it.'}
                        </div>
                        <div className="flex gap-1.5">
                          <Input
                            value={newWorkspaceName}
                            onChange={(e) => setNewWorkspaceName(e.target.value)}
                            placeholder="Workspace name"
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') void createWorkspace();
                            }}
                          />
                          <Button size="sm" variant="secondary" loading={creatingWorkspace} onClick={() => void createWorkspace()}>
                            Create
                          </Button>
                        </div>
                      </div>
                    )}
                    {workspacesError && <div className="mt-1.5 text-xs leading-[17px] text-danger">{workspacesError}</div>}
                  </div>

                  <Field label="Worker name (optional)">
                    <Input value={pairName} onChange={(e) => setPairName(e.target.value)} placeholder="Build box" />
                  </Field>
                  {pairError && <div className="text-xs leading-[17px] text-danger">{pairError}</div>}
                  <Button size="sm" variant="primary" loading={pairBusy} disabled={!pairWorkspaceId} onClick={() => void makePairing()} className="w-full">
                    Create pairing code
                  </Button>

                  {pairing && (
                    <div className={cn('rounded-md border p-2.5', expired ? 'border-danger/30 bg-danger/5' : 'border-accent/25 bg-accent/5')}>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-2xs font-semibold uppercase tracking-[0.07em] text-faint">One-time code</span>
                        <span className={cn('inline-flex items-center gap-1 text-2xs', expired ? 'text-danger' : 'text-muted')}>
                          {expired ? 'Expired' : `Expires in ${pad(Math.floor(expiresIn / 60))}:${pad(expiresIn % 60)}`}
                        </span>
                      </div>
                      <div className="mt-1 font-mono text-[22px] font-semibold tracking-[0.18em] text-ink">{pairing.code}</div>
                      <div className="mt-2.5 text-2xs font-semibold uppercase tracking-[0.07em] text-faint">Run on the worker machine</div>
                      <div className="mt-1 flex items-start gap-1.5 rounded border border-line-soft bg-bg px-2 py-1.5">
                        <pre className="min-w-0 flex-1 whitespace-pre-wrap break-all font-mono text-[11px] leading-[17px] text-muted">{pairCommands}</pre>
                        <CopyButton text={pairCommands} label="Copy command" />
                      </div>
                      <p className="mt-1.5 text-2xs leading-4 text-faint">
                        The first command enrolls the worker with this code. The second starts it in relay mode. After enrolling, the worker appears below.
                      </p>
                    </div>
                  )}

                  <div>
                    <div className="mb-1 flex items-center justify-between">
                      <span className="text-xs font-medium text-muted">Paired workers</span>
                      <button
                        type="button"
                        onClick={() => void loadWorkers()}
                        disabled={workersLoading}
                        className="inline-flex items-center gap-1 text-2xs text-faint hover:text-ink disabled:opacity-50"
                      >
                        {workersLoading ? <Spinner className="h-3 w-3" /> : <RefreshCw className="h-3 w-3" />}
                        Refresh
                      </button>
                    </div>
                    {workersError && <div className="mb-1.5 text-xs leading-[17px] text-danger">{workersError}</div>}
                    {!workers && workersLoading && <div className="flex items-center gap-1.5 py-1 text-xs text-muted"><Spinner className="h-3 w-3" />Loading workers…</div>}
                    {workers && workers.length === 0 && (
                      <div className="rounded border border-dashed border-line px-2 py-2 text-xs leading-[17px] text-faint">
                        No enrolled workers yet. Create a pairing code above and enroll one.
                      </div>
                    )}
                    <div className="space-y-1.5">
                      {(workers ?? []).map((w) => {
                        const linked = environments.find((e) => e.kind === 'relay' && e.deviceId === w.id);
                        const linkedReady = linked?.status === 'ready' || linked?.status === 'connected';
                        const info = w.info as { os?: string; arch?: string } | undefined;
                        return (
                          <div key={w.id} className="rounded-md border border-line-soft bg-surface/60 px-2 py-1.5">
                            <div className="flex items-center gap-2">
                              <StatusDot tone={w.online ? 'ok' : 'neutral'} />
                              <div className="min-w-0 flex-1">
                                <div className="truncate text-[12.5px] font-medium text-ink">{w.name || 'Unnamed worker'}</div>
                                <div className="truncate text-2xs text-faint">
                                  {[info?.os, info?.arch].filter(Boolean).join(' · ') || 'No system info'}
                                  {' · '}seen {relativeTime(w.lastSeenAt)}
                                </div>
                              </div>
                              {linkedReady && linked ? (
                                <Button
                                  size="xs"
                                  variant="secondary"
                                  loading={busy?.id === linked.id && busy.action === 'disconnect'}
                                  disabled={!!busy}
                                  onClick={() => void handleDisconnect(linked)}
                                >
                                  Disconnect
                                </Button>
                              ) : (
                                <Button
                                  size="xs"
                                  variant="primary"
                                  loading={relayBusyId === w.id}
                                  disabled={!w.online || relayBusyId != null}
                                  onClick={() => void connectWorker(w)}
                                  title={w.online ? undefined : 'Start the worker with `quantz-worker connect` first'}
                                >
                                  Connect
                                </Button>
                              )}
                            </div>
                            {!w.online && <div className="mt-1 pl-[15px] text-2xs leading-4 text-faint">Offline. Run <span className="font-mono">quantz-worker connect</span> on that machine to bring it online.</div>}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          {environments.length === 0 && !formOpen ? (
            <EmptyState
              compact
              icon={<Cloud className="h-5 w-5" />}
              title="No environments yet"
              description="Connect a Quantz worker to get a real terminal, Git, build tools, databases and private local AI models in the cloud."
              actions={
                <Button size="sm" variant="primary" onClick={() => setFormOpen(true)}>
                  <Plus className="h-3.5 w-3.5" />
                  Add environment
                </Button>
              }
            />
          ) : (
            <div className="space-y-2">
              {environments.map((env) => (
                <EnvRow
                  key={env.id}
                  env={env}
                  active={activeEnvironmentId === env.id}
                  busy={busy?.id === env.id ? busy.action : null}
                  onConnect={() => void handleConnect(env)}
                  onDisconnect={() => void handleDisconnect(env)}
                  onRemove={() => void handleRemove(env)}
                />
              ))}
            </div>
          )}
        </PanelSection>

        <PanelSection title="Quantz server (self-hosted API)">
          <p className="text-xs leading-[18px] text-muted">
            Connect this editor to your own Quantz API for accounts, synced secrets, and relay access to paired workers.
          </p>
          <Field label="Server URL">
            <div className="flex gap-1.5">
              <Input
                value={apiUrl}
                onChange={(e) => setApiUrl(e.target.value)}
                placeholder="https://api.example.com or http://localhost:8787"
                className="font-mono text-xs"
                spellCheck={false}
                autoComplete="off"
              />
              <Button size="sm" variant="secondary" onClick={saveApiUrl}>
                Save
              </Button>
            </div>
          </Field>
          {auth.apiUser && auth.apiToken ? (
            <div className="flex items-center justify-between gap-2 rounded-md border border-line-soft bg-surface/60 px-2.5 py-2">
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <StatusDot tone="ok" />
                  <span className="truncate text-[12.5px] font-medium text-ink">{auth.apiUser.name || auth.apiUser.email}</span>
                </div>
                <div className="mt-0.5 truncate text-2xs text-faint">{auth.apiUser.email} · {auth.apiBaseUrl || 'no server URL'}</div>
              </div>
              <Button size="xs" variant="secondary" onClick={() => void handleSignOut()}>
                <LogOut className="h-3 w-3" />
                Sign out
              </Button>
            </div>
          ) : (
            <div className="flex items-center gap-2">
              <Button size="sm" variant="primary" onClick={() => useAppStore.getState().setAuthDialogOpen(true)}>
                Sign in / Register…
              </Button>
              <span className="text-2xs text-faint">{auth.apiBaseUrl ? `Server: ${auth.apiBaseUrl}` : 'No server configured yet.'}</span>
            </div>
          )}
        </PanelSection>

        <PanelSection title="Activity">
          {activity.length === 0 ? (
            <div className="py-1 text-xs text-faint">No environment activity yet.</div>
          ) : (
            <ul className="space-y-1">
              {activity.map((ev) => (
                <li key={ev.id} className="flex items-start gap-2 text-xs leading-[17px]">
                  <span className="shrink-0 font-mono text-2xs text-faint">{clockTime(ev.ts)}</span>
                  <span className={cn('min-w-0 break-words', ev.kind === 'env' ? 'text-muted' : 'text-muted/90')}>{ev.text}</span>
                </li>
              ))}
            </ul>
          )}
        </PanelSection>
      </div>
    </div>
  );
}
