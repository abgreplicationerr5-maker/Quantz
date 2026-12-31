import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { createApp, type QuantzApp } from '../server';

let app: QuantzApp;
let baseUrl: string;
let wsBase: string;
let dataDir: string;

async function call(
  method: string,
  pathname: string,
  opts: { token?: string; body?: unknown } = {},
): Promise<{ status: number; json: any; headers: Headers }> {
  const headers: Record<string, string> = {};
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
  const response = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const text = await response.text();
  let json: any = null;
  if (text) {
    try {
      json = JSON.parse(text);
    } catch {
      json = text;
    }
  }
  return { status: response.status, json, headers: response.headers };
}

interface WsClient {
  ws: WebSocket;
  closed: Promise<{ code: number; reason: string }>;
  waitFor: (pred: (msg: any) => boolean, timeoutMs?: number) => Promise<any>;
  send: (frame: unknown) => void;
}

function openWs(url: string): Promise<WsClient> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const queue: any[] = [];
    const waiters: Array<{ pred: (m: any) => boolean; resolve: (m: any) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }> = [];
    ws.on('message', (data) => {
      let msg: any;
      try {
        msg = JSON.parse(data.toString());
      } catch {
        return;
      }
      const index = waiters.findIndex((w) => w.pred(msg));
      if (index >= 0) {
        const [waiter] = waiters.splice(index, 1);
        clearTimeout(waiter.timer);
        waiter.resolve(msg);
      } else {
        queue.push(msg);
      }
    });
    const closed = new Promise<{ code: number; reason: string }>((res) => {
      ws.on('close', (code, reason) => res({ code, reason: reason.toString() }));
    });
    ws.on('open', () => {
      resolve({
        ws,
        closed,
        send: (frame) => ws.send(JSON.stringify(frame)),
        waitFor: (pred, timeoutMs = 4000) =>
          new Promise((res, rej) => {
            const qi = queue.findIndex(pred);
            if (qi >= 0) {
              res(queue.splice(qi, 1)[0]);
              return;
            }
            const waiter = {
              pred,
              resolve: res,
              reject: rej,
              timer: setTimeout(() => {
                const i = waiters.indexOf(waiter);
                if (i >= 0) waiters.splice(i, 1);
                rej(new Error('Timed out waiting for WebSocket frame'));
              }, timeoutMs),
            };
            waiters.push(waiter);
          }),
      });
    });
    ws.on('error', (error) => reject(error));
  });
}

async function registerUser(email: string, password = 'correct horse battery') {
  const res = await call('POST', '/v1/auth/register', { body: { email, password, name: 'Test User' } });
  expect(res.status).toBe(201);
  return res.json as { user: any; token: string; verification: { devToken?: string; sent: boolean } };
}

beforeAll(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'quantz-api-test-'));
  app = createApp({ dataDir, secret: 'test-secret-quantz-api', quiet: true, devEmail: true, publicUrl: 'https://quantz.example' });
  const address = await app.listen(0, '127.0.0.1');
  baseUrl = `http://127.0.0.1:${address.port}`;
  wsBase = `ws://127.0.0.1:${address.port}`;
});

