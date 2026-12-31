import { randomBytes } from 'node:crypto';
import { all, get, run } from './db';
import { hashPassword, hashToken, randomToken, uid, verifyPassword } from './crypto';
import {
  HttpError,
  Router,
  bearerToken,
  isEmail,
  optionalString,
  requireString,
  sendJson,
  type RequestContext,
} from './http';
import {
  audit,
  log,
  requireUser,
  toPublicUser,
  type AppDeps,
  type UserRow,
} from './context';

export function createSession(deps: AppDeps, userId: string): { token: string; expiresAt: number } {
  const token = `qz_s_${randomToken(32)}`;
  const now = Date.now();
  const expiresAt = now + deps.config.sessionTtlMs;
  run(
    deps.db,
    'INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?,?,?,?)',
    hashToken(token),
    userId,
    expiresAt,
    now,
  );
  return { token, expiresAt };
}

async function issueEmailToken(
  deps: AppDeps,
  userId: string,
  kind: 'verify' | 'reset',
  email: string,
  subject: string,
  buildText: (token: string) => string,
  ttlMs: number,
): Promise<{ sent: boolean; devToken?: string }> {
  const token = `qz_${kind === 'verify' ? 'v' : 'r'}_${randomToken(24)}`;
  const now = Date.now();
  run(
    deps.db,
    'INSERT INTO auth_tokens (token_hash, user_id, kind, expires_at, created_at) VALUES (?,?,?,?,?)',
    hashToken(token),
    userId,
    kind,
    now + ttlMs,
    now,
  );
  const result = await deps.mailer.send(email, subject, buildText(token));
  if (result.sent) return { sent: true };
  log(deps, `transactional email not sent (${result.error ?? 'no provider'}); dev token issued for ${kind}`);
  return { sent: false, devToken: deps.config.devEmail ? token : undefined };
}

function githubOAuthConfigured(deps: AppDeps): boolean {
  return Boolean(deps.config.githubClientId && deps.config.githubClientSecret);
}

function safeRedirect(value: unknown, fallback: string): string {
  if (typeof value !== 'string' || !value) return fallback;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return fallback;
    if (url.username || url.password) return fallback;
    return url.toString();
  } catch {
    return fallback;
  }
}

async function upsertGithubUser(
  deps: AppDeps,
  profile: { id: string; login: string; name: string | null; email: string | null; avatarUrl: string | null },
): Promise<UserRow> {
  const now = Date.now();
  let user = get<UserRow>(deps.db, 'SELECT * FROM users WHERE github_id = ?', profile.id);
  if (!user && profile.email) {
    user = get<UserRow>(deps.db, 'SELECT * FROM users WHERE email = ?', profile.email.toLowerCase());
  }
  if (user) {
    run(
      deps.db,
      'UPDATE users SET github_id = ?, avatar_url = COALESCE(?, avatar_url), email_verified = 1, name = COALESCE(name, ?), updated_at = ? WHERE id = ?',
      profile.id,
      profile.avatarUrl,
      profile.name,
      now,
      user.id,
    );
    return get<UserRow>(deps.db, 'SELECT * FROM users WHERE id = ?', user.id)!;
  }
  const email = (profile.email ?? `${profile.login}@users.noreply.github.com`).toLowerCase();
  const id = uid('usr');
  run(
    deps.db,
    'INSERT INTO users (id, email, password_hash, name, avatar_url, email_verified, github_id, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)',
    id,
    email,
    null,
    profile.name ?? profile.login,
    profile.avatarUrl,
    1,
    profile.id,
    now,
    now,
  );
  return get<UserRow>(deps.db, 'SELECT * FROM users WHERE id = ?', id)!;
}

