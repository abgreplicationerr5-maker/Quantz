import { createClient, type Session, type SupabaseClient, type User } from '@supabase/supabase-js';
import type { Conversation, EditorSettings } from '@quantz/shared';
import { QuantzApiClient, ApiError } from '@quantz/environments';
import { QZ } from './context';
import { useAppStore, type AuthUser } from '../state/app-store';
import { useChatStore } from '../state/chat-store';
import { idbGet, idbSet, lsGet, lsSet, lsDel } from './storage';
import { toast } from './toast-bridge';

const SUPABASE_URL = (import.meta.env?.VITE_SUPABASE_URL as string | undefined)?.trim() ?? '';
const SUPABASE_ANON_KEY = (import.meta.env?.VITE_SUPABASE_ANON_KEY as string | undefined)?.trim() ?? '';

export function supabaseConfigured(): boolean {
  return Boolean(SUPABASE_URL && SUPABASE_ANON_KEY);
}

function toAuthUser(user: User): AuthUser {
  const meta = (user.user_metadata ?? {}) as Record<string, unknown>;
  return {
    id: user.id,
    email: user.email ?? '',
    name: (meta.full_name as string) || (meta.name as string) || null,
    avatarUrl: (meta.avatar_url as string) || null,
    source: 'supabase',
  };
}

/* ------------------------------------------------------------------ */
/* Cloud sync (Supabase tables with row level security)               */
/* ------------------------------------------------------------------ */

const pendingSync = new Map<string, ReturnType<typeof setTimeout>>();

function schedule(key: string, fn: () => Promise<void>, delay = 1200) {
  const existing = pendingSync.get(key);
  if (existing) clearTimeout(existing);
  pendingSync.set(
    key,
    setTimeout(() => {
      pendingSync.delete(key);
      fn().catch(() => {
        // Sync failures must never interrupt editing; the local copy stays authoritative offline.
      });
    }, delay),
  );
}

async function pushConversation(conv: Conversation): Promise<void> {
  const client = QZ.supabase;
  const user = useAppStore.getState().auth.user;
  if (!client || !user || user.source !== 'supabase') return;
  const row = {
    id: conv.id,
    user_id: user.id,
    title: conv.title,
    pinned: Boolean(conv.pinned),
    data: conv,
    updated_at: conv.updatedAt,
  };
  const { error } = await client.from('conversations').upsert(row, { onConflict: 'id' });
  if (error) throw new Error(error.message);
}

export function syncConversation(conv: Conversation): void {
  const user = useAppStore.getState().auth.user;
  if (!user || user.source !== 'supabase') return;
  schedule(`conv:${conv.id}`, () => pushConversation(conv));
}

export function deleteCloudConversation(id: string): void {
  const client = QZ.supabase;
  const user = useAppStore.getState().auth.user;
  if (!client || !user || user.source !== 'supabase') return;
  schedule(`convdel:${id}`, async () => {
    await client.from('conversations').delete().eq('id', id).eq('user_id', user.id);
  });
}

export function syncSettings(settings: EditorSettings): void {
  const user = useAppStore.getState().auth.user;
  if (!user || user.source !== 'supabase') return;
  schedule('settings', async () => {
    const client = QZ.supabase;
    if (!client) return;
    await client.from('user_settings').upsert({ user_id: user.id, data: settings, updated_at: Date.now() }, { onConflict: 'user_id' });
  }, 1800);
}

export function syncVault(ciphertext: string | null): void {
  const user = useAppStore.getState().auth.user;
  if (!user || user.source !== 'supabase') return;
  schedule('vault', async () => {
    const client = QZ.supabase;
    if (!client) return;
    if (ciphertext == null) {
      await client.from('vault_items').delete().eq('user_id', user.id);
    } else {
      await client.from('vault_items').upsert({ user_id: user.id, ciphertext, updated_at: Date.now() }, { onConflict: 'user_id' });
    }
  }, 900);
}

