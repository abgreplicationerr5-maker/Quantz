import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { SecretBox, StateSigner } from './crypto';
import { openDatabase, type Db } from './db';
import {
  HttpError,
  RateLimiter,
  Router,
  applyCors,
  applySecurityHeaders,
  getIp,
  readBody,
  sendJson,
} from './http';
import {
  getUserBySessionToken,
  getUserFromRequest,
  log,
  type AppConfig,
  type AppDeps,
} from './context';
import { Mailer } from './mailer';
import { RelayHub } from './relay';
import { registerAuthRoutes } from './routes-auth';
import { registerCloudRoutes } from './routes-cloud';

export interface CreateAppOptions {
  dataDir: string;
  secret: string;
  corsOrigins?: string[] | '*';
  publicUrl?: string;
  githubClientId?: string;
  githubClientSecret?: string;
  resendApiKey?: string;
  emailFrom?: string;
  devEmail?: boolean;
  quiet?: boolean;
  bodyLimitBytes?: number;
  sessionTtlMs?: number;
}

export interface QuantzApp {
  server: Server;
  db: Db;
  relay: RelayHub;
  config: AppConfig;
  router: Router;
  listen(port?: number, host?: string): Promise<{ port: number; host: string }>;
  close(): Promise<void>;
}

const DEFAULT_BODY_LIMIT = 2 * 1024 * 1024;
const DEFAULT_SESSION_TTL = 30 * 24 * 60 * 60 * 1000;

export function createApp(options: CreateAppOptions): QuantzApp {
  if (!options.secret || options.secret.length < 8) {
    throw new Error('Quantz API requires a secret with at least 8 characters (QUANTZ_API_SECRET)');
  }
  const config: AppConfig = {
    dataDir: options.dataDir,
    secret: options.secret,
    corsOrigins: options.corsOrigins ?? '*',
    publicUrl: (options.publicUrl ?? 'http://localhost:8787').replace(/\/$/, ''),
    githubClientId: options.githubClientId,
    githubClientSecret: options.githubClientSecret,
    resendApiKey: options.resendApiKey,
    emailFrom: options.emailFrom,
    devEmail: options.devEmail ?? !options.resendApiKey,
    quiet: options.quiet ?? false,
    bodyLimitBytes: options.bodyLimitBytes ?? DEFAULT_BODY_LIMIT,
    sessionTtlMs: options.sessionTtlMs ?? DEFAULT_SESSION_TTL,
  };

  const db = openDatabase(options.dataDir);
  const box = new SecretBox(options.secret);
  const signer = new StateSigner(options.secret);
  const mailer = new Mailer({
    resendApiKey: config.resendApiKey,
    emailFrom: config.emailFrom,
    publicUrl: config.publicUrl,
    quiet: config.quiet,
  });
  const relay = new RelayHub({
    db,
    getUserByToken: (token) => getUserBySessionToken(db, token),
    quiet: config.quiet,
  });

  const deps: AppDeps = {
    db,
    box,
    signer,
    config,
    mailer,
    relay,
    authLimiter: new RateLimiter(30, 60_000),
    enrollLimiter: new RateLimiter(30, 60_000),
  };

  const router = new Router();
  router.get('/health', (ctx) => {
    sendJson(ctx.res, 200, { ok: true, service: 'quantz-api', version: '0.1.0', time: Date.now() });
  });
  router.get('/', (ctx) => {
    sendJson(ctx.res, 200, {
      name: 'Quantz API',
      version: '0.1.0',
      health: '/health',
      relay: '/relay',
      auth: config.githubClientId ? 'github-oauth+password' : 'password',
    });
  });
  registerAuthRoutes(router, deps);
  registerCloudRoutes(router, deps);

  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    void handleRequest(req, res);
  });

  async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    applyCors(req, res, config.corsOrigins);
    applySecurityHeaders(res);
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }
    try {
      const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
      let match: ReturnType<Router['match']>;
      try {
        match = router.match(req.method ?? 'GET', url.pathname);
      } catch (error) {
        if (error instanceof HttpError) {
          sendJson(res, error.status, { error: error.message, code: error.code ?? 'error' });
          return;
        }
        throw error;
      }
      if (!match) throw new HttpError(404, 'Not found', 'not_found');

      const method = (req.method ?? 'GET').toUpperCase();
      let body: any = {};
      const hasBody =
        method !== 'GET' &&
        method !== 'HEAD' &&
        (req.headers['transfer-encoding'] !== undefined ||
          (req.headers['content-length'] !== undefined && req.headers['content-length'] !== '0'));
      if (hasBody) body = await readBody(req, config.bodyLimitBytes);

      const user = getUserFromRequest(db, req);
      await match.handler({
        req,
        res,
        params: match.params,
        query: url.searchParams,
        body,
        user,
        ip: getIp(req),
      });

      if (!res.writableEnded) {
        res.writeHead(204);
        res.end();
      }
    } catch (error) {
      if (error instanceof HttpError) {
        sendJson(res, error.status, { error: error.message, code: error.code ?? 'error', ...(error.extra ?? {}) });
      } else {
        if (!config.quiet) console.error('[quantz-api] unhandled error:', error);
        sendJson(res, 500, { error: 'Internal server error', code: 'internal_error' });
      }
    }
  }

  server.on('clientError', (_error, socket) => {
    if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
    else socket.destroy();
  });

  relay.attach(server);

  let closed = false;
  const app: QuantzApp = {
    server,
    db,
    relay,
    config,
    router,
    listen: (port = 0, host = '127.0.0.1') =>
      new Promise((resolve, reject) => {
        const onError = (error: Error) => reject(error);
        server.once('error', onError);
        server.listen(port, host, () => {
          server.off('error', onError);
          const address = server.address();
          if (address && typeof address === 'object') resolve({ port: address.port, host });
          else resolve({ port, host });
        });
      }),
    close: async () => {
      if (closed) return;
      closed = true;
      relay.close();
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      });
      try {
        db.close();
      } catch {
        // already closed
      }
    },
  };

  log(deps, 'application initialised');
  return app;
}