afterAll(async () => {
  await app.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

describe('core HTTP behaviour', () => {
  it('exposes health, 404 and CORS headers', async () => {
    const health = await call('GET', '/health');
    expect(health.status).toBe(200);
    expect(health.json.ok).toBe(true);
    expect(health.headers.get('access-control-allow-origin')).toBe('*');
    expect(health.headers.get('x-content-type-options')).toBe('nosniff');
    const missing = await call('GET', '/v1/does-not-exist');
    expect(missing.status).toBe(404);
    expect(missing.json.code).toBe('not_found');
    const wrongMethod = await call('DELETE', '/health');
    expect(wrongMethod.status).toBe(405);
  });

  it('handles malformed JSON bodies', async () => {
    const response = await fetch(`${baseUrl}/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{"email":',
    });
    expect(response.status).toBe(400);
    expect(((await response.json()) as { code: string }).code).toBe('invalid_json');
  });
});

describe('auth', () => {
  let token = '';
  const email = 'alice@example.com';

  it('registers an account and returns a session', async () => {
    const res = await call('POST', '/v1/auth/register', { body: { email, password: 'correct horse battery', name: 'Alice' } });
    expect(res.status).toBe(201);
    expect(res.json.user.email).toBe(email);
    expect(res.json.user.emailVerified).toBe(false);
    expect(res.json.token).toMatch(/^qz_s_/);
    expect(res.json.verification.devToken).toMatch(/^qz_v_/);
    token = res.json.token;
  });

  it('rejects duplicates, weak passwords and invalid emails', async () => {
    expect((await call('POST', '/v1/auth/register', { body: { email, password: 'correct horse battery' } })).status).toBe(409);
    expect((await call('POST', '/v1/auth/register', { body: { email: 'weak@example.com', password: 'short' } })).status).toBe(400);
    expect((await call('POST', '/v1/auth/register', { body: { email: 'not-an-email', password: 'longenoughpassword' } })).json.code).toBe('invalid_email');
  });

  it('reads the current user and verifies email', async () => {
    const me = await call('GET', '/v1/auth/me', { token });
    expect(me.status).toBe(200);
    expect(me.json.user.name).toBe('Alice');
    expect((await call('GET', '/v1/auth/me')).status).toBe(401);
    expect((await call('GET', '/v1/auth/me', { token: 'qz_s_bogus' })).status).toBe(401);

    const forgot = await call('POST', '/v1/auth/password/forgot', { body: { email } });
    expect(forgot.status).toBe(200);
    expect(forgot.json.devToken).toMatch(/^qz_r_/);

    // Re-registering is not needed: ask for an email verification token through the stored token from register.
    const register = await call('POST', '/v1/auth/register', { body: { email: 'verify@example.com', password: 'correct horse battery' } });
    const verifyToken = register.json.verification.devToken;
    const verify = await call('POST', '/v1/auth/verify', { body: { token: verifyToken } });
    expect(verify.status).toBe(200);
    expect(verify.json.user.emailVerified).toBe(true);
    expect((await call('POST', '/v1/auth/verify', { body: { token: verifyToken } })).status).toBe(400);
  });

  it('logs in, logs out and resets passwords', async () => {
    const bad = await call('POST', '/v1/auth/login', { body: { email, password: 'wrong password' } });
    expect(bad.status).toBe(401);
    expect(bad.json.code).toBe('invalid_credentials');

    const login = await call('POST', '/v1/auth/login', { body: { email, password: 'correct horse battery' } });
    expect(login.status).toBe(200);
    const freshToken = login.json.token;
    expect((await call('GET', '/v1/auth/me', { token: freshToken })).status).toBe(200);

    const logout = await call('POST', '/v1/auth/logout', { token: freshToken });
    expect(logout.status).toBe(200);
    expect((await call('GET', '/v1/auth/me', { token: freshToken })).status).toBe(401);

    const forgot = await call('POST', '/v1/auth/password/forgot', { body: { email } });
    const resetToken = forgot.json.devToken;
    expect((await call('POST', '/v1/auth/password/reset', { body: { token: resetToken, password: 'short' } })).status).toBe(400);
    const reset = await call('POST', '/v1/auth/password/reset', { body: { token: resetToken, password: 'a new long password' } });
    expect(reset.status).toBe(200);
    // Existing sessions are invalidated by a password reset.
    expect((await call('GET', '/v1/auth/me', { token })).status).toBe(401);
    const relogin = await call('POST', '/v1/auth/login', { body: { email, password: 'a new long password' } });
    expect(relogin.status).toBe(200);
    token = relogin.json.token;
  });

  it('updates profile, exports data and deletes the account', async () => {
    const reg = await registerUser('delete-me@example.com', 'delete this account');
    const profile = await call('PATCH', '/v1/auth/profile', { token: reg.token, body: { name: 'Renamed' } });
    expect(profile.json.user.name).toBe('Renamed');
    const exp = await call('GET', '/v1/auth/export', { token: reg.token });
    expect(exp.status).toBe(200);
    expect(exp.json.format).toBe('quantz-export-v1');
    expect(exp.json.user.email).toBe('delete-me@example.com');
    expect((await call('DELETE', '/v1/auth/account', { token: reg.token, body: {} })).json.code).toBe('password_required');
    expect((await call('DELETE', '/v1/auth/account', { token: reg.token, body: { password: 'nope' } })).status).toBe(401);
    const deleted = await call('DELETE', '/v1/auth/account', { token: reg.token, body: { password: 'delete this account' } });
    expect(deleted.status).toBe(200);
    expect((await call('GET', '/v1/auth/me', { token: reg.token })).status).toBe(401);
    expect((await call('POST', '/v1/auth/login', { body: { email: 'delete-me@example.com', password: 'delete this account' } })).status).toBe(401);
  });

  it('reports GitHub OAuth as not configured', async () => {
    const res = await call('GET', '/v1/auth/github/start');
    expect(res.status).toBe(503);
    expect(res.json.code).toBe('github_oauth_not_configured');
  });
});

describe('workspaces, projects, conversations, settings', () => {
  let owner: { token: string; user: any };
  let member: { token: string; user: any };
  let workspaceId = '';
  let projectId = '';

  beforeAll(async () => {
    owner = await registerUser('owner@example.com');
    member = await registerUser('member@example.com');
  });

  it('creates workspaces with the creator as owner', async () => {
    const created = await call('POST', '/v1/workspaces', { token: owner.token, body: { name: 'Quantz test', kind: 'browser' } });
    expect(created.status).toBe(201);
    expect(created.json.workspace.role).toBe('owner');
    workspaceId = created.json.workspace.id;
    const list = await call('GET', '/v1/workspaces', { token: owner.token });
    expect(list.json.workspaces.map((w: any) => w.id)).toContain(workspaceId);
    const other = await call('GET', '/v1/workspaces', { token: member.token });
    expect(other.json.workspaces).toHaveLength(0);
    expect((await call('GET', `/v1/workspaces/${workspaceId}`, { token: member.token })).status).toBe(403);
    expect((await call('POST', '/v1/workspaces', { token: owner.token, body: { name: 'Bad kind', kind: 'mainframe' } })).status).toBe(400);
  });

  it('adds members and enforces roles', async () => {
    const add = await call('POST', `/v1/workspaces/${workspaceId}/members`, { token: owner.token, body: { email: 'member@example.com', role: 'member' } });
    expect(add.status).toBe(201);
    const detail = await call('GET', `/v1/workspaces/${workspaceId}`, { token: member.token });
    expect(detail.status).toBe(200);
    expect(detail.json.members).toHaveLength(2);
    expect(detail.json.workspace.role).toBe('member');
    // Members cannot rename the workspace.
    expect((await call('PATCH', `/v1/workspaces/${workspaceId}`, { token: member.token, body: { name: 'Hijacked' } })).status).toBe(403);
    const renamed = await call('PATCH', `/v1/workspaces/${workspaceId}`, { token: owner.token, body: { name: 'Quantz renamed' } });
    expect(renamed.json.workspace.name).toBe('Quantz renamed');
    expect((await call('POST', `/v1/workspaces/${workspaceId}/members`, { token: owner.token, body: { email: 'nobody@example.com', role: 'viewer' } })).status).toBe(404);
    // The owner cannot be removed.
    expect((await call('DELETE', `/v1/workspaces/${workspaceId}/members/${owner.user.id}`, { token: owner.token })).status).toBe(400);
  });

  it('manages projects inside a workspace', async () => {
    expect((await call('POST', `/v1/workspaces/${workspaceId}/projects`, { token: owner.token, body: { name: '' } })).status).toBe(400);
    const created = await call('POST', `/v1/workspaces/${workspaceId}/projects`, {
      token: member.token,
      body: { name: 'quantz-web', repoUrl: 'https://github.com/abgreplicationerr5-maker/Quantz', branch: 'main', settings: { model: 'auto' } },
    });
    expect(created.status).toBe(201);
    projectId = created.json.project.id;
    expect(created.json.project.settings.model).toBe('auto');
    const patched = await call('PATCH', `/v1/projects/${projectId}`, { token: owner.token, body: { branch: 'feature/x', settings: { model: 'qwen' } } });
    expect(patched.json.project.branch).toBe('feature/x');
    expect(patched.json.project.settings.model).toBe('qwen');
    expect((await call('DELETE', `/v1/projects/${projectId}`, { token: member.token })).status).toBe(403);
    const list = await call('GET', `/v1/workspaces/${workspaceId}/projects`, { token: member.token });
    expect(list.json.projects).toHaveLength(1);
    expect((await call('DELETE', `/v1/projects/${projectId}`, { token: owner.token })).status).toBe(200);
    expect((await call('GET', `/v1/workspaces/${workspaceId}/projects`, { token: owner.token })).json.projects).toHaveLength(0);
    // Removing the member revokes access.
    expect((await call('DELETE', `/v1/workspaces/${workspaceId}/members/${member.user.id}`, { token: owner.token })).status).toBe(200);
    expect((await call('GET', `/v1/workspaces/${workspaceId}`, { token: member.token })).status).toBe(403);
  });

  it('syncs conversations per user', async () => {
    const created = await call('POST', '/v1/conversations', {
      token: owner.token,
      body: { workspaceId, messages: [{ id: 'm1', role: 'user', content: 'Explain this repository layout', createdAt: 1 }] },
    });
    expect(created.status).toBe(201);
    const id = created.json.conversation.id;
    expect(created.json.conversation.title).toBe('Explain this repository layout');
    const list = await call('GET', '/v1/conversations', { token: owner.token });
    expect(list.json.conversations[0]).toMatchObject({ id, messageCount: 1, pinned: false });
    expect(list.json.conversations[0].messages).toBeUndefined();
    const updated = await call('PUT', `/v1/conversations/${id}`, {
      token: owner.token,
      body: { pinned: true, title: 'Layout question', messages: [{ id: 'm1', role: 'user', content: 'Hi' }, { id: 'm2', role: 'assistant', content: 'Hello' }] },
    });
    expect(updated.json.conversation.pinned).toBe(true);
    expect(updated.json.conversation.messages).toHaveLength(2);
    expect((await call('GET', `/v1/conversations/${id}`, { token: member.token })).status).toBe(404);
    expect((await call('PUT', `/v1/conversations/${id}`, { token: member.token, body: { title: 'x' } })).status).toBe(404);
    expect((await call('DELETE', `/v1/conversations/${id}`, { token: owner.token })).status).toBe(200);
    expect((await call('GET', `/v1/conversations/${id}`, { token: owner.token })).status).toBe(404);
  });

  it('stores settings and the client-encrypted vault', async () => {
    expect((await call('GET', '/v1/settings', { token: owner.token })).json.data).toEqual({});
    const put = await call('PUT', '/v1/settings', { token: owner.token, body: { data: { theme: 'quantz-dark', accent: '#B9F36B' } } });
    expect(put.status).toBe(200);
    expect((await call('GET', '/v1/settings', { token: owner.token })).json.data.accent).toBe('#B9F36B');

    const vaultPut = await call('PUT', '/v1/vault', {
      token: owner.token,
      body: { items: [{ id: 'cred_1', ciphertext: 'v1:abc:def:ghi' }, { id: 'cred_2', ciphertext: 'v1:abc:def:jkl' }] },
    });
    expect(vaultPut.json.count).toBe(2);
    const vaultGet = await call('GET', '/v1/vault', { token: owner.token });
    expect(vaultGet.json.items.map((i: any) => i.id)).toEqual(['cred_1', 'cred_2']);
    await call('PUT', '/v1/vault', { token: owner.token, body: { items: [{ id: 'cred_2', ciphertext: 'v1:new:val:ue' }] } });
    const afterReplace = await call('GET', '/v1/vault', { token: owner.token });
    expect(afterReplace.json.items).toHaveLength(1);
    expect(afterReplace.json.items[0].ciphertext).toBe('v1:new:val:ue');
    expect((await call('PUT', '/v1/vault', { token: owner.token, body: { items: 'nope' } })).status).toBe(400);
    expect((await call('GET', '/v1/vault', { token: member.token })).json.items).toHaveLength(0);
  });
});

describe('secrets manager', () => {
  let owner: { token: string; user: any };
  let member: { token: string; user: any };
  let viewer: { token: string; user: any };
  let workspaceId = '';
  let secretId = '';

  beforeAll(async () => {
    owner = await registerUser('sec-owner@example.com');
    member = await registerUser('sec-member@example.com');
    viewer = await registerUser('sec-viewer@example.com');
    workspaceId = (await call('POST', '/v1/workspaces', { token: owner.token, body: { name: 'Secrets WS' } })).json.workspace.id;
    await call('POST', `/v1/workspaces/${workspaceId}/members`, { token: owner.token, body: { email: 'sec-member@example.com', role: 'member' } });
    await call('POST', `/v1/workspaces/${workspaceId}/members`, { token: owner.token, body: { email: 'sec-viewer@example.com', role: 'viewer' } });
  });

  it('creates masked secrets and never returns raw values in lists', async () => {
    const created = await call('POST', `/v1/workspaces/${workspaceId}/secrets`, {
      token: owner.token,
      body: { name: 'OPENAI_API_KEY', value: 'sk-test-secret-value-123456', environment: 'production', kind: 'secret' },
    });
    expect(created.status).toBe(201);
    secretId = created.json.secret.id;
    expect(created.json.secret.masked).toBe(true);

    const list = await call('GET', `/v1/workspaces/${workspaceId}/secrets`, { token: member.token });
    expect(list.json.secrets).toHaveLength(1);
    expect(list.json.secrets[0].value).toBeUndefined();
    expect(list.json.secrets[0].masked).toBe(true);
    expect(JSON.stringify(list.json)).not.toContain('sk-test-secret-value-123456');
    // Stored ciphertext, not plaintext.
    const rawRow = app.db.prepare('SELECT value_enc FROM secrets WHERE id = ?').get(secretId) as { value_enc: string };
    expect(rawRow.value_enc.startsWith('v1:')).toBe(true);
    expect(rawRow.value_enc).not.toContain('sk-test-secret-value-123456');

    expect((await call('POST', `/v1/workspaces/${workspaceId}/secrets`, { token: owner.token, body: { name: 'OPENAI_API_KEY', value: 'dup', environment: 'production' } })).status).toBe(409);
    expect((await call('POST', `/v1/workspaces/${workspaceId}/secrets`, { token: owner.token, body: { name: '9bad', value: 'x' } })).json.code).toBe('invalid_name');
  });

  it('stores plain variables with visible values', async () => {
    const created = await call('POST', `/v1/workspaces/${workspaceId}/secrets`, {
      token: owner.token,
      body: { name: 'NODE_ENV', value: 'production', kind: 'variable', environment: 'production' },
    });
    expect(created.status).toBe(201);
    const list = await call('GET', `/v1/workspaces/${workspaceId}/secrets?kind=variable`, { token: viewer.token });
    const variable = list.json.secrets.find((s: any) => s.name === 'NODE_ENV');
    expect(variable.value).toBe('production');
    expect(variable.masked).toBe(false);
  });

  it('reveals only to permitted members and writes an audit event', async () => {
    expect((await call('POST', `/v1/secrets/${secretId}/reveal`, { token: viewer.token })).status).toBe(403);
    expect((await call('POST', `/v1/secrets/${secretId}/reveal`, { token: owner.token })).status).toBe(200);
    const reveal = await call('POST', `/v1/secrets/${secretId}/reveal`, { token: member.token });
    expect(reveal.status).toBe(200);
    expect(reveal.json.value).toBe('sk-test-secret-value-123456');

    const audit = await call('GET', `/v1/workspaces/${workspaceId}/secrets/audit`, { token: owner.token });
    const actions = audit.json.events.map((e: any) => e.action);
    expect(actions).toContain('secret.created');
    expect(actions.filter((a: string) => a === 'secret.revealed').length).toBeGreaterThanOrEqual(2);
    expect(JSON.stringify(audit.json)).not.toContain('sk-test-secret-value-123456');
  });

  it('rotates, updates and deletes secrets with role checks', async () => {
    expect((await call('PATCH', `/v1/secrets/${secretId}`, { token: viewer.token, body: { value: 'x' } })).status).toBe(403);
    const rotate = await call('PATCH', `/v1/secrets/${secretId}`, { token: member.token, body: { value: 'sk-rotated-value-987654' } });
    expect(rotate.json.rotated).toBe(true);
    expect((await call('POST', `/v1/secrets/${secretId}/reveal`, { token: owner.token })).json.value).toBe('sk-rotated-value-987654');
    expect((await call('DELETE', `/v1/secrets/${secretId}`, { token: member.token })).status).toBe(403);
    expect((await call('DELETE', `/v1/secrets/${secretId}`, { token: owner.token })).status).toBe(200);
    expect((await call('POST', `/v1/secrets/${secretId}/reveal`, { token: owner.token })).status).toBe(404);
  });

  it('restricts personal-scope secrets to their creator', async () => {
    const created = await call('POST', `/v1/workspaces/${workspaceId}/secrets`, {
      token: owner.token,
      body: { name: 'MY_PERSONAL_TOKEN', value: 'personal-value', scope: 'personal', environment: 'development' },
    });
    expect(created.status).toBe(201);
    const id = created.json.secret.id;
    const memberList = await call('GET', `/v1/workspaces/${workspaceId}/secrets`, { token: member.token });
    expect(memberList.json.secrets.find((s: any) => s.id === id)).toBeUndefined();
    expect((await call('POST', `/v1/secrets/${id}/reveal`, { token: member.token })).status).toBe(403);
    expect((await call('POST', `/v1/secrets/${id}/reveal`, { token: owner.token })).status).toBe(200);
  });
});

describe('usage and checkpoints', () => {
  let user: { token: string; user: any };
  beforeAll(async () => {
    user = await registerUser('usage@example.com');
  });

  it('records usage events and totals', async () => {
    expect((await call('POST', '/v1/usage', { token: user.token, body: { provider: 'openai', model: 'gpt-test', mode: 'API Key Mode', inputTokens: 120, outputTokens: 80, costUsd: 0.0012 } })).status).toBe(201);
    await call('POST', '/v1/usage', { token: user.token, body: { provider: 'aihorde', model: 'koboldcpp/Qwen3.5-4B', mode: 'Free API', inputTokens: 50, outputTokens: 40 } });
    const usage = await call('GET', '/v1/usage', { token: user.token });
    expect(usage.json.events).toHaveLength(2);
    expect(usage.json.totals).toMatchObject({ requests: 2, inputTokens: 170, outputTokens: 120 });
    expect(usage.json.totals.costUsd).toBeCloseTo(0.0012, 6);
  });

  it('creates, lists, fetches and deletes checkpoints', async () => {
    const created = await call('POST', '/v1/checkpoints', {
      token: user.token,
      body: { label: 'Before AI edit', files: [{ path: 'src/index.ts', content: 'new', previous: 'old' }], source: 'agent' },
    });
    expect(created.status).toBe(201);
    const id = created.json.checkpoint.id;
    const list = await call('GET', '/v1/checkpoints', { token: user.token });
    expect(list.json.checkpoints[0]).toMatchObject({ id, label: 'Before AI edit', fileCount: 1 });
    const full = await call('GET', `/v1/checkpoints/${id}`, { token: user.token });
    expect(full.json.checkpoint.files[0].previous).toBe('old');
    expect((await call('GET', `/v1/checkpoints/${id}`, { token: 'qz_s_nope' })).status).toBe(401);
    // Upsert with the same client id is idempotent for the same user.
    const again = await call('POST', '/v1/checkpoints', { token: user.token, body: { id, label: 'Updated label', files: [] } });
    expect(again.status).toBe(201);
    expect((await call('GET', `/v1/checkpoints/${id}`, { token: user.token })).json.checkpoint.label).toBe('Updated label');
    expect((await call('DELETE', `/v1/checkpoints/${id}`, { token: user.token })).status).toBe(200);
    expect((await call('GET', `/v1/checkpoints/${id}`, { token: user.token })).status).toBe(404);
  });
});

describe('workers, pairing and the WebSocket relay', () => {
  let user: { token: string; user: any };
  let workspaceId = '';
  let deviceId = '';
  let deviceToken = '';

  beforeAll(async () => {
    user = await registerUser('workers@example.com');
    workspaceId = (await call('POST', '/v1/workspaces', { token: user.token, body: { name: 'Worker WS', kind: 'worker' } })).json.workspace.id;
  });

  it('creates a one-time pairing code and enrolls a worker', async () => {
    const pairing = await call('POST', '/v1/workers/pairing', { token: user.token, body: { workspaceId, name: 'Build box' } });
    expect(pairing.status).toBe(201);
    expect(pairing.json.code).toMatch(/^[A-Z2-9]{8}$/);
    const code = pairing.json.code;

    expect((await call('POST', '/v1/workers/enroll', { body: { code: 'WRONG123', name: 'x' } })).status).toBe(400);
    const enroll = await call('POST', '/v1/workers/enroll', {
      body: { code: code.toLowerCase(), name: 'Build box', info: { os: 'linux', arch: 'amd64', cpuCount: 4 } },
    });
    expect(enroll.status).toBe(201);
    expect(enroll.json.token).toMatch(/^qz_w_/);
    deviceId = enroll.json.deviceId;
    deviceToken = enroll.json.token;
    expect(enroll.json.workspaceId).toBe(workspaceId);
    // The pairing code cannot be reused.
    expect((await call('POST', '/v1/workers/enroll', { body: { code, name: 'Again' } })).status).toBe(400);
    // The raw device token is not stored.
    const row = app.db.prepare('SELECT token_hash FROM devices WHERE id = ?').get(deviceId) as { token_hash: string };
    expect(row.token_hash).not.toContain(deviceToken);
  });

  it('lists workers with system info and accepts heartbeats with the device token', async () => {
    const list = await call('GET', '/v1/workers', { token: user.token });
    expect(list.json.workers).toHaveLength(1);
    expect(list.json.workers[0]).toMatchObject({ id: deviceId, name: 'Build box', online: false });
    expect(list.json.workers[0].info.cpuCount).toBe(4);
    expect(JSON.stringify(list.json)).not.toContain(deviceToken);
    const beat = await call('POST', `/v1/workers/${deviceId}/heartbeat`, { token: deviceToken, body: { info: { cpuCount: 8 } } });
    expect(beat.status).toBe(200);
    expect((await call('POST', `/v1/workers/${deviceId}/heartbeat`, { body: {} })).status).toBe(401);
    const renamed = await call('PATCH', `/v1/workers/${deviceId}`, { token: user.token, body: { name: 'Build box 2' } });
    expect(renamed.json.worker.name).toBe('Build box 2');
  });

  it('forwards RPC frames between an editor client and the worker', async () => {
    const worker = await openWs(`${wsBase}/relay?role=worker&deviceId=${deviceId}&token=${deviceToken}`);
    const client = await openWs(`${wsBase}/relay?role=client&deviceId=${deviceId}&token=${user.token}`);

    const status = await client.waitFor((m) => m.type === 'event' && m.event === 'relay.status');
    expect(status.payload.online).toBe(true);
    // A second client sees the worker_online event when the worker reconnects.
    const worker2 = await openWs(`${wsBase}/relay?role=worker&deviceId=${deviceId}&token=${deviceToken}`);
    const onlineEvent = await client.waitFor((m) => m.type === 'event' && m.event === 'relay.worker_online');
    expect(onlineEvent.payload.deviceId).toBe(deviceId);
    await worker.closed.catch(() => undefined);
    // Worker connection is reflected in the REST API.
    const listed = await call('GET', '/v1/workers', { token: user.token });
    expect(listed.json.workers[0].online).toBe(true);
    const relayStatus = await call('GET', '/v1/relay/status', { token: user.token });
    expect(relayStatus.json.online.map((o: any) => o.deviceId)).toContain(deviceId);

    client.send({ type: 'req', id: 'r1', method: 'sys.info', params: {} });
    const forwarded = await worker2.waitFor((m) => m.type === 'req' && m.id === 'r1');
    expect(forwarded.method).toBe('sys.info');
    worker2.send({ type: 'res', id: 'r1', ok: true, result: { os: 'linux' } });
    const response = await client.waitFor((m) => m.type === 'res' && m.id === 'r1');
    expect(response.ok).toBe(true);
    expect(response.result.os).toBe('linux');

    worker2.send({ type: 'event', event: 'pty.data', payload: { id: 't1', data: 'hello' } });
    const event = await client.waitFor((m) => m.type === 'event' && m.event === 'pty.data');
    expect(event.payload.data).toBe('hello');

    // Ping/pong works without a worker round trip.
    client.send({ type: 'ping' });
    const pong = await client.waitFor((m) => m.type === 'pong');
    expect(typeof pong.time).toBe('number');

    // Revoking the device closes the worker and informs clients.
    const revoked = await call('DELETE', `/v1/workers/${deviceId}`, { token: user.token });
    expect(revoked.status).toBe(200);
    const offlineEvent = await client.waitFor((m) => m.type === 'event' && m.event === 'relay.worker_offline');
    expect(offlineEvent.payload.deviceId).toBe(deviceId);
    const closed = await worker2.closed;
    expect(closed.code).toBe(4003);

    // Requests while offline get a structured error instead of hanging.
    client.send({ type: 'req', id: 'r2', method: 'ping', params: {} });
    const offline = await client.waitFor((m) => m.type === 'res' && m.id === 'r2');
    expect(offline.ok).toBe(false);
    expect(offline.error.code).toBe('worker_offline');

    client.ws.close();
  });

  it('rejects bad worker tokens and unauthorized clients', async () => {
    const { token: tempToken } = { token: 'qz_w_invalid' };
    const badWorker = await openWs(`${wsBase}/relay?role=worker&deviceId=dev_missing&token=${tempToken}`);
    const badClosed = await badWorker.closed;
    expect(badClosed.code).toBe(4003);

    // A fresh enrollment to test client authorization.
    const pairing = await call('POST', '/v1/workers/pairing', { token: user.token, body: { workspaceId, name: 'Second' } });
    const enrolled = await call('POST', '/v1/workers/enroll', { body: { code: pairing.json.code, name: 'Second' } });
    const outsider = await registerUser('outsider@example.com');
    const forbidden = await openWs(`${wsBase}/relay?role=client&deviceId=${enrolled.json.deviceId}&token=${outsider.token}`);
    expect((await forbidden.closed).code).toBe(4003);
    const noCreds = await openWs(`${wsBase}/relay?role=client&deviceId=${enrolled.json.deviceId}`);
    expect((await noCreds.closed).code).toBe(4001);
    // Revoke so later tests see a clean state.
    await call('DELETE', `/v1/workers/${enrolled.json.deviceId}`, { token: user.token });
  });
});

describe('GitHub OAuth (configured)', () => {
  it('redirects to GitHub with a signed state when credentials are present', async () => {
    const oauthDir = fs.mkdtempSync(path.join(os.tmpdir(), 'quantz-api-oauth-'));
    const oauthApp = createApp({
      dataDir: oauthDir,
      secret: 'oauth-test-secret',
      quiet: true,
      githubClientId: 'client-id-123',
      githubClientSecret: 'client-secret-456',
      publicUrl: 'https://api.quantz.example',
    });
    const address = await oauthApp.listen(0, '127.0.0.1');
    try {
      const response = await fetch(`http://127.0.0.1:${address.port}/v1/auth/github/start?redirect=${encodeURIComponent('https://quantz.example/account')}`, {
        redirect: 'manual',
      });
      expect(response.status).toBe(302);
      const location = new URL(response.headers.get('location')!);
      expect(location.origin).toBe('https://github.com');
      expect(location.pathname).toBe('/login/oauth/authorize');
      expect(location.searchParams.get('client_id')).toBe('client-id-123');
      expect(location.searchParams.get('state')).toBeTruthy();
      expect(location.searchParams.get('redirect_uri')).toBe('https://api.quantz.example/v1/auth/github/callback');
    } finally {
      await oauthApp.close();
      fs.rmSync(oauthDir, { recursive: true, force: true });
    }
  });
});