async function pullCloudData(): Promise<void> {
  const client = QZ.supabase;
  const user = useAppStore.getState().auth.user;
  if (!client || !user || user.source !== 'supabase') return;
  const chat = useChatStore.getState();
  try {
    const { data } = await client.from('conversations').select('id,title,pinned,data,updated_at').eq('user_id', user.id).order('updated_at', { ascending: false }).limit(200);
    if (Array.isArray(data) && data.length) {
      const local = [...chat.conversations];
      const byId = new Map<string, Conversation>();
      for (const c of local) byId.set(c.id, c);
      for (const row of data as Array<{ id: string; data: Conversation; updated_at: number }>) {
        const remote = row.data;
        if (!remote || typeof remote !== 'object' || !Array.isArray(remote.messages)) continue;
        remote.id = row.id;
        remote.updatedAt = Number(row.updated_at) || remote.updatedAt || Date.now();
        const existing = byId.get(remote.id);
        if (!existing || (remote.updatedAt ?? 0) > (existing.updatedAt ?? 0)) byId.set(remote.id, remote);
      }
      const merged = [...byId.values()];
      chat.setConversations(merged);
      await idbSet('kv', 'conversations', merged);
      // Push local-only conversations that the cloud has not seen yet.
      const cloudIds = new Set((data as Array<{ id: string }>).map((r) => r.id));
      for (const c of merged) if (!cloudIds.has(c.id)) schedule(`conv:${c.id}`, () => pushConversation(c));
    }
    const { data: settingsRow } = await client.from('user_settings').select('data,updated_at').eq('user_id', user.id).maybeSingle();
    const localSettingsUpdated = lsGet<number>('quantz.settingsUpdatedAt', 0);
    if (settingsRow?.data && (Number(settingsRow.updated_at) > localSettingsUpdated)) {
      const merged = { ...useAppStore.getState().settings, ...(settingsRow.data as Partial<EditorSettings>) };
      useAppStore.getState().setSettings(merged);
    } else {
      schedule('settings', async () => {
        await client.from('user_settings').upsert({ user_id: user.id, data: useAppStore.getState().settings, updated_at: Date.now() }, { onConflict: 'user_id' });
      }, 100);
    }
    const { data: vaultRow } = await client.from('vault_items').select('ciphertext,updated_at').eq('user_id', user.id).maybeSingle();
    if (vaultRow?.ciphertext) {
      const localVault = await idbGet<{ ciphertext: string; updatedAt: number }>('kv', 'vault');
      if (!localVault || Number(vaultRow.updated_at) > localVault.updatedAt) {
        await idbSet('kv', 'vault', { ciphertext: vaultRow.ciphertext, updatedAt: Number(vaultRow.updated_at) });
        window.dispatchEvent(new CustomEvent('quantz:vault-changed'));
      }
    }
  } catch {
    // Offline or RLS/table missing — local data still works.
  }
}

/* ------------------------------------------------------------------ */
/* Supabase auth                                                       */
/* ------------------------------------------------------------------ */

function applySession(session: Session | null) {
  const store = useAppStore.getState();
  if (session?.user) {
    store.setAuth({ user: toAuthUser(session.user), status: 'idle' });
    schedule('pull-cloud', pullCloudData, 50);
  } else {
    store.setAuth({ user: null, status: 'idle' });
  }
}

export function initSupabase(): SupabaseClient | null {
  if (QZ.supabase) return QZ.supabase;
  if (!supabaseConfigured()) return null;
  const client = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, storageKey: 'quantz-auth' },
  });
  QZ.supabase = client;
  client.auth
    .getSession()
    .then(({ data }) => applySession(data.session))
    .catch(() => undefined);
  client.auth.onAuthStateChange((event, session) => {
    if (event === 'SIGNED_OUT') applySession(null);
    else applySession(session);
  });
  return client;
}

function explainAuthError(error: unknown): string {
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : 'Authentication failed';
  if (/invalid login credentials/i.test(message)) return 'The email or password is incorrect.';
  if (/email not confirmed/i.test(message)) return 'Confirm your email address first. Check your inbox for the verification link.';
  if (/already registered|already exists/i.test(message)) return 'An account with this email already exists. Sign in instead.';
  if (/rate limit|too many/i.test(message)) return 'Too many attempts. Wait a moment and try again.';
  if (/fetch|network/i.test(message)) return 'Could not reach the account service. Check your connection.';
  if (/provider is not enabled|unsupported provider/i.test(message)) return 'GitHub sign-in is not enabled for this deployment yet. Sign in with email instead.';
  if (/access_denied|user denied|cancelled/i.test(message)) return 'GitHub sign-in was cancelled.';
  return message;
}

export async function signUpSupabase(email: string, password: string, name?: string): Promise<{ user: AuthUser | null; needsVerification: boolean }> {
  const client = QZ.supabase;
  if (!client) throw new Error('Quantz Cloud accounts are not configured in this build.');
  const { data, error } = await client.auth.signUp({ email, password, options: { data: { full_name: name || undefined } } });
  if (error) throw new Error(explainAuthError(error));
  if (data.session) {
    applySession(data.session);
    return { user: data.user ? toAuthUser(data.user) : null, needsVerification: false };
  }
  return { user: data.user ? toAuthUser(data.user) : null, needsVerification: true };
}

