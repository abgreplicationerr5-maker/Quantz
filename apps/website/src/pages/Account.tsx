import { useEffect, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ArrowUpRight, Check, Eye, EyeOff } from 'lucide-react';
import type { Session, SupabaseClient } from '@supabase/supabase-js';
import { PageIntro } from '../components/PageIntro';
import { getSupabase, isSupabaseConfigured } from '../lib/supabase';
import { SITE } from '../lib/site';

type Mode = 'signin' | 'signup' | 'reset' | 'recovery';

function friendlyAuthError(message: string): string {
  const m = message.toLowerCase();
  if (m.includes('invalid login credentials')) return 'That email and password do not match an account.';
  if (m.includes('email not confirmed')) return 'Confirm your email address first. Check your inbox for the verification link.';
  if (m.includes('already registered') || m.includes('already been registered')) return 'An account with this email already exists. Sign in instead.';
  if (m.includes('password should be at least')) return 'Use a password with at least 8 characters.';
  if (m.includes('rate limit') || m.includes('too many')) return 'Too many requests. Wait a minute and try again.';
  if (m.includes('failed to fetch') || m.includes('network')) return 'The auth service could not be reached. Check your connection.';
  return message;
}

function PasswordField({
  id,
  label,
  value,
  onChange,
  autoComplete,
  minLength,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
  autoComplete: string;
  minLength?: number;
}) {
  const [visible, setVisible] = useState(false);
  return (
    <div>
      <label htmlFor={id} className="label">
        {label}
      </label>
      <div className="relative">
        <input
          id={id}
          type={visible ? 'text' : 'password'}
          className="field pr-10"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          autoComplete={autoComplete}
          minLength={minLength}
          required
        />
        <button
          type="button"
          className="absolute right-1 top-1 inline-flex h-8 w-8 items-center justify-center rounded-[3px] text-faint transition-colors hover:text-ink"
          onClick={() => setVisible((v) => !v)}
          aria-label={visible ? 'Hide password' : 'Show password'}
        >
          {visible ? <EyeOff className="h-4 w-4" aria-hidden="true" /> : <Eye className="h-4 w-4" aria-hidden="true" />}
        </button>
      </div>
    </div>
  );
}

