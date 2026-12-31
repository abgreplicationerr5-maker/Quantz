import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  AlertCircle,
  Check,
  ChevronRight,
  Cpu,
  Download,
  HardDrive,
  KeyRound,
  Lock,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Unlock,
  X,
} from 'lucide-react';
import {
  Badge,
  Button,
  EmptyState,
  Field,
  IconButton,
  Input,
  Modal,
  ProviderLogo,
  Select,
  Spinner,
  StatusDot,
  Switch,
  cn,
} from '@quantz/ui';
import { PROVIDER_LIST, getProviderMeta } from '@quantz/providers';
import { FREE_PROVIDER_LABELS, type FreeProviderKind } from '@quantz/ai';
import {
  estimateRequirements,
  formatQuantLabel,
  getGgufFiles,
  recommendedForMachine,
  searchHuggingFaceModels,
  usableGgufFiles,
  type GgufFile,
  type HfModelSummary,
  type MachineResources,
} from '@quantz/inference';
import type { LocalModelRecord, ProviderCredential, ProviderId } from '@quantz/shared';
import { useAppStore } from '../state/app-store';
import { useChatStore } from '../state/chat-store';
import { useEnvStore } from '../state/env-store';
import {
  addCredential,
  controlLocalDownload,
  createVault,
  loadLocalModel,
  lockVault,
  refreshFreeModels,
  refreshLocalModels,
  refreshModels,
  removeCredential,
  removeLocalModel,
  saveVaultChanges,
  startLocalModelDownload,
  testCredential,
  unloadLocalModel,
  unlockVault,
  vaultIsPersistent,
} from '../lib/credentials';
import { activeWorker } from '../lib/context';
import { toast } from '../lib/toast-bridge';

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function formatBytes(bytes?: number | null): string {
  if (bytes == null || !Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  if (unit === 0) return `${Math.round(value)} B`;
  const digits = value >= 100 ? 0 : 1;
  return `${value.toFixed(digits)} ${units[unit]}`;
}

function formatGb(mb?: number | null): string {
  if (mb == null || !Number.isFinite(mb)) return '—';
  const gb = mb / 1024;
  return gb >= 10 ? gb.toFixed(0) : gb.toFixed(1);
}

function formatCount(n?: number): string {
  if (n == null) return '0';
  try {
    return new Intl.NumberFormat(undefined, { notation: n >= 10000 ? 'compact' : 'standard', maximumFractionDigits: 1 }).format(n);
  } catch {
    return String(n);
  }
}

function formatCost(cost?: number | null): string {
  if (cost == null) return '—';
  if (cost === 0) return '$0.00';
  if (cost < 0.01) return `$${cost.toFixed(4)}`;
  return `$${cost.toFixed(2)}`;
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
  actions,
  children,
  defaultOpen = true,
}: {
  title: string;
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
          {title}
        </button>
        {actions && <div className="flex items-center gap-0.5">{actions}</div>}
      </div>
      {open && <div className="space-y-2.5 px-3 pb-3">{children}</div>}
    </section>
  );
}