export async function signInSupabase(email: string, password: string): Promise<AuthUser> {
  const client = QZ.supabase;
  if (!client) throw new Error('Quantz Cloud accounts are not configured in this build.');
  const { data, error } = await client.auth.signInWithPassword({ email, password });
  if (error) throw new Error(explainAuthError(error));
  if (!data.session) throw new Error('Sign in did not return a session.');
  applySession(data.session);
  return toAuthUser(data.session.user);
}

let githubProviderCheck: Promise<boolean> | null = null;

/** Ask the Supabase project whether the GitHub OAuth provider is enabled. */
export async function githubOAuthAvailable(): Promise<boolean> {
  if (!supabaseConfigured()) return false;
  if (!githubProviderCheck) {
    githubProviderCheck = fetch(`${SUPABASE_URL.replace(/\/+$/, '')}/auth/v1/settings`, {
      headers: { apikey: SUPABASE_ANON_KEY, Accept: 'application/json' },
    })
      .then(async (res) => {
        if (!res.ok) return false;
        const data = (await res.json()) as { external?: { github?: boolean } };
        return Boolean(data.external?.github);
      })
      .catch(() => {
        githubProviderCheck = null;
        return false;
      });
  }
  return githubProviderCheck;
}

export async function signInWithGitHubSupabase(): Promise<void> {
  const client = QZ.supabase;
  if (!client) throw new Error('Quantz Cloud accounts are not configured in this build.');
  const redirectTo = `${window.location.origin}${window.location.pathname}`;
  const { error } = await client.auth.signInWithOAuth({
    provider: 'github',
    options: { redirectTo, scopes: 'read:user user:email' },
  });
  if (error) throw new Error(explainAuthError(error));
}

/** Send the browser to the self-hosted Quantz API GitHub OAuth start endpoint. */
export function startApiGitHubOAuth(baseUrl: string): void {
  const clean = baseUrl.trim().replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(clean)) throw new Error('Enter the server URL, for example https://api.example.com.');
  setApiBaseUrl(clean);
  const client = getApiClient();
  if (!client) throw new Error('Enter your server URL first.');
  window.location.assign(client.githubOAuthUrl(`${window.location.origin}${window.location.pathname}`));
}

/**
 * Finish OAuth redirects. Supabase sessions are picked up by detectSessionInUrl; this handles
 * self-hosted API `#auth_token=...` redirects and clears provider error parameters from the URL.
 */
