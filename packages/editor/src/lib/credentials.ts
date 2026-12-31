import type { LocalModelRecord, ModelDownloadState, ProviderCredential, ProviderId } from '@quantz/shared';
import { uid } from '@quantz/shared';
import { createAdapter } from '@quantz/providers';
import { decryptJson, discoverCustomModels, encryptJson, FREE_PROVIDER_LABELS, listAiHordeModels, probeGradioSpace, VaultError } from '@quantz/ai';
import type { EncryptedPayload, FreeEndpointConfig, FreeModelInfo } from '@quantz/ai';
import { activeWorker, QZ } from './context';
import { useChatStore } from '../state/chat-store';
import { syncVault } from './auth';
import { idbGet, idbSet } from './storage';
import { toast } from './toast-bridge';

const VAULT_KEY = 'vault';
const KEYRING_SERVICE = 'dev.quantz.app';
const KEYRING_ACCOUNT = 'vault-passphrase';

export interface VaultData {
  credentials: ProviderCredential[];
  exaApiKey?: string;
  githubToken?: string;
  freeEndpoint?: FreeEndpointConfig;
}

interface VaultBlob {
  ciphertext: string;
  updatedAt: number;
}

let passphrase: string | null = null;
let extra: { exaApiKey?: string; githubToken?: string } = {};

export function isVaultUnlocked(): boolean {
  return passphrase != null || useChatStore.getState().credentials.length === 0;
}

export async function vaultExists(): Promise<boolean> {
  const blob = await idbGet<VaultBlob>('kv', VAULT_KEY);
  if (blob?.ciphertext) return true;
  const user = (await import('../state/app-store')).useAppStore.getState().auth.user;
  if (user?.source === 'supabase' && QZ.supabase) {
    const { data } = await QZ.supabase.from('vault_items').select('ciphertext').eq('user_id', user.id).maybeSingle();
    return Boolean(data?.ciphertext);
  }
  return false;
}

async function readVaultBlob(): Promise<VaultBlob | null> {
  const local = await idbGet<VaultBlob>('kv', VAULT_KEY);
  if (local?.ciphertext) return local;
  const { useAppStore } = await import('../state/app-store');
  const user = useAppStore.getState().auth.user;
  if (user?.source === 'supabase' && QZ.supabase) {
    const { data } = await QZ.supabase.from('vault_items').select('ciphertext,updated_at').eq('user_id', user.id).maybeSingle();
    if (data?.ciphertext) {
      const blob = { ciphertext: data.ciphertext as string, updatedAt: Number(data.updated_at) || Date.now() };
      await idbSet('kv', VAULT_KEY, blob);
      return blob;
    }
  }
  return null;
}

function applyVaultData(data: VaultData) {
  const chat = useChatStore.getState();
  const credentials = Array.isArray(data.credentials) ? data.credentials : [];
  chat.setCredentials(credentials);
  extra = { exaApiKey: data.exaApiKey, githubToken: data.githubToken };
  if (data.githubToken && !QZ.githubToken) QZ.githubToken = data.githubToken;
  if (credentials[0]) chat.setActiveCredential(chat.activeCredentialId ?? credentials[0].id);
}

/** Unlock the encrypted vault with the user's passphrase. */
export async function unlockVault(pass: string, opts: { remember?: boolean } = {}): Promise<boolean> {
  const blob = await readVaultBlob();
  if (!blob) throw new VaultError('invalid_payload', 'No encrypted vault exists yet.');
  let data: VaultData;
  try {
    data = await decryptJson<VaultData>(blob.ciphertext, pass);
  } catch (error) {
    if (error instanceof VaultError && error.code === 'decrypt_failed') {
      throw new Error('That passphrase could not unlock the vault.');
    }
    throw error;
  }
  passphrase = pass;
  applyVaultData(data);
  useChatStore.getState().setVaultLocked(false);
  if (opts.remember && QZ.desktop) {
    await QZ.desktop.keyringSet(KEYRING_SERVICE, KEYRING_ACCOUNT, pass).catch(() => undefined);
  }
  return true;
}

