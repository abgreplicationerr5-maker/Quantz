/** PostgreSQL / Supabase connection URL helpers. Passwords are never logged by these helpers. */

export interface ParsedPostgresUrl {
  /** Original input (contains the password — do not log). */
  raw: string;
  protocol: 'postgres:' | 'postgresql:';
  host: string;
  port: number;
  database: string;
  user: string;
  hasPassword: boolean;
  sslmode: string | null;
  /** Safe display string with the password masked. */
  masked: string;
}

const MASK = '••••••';

export function parsePostgresUrl(input: string): ParsedPostgresUrl | null {
  const text = input.trim();
  if (!text) return null;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    // Allow the common `postgres://user:pass@host/db` shorthand and keyword/value DSNs are unsupported.
    try {
      url = new URL(text.replace(/^postgres(ql)?:\/\//i, (m) => m.toLowerCase()));
    } catch {
      return null;
    }
  }
  const protocol = url.protocol.toLowerCase();
  if (protocol !== 'postgres:' && protocol !== 'postgresql:') return null;
  if (!url.hostname) return null;
  const user = decodeURIComponent(url.username || '');
  const password = decodeURIComponent(url.password || '');
  const database = decodeURIComponent(url.pathname.replace(/^\/+/, '')) || '';
  const port = url.port ? Number(url.port) : 5432;
  const sslmode = url.searchParams.get('sslmode');
  return {
    raw: text,
    protocol: protocol as 'postgres:' | 'postgresql:',
    host: url.hostname,
    port: Number.isFinite(port) ? port : 5432,
    database,
    user,
    hasPassword: password.length > 0,
    sslmode,
    masked: buildMaskedUrl({ protocol, user, hasPassword: password.length > 0, host: url.hostname, port: url.port, database, search: url.search }),
  };
}

function buildMaskedUrl(parts: { protocol: string; user: string; hasPassword: boolean; host: string; port: string; database: string; search: string }): string {
  const auth = parts.user ? `${encodeURIComponent(parts.user)}${parts.hasPassword ? `:${MASK}` : ''}@` : '';
  const port = parts.port ? `:${parts.port}` : '';
  const db = parts.database ? `/${encodeURIComponent(parts.database)}` : '';
  return `${parts.protocol}//${auth}${parts.host}${port}${db}${parts.search}`;
}

/** Replace any password in a connection string or DSN with a fixed mask. Never throws. */
export function maskConnectionString(input: string): string {
  const text = input.trim();
  if (!text) return text;
  try {
    const url = new URL(text);
    if (url.password) {
      // Preserve percent-encoding of the username, mask the password.
      const authStart = text.indexOf('//') + 2;
      const at = text.indexOf('@', authStart);
      if (at > authStart) {
        const creds = text.slice(authStart, at);
        const colon = creds.indexOf(':');
        if (colon >= 0) {
          return `${text.slice(0, authStart)}${creds.slice(0, colon)}:${MASK}${text.slice(at)}`;
        }
      }
    }
    return text;
  } catch {
    // Fall back to a conservative regex for URLs the URL parser rejects.
    return text.replace(/(\b(?:postgres(?:ql)?|mysql|redis|amqp|mongodb(?:\+srv)?):\/\/[^:/@\s]+:)([^@\s]+)(@)/gi, `$1${MASK}$3`);
  }
}

/** Direct Supabase Postgres connection string (session mode, port 5432). */
export function supabaseDirectUrl(projectRef: string, password: string, database = 'postgres'): string {
  if (!/^[a-z0-9]{20}$/.test(projectRef)) throw new Error('Invalid Supabase project ref');
  return `postgresql://postgres:${encodeURIComponent(password)}@db.${projectRef}.supabase.co:5432/${encodeURIComponent(database)}?sslmode=require`;
}

export function supabaseProjectUrl(projectRef: string): string {
  if (!/^[a-z0-9]{20}$/.test(projectRef)) throw new Error('Invalid Supabase project ref');
  return `https://${projectRef}.supabase.co`;
}

/** Safe one-line label such as `postgres@db.example.com:5432/app`. */
export function connectionLabel(input: string): string {
  const parsed = parsePostgresUrl(input);
  if (!parsed) return 'PostgreSQL';
  return `${parsed.user || 'postgres'}@${parsed.host}:${parsed.port}/${parsed.database || 'postgres'}`;
}