export async function handleOAuthRedirect(): Promise<void> {
  if (typeof window === 'undefined' || !window.location.hash) return;
  const params = new URLSearchParams(window.location.hash.replace(/^#/, ''));
  const authToken = params.get('auth_token');
  const githubLogin = params.get('github');
  const providerError = !authToken && !params.has('access_token') ? params.get('error_description') || params.get('error') : null;
  if (!authToken && !providerError) return;
  params.delete('auth_token');
  params.delete('github');
  params.delete('error');
  params.delete('error_code');
  params.delete('error_description');
  const rest = params.toString();
  window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}${rest ? `#${rest}` : ''}`);
  if (providerError) {
    toast({ title: 'Sign-in did not finish', description: explainAuthError(decodeURIComponent(providerError.replace(/\+/g, ' '))), tone: 'warn' });
    return;
  }
  if (!authToken) return;
  const base = useAppStore.getState().auth.apiBaseUrl || lsGet<string>('quantz.apiBaseUrl', '') || QZ.desktopApiBase;
  if (!base) {
    toast({ title: 'GitHub sign-in finished without a server URL', description: 'Open Account → Self-hosted server, enter your server URL, then sign in again.', tone: 'warn' });
    return;
  }
  setApiBaseUrl(base);
  const client = getApiClient();
  if (!client) return;
  client.setToken(authToken);
  useAppStore.getState().setAuth({ apiToken: authToken });
  try {
    const { user } = await client.me();
    useAppStore.getState().setAuth({ apiUser: { id: user.id, email: user.email, name: user.name ?? githubLogin ?? null, source: 'api' } });
    toast({ title: `Signed in with GitHub as ${user.name || githubLogin || user.email}`, tone: 'success' });
  } catch {
    lsDel('quantz.apiToken');
    useAppStore.getState().setAuth({ apiToken: null, apiUser: null });
    QZ.api?.setToken(null);
    toast({ title: 'GitHub sign-in could not be verified', description: 'The server session expired. Try signing in again.', tone: 'warn' });
  }
}

export async function resetPasswordSupabase(email: string): Promise<void> {
  const client = QZ.supabase;
  if (!client) throw new Error('Quantz Cloud accounts are not configured in this build.');
  const { error } = await client.auth.resetPasswordForEmail(email, { redirectTo: `${window.location.origin}${window.location.pathname}#reset-password` });
  if (error) throw new Error(explainAuthError(error));
}

export async function updatePasswordSupabase(password: string): Promise<void> {
  const client = QZ.supabase;
  if (!client) throw new Error('Quantz Cloud accounts are not configured in this build.');
  const { error } = await client.auth.updateUser({ password });
  if (error) throw new Error(explainAuthError(error));
}

export async function signOutSupabase(): Promise<void> {
  const client = QZ.supabase;
  if (!client) return;
  await client.auth.signOut();
  applySession(null);
}

/* ------------------------------------------------------------------ */
/* Self-hosted Quantz API auth (also used for worker pairing/relay)    */
/* ------------------------------------------------------------------ */

export function getApiClient(): QuantzApiClient | null {
  const { apiBaseUrl, apiToken } = useAppStore.getState().auth;
  if (!apiBaseUrl) return null;
  const client = new QuantzApiClient(apiBaseUrl);
  client.setToken(apiToken);
  QZ.api = client;
  return client;
}

export function restoreApiSession(): void {
  const base = lsGet<string>('quantz.apiBaseUrl', '') || QZ.desktopApiBase;
  const token = lsGet<string | null>('quantz.apiToken', null);
  if (base) {
    useAppStore.getState().setAuth({ apiBaseUrl: base, apiToken: token });
  }
  if (base && token) {
    const client = getApiClient();
    client
      ?.me()
      .then(({ user }) => {
        useAppStore.getState().setAuth({ apiUser: { id: user.id, email: user.email, name: user.name ?? null, source: 'api' } });
      })
      .catch(() => {
        // Token expired or server offline: keep it cleared.
        lsDel('quantz.apiToken');
        useAppStore.getState().setAuth({ apiToken: null, apiUser: null });
      });
  }
}

export function setApiBaseUrl(baseUrl: string): void {
  const clean = baseUrl.trim().replace(/\/+$/, '');
  useAppStore.getState().setAuth({ apiBaseUrl: clean });
  QZ.api = clean ? new QuantzApiClient(clean) : null;
  if (QZ.api) QZ.api.setToken(useAppStore.getState().auth.apiToken);
}

export async function registerApi(baseUrl: string, email: string, password: string, name?: string): Promise<{ user: AuthUser; devToken?: string }> {
  setApiBaseUrl(baseUrl);
  const client = getApiClient();
  if (!client) throw new Error('Enter your Quantz server URL first.');
  const res = await client.register(email, password, name);
  lsSet('quantz.apiToken', res.token);
  client.setToken(res.token);
  const user: AuthUser = { id: res.user.id, email: res.user.email, name: res.user.name ?? null, source: 'api' };
  useAppStore.getState().setAuth({ apiToken: res.token, apiUser: user });
  return { user, devToken: res.verification?.devToken };
}

export async function signInApi(baseUrl: string, email: string, password: string): Promise<AuthUser> {
  setApiBaseUrl(baseUrl);
  const client = getApiClient();
  if (!client) throw new Error('Enter your Quantz server URL first.');
  const res = await client.login(email, password);
  lsSet('quantz.apiToken', res.token);
  client.setToken(res.token);
  const user: AuthUser = { id: res.user.id, email: res.user.email, name: res.user.name ?? null, source: 'api' };
  useAppStore.getState().setAuth({ apiToken: res.token, apiUser: user });
  return user;
}

export async function signOutApi(): Promise<void> {
  const client = getApiClient();
  try {
    await client?.logout();
  } catch {
    // ignore network failures on logout
  }
  lsDel('quantz.apiToken');
  useAppStore.getState().setAuth({ apiToken: null, apiUser: null });
  QZ.api?.setToken(null);
}

export async function verifyApiEmail(token: string): Promise<void> {
  const client = getApiClient();
  if (!client) throw new Error('No Quantz server is configured.');
  await client.verifyEmail(token);
}

export function friendlyApiError(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  return error instanceof Error ? error.message : 'Request failed';
}

/* ------------------------------------------------------------------ */
/* Guest / identity summary                                            */
/* ------------------------------------------------------------------ */

export function activeIdentity(): AuthUser | null {
  const a = useAppStore.getState().auth;
  return a.user ?? a.apiUser ?? null;
}

export function notifySyncError(message: string): void {
  toast({ title: 'Sync issue', description: message, tone: 'warn' });
}
