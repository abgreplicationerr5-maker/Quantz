import { useEffect, useMemo, useState } from 'react';
import { AlertCircle, Check, Cloud, ExternalLink, GitBranch, Server } from 'lucide-react';
import { Badge, Button, Field, Input, Kbd, Modal, QuantzMark, cn, useToast } from '@quantz/ui';
import { QZ } from '../lib/context';
import {
  friendlyApiError,
  githubOAuthAvailable,
  registerApi,
  resetPasswordSupabase,
  setApiBaseUrl,
  signInApi,
  signInSupabase,
  signInWithGitHubSupabase,
  signOutApi,
  signOutSupabase,
  signUpSupabase,
  startApiGitHubOAuth,
  supabaseConfigured,
  verifyApiEmail,
} from '../lib/auth';
import { getCommands } from '../lib/commands';
import { useAppStore } from '../state/app-store';
import { CloudPanel } from './CloudPanel';

function isMac(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /mac|iphone|ipad/i.test(navigator.platform || navigator.userAgent);
}

function prettyShortcut(shortcut: string): string {
  if (!isMac()) return shortcut;
  return shortcut.replace(/Ctrl/g, '⌘').replace(/Alt/g, '⌥').replace(/Shift/g, '⇧');
}

/* ------------------------------------------------------------------ */
/* Auth                                                                */
/* ------------------------------------------------------------------ */

