import { get, all, run, transaction } from './db';
import { hashToken, pairingCode, randomToken, uid } from './crypto';
import {
  HttpError,
  Router,
  bearerToken,
  optionalString,
  requireString,
  sendJson,
  type RequestContext,
} from './http';
import {
  audit,
  getWorkspaceRole,
  requireUser,
  requireWorkspace,
  type AppDeps,
  type WorkspaceRole,
  type WorkspaceRow,
} from './context';
import { createSession } from './routes-auth';

const WORKSPACE_KINDS = new Set(['browser', 'desktop', 'worker', 'cloud', 'sandbox']);
const MEMBER_ROLES = new Set(['admin', 'member', 'viewer']);
const SECRET_SCOPES = new Set(['personal', 'workspace', 'project', 'environment']);
const SECRET_ENVIRONMENTS = new Set(['development', 'preview', 'production', 'all']);
const SECRET_KINDS = new Set(['secret', 'variable']);
const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const ID_RE = /^[A-Za-z0-9_.:-]{1,120}$/;

function parseJson<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string') return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function workspaceDto(row: WorkspaceRow & { role?: string }) {
  return {
    id: row.id,
    name: row.name,
    ownerId: row.owner_id,
    environmentId: row.environment_id,
    kind: row.kind,
    role: row.role,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function projectDto(row: Record<string, unknown>) {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    name: row.name,
    repoUrl: row.repo_url,
    branch: row.branch,
    settings: parseJson(row.settings_json, {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function conversationSummary(row: Record<string, unknown>) {
  const data = parseJson<{ messages?: unknown[] }>(row.data_json, {});
  return {
    id: row.id,
    title: row.title,
    workspaceId: row.workspace_id,
    pinned: Boolean(row.pinned),
    parentId: row.parent_id,
    messageCount: Array.isArray(data.messages) ? data.messages.length : 0,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function conversationFull(row: Record<string, unknown>) {
  const data = parseJson<Record<string, unknown>>(row.data_json, { messages: [] });
  return {
    id: row.id,
    title: row.title,
    workspaceId: row.workspace_id,
    pinned: Boolean(row.pinned),
    parentId: row.parent_id,
    messages: Array.isArray(data.messages) ? data.messages : [],
    ...data,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function deviceDto(deps: AppDeps, row: Record<string, unknown>) {
  return {
    id: row.id,
    name: row.name,
    workspaceId: row.workspace_id,
    userId: row.user_id,
    info: parseJson(row.info_json, null),
    lastSeenAt: row.last_seen_at,
    createdAt: row.created_at,
    revokedAt: row.revoked_at,
    online: !row.revoked_at && deps.relay.isOnline(String(row.id)),
  };
}

function requireProjectAccess(deps: AppDeps, ctx: RequestContext, projectId: string, minRole: WorkspaceRole) {
  const project = get<Record<string, unknown>>(deps.db, 'SELECT * FROM projects WHERE id = ?', projectId);
  if (!project) throw new HttpError(404, 'Project not found', 'project_not_found');
  const user = requireUser(ctx);
  requireWorkspace(deps, String(project.workspace_id), user.id, minRole);
  return project;
}

function requireSecretAccess(deps: AppDeps, ctx: RequestContext, secretId: string, minRole: WorkspaceRole) {
  const secret = get<Record<string, unknown>>(deps.db, 'SELECT * FROM secrets WHERE id = ?', secretId);
  if (!secret) throw new HttpError(404, 'Secret not found', 'secret_not_found');
  const user = requireUser(ctx);
  const access = requireWorkspace(deps, String(secret.workspace_id), user.id, minRole);
  if (secret.scope === 'personal' && secret.created_by !== user.id) {
    throw new HttpError(403, 'This personal secret belongs to another member', 'forbidden');
  }
  return { secret, user, ...access };
}

function validateSecretFields(body: Record<string, unknown>, partial: boolean) {
  const out: { name?: string; value?: string; scope?: string; environment?: string; kind?: string; expiresAt?: number | null } = {};
  if (!partial || body.name !== undefined) {
    const name = requireString(body.name, 'Name', { min: 1, max: 128 });
    if (!ENV_NAME_RE.test(name)) throw new HttpError(400, 'Secret names use letters, digits and underscores, and cannot start with a digit', 'invalid_name');
    out.name = name;
  }
  if (!partial || body.value !== undefined) {
    if (typeof body.value !== 'string') throw new HttpError(400, 'Value must be a string', 'invalid_input');
    if (body.value.length > 100_000) throw new HttpError(400, 'Value is too large', 'invalid_input');
    out.value = body.value;
  }
  if (body.scope !== undefined) {
    if (typeof body.scope !== 'string' || !SECRET_SCOPES.has(body.scope)) {
      throw new HttpError(400, 'Scope must be personal, workspace, project or environment', 'invalid_scope');
    }
    out.scope = body.scope;
  }
  if (body.environment !== undefined) {
    if (typeof body.environment !== 'string' || !SECRET_ENVIRONMENTS.has(body.environment)) {
      throw new HttpError(400, 'Environment must be development, preview, production or all', 'invalid_environment');
    }
    out.environment = body.environment;
  }
  if (body.kind !== undefined) {
    if (typeof body.kind !== 'string' || !SECRET_KINDS.has(body.kind)) {
      throw new HttpError(400, 'Kind must be secret or variable', 'invalid_kind');
    }
    out.kind = body.kind;
  }
  if (body.expiresAt !== undefined) {
    if (body.expiresAt === null) out.expiresAt = null;
    else if (typeof body.expiresAt === 'number' && Number.isFinite(body.expiresAt)) out.expiresAt = body.expiresAt;
    else throw new HttpError(400, 'expiresAt must be a millisecond timestamp or null', 'invalid_expires_at');
  }
  return out;
}

export function registerCloudRoutes(router: Router, deps: AppDeps): void {
  /* ----------------------------- Workspaces ----------------------------- */

  router.get('/v1/workspaces', (ctx) => {
    const user = requireUser(ctx);
    const rows = all<WorkspaceRow & { role: string }>(
      deps.db,
      `SELECT w.*, m.role FROM workspaces w JOIN workspace_members m ON m.workspace_id = w.id WHERE m.user_id = ? ORDER BY w.updated_at DESC`,
      user.id,
    );
    sendJson(ctx.res, 200, { workspaces: rows.map(workspaceDto) });
  });

  router.post('/v1/workspaces', (ctx) => {
    const user = requireUser(ctx);
    const name = requireString(ctx.body.name, 'Workspace name', { min: 1, max: 120 });
    const kind = optionalString(ctx.body.kind, 'Kind', 30) ?? 'browser';
    if (!WORKSPACE_KINDS.has(kind)) throw new HttpError(400, 'Unknown workspace kind', 'invalid_kind');
    const environmentId = optionalString(ctx.body.environmentId, 'Environment ID', 200) ?? null;
    const now = Date.now();
    const id = uid('ws');
    transaction(deps.db, () => {
      run(
        deps.db,
        'INSERT INTO workspaces (id, name, owner_id, environment_id, kind, created_at, updated_at) VALUES (?,?,?,?,?,?,?)',
        id,
        name,
        user.id,
        environmentId,
        kind,
        now,
        now,
      );
      run(deps.db, 'INSERT INTO workspace_members (workspace_id, user_id, role, created_at) VALUES (?,?,?,?)', id, user.id, 'owner', now);
    });
    audit(deps, { userId: user.id, workspaceId: id, action: 'workspace.created', target: name, ip: ctx.ip });
    const row = get<WorkspaceRow>(deps.db, 'SELECT * FROM workspaces WHERE id = ?', id)!;
    sendJson(ctx.res, 201, { workspace: workspaceDto({ ...row, role: 'owner' }) });
  });

  router.get('/v1/workspaces/:id', (ctx) => {
    const user = requireUser(ctx);
    const { workspace, role } = requireWorkspace(deps, ctx.params.id, user.id, 'viewer');
    const projects = all<Record<string, unknown>>(deps.db, 'SELECT * FROM projects WHERE workspace_id = ? ORDER BY created_at', workspace.id);
    const members = all<Record<string, unknown>>(
      deps.db,
      `SELECT m.user_id, m.role, m.created_at, u.email, u.name, u.avatar_url FROM workspace_members m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = ? ORDER BY m.created_at`,
      workspace.id,
    );
    sendJson(ctx.res, 200, {
      workspace: workspaceDto({ ...workspace, role }),
      projects: projects.map(projectDto),
      members: members.map((m) => ({
        userId: m.user_id,
        role: m.role,
        email: m.email,
        name: m.name,
        avatarUrl: m.avatar_url,
        createdAt: m.created_at,
      })),
    });
  });

  router.patch('/v1/workspaces/:id', (ctx) => {
    const user = requireUser(ctx);
    const { workspace } = requireWorkspace(deps, ctx.params.id, user.id, 'admin');
    const name = ctx.body.name !== undefined ? requireString(ctx.body.name, 'Workspace name', { min: 1, max: 120 }) : workspace.name;
    let kind = workspace.kind;
    if (ctx.body.kind !== undefined) {
      const nextKind = requireString(ctx.body.kind, 'Kind', { min: 1, max: 30 });
      if (!WORKSPACE_KINDS.has(nextKind)) throw new HttpError(400, 'Unknown workspace kind', 'invalid_kind');
      kind = nextKind;
    }
    const environmentId =
      ctx.body.environmentId === undefined
        ? workspace.environment_id
        : ctx.body.environmentId === null
          ? null
          : optionalString(ctx.body.environmentId, 'Environment ID', 200) ?? null;
    run(
      deps.db,
      'UPDATE workspaces SET name = ?, kind = ?, environment_id = ?, updated_at = ? WHERE id = ?',
      name,
      kind,
      environmentId,
      Date.now(),
      workspace.id,
    );
    audit(deps, { userId: user.id, workspaceId: workspace.id, action: 'workspace.updated', target: name, ip: ctx.ip });
    const updated = get<WorkspaceRow>(deps.db, 'SELECT * FROM workspaces WHERE id = ?', workspace.id)!;
    sendJson(ctx.res, 200, { workspace: workspaceDto({ ...updated, role: getWorkspaceRole(deps.db, workspace.id, user.id) ?? undefined }) });
  });

  router.delete('/v1/workspaces/:id', (ctx) => {
    const user = requireUser(ctx);
    const { workspace } = requireWorkspace(deps, ctx.params.id, user.id, 'owner');
    const devices = all<{ id: string }>(deps.db, 'SELECT id FROM devices WHERE workspace_id = ?', workspace.id);
    run(deps.db, 'DELETE FROM workspaces WHERE id = ?', workspace.id);
    for (const device of devices) deps.relay.disconnectDevice(device.id, 4003, 'workspace_deleted');
    audit(deps, { userId: user.id, action: 'workspace.deleted', target: workspace.id, ip: ctx.ip });
    sendJson(ctx.res, 200, { ok: true });
  });

  router.get('/v1/workspaces/:id/members', (ctx) => {
    const user = requireUser(ctx);
    const { workspace } = requireWorkspace(deps, ctx.params.id, user.id, 'viewer');
    const members = all<Record<string, unknown>>(
      deps.db,
      `SELECT m.user_id, m.role, m.created_at, u.email, u.name, u.avatar_url FROM workspace_members m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = ? ORDER BY m.created_at`,
      workspace.id,
    );
    sendJson(ctx.res, 200, {
      members: members.map((m) => ({
        userId: m.user_id,
        role: m.role,
        email: m.email,
        name: m.name,
        avatarUrl: m.avatar_url,
        createdAt: m.created_at,
      })),
    });
  });

  router.post('/v1/workspaces/:id/members', (ctx) => {
    const user = requireUser(ctx);
    const { workspace } = requireWorkspace(deps, ctx.params.id, user.id, 'admin');
    const email = requireString(ctx.body.email, 'Email', { min: 3, max: 254 }).toLowerCase();
    const role = requireString(ctx.body.role, 'Role', { min: 1, max: 20 });
    if (!MEMBER_ROLES.has(role)) throw new HttpError(400, 'Role must be admin, member or viewer', 'invalid_role');
    const target = get<{ id: string }>(deps.db, 'SELECT id FROM users WHERE email = ?', email);
    if (!target) throw new HttpError(404, 'No Quantz account uses that email', 'user_not_found');
    run(
      deps.db,
      `INSERT INTO workspace_members (workspace_id, user_id, role, created_at) VALUES (?,?,?,?)
       ON CONFLICT(workspace_id, user_id) DO UPDATE SET role = excluded.role`,
      workspace.id,
      target.id,
      role,
      Date.now(),
    );
    audit(deps, { userId: user.id, workspaceId: workspace.id, action: 'member.added', target: email, detail: { role }, ip: ctx.ip });
    sendJson(ctx.res, 201, { ok: true, userId: target.id, role });
  });

  router.delete('/v1/workspaces/:id/members/:userId', (ctx) => {
    const user = requireUser(ctx);
    const { workspace } = requireWorkspace(deps, ctx.params.id, user.id, 'admin');
    const targetRole = getWorkspaceRole(deps.db, workspace.id, ctx.params.userId);
    if (!targetRole) throw new HttpError(404, 'Member not found', 'member_not_found');
    if (targetRole === 'owner') throw new HttpError(400, 'The workspace owner cannot be removed', 'cannot_remove_owner');
    run(deps.db, 'DELETE FROM workspace_members WHERE workspace_id = ? AND user_id = ?', workspace.id, ctx.params.userId);
    audit(deps, { userId: user.id, workspaceId: workspace.id, action: 'member.removed', target: ctx.params.userId, ip: ctx.ip });
    sendJson(ctx.res, 200, { ok: true });
  });

  /* ------------------------------ Projects ------------------------------ */

  router.get('/v1/workspaces/:id/projects', (ctx) => {
    const user = requireUser(ctx);
    const { workspace } = requireWorkspace(deps, ctx.params.id, user.id, 'viewer');
    const projects = all<Record<string, unknown>>(deps.db, 'SELECT * FROM projects WHERE workspace_id = ? ORDER BY created_at', workspace.id);
    sendJson(ctx.res, 200, { projects: projects.map(projectDto) });
  });

  router.post('/v1/workspaces/:id/projects', (ctx) => {
    const user = requireUser(ctx);
    const { workspace } = requireWorkspace(deps, ctx.params.id, user.id, 'member');
    const name = requireString(ctx.body.name, 'Project name', { min: 1, max: 160 });
    const repoUrl = optionalString(ctx.body.repoUrl, 'Repository URL', 500) ?? null;
    const branch = optionalString(ctx.body.branch, 'Branch', 200) ?? null;
    const settings = ctx.body.settings && typeof ctx.body.settings === 'object' ? JSON.stringify(ctx.body.settings) : '{}';
    if (settings.length > 100_000) throw new HttpError(400, 'Project settings are too large', 'invalid_input');
    const id = uid('prj');
    const now = Date.now();
    run(
      deps.db,
      'INSERT INTO projects (id, workspace_id, name, repo_url, branch, settings_json, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)',
      id,
      workspace.id,
      name,
      repoUrl,
      branch,
      settings,
      now,
      now,
    );
    audit(deps, { userId: user.id, workspaceId: workspace.id, action: 'project.created', target: name, ip: ctx.ip });
    const row = get<Record<string, unknown>>(deps.db, 'SELECT * FROM projects WHERE id = ?', id)!;
    sendJson(ctx.res, 201, { project: projectDto(row) });
  });

  router.patch('/v1/projects/:id', (ctx) => {
    const project = requireProjectAccess(deps, ctx, ctx.params.id, 'member');
    const name = ctx.body.name !== undefined ? requireString(ctx.body.name, 'Project name', { min: 1, max: 160 }) : project.name;
    const repoUrl = ctx.body.repoUrl !== undefined ? optionalString(ctx.body.repoUrl, 'Repository URL', 500) ?? null : project.repo_url;
    const branch = ctx.body.branch !== undefined ? optionalString(ctx.body.branch, 'Branch', 200) ?? null : project.branch;
    const settingsJson =
      ctx.body.settings !== undefined ? JSON.stringify(ctx.body.settings ?? {}) : project.settings_json;
    if (String(settingsJson).length > 100_000) throw new HttpError(400, 'Project settings are too large', 'invalid_input');
    run(
      deps.db,
      'UPDATE projects SET name = ?, repo_url = ?, branch = ?, settings_json = ?, updated_at = ? WHERE id = ?',
      name,
      repoUrl,
      branch,
      settingsJson,
      Date.now(),
      project.id,
    );
    const row = get<Record<string, unknown>>(deps.db, 'SELECT * FROM projects WHERE id = ?', project.id)!;
    sendJson(ctx.res, 200, { project: projectDto(row) });
  });

  router.delete('/v1/projects/:id', (ctx) => {
    const project = requireProjectAccess(deps, ctx, ctx.params.id, 'admin');
    run(deps.db, 'DELETE FROM projects WHERE id = ?', project.id);
    audit(deps, {
      userId: ctx.user?.id,
      workspaceId: String(project.workspace_id),
      action: 'project.deleted',
      target: String(project.name),
      ip: ctx.ip,
    });
    sendJson(ctx.res, 200, { ok: true });
  });

  /* ---------------------------- Conversations ---------------------------- */

  router.get('/v1/conversations', (ctx) => {
    const user = requireUser(ctx);
    const workspaceId = ctx.query.get('workspaceId');
    let rows: Record<string, unknown>[];
    if (workspaceId) {
      rows = all<Record<string, unknown>>(
        deps.db,
        'SELECT * FROM conversations WHERE user_id = ? AND workspace_id = ? ORDER BY pinned DESC, updated_at DESC LIMIT 500',
        user.id,
        workspaceId,
      );
    } else {
      rows = all<Record<string, unknown>>(
        deps.db,
        'SELECT * FROM conversations WHERE user_id = ? ORDER BY pinned DESC, updated_at DESC LIMIT 500',
        user.id,
      );
    }
    sendJson(ctx.res, 200, { conversations: rows.map(conversationSummary) });
  });

  router.post('/v1/conversations', (ctx) => {
    const user = requireUser(ctx);
    const messages = Array.isArray(ctx.body.messages) ? ctx.body.messages : [];
    const firstUser = messages.find((m: { role?: string; content?: string }) => m?.role === 'user' && typeof m.content === 'string');
    const title =
      optionalString(ctx.body.title, 'Title', 200)?.trim() ||
      (firstUser ? String(firstUser.content).replace(/\s+/g, ' ').trim().slice(0, 60) || 'New conversation' : 'New conversation');
    const workspaceId = optionalString(ctx.body.workspaceId, 'Workspace ID', 200) ?? null;
    if (workspaceId) {
      const role = getWorkspaceRole(deps.db, workspaceId, user.id);
      if (!role) throw new HttpError(403, 'You do not have access to this workspace', 'forbidden');
    }
    const parentId = optionalString(ctx.body.parentId, 'Parent ID', 200) ?? null;
    const pinned = ctx.body.pinned ? 1 : 0;
    const id = uid('conv');
    const now = Date.now();
    run(
      deps.db,
      'INSERT INTO conversations (id, user_id, workspace_id, title, data_json, pinned, parent_id, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)',
      id,
      user.id,
      workspaceId,
      title,
      JSON.stringify({ messages }),
      pinned,
      parentId,
      now,
      now,
    );
    const row = get<Record<string, unknown>>(deps.db, 'SELECT * FROM conversations WHERE id = ?', id)!;
    sendJson(ctx.res, 201, { conversation: conversationFull(row) });
  });

  router.get('/v1/conversations/:id', (ctx) => {
    const user = requireUser(ctx);
    const row = get<Record<string, unknown>>(deps.db, 'SELECT * FROM conversations WHERE id = ? AND user_id = ?', ctx.params.id, user.id);
    if (!row) throw new HttpError(404, 'Conversation not found', 'conversation_not_found');
    sendJson(ctx.res, 200, { conversation: conversationFull(row) });
  });

  router.put('/v1/conversations/:id', (ctx) => {
    const user = requireUser(ctx);
    const row = get<Record<string, unknown>>(deps.db, 'SELECT * FROM conversations WHERE id = ? AND user_id = ?', ctx.params.id, user.id);
    if (!row) throw new HttpError(404, 'Conversation not found', 'conversation_not_found');
    const title = ctx.body.title !== undefined ? requireString(ctx.body.title, 'Title', { min: 1, max: 200 }) : row.title;
    const pinned = ctx.body.pinned !== undefined ? (ctx.body.pinned ? 1 : 0) : row.pinned;
    const parentId = ctx.body.parentId !== undefined ? optionalString(ctx.body.parentId, 'Parent ID', 200) ?? null : row.parent_id;
    let dataJson = String(row.data_json);
    if (ctx.body.messages !== undefined) {
      if (!Array.isArray(ctx.body.messages)) throw new HttpError(400, 'messages must be an array', 'invalid_input');
      const existing = parseJson<Record<string, unknown>>(row.data_json, {});
      dataJson = JSON.stringify({ ...existing, messages: ctx.body.messages });
    }
    if (dataJson.length > 1_800_000) throw new HttpError(413, 'Conversation is too large to sync', 'payload_too_large');
    run(
      deps.db,
      'UPDATE conversations SET title = ?, pinned = ?, parent_id = ?, data_json = ?, updated_at = ? WHERE id = ?',
      title,
      pinned,
      parentId,
      dataJson,
      Date.now(),
      row.id,
    );
    const updated = get<Record<string, unknown>>(deps.db, 'SELECT * FROM conversations WHERE id = ?', row.id)!;
    sendJson(ctx.res, 200, { conversation: conversationFull(updated) });
  });

  router.delete('/v1/conversations/:id', (ctx) => {
    const user = requireUser(ctx);
    const result = run(deps.db, 'DELETE FROM conversations WHERE id = ? AND user_id = ?', ctx.params.id, user.id);
    if (Number(result.changes) === 0) throw new HttpError(404, 'Conversation not found', 'conversation_not_found');
    sendJson(ctx.res, 200, { ok: true });
  });

  /* ------------------------------ Settings ------------------------------ */

  router.get('/v1/settings', (ctx) => {
    const user = requireUser(ctx);
    const row = get<{ data_json: string; updated_at: number }>(deps.db, 'SELECT data_json, updated_at FROM settings WHERE user_id = ?', user.id);
    sendJson(ctx.res, 200, { data: row ? parseJson(row.data_json, {}) : {}, updatedAt: row?.updated_at ?? null });
  });

  router.put('/v1/settings', (ctx) => {
    const user = requireUser(ctx);
    const data = ctx.body.data ?? ctx.body;
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new HttpError(400, 'Settings must be an object', 'invalid_input');
    const json = JSON.stringify(data);
    if (json.length > 500_000) throw new HttpError(413, 'Settings are too large', 'payload_too_large');
    const now = Date.now();
    run(
      deps.db,
      `INSERT INTO settings (user_id, data_json, updated_at) VALUES (?,?,?)
       ON CONFLICT(user_id) DO UPDATE SET data_json = excluded.data_json, updated_at = excluded.updated_at`,
      user.id,
      json,
      now,
    );
    sendJson(ctx.res, 200, { ok: true, updatedAt: now });
  });

  /* ------------------------- Encrypted BYOK vault ------------------------- */

  router.get('/v1/vault', (ctx) => {
    const user = requireUser(ctx);
    const items = all<{ id: string; ciphertext: string; updated_at: number }>(
      deps.db,
      'SELECT id, ciphertext, updated_at FROM vault_items WHERE user_id = ? ORDER BY id',
      user.id,
    );
    sendJson(ctx.res, 200, { items: items.map((i) => ({ id: i.id, ciphertext: i.ciphertext, updatedAt: i.updated_at })) });
  });

  router.put('/v1/vault', (ctx) => {
    const user = requireUser(ctx);
    const items = ctx.body.items;
    if (!Array.isArray(items)) throw new HttpError(400, 'items must be an array', 'invalid_input');
    if (items.length > 500) throw new HttpError(400, 'Too many vault items', 'invalid_input');
    const cleaned: Array<{ id: string; ciphertext: string }> = [];
    let total = 0;
    for (const item of items) {
      if (!item || typeof item.id !== 'string' || typeof item.ciphertext !== 'string') {
        throw new HttpError(400, 'Each vault item needs an id and ciphertext', 'invalid_input');
      }
      if (!ID_RE.test(item.id)) throw new HttpError(400, 'Invalid vault item id', 'invalid_input');
      total += item.ciphertext.length;
      if (total > 1_500_000) throw new HttpError(413, 'Vault payload is too large', 'payload_too_large');
      cleaned.push({ id: item.id, ciphertext: item.ciphertext });
    }
    const now = Date.now();
    transaction(deps.db, () => {
      const keep = new Set(cleaned.map((i) => i.id));
      const existing = all<{ id: string }>(deps.db, 'SELECT id FROM vault_items WHERE user_id = ?', user.id);
      for (const row of existing) {
        if (!keep.has(row.id)) run(deps.db, 'DELETE FROM vault_items WHERE user_id = ? AND id = ?', user.id, row.id);
      }
      for (const item of cleaned) {
        run(
          deps.db,
          `INSERT INTO vault_items (user_id, id, ciphertext, updated_at) VALUES (?,?,?,?)
           ON CONFLICT(user_id, id) DO UPDATE SET ciphertext = excluded.ciphertext, updated_at = excluded.updated_at`,
          user.id,
          item.id,
          item.ciphertext,
          now,
        );
      }
    });
    sendJson(ctx.res, 200, { ok: true, count: cleaned.length });
  });

  /* --------------------------- Secrets manager --------------------------- */

  router.get('/v1/workspaces/:id/secrets', (ctx) => {
    const user = requireUser(ctx);
    const { workspace } = requireWorkspace(deps, ctx.params.id, user.id, 'viewer');
    const environment = ctx.query.get('environment');
    const scope = ctx.query.get('scope');
    const rows = all<Record<string, unknown>>(
      deps.db,
      'SELECT * FROM secrets WHERE workspace_id = ? ORDER BY scope, environment, name',
      workspace.id,
    );
    const now = Date.now();
    const secrets = rows
      .filter((r) => (r.scope === 'personal' ? r.created_by === user.id : true))
      .filter((r) => (environment ? r.environment === environment : true))
      .filter((r) => (scope ? r.scope === scope : true))
      .map((r) => ({
        id: r.id,
        name: r.name,
        scope: r.scope,
        environment: r.environment,
        kind: r.kind,
        masked: r.kind === 'secret',
        value: r.kind === 'variable' ? deps.box.decrypt(String(r.value_enc)) : undefined,
        expiresAt: r.expires_at,
        expired: typeof r.expires_at === 'number' && r.expires_at < now,
        createdBy: r.created_by,
        createdAt: r.created_at,
        updatedAt: r.updated_at,
      }));
    sendJson(ctx.res, 200, { secrets });
  });

  router.post('/v1/workspaces/:id/secrets', (ctx) => {
    const user = requireUser(ctx);
    const { workspace } = requireWorkspace(deps, ctx.params.id, user.id, 'member');
    const fields = validateSecretFields(ctx.body ?? {}, false);
    const scope = fields.scope ?? 'workspace';
    const environment = fields.environment ?? 'development';
    const kind = fields.kind ?? 'secret';
    const duplicate = get<{ id: string }>(
      deps.db,
      'SELECT id FROM secrets WHERE workspace_id = ? AND name = ? AND scope = ? AND environment = ?',
      workspace.id,
      fields.name!,
      scope,
      environment,
    );
    if (duplicate) throw new HttpError(409, 'A secret with this name already exists in that scope and environment', 'secret_exists');
    const id = uid('sec');
    const now = Date.now();
    run(
      deps.db,
      `INSERT INTO secrets (id, workspace_id, name, value_enc, scope, environment, kind, expires_at, created_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      id,
      workspace.id,
      fields.name!,
      deps.box.encrypt(fields.value!),
      scope,
      environment,
      kind,
      fields.expiresAt ?? null,
      user.id,
      now,
      now,
    );
    audit(deps, { userId: user.id, workspaceId: workspace.id, action: 'secret.created', target: fields.name, detail: { scope, environment, kind }, ip: ctx.ip });
    sendJson(ctx.res, 201, { secret: { id, name: fields.name, scope, environment, kind, masked: kind === 'secret', expiresAt: fields.expiresAt ?? null, createdAt: now, updatedAt: now } });
  });

  router.post('/v1/secrets/:id/reveal', (ctx) => {
    const { secret, user, workspace } = requireSecretAccess(deps, ctx, ctx.params.id, 'member');
    const value = deps.box.decrypt(String(secret.value_enc));
    audit(deps, { userId: user.id, workspaceId: workspace.id, action: 'secret.revealed', target: String(secret.name), ip: ctx.ip });
    sendJson(ctx.res, 200, { id: secret.id, name: secret.name, value });
  });

  router.patch('/v1/secrets/:id', (ctx) => {
    const { secret, user, workspace } = requireSecretAccess(deps, ctx, ctx.params.id, 'member');
    const fields = validateSecretFields(ctx.body ?? {}, true);
    const name = fields.name ?? secret.name;
    const scope = fields.scope ?? secret.scope;
    const environment = fields.environment ?? secret.environment;
    const kind = fields.kind ?? secret.kind;
    const valueEnc = fields.value !== undefined ? deps.box.encrypt(fields.value) : secret.value_enc;
    const expiresAt = fields.expiresAt !== undefined ? fields.expiresAt : secret.expires_at;
    const conflict = get<{ id: string }>(
      deps.db,
      'SELECT id FROM secrets WHERE workspace_id = ? AND name = ? AND scope = ? AND environment = ? AND id != ?',
      secret.workspace_id,
      name,
      scope,
      environment,
      secret.id,
    );
    if (conflict) throw new HttpError(409, 'Another secret uses this name in that scope and environment', 'secret_exists');
    run(
      deps.db,
      'UPDATE secrets SET name = ?, value_enc = ?, scope = ?, environment = ?, kind = ?, expires_at = ?, updated_at = ? WHERE id = ?',
      name,
      valueEnc,
      scope,
      environment,
      kind,
      expiresAt,
      Date.now(),
      secret.id,
    );
    audit(deps, {
      userId: user.id,
      workspaceId: workspace.id,
      action: fields.value !== undefined ? 'secret.rotated' : 'secret.updated',
      target: String(name),
      ip: ctx.ip,
    });
    sendJson(ctx.res, 200, { ok: true, rotated: fields.value !== undefined });
  });

  router.delete('/v1/secrets/:id', (ctx) => {
    const { secret, user, workspace } = requireSecretAccess(deps, ctx, ctx.params.id, 'admin');
    run(deps.db, 'DELETE FROM secrets WHERE id = ?', secret.id);
    audit(deps, { userId: user.id, workspaceId: workspace.id, action: 'secret.deleted', target: String(secret.name), ip: ctx.ip });
    sendJson(ctx.res, 200, { ok: true });
  });

  router.get('/v1/workspaces/:id/secrets/audit', (ctx) => {
    const user = requireUser(ctx);
    const { workspace } = requireWorkspace(deps, ctx.params.id, user.id, 'viewer');
    const rows = all<Record<string, unknown>>(
      deps.db,
      `SELECT a.*, u.email AS user_email FROM audit_events a LEFT JOIN users u ON u.id = a.user_id
       WHERE a.workspace_id = ? AND (a.action LIKE 'secret.%' OR a.action LIKE 'worker.%')
       ORDER BY a.created_at DESC LIMIT 200`,
      workspace.id,
    );
    sendJson(ctx.res, 200, {
      events: rows.map((r) => ({
        id: r.id,
        action: r.action,
        target: r.target,
        detail: parseJson(r.detail_json, null),
        userId: r.user_id,
        userEmail: r.user_email,
        createdAt: r.created_at,
      })),
    });
  });

  /* --------------------------- Worker pairing --------------------------- */

  router.post('/v1/workers/pairing', (ctx) => {
    const user = requireUser(ctx);
    const workspaceId = requireString(ctx.body.workspaceId, 'Workspace ID', { min: 3, max: 120 });
    requireWorkspace(deps, workspaceId, user.id, 'member');
    const name = optionalString(ctx.body.name, 'Worker name', 100) ?? null;
    const code = pairingCode();
    const now = Date.now();
    const expiresAt = now + 10 * 60 * 1000;
    run(
      deps.db,
      'INSERT INTO pairing_codes (code, user_id, workspace_id, name, expires_at, created_at) VALUES (?,?,?,?,?,?)',
      code,
      user.id,
      workspaceId,
      name,
      expiresAt,
      now,
    );
    audit(deps, { userId: user.id, workspaceId, action: 'worker.pairing_created', target: name ?? code, ip: ctx.ip });
    sendJson(ctx.res, 201, { code, expiresAt, workspaceId, expiresInSeconds: 600 });
  });

  router.post('/v1/workers/enroll', (ctx) => {
    if (!deps.enrollLimiter.check(`enroll:${ctx.ip}`)) {
      throw new HttpError(429, 'Too many enrollment attempts. Try again in a minute.', 'rate_limited');
    }
    const code = requireString(ctx.body.code, 'Pairing code', { min: 8, max: 12 }).toUpperCase().replace(/[^A-Z0-9]/g, '');
    const name = optionalString(ctx.body.name, 'Worker name', 100)?.trim() || 'Quantz worker';
    const info = ctx.body.info && typeof ctx.body.info === 'object' ? ctx.body.info : {};
    const infoJson = JSON.stringify(info);
    if (infoJson.length > 20_000) throw new HttpError(400, 'Worker info is too large', 'invalid_input');
    const now = Date.now();
    const token = `qz_w_${randomToken(32)}`;
    const deviceId = uid('dev');
    const enrolled = transaction(deps.db, () => {
      const pairing = get<{ code: string; user_id: string; workspace_id: string; name: string | null; expires_at: number; used_at: number | null }>(
        deps.db,
        'SELECT * FROM pairing_codes WHERE code = ?',
        code,
      );
      if (!pairing || pairing.used_at || pairing.expires_at < now) return null;
      const claim = run(deps.db, 'UPDATE pairing_codes SET used_at = ? WHERE code = ? AND used_at IS NULL', now, code);
      if (Number(claim.changes) !== 1) return null;
      run(
        deps.db,
        'INSERT INTO devices (id, user_id, workspace_id, name, token_hash, info_json, last_seen_at, created_at) VALUES (?,?,?,?,?,?,?,?)',
        deviceId,
        pairing.user_id,
        pairing.workspace_id,
        (pairing.name ?? name).slice(0, 100),
        hashToken(token),
        infoJson,
        now,
        now,
      );
      return { userId: pairing.user_id, workspaceId: pairing.workspace_id, name: (pairing.name ?? name).slice(0, 100) };
    });
    if (!enrolled) throw new HttpError(400, 'The pairing code is invalid, expired or already used', 'invalid_pairing_code');
    audit(deps, {
      userId: enrolled.userId,
      workspaceId: enrolled.workspaceId,
      action: 'worker.enrolled',
      target: deviceId,
      detail: { name: enrolled.name },
      ip: ctx.ip,
    });
    sendJson(ctx.res, 201, {
      deviceId,
      token,
      workspaceId: enrolled.workspaceId,
      userId: enrolled.userId,
      name: enrolled.name,
      relayPath: '/relay',
    });
  });

  router.get('/v1/workers', (ctx) => {
    const user = requireUser(ctx);
    const rows = all<Record<string, unknown>>(
      deps.db,
      `SELECT d.* FROM devices d WHERE d.revoked_at IS NULL AND (d.user_id = ? OR d.workspace_id IN (SELECT workspace_id FROM workspace_members WHERE user_id = ?)) ORDER BY d.created_at DESC`,
      user.id,
      user.id,
    );
    sendJson(ctx.res, 200, { workers: rows.map((r) => deviceDto(deps, r)) });
  });

  router.patch('/v1/workers/:id', (ctx) => {
    const user = requireUser(ctx);
    const device = get<Record<string, unknown>>(deps.db, 'SELECT * FROM devices WHERE id = ?', ctx.params.id);
    if (!device || device.revoked_at) throw new HttpError(404, 'Worker not found', 'worker_not_found');
    if (device.user_id !== user.id) {
      if (!device.workspace_id) throw new HttpError(403, 'You cannot manage this worker', 'forbidden');
      requireWorkspace(deps, String(device.workspace_id), user.id, 'admin');
    }
    const name = requireString(ctx.body.name, 'Worker name', { min: 1, max: 100 });
    run(deps.db, 'UPDATE devices SET name = ? WHERE id = ?', name, device.id);
    const updated = get<Record<string, unknown>>(deps.db, 'SELECT * FROM devices WHERE id = ?', device.id)!;
    sendJson(ctx.res, 200, { worker: deviceDto(deps, updated) });
  });

  router.delete('/v1/workers/:id', (ctx) => {
    const user = requireUser(ctx);
    const device = get<Record<string, unknown>>(deps.db, 'SELECT * FROM devices WHERE id = ?', ctx.params.id);
    if (!device) throw new HttpError(404, 'Worker not found', 'worker_not_found');
    if (device.user_id !== user.id) {
      if (!device.workspace_id) throw new HttpError(403, 'You cannot manage this worker', 'forbidden');
      requireWorkspace(deps, String(device.workspace_id), user.id, 'admin');
    }
    const now = Date.now();
    run(deps.db, 'UPDATE devices SET revoked_at = ? WHERE id = ?', now, device.id);
    deps.relay.disconnectDevice(String(device.id), 4003, 'revoked');
    audit(deps, {
      userId: user.id,
      workspaceId: device.workspace_id ? String(device.workspace_id) : null,
      action: 'worker.revoked',
      target: String(device.id),
      ip: ctx.ip,
    });
    sendJson(ctx.res, 200, { ok: true });
  });

  router.post('/v1/workers/:id/heartbeat', (ctx) => {
    const device = get<{ id: string; token_hash: string; revoked_at: number | null }>(deps.db, 'SELECT id, token_hash, revoked_at FROM devices WHERE id = ?', ctx.params.id);
    if (!device || device.revoked_at) throw new HttpError(404, 'Worker not found', 'worker_not_found');
    const token = bearerToken(ctx.req);
    const tokenOk = Boolean(token && hashToken(token) === device.token_hash);
    if (!tokenOk && !ctx.user) throw new HttpError(401, 'A worker token is required', 'unauthorized');
    const now = Date.now();
    const infoJson = ctx.body?.info && typeof ctx.body.info === 'object' ? JSON.stringify(ctx.body.info).slice(0, 20_000) : null;
    run(deps.db, 'UPDATE devices SET last_seen_at = ?, info_json = COALESCE(?, info_json) WHERE id = ?', now, infoJson, device.id);
    sendJson(ctx.res, 200, { ok: true, time: now });
  });

  router.get('/v1/relay/status', (ctx) => {
    const user = requireUser(ctx);
    const rows = all<Record<string, unknown>>(
      deps.db,
      `SELECT d.* FROM devices d WHERE d.revoked_at IS NULL AND (d.user_id = ? OR d.workspace_id IN (SELECT workspace_id FROM workspace_members WHERE user_id = ?))`,
      user.id,
      user.id,
    );
    sendJson(ctx.res, 200, {
      online: rows.filter((r) => deps.relay.isOnline(String(r.id))).map((r) => ({ deviceId: r.id, workspaceId: r.workspace_id, clients: deps.relay.clientCount(String(r.id)) })),
    });
  });

  /* -------------------------------- Usage -------------------------------- */

  router.post('/v1/usage', (ctx) => {
    const user = requireUser(ctx);
    const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0);
    const provider = optionalString(ctx.body.provider, 'provider', 120) ?? null;
    const model = optionalString(ctx.body.model, 'model', 200) ?? null;
    const mode = optionalString(ctx.body.mode, 'mode', 120) ?? null;
    const inputTokens = Math.round(num(ctx.body.inputTokens));
    const outputTokens = Math.round(num(ctx.body.outputTokens));
    const costUsd = ctx.body.costUsd === undefined || ctx.body.costUsd === null ? null : num(ctx.body.costUsd);
    const conversationId = optionalString(ctx.body.conversationId, 'conversationId', 120) ?? null;
    const workspaceId = optionalString(ctx.body.workspaceId, 'workspaceId', 120) ?? null;
    const id = uid('use');
    run(
      deps.db,
      'INSERT INTO usage_events (id, user_id, workspace_id, provider, model, mode, input_tokens, output_tokens, cost_usd, conversation_id, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
      id,
      user.id,
      workspaceId,
      provider,
      model,
      mode,
      inputTokens,
      outputTokens,
      costUsd,
      conversationId,
      Date.now(),
    );
    sendJson(ctx.res, 201, { ok: true, id });
  });

  router.get('/v1/usage', (ctx) => {
    const user = requireUser(ctx);
    const limitRaw = Number(ctx.query.get('limit') ?? 100);
    const limit = Number.isFinite(limitRaw) ? Math.min(500, Math.max(1, Math.trunc(limitRaw))) : 100;
    const sinceRaw = Number(ctx.query.get('since') ?? 0);
    const since = Number.isFinite(sinceRaw) ? sinceRaw : 0;
    const events = all<Record<string, unknown>>(
      deps.db,
      'SELECT * FROM usage_events WHERE user_id = ? AND created_at >= ? ORDER BY created_at DESC LIMIT ?',
      user.id,
      since,
      limit,
    );
    const totals = get<{ requests: number; input_tokens: number | null; output_tokens: number | null; cost_usd: number | null }>(
      deps.db,
      'SELECT COUNT(*) AS requests, SUM(input_tokens) AS input_tokens, SUM(output_tokens) AS output_tokens, SUM(cost_usd) AS cost_usd FROM usage_events WHERE user_id = ?',
      user.id,
    );
    sendJson(ctx.res, 200, {
      events: events.map((e) => ({
        id: e.id,
        provider: e.provider,
        model: e.model,
        mode: e.mode,
        inputTokens: e.input_tokens,
        outputTokens: e.output_tokens,
        costUsd: e.cost_usd,
        conversationId: e.conversation_id,
        workspaceId: e.workspace_id,
        createdAt: e.created_at,
      })),
      totals: {
        requests: Number(totals?.requests ?? 0),
        inputTokens: Number(totals?.input_tokens ?? 0),
        outputTokens: Number(totals?.output_tokens ?? 0),
        costUsd: Number(totals?.cost_usd ?? 0),
      },
    });
  });

  /* ----------------------------- Checkpoints ----------------------------- */

  router.get('/v1/checkpoints', (ctx) => {
    const user = requireUser(ctx);
    const workspaceId = ctx.query.get('workspaceId');
    const limit = Math.min(100, Math.max(1, Math.trunc(Number(ctx.query.get('limit') ?? 50)) || 50));
    const rows = workspaceId
      ? all<Record<string, unknown>>(deps.db, 'SELECT * FROM checkpoints WHERE user_id = ? AND workspace_id = ? ORDER BY created_at DESC LIMIT ?', user.id, workspaceId, limit)
      : all<Record<string, unknown>>(deps.db, 'SELECT * FROM checkpoints WHERE user_id = ? ORDER BY created_at DESC LIMIT ?', user.id, limit);
    sendJson(ctx.res, 200, {
      checkpoints: rows.map((r) => {
        const data = parseJson<{ files?: unknown[]; source?: string }>(r.data_json, {});
        return {
          id: r.id,
          label: r.label,
          workspaceId: r.workspace_id,
          source: data.source ?? null,
          fileCount: Array.isArray(data.files) ? data.files.length : 0,
          createdAt: r.created_at,
        };
      }),
    });
  });

  router.get('/v1/checkpoints/:id', (ctx) => {
    const user = requireUser(ctx);
    const row = get<Record<string, unknown>>(deps.db, 'SELECT * FROM checkpoints WHERE id = ? AND user_id = ?', ctx.params.id, user.id);
    if (!row) throw new HttpError(404, 'Checkpoint not found', 'checkpoint_not_found');
    const data = parseJson<{ files?: unknown[]; source?: string }>(row.data_json, {});
    sendJson(ctx.res, 200, {
      checkpoint: {
        id: row.id,
        label: row.label,
        workspaceId: row.workspace_id,
        source: data.source ?? null,
        files: Array.isArray(data.files) ? data.files : [],
        createdAt: row.created_at,
      },
    });
  });

  router.post('/v1/checkpoints', (ctx) => {
    const user = requireUser(ctx);
    const label = requireString(ctx.body.label, 'Label', { min: 1, max: 200 });
    const workspaceId = optionalString(ctx.body.workspaceId, 'Workspace ID', 200) ?? null;
    const files = Array.isArray(ctx.body.files) ? ctx.body.files : [];
    for (const file of files) {
      if (!file || typeof file.path !== 'string' || (file.content !== null && typeof file.content !== 'string') || (file.previous !== null && file.previous !== undefined && typeof file.previous !== 'string')) {
        throw new HttpError(400, 'Each checkpoint file needs a path and content', 'invalid_input');
      }
    }
    const requestedId = optionalString(ctx.body.id, 'Checkpoint ID', 100);
    if (requestedId && !ID_RE.test(requestedId)) throw new HttpError(400, 'Invalid checkpoint id', 'invalid_input');
    const dataJson = JSON.stringify({ files, source: typeof ctx.body.source === 'string' ? ctx.body.source.slice(0, 200) : undefined });
    if (dataJson.length > 1_500_000) throw new HttpError(413, 'Checkpoint is too large', 'payload_too_large');
    const id = requestedId ?? uid('ckpt');
    const existing = get<{ user_id: string }>(deps.db, 'SELECT user_id FROM checkpoints WHERE id = ?', id);
    if (existing && existing.user_id !== user.id) throw new HttpError(409, 'Checkpoint id is already in use', 'checkpoint_exists');
    if (existing) {
      run(deps.db, 'UPDATE checkpoints SET label = ?, data_json = ?, workspace_id = ? WHERE id = ?', label, dataJson, workspaceId, id);
    } else {
      run(
        deps.db,
        'INSERT INTO checkpoints (id, user_id, workspace_id, label, data_json, created_at) VALUES (?,?,?,?,?,?)',
        id,
        user.id,
        workspaceId,
        label,
        dataJson,
        Date.now(),
      );
    }
    sendJson(ctx.res, 201, { checkpoint: { id, label, workspaceId, fileCount: files.length } });
  });

  router.delete('/v1/checkpoints/:id', (ctx) => {
    const user = requireUser(ctx);
    const result = run(deps.db, 'DELETE FROM checkpoints WHERE id = ? AND user_id = ?', ctx.params.id, user.id);
    if (Number(result.changes) === 0) throw new HttpError(404, 'Checkpoint not found', 'checkpoint_not_found');
    sendJson(ctx.res, 200, { ok: true });
  });
}

// Re-exported for tests and future modules.
export { createSession };