/** Create a vault with a new passphrase and encrypt the credentials currently in memory. */
export async function createVault(pass: string): Promise<void> {
  if (pass.length < 8) throw new Error('Use at least 8 characters for the vault passphrase.');
  passphrase = pass;
  await persistVault();
  useChatStore.getState().setVaultLocked(false);
  if (QZ.desktop) await QZ.desktop.keyringSet(KEYRING_SERVICE, KEYRING_ACCOUNT, pass).catch(() => undefined);
}

/** Desktop only: unlock automatically using the passphrase kept in the OS keychain. */
export async function autoUnlockFromKeychain(): Promise<boolean> {
  if (!QZ.desktop) return false;
  try {
    const stored = await QZ.desktop.keyringGet(KEYRING_SERVICE, KEYRING_ACCOUNT);
    if (!stored) return false;
    return await unlockVault(stored);
  } catch {
    return false;
  }
}

export async function persistVault(): Promise<void> {
  if (!passphrase) return;
  const chat = useChatStore.getState();
  const data: VaultData = {
    credentials: chat.credentials,
    exaApiKey: extra.exaApiKey,
    githubToken: extra.githubToken,
    freeEndpoint: chat.freeEndpoint,
  };
  const encrypted = await encryptJson(data, passphrase);
  const ciphertext = JSON.stringify(encrypted satisfies EncryptedPayload);
  const blob: VaultBlob = { ciphertext, updatedAt: Date.now() };
  await idbSet('kv', VAULT_KEY, blob);
  syncVault(ciphertext);
}

export function lockVault(): void {
  passphrase = null;
  extra = {};
  const chat = useChatStore.getState();
  chat.setCredentials([]);
  chat.setVaultLocked(true);
  if (QZ.desktop) QZ.desktop.keyringDelete(KEYRING_SERVICE, KEYRING_ACCOUNT).catch(() => undefined);
}

export function vaultIsPersistent(): boolean {
  return passphrase != null;
}

/** Save credentials (or extra secrets) to the vault when unlocked; otherwise they live only for this session. */
export async function saveVaultChanges(): Promise<void> {
  if (passphrase) await persistVault();
}

export function getVaultExtra(key: 'exaApiKey' | 'githubToken'): string | null {
  return extra[key] ?? null;
}

export async function setVaultExtra(key: 'exaApiKey' | 'githubToken', value: string | null): Promise<void> {
  if (value) extra[key] = value;
  else delete extra[key];
  if (key === 'githubToken') QZ.githubToken = value;
  await saveVaultChanges();
}

/* ------------------------------------------------------------------ */
/* Credentials                                                         */
/* ------------------------------------------------------------------ */

export function credentialIdFor(provider: ProviderId): string {
  return uid('cred');
}

export async function addCredential(input: Omit<ProviderCredential, 'id' | 'createdAt'> & { id?: string }): Promise<ProviderCredential> {
  const cred: ProviderCredential = { ...input, id: input.id ?? credentialIdFor(input.provider), createdAt: Date.now() };
  useChatStore.getState().upsertCredential(cred);
  if (!useChatStore.getState().activeCredentialId) useChatStore.getState().setActiveCredential(cred.id);
  await saveVaultChanges();
  return cred;
}

export async function updateCredential(cred: ProviderCredential): Promise<void> {
  useChatStore.getState().upsertCredential(cred);
  await saveVaultChanges();
}

export async function removeCredential(id: string): Promise<void> {
  useChatStore.getState().removeCredential(id);
  await saveVaultChanges();
}

export function getCredential(id?: string | null): ProviderCredential | null {
  const s = useChatStore.getState();
  const credId = id ?? s.activeCredentialId;
  return s.credentials.find((c) => c.id === credId) ?? null;
}