export function AuthDialog() {
  const open = useAppStore((s) => s.authDialogOpen);
  const setOpen = useAppStore((s) => s.setAuthDialogOpen);
  const auth = useAppStore((s) => s.auth);
  const toastApi = useToast();
  const toast = (t: { title: string; description?: string; tone?: 'info' | 'success' | 'error' | 'warn' }) => toastApi.push(t);
  const [tab, setTab] = useState<'cloud' | 'server'>('cloud');
  const [mode, setMode] = useState<'signin' | 'signup'>('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [baseUrl, setBaseUrl] = useState(auth.apiBaseUrl || QZ.desktopApiBase || 'http://localhost:8787');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const cloudUser = auth.user?.source === 'supabase' ? auth.user : null;
  const serverUser = auth.apiUser;
  const cloudAvailable = supabaseConfigured();
  const [githubReady, setGithubReady] = useState<boolean | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setInfo(null);
    setBaseUrl(useAppStore.getState().auth.apiBaseUrl || QZ.desktopApiBase || 'http://localhost:8787');
    setTab(useAppStore.getState().auth.user?.source === 'api' || useAppStore.getState().auth.apiUser ? 'server' : 'cloud');
  }, [open]);

  useEffect(() => {
    if (!open || tab !== 'cloud' || !cloudAvailable) return;
    let active = true;
    setGithubReady(null);
    void githubOAuthAvailable().then((ready) => {
      if (active) setGithubReady(ready);
    });
    return () => {
      active = false;
    };
  }, [open, tab, cloudAvailable]);

  const run = async (fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    setInfo(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Something went wrong.');
    } finally {
      setBusy(false);
    }
  };

  const submitCloud = () =>
    run(async () => {
      if (!cloudAvailable) throw new Error('Quantz Cloud accounts are not configured in this build. Use the self-hosted server tab instead.');
      if (!email.trim() || !password) throw new Error('Enter your email and password.');
      if (mode === 'signin') {
        const user = await signInSupabase(email.trim(), password);
        toast({ title: `Signed in as ${user.email}`, tone: 'success' });
        setOpen(false);
      } else {
        if (password.length < 8) throw new Error('Use at least 8 characters for your password.');
        const res = await signUpSupabase(email.trim(), password, name.trim() || undefined);
        if (res.needsVerification) {
          setInfo('Account created. Confirm your email address from the message we sent, then sign in here.');
          setMode('signin');
        } else {
          toast({ title: 'Account created and signed in', tone: 'success' });
          setOpen(false);
        }
      }
    });

  const submitServer = () =>
    run(async () => {
      const base = baseUrl.trim().replace(/\/+$/, '');
      if (!/^https?:\/\//i.test(base)) throw new Error('Enter the server URL, for example http://localhost:8787.');
      if (!email.trim() || !password) throw new Error('Enter your email and password.');
      setApiBaseUrl(base);
      try {
        if (mode === 'signin') {
          const user = await signInApi(base, email.trim(), password);
          toast({ title: `Signed in to your Quantz server as ${user.email}`, tone: 'success' });
          setOpen(false);
        } else {
          if (password.length < 8) throw new Error('Use at least 8 characters for your password.');
          const res = await registerApi(base, email.trim(), password, name.trim() || undefined);
          if (res.devToken) {
            await verifyApiEmail(res.devToken);
            const user = await signInApi(base, email.trim(), password);
            toast({ title: `Server account ready: ${user.email}`, tone: 'success' });
            setOpen(false);
          } else {
            setInfo('Account created. Confirm your email from the verification message, then sign in. You can also sign in immediately when the server runs in dev mail mode.');
            setMode('signin');
          }
        }
      } catch (e) {
        throw new Error(friendlyApiError(e));
      }
    });

  const anySignedIn = Boolean(cloudUser || serverUser);

  return (
    <Modal open={open} onClose={() => setOpen(false)} title="Account" description="Sign in to sync conversations, settings and your encrypted vault across devices." width="md">
      <div className="flex flex-col gap-3">
        <div className="flex items-center gap-1 border-b border-line-soft pb-2">
          <button
            type="button"
            onClick={() => {
              setTab('cloud');
              setError(null);
              setInfo(null);
            }}
            className={cn('flex h-7 items-center gap-1.5 rounded px-2 text-xs transition-colors', tab === 'cloud' ? 'bg-active text-ink' : 'text-muted hover:bg-hover hover:text-ink')}
          >
            <Cloud size={13} /> Quantz Cloud
          </button>
          <button
            type="button"
            onClick={() => {
              setTab('server');
              setError(null);
              setInfo(null);
            }}
            className={cn('flex h-7 items-center gap-1.5 rounded px-2 text-xs transition-colors', tab === 'server' ? 'bg-active text-ink' : 'text-muted hover:bg-hover hover:text-ink')}
          >
            <Server size={13} /> Self-hosted server
          </button>
        </div>

        {tab === 'cloud' && (
          <>
            {cloudUser ? (
              <div className="flex flex-col gap-3">
                <div className="flex items-center gap-3 rounded-md border border-line bg-bg/40 p-3">
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-accent/15 text-sm font-semibold text-accent">
                    {(cloudUser.name || cloudUser.email || '?').slice(0, 1).toUpperCase()}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-medium text-ink">{cloudUser.name || cloudUser.email}</div>
                    <div className="truncate text-xs text-muted">{cloudUser.email}</div>
                  </div>
                  <Badge tone="accent">Quantz Cloud</Badge>
                </div>
                <div className="text-xs leading-[18px] text-muted">
                  Conversations, settings and your encrypted vault (ciphertext only) sync automatically while you are signed in.
                </div>
                <div className="flex justify-end gap-2">
                  <Button variant="secondary" size="sm" onClick={() => setOpen(false)}>
                    Close
                  </Button>
                  <Button
                    variant="danger"
                    size="sm"
                    loading={busy}
                    onClick={() =>
                      run(async () => {
                        await signOutSupabase();
                        toast({ title: 'Signed out of Quantz Cloud', tone: 'info' });
                      })
                    }
                  >
                    Sign out
                  </Button>
                </div>
              </div>
            ) : (
              <form
                className="flex flex-col gap-2.5"
                onSubmit={(e) => {
                  e.preventDefault();
                  void submitCloud();
                }}
              >
                <div className="grid grid-cols-2 gap-1">
                  {(['signin', 'signup'] as const).map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => {
                        setMode(m);
                        setError(null);
                        setInfo(null);
                      }}
                      className={cn('h-7 rounded border text-xs transition-colors', mode === m ? 'border-line bg-active text-ink' : 'border-transparent text-muted hover:bg-hover hover:text-ink')}
                    >
                      {m === 'signin' ? 'Sign in' : 'Create account'}
                    </button>
                  ))}
                </div>
                {!cloudAvailable && (
                  <div className="flex items-start gap-2 rounded-md border border-warn/35 bg-warn/5 p-2 text-xs text-warn">
                    <AlertCircle size={13} className="mt-0.5 shrink-0" />
                    <span>This build was made without Supabase credentials. Add VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY when building, or use a self-hosted Quantz server.</span>
                  </div>
                )}
                {mode === 'signup' && (
                  <Field label="Name (optional)">
                    <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Your name" autoComplete="name" />
                  </Field>
                )}
                <Field label="Email">
                  <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" autoComplete="email" required />
                </Field>
                <Field label="Password" hint={mode === 'signup' ? 'At least 8 characters.' : undefined}>
                  <Input
                    type="password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="••••••••"
                    autoComplete={mode === 'signin' ? 'current-password' : 'new-password'}
                    required
                  />
                </Field>
                {error && (
                  <div className="flex items-start gap-1.5 text-xs text-danger">
                    <AlertCircle size={13} className="mt-0.5 shrink-0" />
                    <span className="break-words">{error}</span>
                  </div>
                )}
                {info && (
                  <div className="flex items-start gap-1.5 rounded-md border border-line bg-bg/40 p-2 text-xs text-muted">
                    <Check size={13} className="mt-0.5 shrink-0 text-added" />
                    <span>{info}</span>
                  </div>
                )}
                <Button type="submit" variant="primary" size="sm" loading={busy} disabled={!cloudAvailable}>
                  {mode === 'signin' ? 'Sign in to Quantz Cloud' : 'Create Quantz Cloud account'}
                </Button>
                {mode === 'signin' && (
                  <button
                    type="button"
                    className="self-end text-2xs text-muted hover:text-ink hover:underline"
                    onClick={() =>
                      run(async () => {
                        if (!email.trim()) throw new Error('Enter your email above first.');
                        await resetPasswordSupabase(email.trim());
                        setInfo('If an account exists for that address, a password reset link is on its way.');
                      })
                    }
                  >
                    Forgot password?
                  </button>
                )}
                <div className="my-1 flex items-center gap-2 text-[10.5px] uppercase tracking-wide text-faint">
                  <span className="h-px flex-1 bg-line-soft" /> or <span className="h-px flex-1 bg-line-soft" />
                </div>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  className="gap-1.5"
                  disabled={!cloudAvailable || busy || githubReady === false}
                  onClick={() => run(async () => signInWithGitHubSupabase())}
                >
                  <GitBranch size={13} /> Continue with GitHub
                </Button>
                <p className="text-[10.5px] leading-4 text-faint">
                  {githubReady === false
                    ? 'GitHub sign-in is not enabled for this Quantz Cloud deployment yet. Email sign-in works in the meantime.'
                    : 'Use your GitHub account. New GitHub users get a Quantz Cloud account automatically.'}
                </p>
              </form>
            )}
          </>
        )}

        {tab === 'server' && (
          <>
            {serverUser ? (
              <div className="flex flex-col gap-3">
                <div className="flex items-center gap-3 rounded-md border border-line bg-bg/40 p-3">
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-info/15 text-sm font-semibold text-info">
                    {(serverUser.name || serverUser.email || '?').slice(0, 1).toUpperCase()}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-medium text-ink">{serverUser.name || serverUser.email}</div>
                    <div className="truncate text-xs text-muted">{serverUser.email}</div>
                    <div className="truncate font-mono text-[10.5px] text-faint">{auth.apiBaseUrl}</div>
                  </div>
                  <Badge tone="neutral">Self-hosted</Badge>
                </div>
                <div className="text-xs leading-[18px] text-muted">
                  This session is signed in to your self-hosted Quantz API. It enables paired worker environments through the relay and syncs conversations to your own server.
                </div>
                <div className="flex justify-end gap-2">
                  <Button variant="secondary" size="sm" onClick={() => setOpen(false)}>
                    Close
                  </Button>
                  <Button
                    variant="danger"
                    size="sm"
                    loading={busy}
                    onClick={() =>
                      run(async () => {
                        await signOutApi();
                        toast({ title: 'Signed out of the Quantz server', tone: 'info' });
                      })
                    }
                  >
                    Sign out
                  </Button>
                </div>
              </div>
            ) : (
              <form
                className="flex flex-col gap-2.5"
                onSubmit={(e) => {
                  e.preventDefault();
                  void submitServer();
                }}
              >
                <div className="grid grid-cols-2 gap-1">
                  {(['signin', 'signup'] as const).map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => {
                        setMode(m);
                        setError(null);
                        setInfo(null);
                      }}
                      className={cn('h-7 rounded border text-xs transition-colors', mode === m ? 'border-line bg-active text-ink' : 'border-transparent text-muted hover:bg-hover hover:text-ink')}
                    >
                      {m === 'signin' ? 'Sign in' : 'Create account'}
                    </button>
                  ))}
                </div>
                <Field label="Server URL" hint="Your self-hosted Quantz API (apps/api), for example http://localhost:8787.">
                  <Input value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="http://localhost:8787" spellCheck={false} />
                </Field>
                {mode === 'signup' && (
                  <Field label="Name (optional)">
                    <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Your name" autoComplete="name" />
                  </Field>
                )}
                <Field label="Email">
                  <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" autoComplete="email" required />
                </Field>
                <Field label="Password" hint={mode === 'signup' ? 'At least 8 characters.' : undefined}>
                  <Input
                    type="password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="••••••••"
                    autoComplete={mode === 'signin' ? 'current-password' : 'new-password'}
                    required
                  />
                </Field>
                {error && (
                  <div className="flex items-start gap-1.5 text-xs text-danger">
                    <AlertCircle size={13} className="mt-0.5 shrink-0" />
                    <span className="break-words">{error}</span>
                  </div>
                )}
                {info && (
                  <div className="flex items-start gap-1.5 rounded-md border border-line bg-bg/40 p-2 text-xs text-muted">
                    <Check size={13} className="mt-0.5 shrink-0 text-added" />
                    <span>{info}</span>
                  </div>
                )}
                <Button type="submit" variant="primary" size="sm" loading={busy}>
                  {mode === 'signin' ? 'Sign in to server' : 'Create server account'}
                </Button>
                <div className="my-1 flex items-center gap-2 text-[10.5px] uppercase tracking-wide text-faint">
                  <span className="h-px flex-1 bg-line-soft" /> or <span className="h-px flex-1 bg-line-soft" />
                </div>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  className="gap-1.5"
                  disabled={busy}
                  onClick={() => run(async () => startApiGitHubOAuth(baseUrl))}
                >
                  <GitBranch size={13} /> Continue with GitHub
                </Button>
                <p className="text-[10.5px] leading-4 text-faint">
                  The server is optional. It adds accounts, cloud conversations, encrypted vault sync and worker pairing/relay. GitHub sign-in works when the server has GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET set. See apps/api/README.md to run it.
                </p>
              </form>
            )}
          </>
        )}
        {anySignedIn && tab === 'cloud' && serverUser && !cloudUser && null}
      </div>
    </Modal>
  );
}