function ProgressBar({ value, tone }: { value: number; tone: 'accent' | 'warn' | 'danger' }) {
  const pct = Math.max(0, Math.min(100, value));
  return (
    <div className="h-1.5 w-full overflow-hidden rounded-full bg-active">
      <div
        className={cn('h-full rounded-full transition-[width] duration-200', tone === 'accent' ? 'bg-accent' : tone === 'warn' ? 'bg-warn' : 'bg-danger')}
        style={{ width: `${pct}%` }}
      />
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Vault                                                               */
/* ------------------------------------------------------------------ */

function VaultBar() {
  const vaultLocked = useChatStore((s) => s.vaultLocked);
  const credentialsCount = useChatStore((s) => s.credentials.length);
  const [pass, setPass] = useState('');
  const [newPass, setNewPass] = useState('');
  const [newPass2, setNewPass2] = useState('');
  const [showCreate, setShowCreate] = useState(false);
  const [busy, setBusy] = useState<'unlock' | 'create' | 'lock' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const persistent = vaultIsPersistent();

  const unlock = async () => {
    if (!pass) {
      setError('Enter your vault passphrase.');
      return;
    }
    setBusy('unlock');
    setError(null);
    try {
      await unlockVault(pass, { remember: true });
      setPass('');
      setShowCreate(false);
      toast({ title: 'Vault unlocked', description: 'Your encrypted credentials are available for this session.', tone: 'success' });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  const create = async () => {
    if (newPass.length < 8) {
      setError('Use at least 8 characters for the vault passphrase.');
      return;
    }
    if (newPass !== newPass2) {
      setError('The passphrases do not match.');
      return;
    }
    setBusy('create');
    setError(null);
    try {
      await createVault(newPass);
      setNewPass('');
      setNewPass2('');
      setShowCreate(false);
      toast({ title: 'Vault created', description: 'API keys are now encrypted with your passphrase.', tone: 'success' });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  const lock = () => {
    lockVault();
    setError(null);
    toast({ title: 'Vault locked', description: 'Keys were removed from memory.', tone: 'info' });
  };

  const createForm = (
    <div className="space-y-2 rounded-md border border-line-soft bg-surface/60 p-2.5">
      <div className="text-xs font-medium text-ink">Create a vault passphrase</div>
      <Field label="Passphrase" hint="At least 8 characters. Quantz cannot recover it if you forget it.">
        <Input
          type="password"
          value={newPass}
          onChange={(e) => setNewPass(e.target.value)}
          placeholder="Vault passphrase"
          autoComplete="new-password"
        />
      </Field>
      <Field label="Confirm passphrase">
        <Input
          type="password"
          value={newPass2}
          onChange={(e) => setNewPass2(e.target.value)}
          placeholder="Repeat passphrase"
          autoComplete="new-password"
          onKeyDown={(e) => {
            if (e.key === 'Enter') void create();
          }}
        />
      </Field>
      <div className="flex items-center justify-end gap-2">
        <Button size="sm" variant="ghost" onClick={() => { setShowCreate(false); setError(null); }} disabled={busy != null}>
          Cancel
        </Button>
        <Button size="sm" variant="primary" loading={busy === 'create'} onClick={() => void create()}>
          Create vault
        </Button>
      </div>
    </div>
  );

  if (vaultLocked) {
    return (
      <div className="space-y-2.5 border-b border-line-soft bg-surface/40 px-3 py-3">
        <div className="flex items-start gap-2">
          <Lock className="mt-0.5 h-4 w-4 shrink-0 text-warn" />
          <div className="min-w-0">
            <div className="text-[12.5px] font-medium text-ink">Vault locked</div>
            <div className="text-xs leading-[17px] text-muted">Enter your passphrase to decrypt the API keys stored on this device.</div>
          </div>
        </div>
        {!showCreate ? (
          <>
            <div className="flex gap-1.5">
              <Input
                type="password"
                value={pass}
                onChange={(e) => setPass(e.target.value)}
                placeholder="Vault passphrase"
                autoComplete="off"
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void unlock();
                }}
              />
              <Button size="sm" variant="primary" loading={busy === 'unlock'} onClick={() => void unlock()}>
                <Unlock className="h-3.5 w-3.5" />
                Unlock
              </Button>
            </div>
            <ErrorBox message={error} />
            <button
              type="button"
              onClick={() => {
                setShowCreate(true);
                setError(null);
                setPass('');
              }}
              className="text-2xs text-faint underline-offset-2 hover:text-muted hover:underline"
            >
              Forgot the passphrase? Create a new vault instead (old encrypted keys are replaced).
            </button>
          </>
        ) : (
          createForm
        )}
      </div>
    );
  }

  if (persistent) {
    return (
      <div className="border-b border-line-soft px-3 py-2.5">
        <div className="flex items-center gap-2">
          <ShieldCheck className="h-4 w-4 shrink-0 text-added" />
          <div className="min-w-0 flex-1">
            <div className="text-xs font-medium text-ink">Vault unlocked</div>
            <div className="text-2xs leading-4 text-faint">
              {credentialsCount > 0 ? `${credentialsCount} credential${credentialsCount === 1 ? '' : 's'} decrypted. ` : ''}Credentials are encrypted with your passphrase.
            </div>
          </div>
          <Button size="xs" variant="secondary" onClick={lock}>
            <Lock className="h-3 w-3" />
            Lock
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-2 border-b border-line-soft px-3 py-2.5">
      <div className="flex items-start gap-2">
        <KeyRound className="mt-0.5 h-4 w-4 shrink-0 text-muted" />
        <div className="min-w-0 flex-1">
          <div className="text-xs leading-[17px] text-muted">
            {credentialsCount > 0 ? 'Keys stay in memory for this session only.' : 'No vault passphrase is set.'} Set a passphrase to keep API keys encrypted on this device.
          </div>
        </div>
        {!showCreate && (
          <Button size="xs" variant="secondary" onClick={() => { setShowCreate(true); setError(null); }}>
            Set passphrase
          </Button>
        )}
      </div>
      {showCreate && createForm}
      <ErrorBox message={error} />
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* API keys & model catalog                                            */
/* ------------------------------------------------------------------ */

function ApiKeysSection() {
  const credentials = useChatStore((s) => s.credentials);
  const activeCredentialId = useChatStore((s) => s.activeCredentialId);
  const catalog = useChatStore((s) => s.catalog);
  const selectedModel = useChatStore((s) => s.selectedModel);

  const [formOpen, setFormOpen] = useState(credentials.length === 0);
  const [providerId, setProviderId] = useState<ProviderId>(PROVIDER_LIST[0]?.id ?? 'openai');
  const [name, setName] = useState('');
  const [secret, setSecret] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  const [extras, setExtras] = useState<Record<string, string>>({});
  const [saveBusy, setSaveBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const [rowBusy, setRowBusy] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const [catalogBusy, setCatalogBusy] = useState(false);
  const [modelQuery, setModelQuery] = useState('');

  const meta = useMemo(() => getProviderMeta(providerId), [providerId]);
  const activeCred = credentials.find((c) => c.id === activeCredentialId) ?? null;
  const activeEntry = activeCred ? catalog[activeCred.id] : undefined;

  useEffect(() => {
    if (!confirmDeleteId) return;
    const t = window.setTimeout(() => setConfirmDeleteId(null), 4000);
    return () => window.clearTimeout(t);
  }, [confirmDeleteId]);

  const chooseProvider = (id: ProviderId) => {
    setProviderId(id);
    setExtras({});
    setFormError(null);
  };

  const save = async () => {
    setFormError(null);
    if (meta.apiKeyRequired && !secret.trim()) {
      setFormError(`${meta.label} requires an API key.`);
      return;
    }
    const extra: Record<string, string> = {};
    for (const field of meta.extraFields ?? []) {
      const value = (extras[field.key] ?? '').trim();
      if (field.required && !value) {
        setFormError(`${field.label} is required for ${meta.label}.`);
        return;
      }
      if (value) extra[field.key] = value;
    }
    setSaveBusy(true);
    try {
      const cred = await addCredential({
        provider: providerId,
        name: name.trim() || meta.label,
        secret: secret.trim(),
        baseUrl: baseUrl.trim() || undefined,
        extra: Object.keys(extra).length ? extra : undefined,
      });
      useChatStore.getState().setActiveCredential(cred.id);
      await refreshModels(cred.id, true);
      const entry = useChatStore.getState().catalog[cred.id];
      const result = await testCredential(cred.id);
      if (result.ok) {
        toast({ title: `${meta.label} connected`, description: `${result.message}${entry?.status === 'ready' ? ` · ${entry.models.length} models` : ''}`, tone: 'success' });
      } else if (entry?.status === 'error') {
        toast({ title: `${meta.label} key saved`, description: `Connection test: ${result.message}`, tone: 'warn' });
      } else {
        toast({ title: `${meta.label} key saved`, description: result.message, tone: 'warn' });
      }
      setName('');
      setSecret('');
      setBaseUrl('');
      setExtras({});
      setFormOpen(false);
    } catch (err) {
      setFormError(errorMessage(err));
    } finally {
      setSaveBusy(false);
    }
  };

  const useThis = (cred: ProviderCredential) => {
    useChatStore.getState().setActiveCredential(cred.id);
    void refreshModels(cred.id);
    setModelQuery('');
  };

  const test = async (cred: ProviderCredential) => {
    setRowBusy(cred.id);
    try {
      const result = await testCredential(cred.id);
      toast({
        title: result.ok ? `${cred.name} connected` : `${cred.name} test failed`,
        description: result.ok ? `${result.message}` : result.message,
        tone: result.ok ? 'success' : 'error',
      });
    } catch (err) {
      toast({ title: 'Connection test failed', description: errorMessage(err), tone: 'error' });
    } finally {
      setRowBusy(null);
    }
  };

  const remove = async (cred: ProviderCredential) => {
    if (confirmDeleteId !== cred.id) {
      setConfirmDeleteId(cred.id);
      return;
    }
    setConfirmDeleteId(null);
    setRowBusy(cred.id);
    try {
      await removeCredential(cred.id);
      toast({ title: `Removed ${cred.name}`, tone: 'info' });
    } catch (err) {
      toast({ title: 'Could not remove credential', description: errorMessage(err), tone: 'error' });
    } finally {
      setRowBusy(null);
    }
  };

  const refreshCatalog = async (cred: ProviderCredential) => {
    setCatalogBusy(true);
    try {
      await refreshModels(cred.id, true);
      const entry = useChatStore.getState().catalog[cred.id];
      if (entry?.status === 'error') toast({ title: 'Could not load models', description: entry.error, tone: 'error' });
    } finally {
      setCatalogBusy(false);
    }
  };

  const models = activeEntry?.models ?? [];
  const filteredModels = useMemo(() => {
    const q = modelQuery.trim().toLowerCase();
    const list = q ? models.filter((m) => m.id.toLowerCase().includes(q) || (m.name ?? '').toLowerCase().includes(q)) : models;
    return list.slice(0, 300);
  }, [models, modelQuery]);

  return (
    <>
      <Section
        title="API keys"
        actions={
          <IconButton label={formOpen ? 'Close add key form' : 'Add API key'} size="sm" active={formOpen} onClick={() => { setFormOpen((v) => !v); setFormError(null); }}>
            <Plus className="h-3.5 w-3.5" />
          </IconButton>
        }
      >
        {formOpen && (
          <div className="space-y-2 rounded-md border border-line bg-elevated/60 p-2.5">
            <Field label="Provider">
              <Select value={providerId} onChange={(e) => chooseProvider(e.target.value as ProviderId)} className="w-full">
                {PROVIDER_LIST.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Name">
              <Input value={name} onChange={(e) => setName(e.target.value)} placeholder={meta.label} />
            </Field>
            <Field
              label="API key"
              hint={
                meta.apiKeyRequired
                  ? `Sent only to ${meta.label} through the editor transport. Stored in the encrypted vault.`
                  : `${meta.label} normally runs without a key. Add one only if your server requires it.`
              }
            >
              <Input
                type="password"
                value={secret}
                onChange={(e) => setSecret(e.target.value)}
                placeholder={meta.apiKeyRequired ? 'Paste API key' : 'Optional'}
                autoComplete="off"
                spellCheck={false}
              />
            </Field>
            {meta.keysUrl && (
              <button
                type="button"
                onClick={() => window.dispatchEvent(new CustomEvent('quantz:open-external', { detail: { url: meta.keysUrl } }))}
                className="text-2xs font-medium text-accent underline-offset-2 hover:underline"
              >
                Get a {meta.label} API key
              </button>
            )}
            <Field label="Base URL (optional)" hint={`Defaults to ${meta.apiBase}`}>
              <Input
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                placeholder={meta.apiBase}
                className="font-mono text-xs"
                spellCheck={false}
                autoComplete="off"
              />
            </Field>
            {(meta.extraFields ?? []).map((field) => (
              <Field key={field.key} label={`${field.label}${field.required ? '' : ' (optional)'}`}>
                <Input
                  type={field.secret ? 'password' : 'text'}
                  value={extras[field.key] ?? ''}
                  onChange={(e) => setExtras((cur) => ({ ...cur, [field.key]: e.target.value }))}
                  placeholder={field.placeholder}
                  autoComplete="off"
                  spellCheck={false}
                />
              </Field>
            ))}
            <ErrorBox message={formError} />
            <div className="flex items-center justify-end gap-2 pt-0.5">
              <Button size="sm" variant="secondary" onClick={() => { setFormOpen(false); setFormError(null); }} disabled={saveBusy}>
                Cancel
              </Button>
              <Button size="sm" variant="primary" loading={saveBusy} onClick={() => void save()}>
                {saveBusy ? 'Saving & testing…' : 'Save & test'}
              </Button>
            </div>
          </div>
        )}

        {credentials.length === 0 ? (
          <div className="rounded border border-dashed border-line px-2.5 py-3 text-xs leading-[18px] text-faint">
            No API keys yet. Add a key to use API Key Mode with any of the {PROVIDER_LIST.length} supported providers, or use Free API and Local AI models without a key.
          </div>
        ) : (
          <div className="space-y-2">
            {credentials.map((cred) => {
              const m = getProviderMeta(cred.provider);
              const entry = catalog[cred.id];
              const active = cred.id === activeCredentialId;
              const busy = rowBusy === cred.id;
              const confirming = confirmDeleteId === cred.id;
              return (
                <div key={cred.id} className={cn('rounded-md border bg-surface/60 p-2.5', active ? 'border-accent/30' : 'border-line-soft')}>
                  <div className="flex items-start gap-2">
                    <ProviderLogo provider={cred.provider} size={18} className="mt-0.5" />
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="truncate text-[12.5px] font-medium text-ink">{cred.name}</span>
                        {active && <Badge tone="accent">Active</Badge>}
                      </div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-2xs text-faint">
                        <span>{m.label}</span>
                        <span>·</span>
                        <span>{entry ? `${entry.models.length} model${entry.models.length === 1 ? '' : 's'}` : 'models not loaded'}</span>
                        {cred.baseUrl && (
                          <>
                            <span>·</span>
                            <span className="max-w-[180px] truncate font-mono">{cred.baseUrl}</span>
                          </>
                        )}
                      </div>
                      <div className="mt-1 flex items-start gap-1.5 text-2xs leading-4">
                        <StatusDot
                          className="mt-[3px]"
                          tone={cred.lastTestOk === true ? 'ok' : cred.lastTestOk === false ? 'error' : 'neutral'}
                        />
                        <span className={cn('min-w-0 break-words', cred.lastTestOk === false ? 'text-danger' : 'text-muted')}>
                          {cred.lastTestedAt
                            ? cred.lastTestMessage || (cred.lastTestOk ? 'Connected' : 'Connection failed')
                            : 'Not tested yet'}
                          {cred.lastTestedAt ? ` · ${relativeTime(cred.lastTestedAt)}` : ''}
                        </span>
                      </div>
                      <div className="mt-2 flex flex-wrap items-center gap-1.5">
                        <Button size="xs" variant={active ? 'secondary' : 'primary'} disabled={active || busy} onClick={() => useThis(cred)}>
                          {active ? 'In use' : 'Use'}
                        </Button>
                        <Button size="xs" variant="secondary" loading={busy && !confirming} disabled={busy} onClick={() => void test(cred)}>
                          Test
                        </Button>
                        <Button size="xs" variant={confirming ? 'danger' : 'ghost'} disabled={busy} onClick={() => void remove(cred)}>
                          {confirming ? 'Click again to delete' : 'Delete'}
                        </Button>
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </Section>

      <Section
        title="Model catalog"
        actions={
          activeCred ? (
            <IconButton label="Refresh models" size="sm" disabled={catalogBusy || activeEntry?.status === 'loading'} onClick={() => void refreshCatalog(activeCred)}>
              <RefreshCw className={cn('h-3.5 w-3.5', (catalogBusy || activeEntry?.status === 'loading') && 'animate-spin')} />
            </IconButton>
          ) : undefined
        }
      >
        {!activeCred ? (
          <div className="text-xs leading-[18px] text-faint">Add or select an API key to load the provider’s model list.</div>
        ) : (
          <>
            <div className="flex items-center gap-2 text-xs text-muted">
              <ProviderLogo provider={activeCred.provider} size={14} />
              <span className="min-w-0 truncate">
                <span className="font-medium text-ink">{activeCred.name}</span> · {getProviderMeta(activeCred.provider).label}
              </span>
            </div>
            {activeEntry?.status === 'loading' && (
              <div className="flex items-center gap-2 rounded border border-line-soft bg-surface/60 px-2 py-2 text-xs text-muted">
                <Spinner className="h-3.5 w-3.5" />
                Loading models from the provider…
              </div>
            )}
            {activeEntry?.status === 'error' && (
              <div className="space-y-1.5">
                <ErrorBox message={activeEntry.error ?? 'Could not list models.'} />
                <Button size="xs" variant="secondary" loading={catalogBusy} onClick={() => void refreshCatalog(activeCred)}>
                  Try again
                </Button>
              </div>
            )}
            {activeEntry?.status === 'ready' && (
              <>
                <div className="flex items-center gap-1.5">
                  <Input
                    value={modelQuery}
                    onChange={(e) => setModelQuery(e.target.value)}
                    placeholder={`Filter ${models.length} model${models.length === 1 ? '' : 's'}…`}
                    className="h-6 text-xs"
                    spellCheck={false}
                    autoComplete="off"
                  />
                </div>
                {models.length === 0 ? (
                  <div className="text-xs text-faint">The provider returned no models for this credential.</div>
                ) : filteredModels.length === 0 ? (
                  <div className="text-xs text-faint">No models match “{modelQuery}”.</div>
                ) : (
                  <div className="max-h-72 overflow-y-auto rounded border border-line-soft">
                    {filteredModels.map((m) => {
                      const selected = selectedModel?.provider === activeCred.provider && selectedModel.model === m.id;
                      const caps = m.capabilities;
                      const labels: string[] = [];
                      if (caps.contextWindow && caps.contextWindow >= 1000) labels.push(`${Math.round(caps.contextWindow / 1000)}K`);
                      else if (caps.contextWindow) labels.push(`${caps.contextWindow}`);
                      if (caps.tools) labels.push('Tools');
                      if (caps.vision) labels.push('Vision');
                      if (caps.reasoning) labels.push('Reasoning');
                      if (caps.inputCostPerMTok != null || caps.outputCostPerMTok != null) {
                        labels.push(`$${caps.inputCostPerMTok ?? 0}/${caps.outputCostPerMTok ?? 0} per Mtok`);
                      }
                      return (
                        <button
                          key={m.id}
                          type="button"
                          onClick={() => useChatStore.getState().setSelectedModel({ provider: activeCred.provider, model: m.id })}
                          className={cn(
                            'flex w-full items-start gap-1.5 border-b border-line-soft px-2 py-1.5 text-left transition-colors duration-fast last:border-b-0',
                            selected ? 'bg-active/70' : 'hover:bg-hover',
                          )}
                        >
                          {selected ? <Check className="mt-0.5 h-3 w-3 shrink-0 text-accent" /> : <span className="mt-0.5 h-3 w-3 shrink-0" />}
                          <span className="min-w-0 flex-1">
                            <span className="flex flex-wrap items-center gap-x-1.5">
                              <span className="truncate font-mono text-[11.5px] text-ink">{m.id}</span>
                              {m.deprecated && <Badge tone="warn">Deprecated</Badge>}
                            </span>
                            {m.name && m.name !== m.id && <span className="mt-0.5 block truncate text-2xs text-faint">{m.name}</span>}
                            {labels.length > 0 && (
                              <span className="mt-1 flex flex-wrap items-center gap-1">
                                {labels.map((label) => (
                                  <span key={label} className="rounded border border-line-soft px-1 py-px font-mono text-[10px] leading-[13px] text-faint">
                                    {label}
                                  </span>
                                ))}
                              </span>
                            )}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
                {models.length > filteredModels.length && (
                  <div className="text-2xs text-faint">
                    Showing {filteredModels.length} of {models.length} models. Type in the filter to narrow the list.
                  </div>
                )}
              </>
            )}
            {!activeEntry && (
              <div className="text-xs leading-[18px] text-faint">
                Models for this key have not been loaded yet.{' '}
                <button type="button" className="font-medium text-accent underline-offset-2 hover:underline" onClick={() => void refreshCatalog(activeCred)}>
                  Load models
                </button>
              </div>
            )}
          </>
        )}
      </Section>
    </>
  );
}

/* ------------------------------------------------------------------ */
/* Free API                                                            */
/* ------------------------------------------------------------------ */

const FREE_KINDS: FreeProviderKind[] = ['aihorde', 'gradio', 'custom', 'puter'];

function FreeApiSection() {
  const freeKind = useChatStore((s) => s.freeKind);
  const freeModels = useChatStore((s) => s.freeModels);
  const freeModelsStatus = useChatStore((s) => s.freeModelsStatus);
  const freeModelsError = useChatStore((s) => s.freeModelsError);
  const freeModel = useChatStore((s) => s.freeModel);
  const freeSpaceUrl = useChatStore((s) => s.freeSpaceUrl);
  const freeSpaceInfo = useChatStore((s) => s.freeSpaceInfo);
  const freeEndpoint = useChatStore((s) => s.freeEndpoint);

  const setFree = useChatStore.getState().setFree;

  const changeKind = (kind: FreeProviderKind) => {
    setFree({ freeKind: kind, freeModels: [], freeModelsStatus: 'idle', freeModelsError: null, freeSpaceInfo: null, freeModel: null });
  };

  const updateEndpoint = (patch: Partial<typeof freeEndpoint>) => {
    setFree({ freeEndpoint: { ...useChatStore.getState().freeEndpoint, ...patch } });
  };

  const discoverCustom = async () => {
    if (vaultIsPersistent()) await saveVaultChanges().catch(() => undefined);
    await refreshFreeModels();
    const state = useChatStore.getState();
    if (state.freeModelsStatus === 'ready' && state.freeModels.length > 0) {
      toast({ title: `Found ${state.freeModels.length} model${state.freeModels.length === 1 ? '' : 's'}`, tone: 'success' });
    }
  };

  const loading = freeModelsStatus === 'loading';
  const modelSelect = freeModels.length > 0 && (
    <Field label={freeKind === 'aihorde' ? 'AI Horde model' : freeKind === 'custom' ? 'Active model' : 'Model'}>
      <Select value={freeModel ?? ''} onChange={(e) => setFree({ freeModel: e.target.value })} className="w-full">
        {!freeModels.some((m) => m.id === freeModel) && <option value="">Select a model…</option>}
        {freeModels.map((m) => (
          <option key={m.id} value={m.id}>
            {m.name}
            {m.workers != null ? ` · ${m.workers} worker${m.workers === 1 ? '' : 's'}` : ''}
            {m.provider === 'custom' ? ` (${m.id})` : ''}
          </option>
        ))}
      </Select>
    </Field>
  );

  return (
    <Section title="Free API">
      <Field label="Free provider" hint="Free API needs no key. Requests go to free community or public endpoints; availability and speed vary.">
        <Select value={freeKind} onChange={(e) => changeKind(e.target.value as FreeProviderKind)} className="w-full">
          {FREE_KINDS.map((kind) => (
            <option key={kind} value={kind}>
              {FREE_PROVIDER_LABELS[kind]}
            </option>
          ))}
        </Select>
      </Field>

      {freeKind === 'aihorde' && (
        <>
          <p className="text-xs leading-[18px] text-muted">
            Anonymous access to community-hosted models through aihorde.net. Requests wait in a queue until a volunteer worker picks them up; no API key is required.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="secondary" loading={loading} onClick={() => void refreshFreeModels()}>
              <RefreshCw className="h-3.5 w-3.5" />
              {freeModels.length ? 'Reload models' : 'Load AI Horde models'}
            </Button>
            {freeModelsStatus === 'ready' && (
              <span className="text-2xs text-faint">
                {freeModels.length} model{freeModels.length === 1 ? '' : 's'} available
              </span>
            )}
          </div>
          {freeModelsStatus === 'error' && <ErrorBox message={freeModelsError ?? 'Could not load AI Horde models.'} />}
          {freeModelsStatus === 'ready' && freeModels.length === 0 && <div className="text-xs text-faint">AI Horde returned no models right now. Try reloading.</div>}
          {freeModelsStatus === 'ready' && modelSelect}
        </>
      )}

      {freeKind === 'gradio' && (
        <>
          <Field label="Hugging Face Space URL or id" hint="A public Gradio Space, for example Qwen/Qwen2.5-Coder-Artifacts or https://huggingface.co/spaces/…">
            <Input
              value={freeSpaceUrl}
              onChange={(e) => setFree({ freeSpaceUrl: e.target.value })}
              placeholder="Qwen/Qwen2.5-Coder-Artifacts"
              className="font-mono text-xs"
              spellCheck={false}
              autoComplete="off"
            />
          </Field>
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="secondary" loading={loading} onClick={() => void refreshFreeModels()}>
              <Search className="h-3.5 w-3.5" />
              Probe Space
            </Button>
            {freeSpaceInfo && <span className="text-2xs text-faint">Connected in {(freeSpaceInfo.connectMs / 1000).toFixed(1)} s</span>}
          </div>
          {freeModelsStatus === 'error' && <ErrorBox message={freeModelsError ?? 'Could not probe the Space.'} />}
          {freeSpaceInfo && (
            <div className="rounded border border-line-soft bg-surface/60 p-2 text-xs leading-[17px]">
              <div className="font-mono text-[11px] text-ink">{freeSpaceInfo.reference}</div>
              <div className="mt-1 text-muted">
                Chat endpoint:{' '}
                {freeSpaceInfo.chatEndpoint ? (
                  <span className="font-mono text-[11px] text-accent">{freeSpaceInfo.chatEndpoint}</span>
                ) : (
                  <span className="text-warn">none detected</span>
                )}
              </div>
              {freeSpaceInfo.endpoints.length > 0 && (
                <div className="mt-1 break-words text-faint">
                  Endpoints: {freeSpaceInfo.endpoints.map((e) => e.name).slice(0, 8).join(', ')}
                  {freeSpaceInfo.endpoints.length > 8 ? '…' : ''}
                </div>
              )}
              {!freeSpaceInfo.chatEndpoint && (
                <div className="mt-1 text-2xs leading-4 text-warn">
                  This Space has no chat-like endpoint. Try a text-generation or chat Space.
                </div>
              )}
            </div>
          )}
        </>
      )}

      {freeKind === 'custom' && (
        <>
          <Field label="Display name">
            <Input value={freeEndpoint.name} onChange={(e) => updateEndpoint({ name: e.target.value })} placeholder="My endpoint" />
          </Field>
          <Field label="Endpoint URL" hint="Base URL or a full /chat/completions path. Any OpenAI-compatible no-key endpoint works.">
            <Input
              value={freeEndpoint.url}
              onChange={(e) => updateEndpoint({ url: e.target.value })}
              placeholder="https://my-endpoint.example/v1"
              className="font-mono text-xs"
              spellCheck={false}
              autoComplete="off"
            />
          </Field>
          <Field label="Model id" hint="Used to pick or label the model, including when the endpoint does not list models.">
            <Input
              value={freeEndpoint.modelId}
              onChange={(e) => updateEndpoint({ modelId: e.target.value })}
              placeholder="e.g. llama-3.1-8b-instruct"
              className="font-mono text-xs"
              spellCheck={false}
              autoComplete="off"
            />
          </Field>
          <div className="grid grid-cols-2 gap-2">
            <Field label="API format">
              <Select
                value={freeEndpoint.apiFormat}
                onChange={(e) => updateEndpoint({ apiFormat: e.target.value as typeof freeEndpoint.apiFormat })}
                className="w-full"
              >
                <option value="openai-chat">OpenAI chat</option>
                <option value="openai-completions">OpenAI completions</option>
              </Select>
            </Field>
            <div className="flex items-end justify-between gap-2 pb-1">
              <span className="text-xs font-medium text-muted">Streaming</span>
              <Switch checked={freeEndpoint.streaming} onChange={(v) => updateEndpoint({ streaming: v })} label="Streaming" />
            </div>
          </div>
          <Field label="API key (optional)" hint="Leave empty for anonymous endpoints. Stored in the encrypted vault when a passphrase is set.">
            <Input
              type="password"
              value={freeEndpoint.apiKey ?? ''}
              onChange={(e) => updateEndpoint({ apiKey: e.target.value || undefined })}
              onBlur={() => {
                if (vaultIsPersistent()) void saveVaultChanges().catch(() => undefined);
              }}
              placeholder="Optional bearer token"
              autoComplete="off"
              spellCheck={false}
            />
          </Field>
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="secondary" loading={loading} onClick={() => void discoverCustom()}>
              <Search className="h-3.5 w-3.5" />
              Discover models
            </Button>
            {freeModelsStatus === 'ready' && (
              <span className="text-2xs text-faint">
                {freeModels.length} model{freeModels.length === 1 ? '' : 's'}
              </span>
            )}
          </div>
          {freeModelsStatus === 'error' && <ErrorBox message={freeModelsError ?? 'Could not discover models.'} />}
          {freeModelsStatus === 'ready' && freeModels.length === 0 && (
            <div className="text-xs leading-[17px] text-faint">The endpoint listed no models. Enter a model id above and send a message to try it directly.</div>
          )}
          {freeModelsStatus === 'ready' && modelSelect}
        </>
      )}

      {freeKind === 'puter' && (
        <>
          <p className="text-xs leading-[18px] text-muted">
            Puter uses models through your own Puter account. A Puter sign-in window opens the first time you send a message in Free API → Puter mode. Quantz does not store Puter credentials.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="secondary" loading={loading} onClick={() => void refreshFreeModels()}>
              <RefreshCw className="h-3.5 w-3.5" />
              Check Puter setup
            </Button>
          </div>
          {freeModelsStatus === 'error' && <ErrorBox message={freeModelsError ?? 'Puter setup check failed.'} />}
          {freeModelsStatus === 'ready' && freeModels[0] && (
            <div className="rounded border border-line-soft bg-surface/60 p-2 text-xs leading-[17px] text-muted">
              {freeModels[0].description ?? 'Ready when you send a message.'}
            </div>
          )}
        </>
      )}
    </Section>
  );
}

/* ------------------------------------------------------------------ */
/* Local AI models                                                     */
/* ------------------------------------------------------------------ */

interface DownloadDialogState {
  repoId: string;
  label?: string;
  preferredFile?: string;
  loading: boolean;
  files: GgufFile[];
  selectedFile: string;
  loadError?: string;
  actionError?: string;
}

function LocalModelsSection() {
  const localModels = useChatStore((s) => s.localModels);
  const modelDownloads = useChatStore((s) => s.modelDownloads);
  const activeLocalModelId = useChatStore((s) => s.activeLocalModelId);
  const environments = useEnvStore((s) => s.environments);
  const activeEnvironmentId = useEnvStore((s) => s.activeEnvironmentId);
  const workerEnv = environments.find((e) => e.id === activeEnvironmentId && (e.status === 'ready' || e.status === 'connected')) ?? null;
  const info = workerEnv?.info ?? null;
  const envId = workerEnv?.id ?? null;

  const [listing, setListing] = useState(false);
  const [rowBusy, setRowBusy] = useState<{ id: string; action: 'load' | 'unload' | 'remove' | 'download' } | null>(null);
  const [modelErrors, setModelErrors] = useState<Record<string, string>>({});
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);

  const [dl, setDl] = useState<DownloadDialogState | null>(null);
  const [dlBusy, setDlBusy] = useState(false);

  const [hfQuery, setHfQuery] = useState('');
  const [hfResults, setHfResults] = useState<HfModelSummary[] | null>(null);
  const [hfLoading, setHfLoading] = useState(false);
  const [hfError, setHfError] = useState<string | null>(null);
  const hfAbort = useRef<AbortController | null>(null);

  useEffect(() => {
    if (envId) void refreshLocalModels();
  }, [envId]);

  useEffect(() => () => hfAbort.current?.abort(), []);

  useEffect(() => {
    if (!confirmRemoveId) return;
    const t = window.setTimeout(() => setConfirmRemoveId(null), 4000);
    return () => window.clearTimeout(t);
  }, [confirmRemoveId]);

  const machine = useMemo<MachineResources>(() => {
    if (!info || !workerEnv) return {};
    return {
      label: workerEnv.name,
      totalMemMb: info.totalMemMb,
      freeMemMb: info.freeMemMb,
      vramMb: info.vramMb,
      gpu: info.gpu,
      storageFreeMb: info.storageFreeMb,
      storageTotalMb: info.storageTotalMb,
      cpuThreads: info.cpuCount,
    };
  }, [info, workerEnv]);

  const recommended = useMemo(() => recommendedForMachine(machine), [machine]);

  const refresh = useCallback(async () => {
    setListing(true);
    try {
      await refreshLocalModels();
    } finally {
      setListing(false);
    }
  }, []);

  const openRepo = async (repoId: string, opts: { preferredFile?: string; label?: string } = {}) => {
    setDl({ repoId, label: opts.label, preferredFile: opts.preferredFile, loading: true, files: [], selectedFile: '' });
    try {
      const all = await getGgufFiles(repoId);
      const files = usableGgufFiles(all);
      if (files.length === 0) {
        setDl((cur) =>
          cur && cur.repoId === repoId
            ? { ...cur, loading: false, loadError: 'This repository has no single-file GGUF model Quantz can download (split shards and projector files are skipped).' }
            : cur,
        );
        return;
      }
      const selected = files.find((f) => f.filename === opts.preferredFile)?.filename ?? files[0].filename;
      setDl((cur) => (cur && cur.repoId === repoId ? { ...cur, loading: false, files, selectedFile: selected } : cur));
    } catch (err) {
      const message = errorMessage(err);
      setDl((cur) => (cur && cur.repoId === repoId ? { ...cur, loading: false, loadError: message } : cur));
    }
  };

  const closeDl = () => {
    if (!dlBusy) setDl(null);
  };

  const selectedFile = dl ? dl.files.find((f) => f.filename === dl.selectedFile) ?? dl.files[0] ?? null : null;
  const estimate = selectedFile ? estimateRequirements(selectedFile, { contextSize: 8192 }) : null;
  const totalMem = info?.totalMemMb ?? 0;
  const vram = info?.vramMb ?? 0;
  const memoryTight = Boolean(estimate && totalMem > 0 && estimate.estimatedRamMb > totalMem && vram < estimate.estimatedRamMb);

  const confirmDownload = async () => {
    if (!dl || !selectedFile) return;
    setDlBusy(true);
    setDl((cur) => (cur ? { ...cur, actionError: undefined } : cur));
    try {
      await startLocalModelDownload({
        repoId: dl.repoId,
        filename: selectedFile.filename,
        url: selectedFile.downloadUrl,
        sha256: selectedFile.sha256,
        sizeBytes: selectedFile.sizeBytes,
      });
      toast({ title: 'Download started', description: `${selectedFile.filename} → ${workerEnv?.name ?? 'environment'}`, tone: 'success' });
      setDl(null);
    } catch (err) {
      const message = errorMessage(err);
      setDl((cur) => (cur ? { ...cur, actionError: message } : cur));
      toast({ title: 'Could not start the download', description: message, tone: 'error' });
    } finally {
      setDlBusy(false);
    }
  };

  const runHfSearch = async () => {
    hfAbort.current?.abort();
    const controller = new AbortController();
    hfAbort.current = controller;
    setHfLoading(true);
    setHfError(null);
    try {
      const res = await searchHuggingFaceModels({ query: hfQuery.trim() || undefined, limit: 20, sort: 'downloads', ggufOnly: true }, controller.signal);
      if (controller.signal.aborted) return;
      setHfResults(res.models);
    } catch (err) {
      if (controller.signal.aborted) return;
      setHfError(errorMessage(err));
    } finally {
      if (hfAbort.current === controller) setHfLoading(false);
    }
  };

  const control = async (action: 'pause' | 'resume' | 'cancel', downloadId: string) => {
    setRowBusy({ id: downloadId, action: 'download' });
    try {
      await controlLocalDownload(action, downloadId);
    } catch (err) {
      toast({ title: `Could not ${action} the download`, description: errorMessage(err), tone: 'error' });
    } finally {
      setRowBusy(null);
    }
  };

  const load = async (model: LocalModelRecord) => {
    setRowBusy({ id: model.id, action: 'load' });
    setModelErrors((cur) => ({ ...cur, [model.id]: '' }));
    try {
      const endpoint = await loadLocalModel(model.id);
      toast({ title: `${model.displayName} loaded`, description: endpoint, tone: 'success' });
    } catch (err) {
      const message = errorMessage(err);
      setModelErrors((cur) => ({ ...cur, [model.id]: message }));
      toast({ title: 'Could not load model', description: message, tone: 'error' });
    } finally {
      setRowBusy(null);
    }
  };

  const unload = async (model: LocalModelRecord) => {
    setRowBusy({ id: model.id, action: 'unload' });
    setModelErrors((cur) => ({ ...cur, [model.id]: '' }));
    try {
      await unloadLocalModel(model.id);
      toast({ title: `${model.displayName} unloaded`, tone: 'info' });
    } catch (err) {
      const message = errorMessage(err);
      setModelErrors((cur) => ({ ...cur, [model.id]: message }));
      toast({ title: 'Could not unload model', description: message, tone: 'error' });
    } finally {
      setRowBusy(null);
    }
  };

  const remove = async (model: LocalModelRecord) => {
    if (confirmRemoveId !== model.id) {
      setConfirmRemoveId(model.id);
      return;
    }
    setConfirmRemoveId(null);
    setRowBusy({ id: model.id, action: 'remove' });
    try {
      await removeLocalModel(model.id);
      toast({ title: `${model.displayName} removed`, tone: 'info' });
    } catch (err) {
      const message = errorMessage(err);
      setModelErrors((cur) => ({ ...cur, [model.id]: message }));
      toast({ title: 'Could not remove model', description: message, tone: 'error' });
    } finally {
      setRowBusy(null);
    }
  };

  if (!workerEnv) {
    return (
      <Section title="Local AI models">
        <EmptyState
          compact
          icon={<Cpu className="h-5 w-5" />}
          title="No environment connected"
          description="Connect an environment in Cloud to download and run GGUF models on that machine. Models are never downloaded automatically."
          actions={
            <Button size="sm" variant="primary" onClick={() => useAppStore.getState().setConnectDialogOpen(true)}>
              Connect environment
            </Button>
          }
        />
      </Section>
    );
  }

  const activeDownloads = modelDownloads.filter((d) => d.state !== 'completed' && d.state !== 'cancelled');

  return (
    <>
      <Section
        title="Local AI models"
        actions={
          <IconButton label="Refresh models on this machine" size="sm" disabled={listing} onClick={() => void refresh()}>
            <RefreshCw className={cn('h-3.5 w-3.5', listing && 'animate-spin')} />
          </IconButton>
        }
      >
        <div className="flex items-start gap-2 rounded-md border border-line-soft bg-surface/60 p-2.5">
          <HardDrive className="mt-0.5 h-4 w-4 shrink-0 text-muted" />
          <div className="min-w-0 flex-1">
            <div className="truncate text-[12.5px] font-medium text-ink">{workerEnv.name}</div>
            <div className="mt-0.5 text-xs leading-[17px] text-muted">
              {info ? `${info.os} · ${info.arch} · ${info.cpuCount} cores · ${formatGb(info.totalMemMb)} GB RAM` : 'Connected environment'}
              {info?.vramMb ? ` · ${formatGb(info.vramMb)} GB VRAM` : ''}
            </div>
            <div className="mt-0.5 text-2xs leading-4 text-faint">
              Models download to this machine’s data directory and run through llama.cpp there. They are never fetched automatically.
            </div>
          </div>
        </div>

        {activeDownloads.length > 0 && (
          <div className="space-y-2">
            <div className="text-2xs font-semibold uppercase tracking-[0.07em] text-faint">Downloads</div>
            {activeDownloads.map((d) => {
              const pct = d.totalBytes > 0 ? (d.receivedBytes / d.totalBytes) * 100 : 0;
              const busy = rowBusy?.id === d.downloadId;
              const tone = d.state === 'error' ? 'danger' : d.state === 'paused' ? 'warn' : 'accent';
              return (
                <div key={d.downloadId} className="rounded-md border border-line-soft bg-surface/60 p-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="truncate font-mono text-[11.5px] text-ink" title={d.filename}>
                        {d.filename}
                      </div>
                      <div className="truncate text-2xs text-faint">{d.repoId}</div>
                    </div>
                    <Badge tone={d.state === 'error' ? 'danger' : d.state === 'paused' ? 'warn' : 'info'}>{d.state}</Badge>
                  </div>
                  <div className="mt-2">
                    <ProgressBar value={pct} tone={tone} />
                  </div>
                  <div className="mt-1 flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-2xs text-faint">
                    <span>
                      {formatBytes(d.receivedBytes)} / {formatBytes(d.totalBytes)} · {pct.toFixed(pct >= 10 ? 0 : 1)}%
                    </span>
                    {d.speedBps != null && d.speedBps > 0 && d.state === 'downloading' && <span>{formatBytes(d.speedBps)}/s</span>}
                  </div>
                  {d.error && <div className="mt-1.5 text-xs leading-[17px] text-danger">{d.error}</div>}
                  <div className="mt-2 flex flex-wrap items-center gap-1.5">
                    {(d.state === 'downloading' || d.state === 'queued') && (
                      <Button size="xs" variant="secondary" disabled={busy} onClick={() => void control('pause', d.downloadId)}>
                        <Pause className="h-3 w-3" />
                        Pause
                      </Button>
                    )}
                    {d.state === 'paused' && (
                      <Button size="xs" variant="secondary" disabled={busy} onClick={() => void control('resume', d.downloadId)}>
                        <Play className="h-3 w-3" />
                        Resume
                      </Button>
                    )}
                    <Button size="xs" variant="ghost" disabled={busy} onClick={() => void control('cancel', d.downloadId)}>
                      <X className="h-3 w-3" />
                      Cancel
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        <div className="space-y-2">
          <div className="text-2xs font-semibold uppercase tracking-[0.07em] text-faint">Installed on this machine</div>
          {localModels.length === 0 ? (
            <div className="rounded border border-dashed border-line px-2.5 py-2.5 text-xs leading-[18px] text-faint">
              No models on this machine yet. Pick a recommended model or search Hugging Face below.
            </div>
          ) : (
            localModels.map((m) => {
              const busy = rowBusy?.id === m.id ? rowBusy.action : null;
              const active = m.id === activeLocalModelId;
              const confirming = confirmRemoveId === m.id;
              const err = modelErrors[m.id];
              return (
                <div key={m.id} className={cn('rounded-md border bg-surface/60 p-2.5', active ? 'border-accent/30' : 'border-line-soft')}>
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="truncate text-[12.5px] font-medium text-ink">{m.displayName || m.filename}</span>
                        {m.loaded && (
                          <Badge tone="accent">
                            <Check className="h-2.5 w-2.5" />
                            Loaded
                          </Badge>
                        )}
                        {active && <Badge tone="outline">Active</Badge>}
                        {m.status !== 'downloaded' && <Badge tone={m.status === 'error' ? 'danger' : 'warn'}>{m.status}</Badge>}
                      </div>
                      <div className="mt-0.5 truncate font-mono text-2xs text-faint">{m.repoId} / {m.filename}</div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-2xs text-muted">
                        <span>{formatBytes(m.sizeBytes)}</span>
                        {m.quantization && (
                          <>
                            <span>·</span>
                            <span>{formatQuantLabel(m.quantization)}</span>
                          </>
                        )}
                        {m.parameters && (
                          <>
                            <span>·</span>
                            <span>{m.parameters}</span>
                          </>
                        )}
                        {m.loaded && m.endpoint && (
                          <>
                            <span>·</span>
                            <span className="font-mono">{m.endpoint}</span>
                          </>
                        )}
                      </div>
                    </div>
                  </div>
                  {err && <div className="mt-1.5 text-xs leading-[17px] text-danger">{err}</div>}
                  <div className="mt-2 flex flex-wrap items-center gap-1.5">
                    {m.loaded ? (
                      <Button size="xs" variant="secondary" loading={busy === 'unload'} disabled={!!busy} onClick={() => void unload(m)}>
                        Unload
                      </Button>
                    ) : (
                      <Button
                        size="xs"
                        variant="primary"
                        loading={busy === 'load'}
                        disabled={!!busy || m.status !== 'downloaded'}
                        onClick={() => void load(m)}
                      >
                        Load
                      </Button>
                    )}
                    <Button
                      size="xs"
                      variant="secondary"
                      disabled={active}
                      onClick={() => {
                        useChatStore.getState().setActiveLocalModel(m.id);
                        toast({ title: `${m.displayName || m.filename} set as active model`, tone: 'info' });
                      }}
                    >
                      {active ? 'Active' : 'Set active'}
                    </Button>
                    <Button size="xs" variant={confirming ? 'danger' : 'ghost'} disabled={!!busy} onClick={() => void remove(m)}>
                      {confirming ? 'Click again to delete' : 'Delete'}
                    </Button>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </Section>

      <Section title="Download models" defaultOpen>
        <div>
          <div className="mb-1 text-2xs font-semibold uppercase tracking-[0.07em] text-faint">Recommended for this machine</div>
          <div className="max-h-72 overflow-y-auto rounded border border-line-soft">
            {recommended.map((r) => {
              const tone: 'accent' | 'info' | 'warn' | 'danger' | 'neutral' =
                r.verdict === 'easy' ? 'accent' : r.verdict === 'fits' ? 'info' : r.verdict === 'tight' ? 'warn' : r.verdict === 'too-large' ? 'danger' : 'neutral';
              const verdictLabel =
                r.verdict === 'easy' ? 'Runs easily' : r.verdict === 'fits' ? 'Fits' : r.verdict === 'tight' ? 'Tight fit' : r.verdict === 'too-large' ? 'Too large' : 'Fit unknown';
              return (
                <div key={r.model.repoId} className="border-b border-line-soft px-2 py-2 last:border-b-0">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="truncate text-[12.5px] font-medium text-ink">{r.model.label}</div>
                      <div className="truncate font-mono text-2xs text-faint">{r.model.repoId}</div>
                    </div>
                    <Badge tone={tone}>{verdictLabel}</Badge>
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-x-1.5 text-2xs text-muted">
                    <span>{r.model.preferredQuant}</span>
                    <span>·</span>
                    <span>{r.model.parametersLabel} params</span>
                    <span>·</span>
                    <span>{formatBytes(r.file.sizeBytes)}</span>
                    <span>·</span>
                    <span>{r.model.license}</span>
                  </div>
                  <p className="mt-1 text-2xs leading-4 text-faint">{r.model.notes}</p>
                  <div className="mt-1.5">
                    <Button
                      size="xs"
                      variant="secondary"
                      onClick={() => void openRepo(r.model.repoId, { preferredFile: r.model.preferredFile, label: r.model.label })}
                    >
                      <Download className="h-3 w-3" />
                      Download…
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        <div>
          <div className="mb-1 text-2xs font-semibold uppercase tracking-[0.07em] text-faint">Search Hugging Face</div>
          <form
            className="flex gap-1.5"
            onSubmit={(e) => {
              e.preventDefault();
              void runHfSearch();
            }}
          >
            <Input
              value={hfQuery}
              onChange={(e) => setHfQuery(e.target.value)}
              placeholder="Search GGUF models, e.g. Qwen2.5 Coder"
              spellCheck={false}
              autoComplete="off"
            />
            <Button type="submit" size="sm" variant="secondary" loading={hfLoading}>
              <Search className="h-3.5 w-3.5" />
              Search
            </Button>
          </form>
          {hfError && <div className="mt-1.5"><ErrorBox message={hfError} /></div>}
          {hfResults && (
            <div className="mt-2">
              {hfResults.length === 0 ? (
                <div className="text-xs text-faint">No GGUF repositories found. Try a different query.</div>
              ) : (
                <div className="max-h-64 overflow-y-auto rounded border border-line-soft">
                  {hfResults.map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => void openRepo(m.id)}
                      className="flex w-full items-center gap-2 border-b border-line-soft px-2 py-1.5 text-left transition-colors duration-fast last:border-b-0 hover:bg-hover"
                    >
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-mono text-[11.5px] text-ink">{m.id}</span>
                        <span className="mt-0.5 block truncate text-2xs text-faint">
                          {formatCount(m.downloads)} downloads · {formatCount(m.likes)} likes
                          {m.parametersLabel ? ` · ${m.parametersLabel}` : ''}
                          {m.gated ? ' · gated' : ''}
                        </span>
                      </span>
                      <Download className="h-3.5 w-3.5 shrink-0 text-faint" />
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
          <p className="mt-1.5 text-2xs leading-4 text-faint">
            File sizes and SHA-256 hashes are read from the Hugging Face API before download. Gated repositories are hidden.
          </p>
        </div>
      </Section>

      <Modal
        open={dl != null}
        onClose={closeDl}
        title="Download model to environment"
        description={dl ? `${dl.repoId} → ${workerEnv.name}` : undefined}
        width="lg"
        footer={
          dl ? (
            <>
              <Button variant="secondary" size="sm" onClick={closeDl} disabled={dlBusy}>
                Cancel
              </Button>
              <Button
                variant="primary"
                size="sm"
                loading={dlBusy}
                disabled={dl.loading || !selectedFile || Boolean(dl.loadError)}
                onClick={() => void confirmDownload()}
              >
                {selectedFile ? `Download ${formatBytes(selectedFile.sizeBytes)}` : 'Download'}
              </Button>
            </>
          ) : undefined
        }
      >
        {dl && (
          <div className="space-y-3">
            {dl.loading && (
              <div className="flex items-center gap-2 rounded border border-line-soft bg-surface/60 px-2.5 py-3 text-xs text-muted">
                <Spinner className="h-3.5 w-3.5" />
                Reading GGUF files from Hugging Face…
              </div>
            )}
            {dl.loadError && <ErrorBox message={dl.loadError} />}
            {selectedFile && estimate && (
              <>
                {dl.files.length > 0 && (
                  <Field label="File">
                    <Select value={dl.selectedFile} onChange={(e) => setDl((cur) => (cur ? { ...cur, selectedFile: e.target.value, actionError: undefined } : cur))} className="w-full">
                      {dl.files.map((f) => (
                        <option key={f.filename} value={f.filename}>
                          {f.filename} · {formatQuantLabel(f.quantization)} · {formatBytes(f.sizeBytes)}
                        </option>
                      ))}
                    </Select>
                  </Field>
                )}
                <div className="rounded-md border border-line-soft bg-surface/60 p-2.5 text-xs">
                  <dl className="space-y-1.5">
                    <div className="flex gap-2">
                      <dt className="w-24 shrink-0 text-faint">Repository</dt>
                      <dd className="min-w-0 break-all font-mono text-[11px] text-ink">{dl.repoId}</dd>
                    </div>
                    <div className="flex gap-2">
                      <dt className="w-24 shrink-0 text-faint">File</dt>
                      <dd className="min-w-0 break-all font-mono text-[11px] text-ink">{selectedFile.filename}</dd>
                    </div>
                    <div className="flex gap-2">
                      <dt className="w-24 shrink-0 text-faint">Size</dt>
                      <dd className="min-w-0 text-ink">
                        <span className="font-medium">{formatBytes(selectedFile.sizeBytes)}</span>
                        <span className="text-faint"> ({selectedFile.sizeBytes.toLocaleString()} bytes)</span>
                      </dd>
                    </div>
                    <div className="flex gap-2">
                      <dt className="w-24 shrink-0 text-faint">Quantization</dt>
                      <dd className="min-w-0 text-ink">
                        {formatQuantLabel(selectedFile.quantization)}
                        {selectedFile.parametersLabel ? ` · ${selectedFile.parametersLabel} parameters` : ''}
                        {selectedFile.contextLength ? ` · ${formatCount(selectedFile.contextLength)} ctx` : ''}
                      </dd>
                    </div>
                    <div className="flex gap-2">
                      <dt className="w-24 shrink-0 text-faint">Target machine</dt>
                      <dd className="min-w-0 text-ink">
                        {workerEnv.name}
                        {info ? ` · ${info.os}/${info.arch} · ${formatGb(info.totalMemMb)} GB RAM` : ''}
                      </dd>
                    </div>
                    <div className="flex gap-2">
                      <dt className="w-24 shrink-0 text-faint">Memory estimate</dt>
                      <dd className="min-w-0 text-ink">
                        ~{formatGb(estimate.estimatedRamMb)} GB RAM at {formatCount(estimate.contextSize)} token context
                        {estimate.kvCacheMb ? ` (${formatGb(estimate.weightsMb)} GB weights + ${formatGb(estimate.kvCacheMb)} GB KV cache)` : ''}
                      </dd>
                    </div>
                  </dl>
                  <p className="mt-2 text-2xs leading-4 text-faint">
                    Memory numbers are planning estimates, not measurements. Actual use depends on architecture, context size and GPU offload.
                    {estimate.usedFallbackParams ? ' This estimate assumes a 7B-class model because the file name does not state its parameter count.' : ''}
                  </p>
                </div>
                {memoryTight && (
                  <div className="rounded border border-warn/25 bg-warn/10 px-2.5 py-2 text-xs leading-[17px] text-warn">
                    The estimated memory ({formatGb(estimate.estimatedRamMb)} GB) is larger than this machine’s RAM ({formatGb(totalMem)} GB). Generation may be slow or fail unless the model is smaller.
                  </div>
                )}
                <div className="rounded border border-line-soft px-2.5 py-2 text-xs leading-[18px] text-muted">
                  Quantz will download this file over the network to <span className="font-medium text-ink">{workerEnv.name}</span> and verify it before use. Nothing is downloaded until you confirm. Large models can take a long time and use several GB of disk space.
                </div>
                <ErrorBox message={dl.actionError} />
              </>
            )}
          </div>
        )}
      </Modal>
    </>
  );
}

/* ------------------------------------------------------------------ */
/* Usage                                                               */
/* ------------------------------------------------------------------ */

function UsageSection() {
  const usage = useChatStore((s) => s.usage);
  const totals = useChatStore((s) => s.usageTotals);
  const totalTokens = totals.totalTokens ?? (totals.inputTokens ?? 0) + (totals.outputTokens ?? 0);
  const records = usage.slice(0, 15);
  return (
    <Section title="Usage">
      <div className="grid grid-cols-3 gap-2">
        <div className="rounded-md border border-line-soft bg-surface/60 px-2.5 py-2">
          <div className="text-2xs uppercase tracking-[0.06em] text-faint">Requests</div>
          <div className="mt-0.5 font-mono text-[15px] text-ink">{formatCount(totals.requests ?? 0)}</div>
        </div>
        <div className="rounded-md border border-line-soft bg-surface/60 px-2.5 py-2">
          <div className="text-2xs uppercase tracking-[0.06em] text-faint">Tokens</div>
          <div className="mt-0.5 font-mono text-[15px] text-ink">{formatCount(totalTokens)}</div>
        </div>
        <div className="rounded-md border border-line-soft bg-surface/60 px-2.5 py-2">
          <div className="text-2xs uppercase tracking-[0.06em] text-faint">Cost</div>
          <div className="mt-0.5 font-mono text-[15px] text-ink">{formatCost(totals.costUsd)}</div>
        </div>
      </div>
      {records.length === 0 ? (
        <div className="text-xs text-faint">No usage recorded in this session yet.</div>
      ) : (
        <div className="divide-y divide-line-soft rounded border border-line-soft">
          {records.map((r) => (
            <div key={r.id} className="flex items-start justify-between gap-2 px-2 py-1.5">
              <div className="min-w-0">
                <div className="truncate font-mono text-[11px] text-ink">{r.model}</div>
                <div className="truncate text-2xs text-faint">
                  {r.mode} · {r.provider}
                </div>
              </div>
              <div className="shrink-0 text-right">
                <div className="font-mono text-[11px] text-muted">
                  {formatCount(r.inputTokens)} in / {formatCount(r.outputTokens)} out
                </div>
                <div className="text-2xs text-faint">
                  {formatCost(r.costUsd)} · {relativeTime(r.timestamp)}
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
      <p className="text-2xs leading-4 text-faint">Cost is based on provider-reported prices per million tokens. Free API and local models do not bill per token.</p>
    </Section>
  );
}

/* ------------------------------------------------------------------ */
/* Panel                                                               */
/* ------------------------------------------------------------------ */

export function ModelsPanel() {
  const vaultLocked = useChatStore((s) => s.vaultLocked);
  return (
    <div className="flex h-full min-h-0 flex-col bg-sidebar text-sm">
      <div className="flex h-[35px] shrink-0 items-center justify-between border-b border-line-soft px-3">
        <span className="text-[11px] font-semibold uppercase tracking-[0.07em] text-faint">Models &amp; keys</span>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <VaultBar />
        {vaultLocked ? (
          <div className="px-3 py-3 text-xs leading-[18px] text-faint">
            Unlock the vault above to add, test and manage provider API keys. Free API and Local AI models work without a vault.
          </div>
        ) : (
          <ApiKeysSection />
        )}
        <FreeApiSection />
        <LocalModelsSection />
        <UsageSection />
      </div>
    </div>
  );
}