/** Retrieve or discover the model catalog for a credential. */
export async function refreshModels(credentialId: string, force = false): Promise<void> {
  const chat = useChatStore.getState();
  const cred = chat.credentials.find((c) => c.id === credentialId);
  if (!cred) return;
  const existing = chat.catalog[credentialId];
  if (!force && existing && existing.status === 'ready' && existing.fetchedAt && Date.now() - existing.fetchedAt < 10 * 60_000) return;
  chat.setCatalogEntry(credentialId, { status: 'loading', error: undefined, models: existing?.models ?? [] });
  try {
    const adapter = createAdapter(cred.provider);
    const models = await adapter.listModels(cred, { fetch: QZ.aiHttp });
    useChatStore.getState().setCatalogEntry(credentialId, { status: 'ready', models, fetchedAt: Date.now(), error: undefined });
    const cur = useChatStore.getState();
    if (!cur.selectedModel || cur.selectedModel.provider !== cred.provider) {
      const first = models.find((m) => !m.deprecated) ?? models[0];
      if (first) cur.setSelectedModel({ provider: cred.provider, model: first.id });
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Could not list models';
    useChatStore.getState().setCatalogEntry(credentialId, { status: 'error', error: message, models: existing?.models ?? [] });
  }
}

export async function testCredential(credentialId: string): Promise<{ ok: boolean; message: string; latencyMs: number; modelCount?: number }> {
  const chat = useChatStore.getState();
  const cred = chat.credentials.find((c) => c.id === credentialId);
  if (!cred) return { ok: false, message: 'Credential not found', latencyMs: 0 };
  const adapter = createAdapter(cred.provider);
  const result = await adapter.testConnection(cred, { fetch: QZ.aiHttp });
  const updated: ProviderCredential = {
    ...cred,
    lastTestedAt: Date.now(),
    lastTestOk: result.ok,
    lastTestMessage: result.message,
  };
  useChatStore.getState().upsertCredential(updated);
  await saveVaultChanges();
  return result;
}

/** Ensure the active credential has a loaded model catalog (called when the model picker opens). */
export function ensureCatalogForActive(): void {
  const chat = useChatStore.getState();
  const cred = chat.credentials.find((c) => c.id === chat.activeCredentialId);
  if (!cred) return;
  const entry = chat.catalog[cred.id];
  if (!entry || (entry.status === 'idle' && (entry.models?.length ?? 0) === 0)) {
    void refreshModels(cred.id);
  }
}

/* ------------------------------------------------------------------ */
/* Free API mode                                                       */
/* ------------------------------------------------------------------ */

function freeModel(provider: FreeModelInfo['provider'], id: string, name: string, extraFields: Partial<FreeModelInfo> = {}): FreeModelInfo {
  return {
    id,
    name,
    provider,
    providerLabel: FREE_PROVIDER_LABELS[provider],
    capabilities: { tools: false, vision: false, streaming: true, reasoning: false, source: 'unknown' },
    badges: [],
    ...extraFields,
  };
}

export async function refreshFreeModels(): Promise<void> {
  const chat = useChatStore.getState();
  const kind = chat.freeKind;
  chat.setFree({ freeModelsStatus: 'loading', freeModelsError: null });
  try {
    if (kind === 'aihorde') {
      const models = await listAiHordeModels();
      useChatStore.getState().setFree({ freeModels: models, freeModelsStatus: 'ready' });
      const cur = useChatStore.getState();
      if (!cur.freeModel || !models.some((m) => m.id === cur.freeModel)) {
        const preferred = models.find((m) => (m.workers ?? 0) > 0) ?? models[0];
        cur.setFree({ freeModel: preferred?.id ?? null });
      }
    } else if (kind === 'custom') {
      const config = chat.freeEndpoint;
      if (!config.url.trim()) throw new Error('Enter the endpoint URL first.');
      const discovered = await discoverCustomModels(config);
      let models = discovered;
      if (models.length === 0) {
        const id = config.modelId?.trim() || 'default';
        models = [freeModel('custom', id, config.modelName?.trim() || config.name || config.modelId?.trim() || 'Custom endpoint model', { capabilities: { tools: true, vision: false, streaming: config.streaming, reasoning: false, source: 'unknown' } })];
      }
      useChatStore.getState().setFree({ freeModels: models, freeModelsStatus: 'ready' });
      const cur = useChatStore.getState();
      if (!cur.freeModel || !models.some((m) => m.id === cur.freeModel)) {
        cur.setFree({ freeModel: models[0]?.id ?? null });
      }
    } else if (kind === 'gradio') {
      const url = chat.freeSpaceUrl.trim();
      if (!url) throw new Error('Enter a Hugging Face Space URL, for example Qwen/Qwen2.5-Coder-Artifacts.');
      const info = await probeGradioSpace(url);
      const models = [freeModel('gradio', 'gradio-space', info.reference, { description: info.chatEndpoint ? `Endpoint: ${info.chatEndpoint}` : 'No chat-like endpoint detected yet', capabilities: { tools: false, vision: false, streaming: true, reasoning: false, source: 'unknown' } })];
      useChatStore.getState().setFree({ freeSpaceInfo: info, freeModels: models, freeModelsStatus: 'ready', freeModel: 'gradio-space' });
    } else if (kind === 'puter') {
      useChatStore.getState().setFree({
        freeModels: [freeModel('puter', 'puter', 'Puter account models', { description: 'Requires a Puter account. Models depend on your Puter account.', badges: ['Account required'] })],
        freeModelsStatus: 'ready',
        freeModel: 'puter',
      });
    } else {
      useChatStore.getState().setFree({ freeModels: [], freeModelsStatus: 'ready' });
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Could not load free models';
    useChatStore.getState().setFree({ freeModelsStatus: 'error', freeModelsError: message });
  }
}

/* ------------------------------------------------------------------ */
/* Local AI models (through a connected worker)                        */
/* ------------------------------------------------------------------ */

export function localMachineAvailable(): boolean {
  return Boolean(activeWorker());
}

export async function refreshLocalModels(): Promise<boolean> {
  const worker = activeWorker();
  const chat = useChatStore.getState();
  if (!worker) {
    chat.setLocalModels([]);
    chat.setDownloads([]);
    return false;
  }
  try {
    const res = await worker.client.request('models.list', {});
    useChatStore.getState().setLocalModels(res.models);
    useChatStore.getState().setDownloads(res.downloads ?? []);
    const cur = useChatStore.getState();
    const loaded = res.models.find((m) => m.loaded);
    const activeId = cur.activeLocalModelId && res.models.some((m) => m.id === cur.activeLocalModelId) ? cur.activeLocalModelId : loaded?.id ?? res.models.find((m) => m.status === 'downloaded')?.id ?? null;
    useChatStore.getState().setActiveLocalModel(activeId);
    return true;
  } catch (error) {
    toast({ title: 'Could not list environment models', description: error instanceof Error ? error.message : 'Unknown error', tone: 'error' });
    return false;
  }
}

export function wireWorkerModelEvents(envId: string): void {
  const client = QZ.workerClients.get(envId);
  if (!client) return;
  client.on('models.download', (state: ModelDownloadState) => {
    useChatStore.getState().upsertDownload(state);
    if (state.state === 'completed' || state.state === 'error' || state.state === 'cancelled') {
      void refreshLocalModels();
    }
  });
}

export async function startLocalModelDownload(input: { repoId: string; filename: string; url?: string; sha256?: string; sizeBytes?: number }): Promise<string> {
  const worker = activeWorker();
  if (!worker) throw new Error('Connect an environment before downloading a model.');
  const res = await worker.client.request('models.download', input, { timeoutMs: 30_000 });
  await refreshLocalModels();
  return res.downloadId;
}

export async function controlLocalDownload(action: 'pause' | 'resume' | 'cancel', downloadId: string): Promise<void> {
  const worker = activeWorker();
  if (!worker) return;
  await worker.client.request(`models.${action}` as 'models.pause' | 'models.resume' | 'models.cancel', { downloadId });
}

export async function removeLocalModel(modelId: string): Promise<void> {
  const worker = activeWorker();
  if (!worker) return;
  await worker.client.request('models.remove', { modelId });
  await refreshLocalModels();
}

export async function loadLocalModel(modelId: string, opts: { contextSize?: number; gpuLayers?: number; threads?: number } = {}): Promise<string> {
  const worker = activeWorker();
  if (!worker) throw new Error('Connect an environment before loading a model.');
  const res = await worker.client.request('models.load', { modelId, contextSize: opts.contextSize ?? 8192, gpuLayers: opts.gpuLayers ?? 0, threads: opts.threads ?? 0 }, { timeoutMs: 120_000 });
  await refreshLocalModels();
  useChatStore.getState().setActiveLocalModel(modelId);
  return res.endpoint;
}

export async function unloadLocalModel(modelId: string): Promise<void> {
  const worker = activeWorker();
  if (!worker) return;
  await worker.client.request('models.unload', { modelId }, { timeoutMs: 30_000 });
  await refreshLocalModels();
}

export function localModelsForDisplay(): LocalModelRecord[] {
  return useChatStore.getState().localModels;
}