/* ------------------------------------------------------------------ */
/* Connect environment                                                 */
/* ------------------------------------------------------------------ */

export function ConnectDialog() {
  const open = useAppStore((s) => s.connectDialogOpen);
  const setOpen = useAppStore((s) => s.setConnectDialogOpen);
  return (
    <Modal open={open} onClose={() => setOpen(false)} title="Connect environment" description="Run terminal, Git, tasks, local GGUF models and inference on a worker machine." width="lg">
      <div className="h-[560px] min-h-0 overflow-hidden rounded-md border border-line-soft" data-connect-dialog>
        <CloudPanel />
      </div>
    </Modal>
  );
}

/* ------------------------------------------------------------------ */
/* Shortcuts                                                           */
/* ------------------------------------------------------------------ */

export function ShortcutsDialog() {
  const open = useAppStore((s) => s.shortcutsDialogOpen);
  const setOpen = useAppStore((s) => s.setShortcutsDialogOpen);
  const commandRows = useMemo(
    () =>
      getCommands()
        .filter((c) => c.shortcut)
        .sort((a, b) => a.category.localeCompare(b.category) || a.title.localeCompare(b.title)),
    [],
  );
  const editorRows: Array<[string, string]> = [
    ['Inline AI edit', 'Ctrl K'],
    ['Generate the inline change', 'Enter (in prompt)'],
    ['Accept ghost completion', 'Tab'],
    ['Accept next word of completion', 'Ctrl Right'],
    ['Dismiss ghost completion', 'Esc'],
    ['Quick open file', 'Ctrl P'],
    ['Command palette', 'Ctrl Shift P'],
    ['Go to symbol in file', 'Ctrl Shift O'],
    ['Go to line', 'Ctrl G'],
    ['Find / replace in editor', 'Ctrl F / Ctrl H'],
    ['Format document', 'Shift Alt F'],
    ['Save file', 'Ctrl S'],
    ['Save all', 'Ctrl Alt S'],
    ['Search across files', 'Ctrl Shift F'],
    ['Toggle sidebar', 'Ctrl B'],
    ['Toggle AI chat', 'Ctrl Alt B'],
    ['Focus AI chat input', 'Ctrl Alt I'],
    ['New chat', 'Ctrl Alt N'],
    ['Toggle terminal', 'Ctrl `'],
    ['New terminal', 'Ctrl Shift `'],
    ['Toggle bottom panel', 'Ctrl J'],
    ['Settings', 'Ctrl ,'],
    ['Restore latest checkpoint', 'Ctrl Shift ['],
  ];
  return (
    <Modal open={open} onClose={() => setOpen(false)} title="Keyboard shortcuts" width="lg">
      <div className="qz-scroll max-h-[64vh] pr-1">
        <div className="mb-1 text-2xs font-medium uppercase tracking-wide text-faint">Editor & AI</div>
        <div className="mb-4 grid grid-cols-1 gap-x-6 gap-y-1 sm:grid-cols-2">
          {editorRows.map(([label, keys]) => (
            <div key={label} className="flex items-center justify-between gap-3 border-b border-line-soft/60 py-1 text-xs">
              <span className="text-muted">{label}</span>
              <Kbd>{prettyShortcut(keys)}</Kbd>
            </div>
          ))}
        </div>
        <div className="mb-1 text-2xs font-medium uppercase tracking-wide text-faint">Commands</div>
        <div className="grid grid-cols-1 gap-x-6 gap-y-1 sm:grid-cols-2">
          {commandRows.map((c) => (
            <div key={c.id} className="flex items-center justify-between gap-3 border-b border-line-soft/60 py-1 text-xs">
              <span className="min-w-0 truncate text-muted">
                <span className="text-faint">{c.category} · </span>
                {c.title}
              </span>
              <Kbd>{prettyShortcut(c.shortcut!)}</Kbd>
            </div>
          ))}
        </div>
      </div>
    </Modal>
  );
}