function AuthPanel({ client }: { client: SupabaseClient }) {
  const [params, setParams] = useSearchParams();
  const [mode, setMode] = useState<Mode>(params.get('recovery') === '1' || window.location.hash.includes('type=recovery') ? 'recovery' : 'signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [session, setSession] = useState<Session | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void client.auth.getSession().then(({ data }) => {
      if (active) setSession(data.session ?? null);
    });
    const { data: sub } = client.auth.onAuthStateChange((event, newSession) => {
      setSession(newSession);
      if (event === 'PASSWORD_RECOVERY') {
        setMode('recovery');
        setNotice('Choose a new password for your account.');
      }
      if (event === 'SIGNED_IN') {
        setError(null);
      }
    });
    return () => {
      active = false;
      sub.subscription.unsubscribe();
    };
  }, [client]);

  function switchMode(next: Mode) {
    setMode(next);
    setError(null);
    setNotice(null);
    if (params.has('recovery')) {
      params.delete('recovery');
      setParams(params, { replace: true });
    }
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      if (mode === 'signin') {
        const { error: err } = await client.auth.signInWithPassword({ email: email.trim(), password });
        if (err) throw err;
      } else if (mode === 'signup') {
        const { data, error: err } = await client.auth.signUp({
          email: email.trim(),
          password,
          options: {
            emailRedirectTo: `${window.location.origin}/account`,
            data: name.trim() ? { full_name: name.trim() } : undefined,
          },
        });
        if (err) throw err;
        if (!data.session) {
          setNotice('Check your inbox for a verification link. After you confirm the address, sign in here.');
          setMode('signin');
        } else {
          setNotice('Account created. You are signed in.');
        }
      } else if (mode === 'reset') {
        const { error: err } = await client.auth.resetPasswordForEmail(email.trim(), {
          redirectTo: `${window.location.origin}/account?recovery=1`,
        });
        if (err) throw err;
        setNotice('If an account exists for that address, a password reset link is on its way.');
      } else if (mode === 'recovery') {
        const { error: err } = await client.auth.updateUser({ password });
        if (err) throw err;
        setNotice('Password updated. You can use it the next time you sign in.');
        setMode('signin');
        setPassword('');
      }
    } catch (err) {
      setError(friendlyAuthError(err instanceof Error ? err.message : 'Something went wrong.'));
    } finally {
      setBusy(false);
    }
  }

  if (session) {
    const user = session.user;
    const displayName = (user.user_metadata?.full_name as string | undefined) || (user.user_metadata?.name as string | undefined);
    const provider = user.app_metadata?.provider as string | undefined;
    return (
      <div className="max-w-xl rounded-md border border-line bg-panel">
        <div className="border-b border-line/70 px-5 py-4">
          <p className="text-[13.5px] font-medium text-ink">Signed in as {displayName || user.email}</p>
          <p className="mt-0.5 text-[12.5px] text-muted">Your Quantz account uses the same credentials in the browser IDE.</p>
        </div>
        <dl className="px-5 py-2 text-[13px]">
          {[
            ['Email', user.email || '—'],
            ['User ID', user.id],
            ['Provider', provider || 'email'],
            ['Created', new Date(user.created_at).toLocaleDateString()],
            ['Email verified', user.email_confirmed_at ? `Yes · ${new Date(user.email_confirmed_at).toLocaleDateString()}` : 'Not verified'],
          ].map(([label, value]) => (
            <div key={label} className="grid grid-cols-[110px_1fr] gap-3 border-b border-line-soft py-3 last:border-b-0">
              <dt className="font-mono text-[11.5px] text-faint">{label}</dt>
              <dd className="break-all font-mono text-[12px] text-ink">{value}</dd>
            </div>
          ))}
        </dl>
        <div className="flex flex-wrap items-center gap-2.5 border-t border-line/70 px-5 py-4">
          <a href={SITE.ideUrl} className="btn-primary btn-sm">
            Open Quantz
            <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
          </a>
          <Link to="/download" className="btn-secondary btn-sm">
            Download the desktop app
          </Link>
          <button
            type="button"
            className="btn-quiet btn-sm ml-auto"
            onClick={() => void client.auth.signOut()}
          >
            Sign out
          </button>
        </div>
      </div>
    );
  }

  const titles: Record<Mode, { title: string; note: string; action: string }> = {
    signin: { title: 'Sign in', note: 'Use the account you use for Quantz Cloud.', action: 'Sign in' },
    signup: { title: 'Create an account', note: 'One account for the browser IDE, desktop app and this website.', action: 'Create account' },
    reset: { title: 'Reset your password', note: 'We will email a recovery link if the address has an account.', action: 'Send reset link' },
    recovery: { title: 'Choose a new password', note: 'Enter a new password for your account.', action: 'Update password' },
  };
  const copy = titles[mode];

  return (
    <div className="max-w-sm">
      <div className="flex items-center gap-4 border-b border-line pb-3">
        {(['signin', 'signup', 'reset'] as const).map((m) => (
          <button
            key={m}
            type="button"
            onClick={() => switchMode(m)}
            className={`pb-0.5 text-[13px] transition-colors ${mode === m || (mode === 'recovery' && m === 'signin') ? 'text-ink' : 'text-muted hover:text-ink'}`}
          >
            {m === 'signin' ? 'Sign in' : m === 'signup' ? 'Create account' : 'Reset password'}
          </button>
        ))}
      </div>

      <form onSubmit={onSubmit} className="mt-6 space-y-4" noValidate={false}>
        <div>
          <h2 className="text-[17px] font-semibold tracking-[-0.015em] text-ink">{copy.title}</h2>
          <p className="mt-1 text-[12.5px] leading-relaxed text-muted">{copy.note}</p>
        </div>

        {mode === 'signup' ? (
          <div>
            <label htmlFor="account-name" className="label">
              Name
            </label>
            <input id="account-name" className="field" value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" placeholder="Ada Lovelace" />
          </div>
        ) : null}

        {mode !== 'recovery' ? (
          <div>
            <label htmlFor="account-email" className="label">
              Email
            </label>
            <input
              id="account-email"
              type="email"
              className="field"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              autoComplete="email"
              placeholder="you@example.com"
              required
            />
          </div>
        ) : null}

        {mode !== 'reset' ? (
          <PasswordField
            id="account-password"
            label={mode === 'recovery' ? 'New password' : 'Password'}
            value={password}
            onChange={setPassword}
            autoComplete={mode === 'signin' ? 'current-password' : 'new-password'}
            minLength={mode === 'signin' ? undefined : 8}
          />
        ) : null}

        {error ? (
          <p role="alert" className="rounded-[3px] border border-danger/30 bg-danger/10 px-3 py-2 text-[12.5px] leading-relaxed text-danger">
            {error}
          </p>
        ) : null}
        {notice ? (
          <p role="status" className="flex gap-2 rounded-[3px] border border-ok/30 bg-ok/10 px-3 py-2 text-[12.5px] leading-relaxed text-ok">
            <Check className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            {notice}
          </p>
        ) : null}

        <button type="submit" className="btn-primary w-full" disabled={busy || (mode === 'recovery' && !password)}>
          {busy ? 'Working…' : copy.action}
        </button>

        {mode === 'signin' ? (
          <button type="button" onClick={() => switchMode('reset')} className="text-[12.5px] text-muted transition-colors hover:text-ink">
            Forgot your password?
          </button>
        ) : null}
      </form>
    </div>
  );
}

export function Account() {
  const configured = isSupabaseConfigured();
  const client = getSupabase();

  return (
    <>
      <PageIntro
        title="Account"
        description="Sign in to Quantz Cloud. Saved settings, conversation history, workspaces and encrypted provider vaults sync through your Quantz account."
      />
      <section className="border-b border-line/70">
        <div className="site-container py-10 sm:py-14">
          {configured && client ? (
            <AuthPanel client={client} />
          ) : (
            <div className="max-w-xl rounded-md border border-line bg-panel p-6">
              <h2 className="text-[15px] font-medium text-ink">Quantz Cloud is not connected in this build</h2>
              <p className="mt-2 text-[13px] leading-relaxed text-muted">
                This website was built without <code className="rounded-[3px] border border-line bg-raised px-1.5 py-0.5 font-mono text-[12px] text-ink">VITE_SUPABASE_URL</code>{' '}
                and <code className="rounded-[3px] border border-line bg-raised px-1.5 py-0.5 font-mono text-[12px] text-ink">VITE_SUPABASE_ANON_KEY</code>, so account forms are disabled. The
                editor still works locally with your own keys and a connected worker.
              </p>
              <div className="mt-4 flex flex-wrap gap-2.5">
                <a href={SITE.ideUrl} className="btn-primary btn-sm">
                  Open the browser IDE
                  <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
                </a>
                <Link to="/docs/architecture" className="btn-secondary btn-sm">
                  Self-hosting guide
                </Link>
              </div>
            </div>
          )}

          <p className="mt-8 max-w-xl text-[12.5px] leading-relaxed text-faint">
            Accounts are handled by Supabase Auth. To delete your account or export your data, open Settings in the
            editor or contact the repository maintainer through GitHub issues.
          </p>
        </div>
      </section>
    </>
  );
}
