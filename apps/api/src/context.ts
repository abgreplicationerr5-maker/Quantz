import type { IncomingMessage } from 'node:http';
import { get, run, type Db } from './db';
import { hashToken, type SecretBox, type StateSigner } from './crypto';
import { HttpError, type PublicUser, type RateLimiter } from './http';
import type { Mailer } from './mailer';
import type { RelayHub } from './relay';

export interface AppConfig {
  dataDir: string;
  secret: string;
  corsOrigins: string[] | '*';
  publicUrl: string;
  githubClientId?: string;
  githubClientSecret?: string;
  resendApiKey?: string;
  emailFrom?: string;
  devEmail: boolean;
  quiet: boolean;
  bodyLimitBytes: number;
  sessionTtlMs: number;
}

export interface AppDeps {
  db: Db;
  box: SecretBox;
  signer: StateSigner;
  config: AppConfig;
  mailer: Mailer;
  relay: RelayHub;
  authLimiter: RateLimiter;
  enrollLimiter: RateLimiter;
}

export interface UserRow {
  id: string;
  email: string;
  password_hash: string | null;
  name: string | null;
  avatar_url: string | null;
  email_verified: number;
  github_id: string | null;
  created_at: number;
  updated_at: number;
}

export interface WorkspaceRow {
  id: string;
  name: string;
  owner_id: string;
  environment_id: string | null;
  kind: string;
  created_at: number;
  updated_at: number;
}

export type WorkspaceRole = 'owner' | 'admin' | 'member' | 'viewer';

const ROLE_RANK: Record<WorkspaceRole, number> = { viewer: 1, member: 2, admin: 3, owner: 4 };

export function toPublicUser(row: UserRow | Record<string, unknown>): PublicUser {
  const r = row as unknown as UserRow;
  return {
    id: r.id,
    email: r.email,
    name: r.name ?? null,
    avatarUrl: r.avatar_url ?? null,
    emailVerified: Boolean(r.email_verified),
    createdAt: Number(r.created_at),
  };
}

export function getUserBySessionToken(db: Db, token: string): PublicUser | null {
  if (!token) return null;
  const tokenHash = hashToken(token);
  const row = get<UserRow & { expires_at: number }>(
    db,
    `SELECT u.*, s.expires_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?`,
    tokenHash,
  );
  if (!row) return null;
  if (row.expires_at < Date.now()) {
    run(db, 'DELETE FROM sessions WHERE token_hash = ?', tokenHash);
    return null;
  }
  return toPublicUser(row);
}

export function getUserFromRequest(db: Db, req: IncomingMessage): PublicUser | null {
  const header = req.headers.authorization;
  if (typeof header !== 'string') return null;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  if (!match) return null;
  return getUserBySessionToken(db, match[1].trim());
}

export function requireUser(ctx: { user: PublicUser | null }): PublicUser {
  if (!ctx.user) throw new HttpError(401, 'Sign in to continue', 'unauthorized');
  return ctx.user;
}

export function getWorkspaceRole(db: Db, workspaceId: string, userId: string): WorkspaceRole | null {
  const row = get<{ role: string }>(db, 'SELECT role FROM workspace_members WHERE workspace_id = ? AND user_id = ?', workspaceId, userId);
  if (!row) return null;
  return row.role as WorkspaceRole;
}

export function requireWorkspace(
  deps: AppDeps,
  workspaceId: string,
  userId: string,
  minRole: WorkspaceRole = 'viewer',
): { workspace: WorkspaceRow; role: WorkspaceRole } {
  const workspace = get<WorkspaceRow>(deps.db, 'SELECT * FROM workspaces WHERE id = ?', workspaceId);
  if (!workspace) throw new HttpError(404, 'Workspace not found', 'workspace_not_found');
  const role = getWorkspaceRole(deps.db, workspaceId, userId);
  if (!role) throw new HttpError(403, 'You do not have access to this workspace', 'forbidden');
  if (ROLE_RANK[role] < ROLE_RANK[minRole]) {
    throw new HttpError(403, `This action requires the ${minRole} role`, 'insufficient_role');
  }
  return { workspace, role };
}

export function audit(
  deps: AppDeps,
  event: {
    userId?: string | null;
    workspaceId?: string | null;
    action: string;
    target?: string | null;
    detail?: unknown;
    ip?: string | null;
  },
): void {
  run(
    deps.db,
    `INSERT INTO audit_events (id, user_id, workspace_id, action, target, detail_json, ip, created_at) VALUES (?,?,?,?,?,?,?,?)`,
    `aud_${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`,
    event.userId ?? null,
    event.workspaceId ?? null,
    event.action,
    event.target ?? null,
    event.detail === undefined ? null : JSON.stringify(event.detail),
    event.ip ?? null,
    Date.now(),
  );
}

export function log(deps: Pick<AppDeps, 'config'>, ...args: unknown[]): void {
  if (!deps.config.quiet) console.log('[quantz-api]', ...args);
}