/* ------------------------------------------------------------------ */
/* About                                                               */
/* ------------------------------------------------------------------ */

const APP_VERSION = '0.1.0';

export function AboutDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const proxyConfigured = Boolean((import.meta.env?.VITE_QUANTZ_PROXY_URL as string | undefined)?.trim());
  const rows: Array<[string, string]> = [
    ['Version', APP_VERSION],
    ['Platform', QZ.platform === 'desktop' ? 'Quantz Desktop (Tauri)' : 'Quantz for the web'],
    ['Provider transport', proxyConfigured ? 'Quantz inference proxy' : 'Direct from this app'],
    ['Cloud accounts', supabaseConfigured() ? 'Supabase connected' : 'Not configured in this build'],
    ['Self-hosted API', QZ.desktopApiBase || 'Configurable in Account'],
  ];
  const openLink = (url: string) => window.dispatchEvent(new CustomEvent('quantz:open-external', { detail: { url } }));
  return (
    <Modal open={open} onClose={onClose} title="About Quantz" width="md">
      <div className="flex flex-col gap-4">
        <div className="flex items-center gap-3">
          <QuantzMark className="h-10 w-10 text-accent" />
          <div>
            <div className="text-md font-semibold tracking-[-0.02em] text-ink">Quantz</div>
            <div className="text-xs text-muted">AI desktop code editor and development environment</div>
          </div>
        </div>
        <div className="rounded-md border border-line bg-bg/40">
          {rows.map(([label, value]) => (
            <div key={label} className="flex items-center justify-between gap-3 border-b border-line-soft/60 px-3 py-1.5 text-xs last:border-0">
              <span className="text-muted">{label}</span>
              <span className="truncate text-right font-mono text-[11px] text-ink">{value}</span>
            </div>
          ))}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" size="sm" onClick={() => openLink('https://github.com/abgreplicationerr5-maker/Quantz')}>
            GitHub repository <ExternalLink size={12} />
          </Button>
          <Button variant="secondary" size="sm" onClick={() => openLink('https://github.com/abgreplicationerr5-maker/Quantz/releases')}>
            Releases <ExternalLink size={12} />
          </Button>
          <Button variant="ghost" size="sm" className="ml-auto" onClick={onClose}>
            Close
          </Button>
        </div>
      </div>
    </Modal>
  );
}
