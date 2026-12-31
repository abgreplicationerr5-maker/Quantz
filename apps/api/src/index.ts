import { randomBytes } from 'node:crypto';
import { createApp } from './server';

function commaList(value: string | undefined): string[] | '*' {
  if (!value || value.trim() === '*') return '*';
  const items = value
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return items.length ? items : '*';
}

async function main(): Promise<void> {
  const port = Number(process.env.PORT ?? 8787);
  if (!Number.isFinite(port) || port <= 0) throw new Error('PORT must be a positive number');
  const host = process.env.HOST ?? '0.0.0.0';
  const dataDir = process.env.QUANTZ_API_DATA_DIR ?? './data';

  let secret = process.env.QUANTZ_API_SECRET ?? '';
  if (!secret) {
    secret = randomBytes(32).toString('hex');
    console.warn(
      '[quantz-api] QUANTZ_API_SECRET is not set. Using an ephemeral secret; sessions, secrets and devices will not survive a restart.',
    );
  }

  const publicUrl = process.env.QUANTZ_PUBLIC_URL ?? `http://localhost:${port}`;
  const app = createApp({
    dataDir,
    secret,
    corsOrigins: commaList(process.env.QUANTZ_ALLOWED_ORIGINS ?? '*'),
    publicUrl,
    githubClientId: process.env.GITHUB_CLIENT_ID || undefined,
    githubClientSecret: process.env.GITHUB_CLIENT_SECRET || undefined,
    resendApiKey: process.env.RESEND_API_KEY || undefined,
    emailFrom: process.env.QUANTZ_EMAIL_FROM || undefined,
    devEmail: process.env.QUANTZ_DEV_EMAIL ? process.env.QUANTZ_DEV_EMAIL !== 'false' : !process.env.RESEND_API_KEY,
  });

  const address = await app.listen(port, host);
  console.log(`[quantz-api] listening on http://${address.host}:${address.port} (data: ${dataDir})`);
  console.log(`[quantz-api] relay endpoint: ws://${address.host}:${address.port}/relay`);

  const shutdown = async (signal: string) => {
    console.log(`[quantz-api] ${signal} received, shutting down`);
    await app.close();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((error) => {
  console.error('[quantz-api] failed to start:', error);
  process.exit(1);
});