export function registerAuthRoutes(router: Router, deps: AppDeps): void {
  router.post('/v1/auth/register', async (ctx) => {
    if (!deps.authLimiter.check(`register:${ctx.ip}`)) {
      throw new HttpError(429, 'Too many attempts. Try again in a minute.', 'rate_limited');
    }
    const email = requireString(ctx.body.email, 'Email', { min: 3, max: 254 }).toLowerCase();
    if (!isEmail(email)) throw new HttpError(400, 'Enter a valid email address', 'invalid_email');
    const password = requireString(ctx.body.password, 'Password', { min: 8, max: 200 });
    if (password.length < 8) throw new HttpError(400, 'Password must be at least 8 characters', 'weak_password');
    const name = optionalString(ctx.body.name, 'Name', 120)?.trim() || null;
    if (get(deps.db, 'SELECT id FROM users WHERE email = ?', email)) {
      throw new HttpError(409, 'An account with this email already exists', 'email_in_use');
    }
    const now = Date.now();
    const id = uid('usr');
    const passwordHash = await hashPassword(password);
    run(
      deps.db,
      'INSERT INTO users (id, email, password_hash, name, email_verified, created_at, updated_at) VALUES (?,?,?,?,?,?,?)',
      id,
      email,
      passwordHash,
      name,
      0,
      now,
      now,
    );
    const session = createSession(deps, id);
    const verification = await issueEmailToken(
      deps,
      id,
      'verify',
      email,
      'Verify your Quantz email address',
      (token) =>
        `Confirm your email address for Quantz.\n\nVerification code:\n${token}\n\nOr open: ${deps.config.publicUrl}/account?verify=${encodeURIComponent(token)}\n\nThis code expires in 24 hours.`,
      24 * 60 * 60 * 1000,
    );
    audit(deps, { userId: id, action: 'auth.registered', target: email, ip: ctx.ip });
    const user = get<UserRow>(deps.db, 'SELECT * FROM users WHERE id = ?', id)!;
    sendJson(ctx.res, 201, {
      user: toPublicUser(user),
      token: session.token,
      expiresAt: session.expiresAt,
      verification: { required: true, sent: verification.sent, devToken: verification.devToken },
    });
  });

  router.post('/v1/auth/login', async (ctx) => {
    const rawEmail = typeof ctx.body.email === 'string' ? ctx.body.email.trim().toLowerCase() : '';
    if (!deps.authLimiter.check(`login:${ctx.ip}:${rawEmail}`)) {
      throw new HttpError(429, 'Too many attempts. Try again in a minute.', 'rate_limited');
    }
    const email = requireString(ctx.body.email, 'Email', { min: 3, max: 254 }).toLowerCase();
    const password = requireString(ctx.body.password, 'Password', { min: 1, max: 200 });
    const user = get<UserRow>(deps.db, 'SELECT * FROM users WHERE email = ?', email);
    const ok = user ? await verifyPassword(password, user.password_hash) : false;
    if (!user || !ok) {
      throw new HttpError(401, 'Email or password is incorrect', 'invalid_credentials');
    }
    const session = createSession(deps, user.id);
    sendJson(ctx.res, 200, { user: toPublicUser(user), token: session.token, expiresAt: session.expiresAt });
  });

  router.post('/v1/auth/logout', (ctx) => {
    requireUser(ctx);
    const token = bearerToken(ctx.req);
    if (token) run(deps.db, 'DELETE FROM sessions WHERE token_hash = ?', hashToken(token));
    sendJson(ctx.res, 200, { ok: true });
  });

  router.get('/v1/auth/me', (ctx) => {
    const user = requireUser(ctx);
    sendJson(ctx.res, 200, { user });
  });

  router.post('/v1/auth/verify', (ctx) => {
    const token = requireString(ctx.body.token, 'Token', { min: 8, max: 200 });
    const row = get<{ token_hash: string; user_id: string; expires_at: number; used_at: number | null }>(
      deps.db,
      "SELECT * FROM auth_tokens WHERE token_hash = ? AND kind = 'verify'",
      hashToken(token),
    );
    if (!row || row.used_at || row.expires_at < Date.now()) {
      throw new HttpError(400, 'This verification code is invalid or has expired', 'invalid_token');
    }
    run(deps.db, 'UPDATE auth_tokens SET used_at = ? WHERE token_hash = ?', Date.now(), row.token_hash);
    run(deps.db, 'UPDATE users SET email_verified = 1, updated_at = ? WHERE id = ?', Date.now(), row.user_id);
    const user = get<UserRow>(deps.db, 'SELECT * FROM users WHERE id = ?', row.user_id)!;
    audit(deps, { userId: row.user_id, action: 'auth.email_verified', ip: ctx.ip });
    sendJson(ctx.res, 200, { ok: true, user: toPublicUser(user) });
  });

  router.post('/v1/auth/password/forgot', async (ctx) => {
    if (!deps.authLimiter.check(`forgot:${ctx.ip}`)) {
      throw new HttpError(429, 'Too many attempts. Try again in a minute.', 'rate_limited');
    }
    const email = requireString(ctx.body.email, 'Email', { min: 3, max: 254 }).toLowerCase();
    const user = get<UserRow>(deps.db, 'SELECT * FROM users WHERE email = ?', email);
    if (!user) {
      // Do not reveal whether the account exists.
      sendJson(ctx.res, 200, { ok: true });
      return;
    }
    const issued = await issueEmailToken(
      deps,
      user.id,
      'reset',
      email,
      'Reset your Quantz password',
      (token) =>
        `Reset your Quantz password.\n\nReset code:\n${token}\n\nOr open: ${deps.config.publicUrl}/account?reset=${encodeURIComponent(token)}\n\nThis code expires in one hour. If you did not request this, ignore this email.`,
      60 * 60 * 1000,
    );
    audit(deps, { userId: user.id, action: 'auth.password_reset_requested', ip: ctx.ip });
    sendJson(ctx.res, 200, { ok: true, devToken: issued.devToken });
  });

  router.post('/v1/auth/password/reset', async (ctx) => {
    const token = requireString(ctx.body.token, 'Token', { min: 8, max: 200 });
    const password = requireString(ctx.body.password, 'Password', { min: 8, max: 200 });
    if (password.length < 8) throw new HttpError(400, 'Password must be at least 8 characters', 'weak_password');
    const row = get<{ token_hash: string; user_id: string; expires_at: number; used_at: number | null }>(
      deps.db,
      "SELECT * FROM auth_tokens WHERE token_hash = ? AND kind = 'reset'",
      hashToken(token),
    );
    if (!row || row.used_at || row.expires_at < Date.now()) {
      throw new HttpError(400, 'This reset code is invalid or has expired', 'invalid_token');
    }
    const now = Date.now();
    const hash = await hashPassword(password);
    run(deps.db, 'UPDATE auth_tokens SET used_at = ? WHERE token_hash = ?', now, row.token_hash);
    run(deps.db, 'UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?', hash, now, row.user_id);
    run(deps.db, 'DELETE FROM sessions WHERE user_id = ?', row.user_id);
    audit(deps, { userId: row.user_id, action: 'auth.password_reset', ip: ctx.ip });
    sendJson(ctx.res, 200, { ok: true });
  });

  router.patch('/v1/auth/profile', (ctx) => {
    const user = requireUser(ctx);
    const name = optionalString(ctx.body.name, 'Name', 120);
    const avatarUrl = optionalString(ctx.body.avatarUrl, 'Avatar URL', 1000);
    run(
      deps.db,
      'UPDATE users SET name = COALESCE(?, name), avatar_url = COALESCE(?, avatar_url), updated_at = ? WHERE id = ?',
      name === undefined ? null : name.trim(),
      avatarUrl === undefined ? null : avatarUrl.trim(),
      Date.now(),
      user.id,
    );
    const updated = get<UserRow>(deps.db, 'SELECT * FROM users WHERE id = ?', user.id)!;
    sendJson(ctx.res, 200, { user: toPublicUser(updated) });
  });

  router.delete('/v1/auth/account', async (ctx) => {
    const user = requireUser(ctx);
    const row = get<UserRow>(deps.db, 'SELECT * FROM users WHERE id = ?', user.id);
    if (row?.password_hash) {
      const password = typeof ctx.body?.password === 'string' ? ctx.body.password : '';
      if (!password) throw new HttpError(400, 'Enter your password to delete the account', 'password_required');
      const ok = await verifyPassword(password, row.password_hash);
      if (!ok) throw new HttpError(401, 'Password is incorrect', 'invalid_password');
    }
    const devices = all<{ id: string }>(deps.db, 'SELECT id FROM devices WHERE user_id = ?', user.id);
    run(deps.db, 'DELETE FROM users WHERE id = ?', user.id);
    for (const device of devices) deps.relay.disconnectDevice(device.id, 4003, 'account_deleted');
    log(deps, `account deleted: ${user.id}`);
    sendJson(ctx.res, 200, { ok: true });
  });

  router.get('/v1/auth/export', (ctx) => {
    const user = requireUser(ctx);
    const now = Date.now();
    const workspaces = all<Record<string, unknown>>(
      deps.db,
      `SELECT w.*, m.role FROM workspaces w JOIN workspace_members m ON m.workspace_id = w.id WHERE m.user_id = ? ORDER BY w.created_at`,
      user.id,
    );
    const workspaceIds = workspaces.map((w) => String(w.id));
    const projects = workspaceIds.length
      ? all<Record<string, unknown>>(
          deps.db,
          `SELECT * FROM projects WHERE workspace_id IN (${workspaceIds.map(() => '?').join(',')}) ORDER BY created_at`,
          ...workspaceIds,
        )
      : [];
    const secrets = workspaceIds.length
      ? all<Record<string, unknown>>(
          deps.db,
          `SELECT id, workspace_id, name, scope, environment, kind, expires_at, created_at, updated_at FROM secrets WHERE workspace_id IN (${workspaceIds.map(() => '?').join(',')}) ORDER BY created_at`,
          ...workspaceIds,
        )
      : [];
    const conversations = all<Record<string, unknown>>(deps.db, 'SELECT * FROM conversations WHERE user_id = ? ORDER BY updated_at', user.id);
    const settings = get<{ data_json: string }>(deps.db, 'SELECT data_json FROM settings WHERE user_id = ?', user.id);
    const usage = all<Record<string, unknown>>(deps.db, 'SELECT * FROM usage_events WHERE user_id = ? ORDER BY created_at', user.id);
    const checkpoints = all<Record<string, unknown>>(deps.db, 'SELECT * FROM checkpoints WHERE user_id = ? ORDER BY created_at', user.id);
    const devices = all<Record<string, unknown>>(
      deps.db,
      'SELECT id, workspace_id, name, info_json, last_seen_at, revoked_at, created_at FROM devices WHERE user_id = ?',
      user.id,
    );
    const vault = all<Record<string, unknown>>(deps.db, 'SELECT id, ciphertext, updated_at FROM vault_items WHERE user_id = ?', user.id);
    const github = get<{ github_login: string; scope: string; updated_at: number }>(
      deps.db,
      'SELECT github_login, scope, updated_at FROM github_connections WHERE user_id = ?',
      user.id,
    );
    audit(deps, { userId: user.id, action: 'auth.data_exported', ip: ctx.ip });
    sendJson(
      ctx.res,
      200,
      {
        exportedAt: now,
        format: 'quantz-export-v1',
        user,
        workspaces: workspaces.map((w) => ({ ...w, role: w.role })),
        projects,
        conversations: conversations.map((c) => ({ ...c, data: safeParse(c.data_json) })),
        settings: settings ? safeParse(settings.data_json) : {},
        usage,
        checkpoints: checkpoints.map((c) => ({ ...c, data: safeParse(c.data_json) })),
        devices,
        vaultItems: vault,
        secrets: secrets.map((s) => ({ ...s, masked: true })),
        githubConnection: github ?? null,
      },
    );
  });

  /* --------------------------- GitHub OAuth --------------------------- */

  router.get('/v1/auth/github/start', (ctx) => {
    if (!githubOAuthConfigured(deps)) {
      throw new HttpError(
        503,
        'GitHub OAuth is not configured on this server. Set GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET, or connect GitHub inside the editor with a personal access token.',
        'github_oauth_not_configured',
      );
    }
    const redirect = safeRedirect(ctx.query.get('redirect'), `${deps.config.publicUrl}/account`);
    const state = deps.signer.sign({ redirect, nonce: randomBytes(8).toString('hex') }, 10 * 60 * 1000);
    const authorize = new URL('https://github.com/login/oauth/authorize');
    authorize.searchParams.set('client_id', deps.config.githubClientId!);
    authorize.searchParams.set('redirect_uri', `${deps.config.publicUrl}/v1/auth/github/callback`);
    authorize.searchParams.set('scope', 'read:user user:email repo');
    authorize.searchParams.set('state', state);
    authorize.searchParams.set('allow_signup', 'true');
    ctx.res.writeHead(302, { Location: authorize.toString(), 'Cache-Control': 'no-store' });
    ctx.res.end();
  });

  router.get('/v1/auth/github/callback', async (ctx) => {
    if (!githubOAuthConfigured(deps)) {
      throw new HttpError(503, 'GitHub OAuth is not configured on this server', 'github_oauth_not_configured');
    }
    const state = deps.signer.verify<{ redirect: string }>(ctx.query.get('state') ?? '');
    if (!state) throw new HttpError(400, 'The GitHub sign-in request expired or is invalid', 'invalid_state');
    const code = ctx.query.get('code');
    if (!code) throw new HttpError(400, 'GitHub did not return an authorization code', 'missing_code');

    const tokenResponse = await fetch('https://github.com/login/oauth/access_token', {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client_id: deps.config.githubClientId,
        client_secret: deps.config.githubClientSecret,
        code,
        redirect_uri: `${deps.config.publicUrl}/v1/auth/github/callback`,
      }),
    });
    const tokenJson = (await tokenResponse.json().catch(() => ({}))) as { access_token?: string; error?: string; scope?: string };
    if (!tokenResponse.ok || !tokenJson.access_token) {
      throw new HttpError(502, `GitHub token exchange failed${tokenJson.error ? `: ${tokenJson.error}` : ''}`, 'github_exchange_failed');
    }
    const ghHeaders = {
      Authorization: `Bearer ${tokenJson.access_token}`,
      Accept: 'application/vnd.github+json',
      'User-Agent': 'Quantz',
      'X-GitHub-Api-Version': '2022-11-28',
    };
    const profileResponse = await fetch('https://api.github.com/user', { headers: ghHeaders });
    if (!profileResponse.ok) throw new HttpError(502, 'Could not read the GitHub profile', 'github_profile_failed');
    const profile = (await profileResponse.json()) as {
      id: number;
      login: string;
      name?: string | null;
      email?: string | null;
      avatar_url?: string | null;
    };
    let email = profile.email ?? null;
    if (!email) {
      const emailsResponse = await fetch('https://api.github.com/user/emails', { headers: ghHeaders });
      if (emailsResponse.ok) {
        const emails = (await emailsResponse.json()) as Array<{ email: string; primary: boolean; verified: boolean }>;
        email = emails.find((e) => e.primary && e.verified)?.email ?? emails.find((e) => e.verified)?.email ?? null;
      }
    }
    const user = await upsertGithubUser(deps, {
      id: String(profile.id),
      login: profile.login,
      name: profile.name ?? null,
      email,
      avatarUrl: profile.avatar_url ?? null,
    });
    run(
      deps.db,
      `INSERT INTO github_connections (user_id, github_login, token_enc, scope, updated_at) VALUES (?,?,?,?,?)
       ON CONFLICT(user_id) DO UPDATE SET github_login = excluded.github_login, token_enc = excluded.token_enc, scope = excluded.scope, updated_at = excluded.updated_at`,
      user.id,
      profile.login,
      deps.box.encrypt(tokenJson.access_token),
      tokenJson.scope ?? 'read:user user:email repo',
      Date.now(),
    );
    const session = createSession(deps, user.id);
    audit(deps, { userId: user.id, action: 'auth.github_login', target: profile.login, ip: ctx.ip });
    const target = new URL(safeRedirect(state.redirect, `${deps.config.publicUrl}/account`));
    target.hash = `auth_token=${encodeURIComponent(session.token)}&github=${encodeURIComponent(profile.login)}`;
    ctx.res.writeHead(302, { Location: target.toString(), 'Cache-Control': 'no-store' });
    ctx.res.end();
  });
}

function safeParse(json: unknown): unknown {
  if (typeof json !== 'string') return {};
  try {
    return JSON.parse(json);
  } catch {
    return {};
  }
}
