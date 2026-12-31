'use strict';

/**
 * Quantz stateless provider proxy (Vercel Node function).
 *
 * Forwards BYOK inference requests to allowlisted provider hosts so browser builds are not
 * blocked by CORS. The proxy does not store, log or inspect credentials or payloads.
 */

const ALLOWED_HOSTS = new Set([
  'api.openai.com',
  'api.anthropic.com',
  'generativelanguage.googleapis.com',
  'openrouter.ai',
  'api.deepseek.com',
  'api.groq.com',
  'api.mistral.ai',
  'api.x.ai',
  'api.together.xyz',
  'api.fireworks.ai',
  'api.cerebras.ai',
  'api.cohere.com',
  'api.cohere.ai',
  'router.huggingface.co',
  'huggingface.co',
  'api.cloudflare.com',
]);

const ALLOWED_AWS_PATTERNS = [
  /^bedrock-runtime\.[a-z0-9-]+\.amazonaws\.com$/,
  /^bedrock\.[a-z0-9-]+\.amazonaws\.com$/,
];

const MAX_BODY_BYTES = 4 * 1024 * 1024;
const UPSTREAM_TIMEOUT_MS = 295000;

const STRIPPED_REQUEST_HEADERS = new Set([
  'host',
  'content-length',
  'connection',
  'keep-alive',
  'transfer-encoding',
  'upgrade',
  'proxy-authorization',
  'proxy-connection',
  'te',
  'trailer',
  'accept-encoding',
  'origin',
  'referer',
  'cookie',
]);

const PASSED_RESPONSE_HEADERS = [
  'x-request-id',
  'request-id',
  'retry-after',
  'x-ratelimit-remaining',
  'x-ratelimit-reset',
  'x-ratelimit-limit-requests',
  'x-ratelimit-limit-tokens',
];

function validateTarget(rawUrl) {
  if (typeof rawUrl !== 'string' || rawUrl.length === 0 || rawUrl.length > 4096) {
    return { ok: false, error: 'invalid_url' };
  }
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    return { ok: false, error: 'invalid_url' };
  }
  if (url.protocol !== 'https:') return { ok: false, error: 'https_required' };
  if (url.username || url.password) return { ok: false, error: 'credentials_in_url_not_allowed' };
  if (url.port && url.port !== '443') return { ok: false, error: 'port_not_allowed' };
  const host = url.hostname.toLowerCase();
  const allowed = ALLOWED_HOSTS.has(host) || ALLOWED_AWS_PATTERNS.some((re) => re.test(host));
  if (!allowed) return { ok: false, error: 'host_not_allowed' };
  return { ok: true, url: url.toString(), host };
}

function setCors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Accept, X-Client');
  res.setHeader('Access-Control-Max-Age', '600');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
}

function sendJson(res, status, payload) {
  if (res.headersSent) {
    try {
      res.end();
    } catch {
      // ignore
    }
    return;
  }
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body).toString(),
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let failed = false;
    req.on('data', (chunk) => {
      if (failed) return;
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        failed = true;
        reject(Object.assign(new Error('payload_too_large'), { status: 413 }));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!failed) resolve(Buffer.concat(chunks));
    });
    req.on('error', (error) => {
      if (!failed) reject(error);
    });
  });
}

async function handler(req, res) {
  setCors(res);

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  if (req.method === 'GET' || req.method === 'HEAD') {
    sendJson(res, 200, {
      service: 'quantz-proxy',
      ok: true,
      usage: {
        method: 'POST',
        contentType: 'application/json',
        body: { url: 'https://api.example-provider.com/v1/chat/completions', method: 'POST', headers: {}, body: '{}' },
      },
    });
    return;
  }

  if (req.method !== 'POST') {
    sendJson(res, 405, { error: 'method_not_allowed' });
    return;
  }

  let parsed;
  try {
    const raw = await readBody(req);
    parsed = JSON.parse(raw.toString('utf8') || '{}');
  } catch (error) {
    const status = error && error.status === 413 ? 413 : 400;
    sendJson(res, status, { error: status === 413 ? 'payload_too_large' : 'invalid_json' });
    return;
  }

  const target = validateTarget(parsed && parsed.url);
  if (!target.ok) {
    sendJson(res, 400, { error: 'target_not_allowed', code: target.error });
    return;
  }

  const method = String(parsed.method || 'POST').toUpperCase();
  if (method !== 'POST' && method !== 'GET') {
    sendJson(res, 400, { error: 'unsupported_method' });
    return;
  }

  const headers = {};
  if (parsed.headers && typeof parsed.headers === 'object' && !Array.isArray(parsed.headers)) {
    for (const [key, value] of Object.entries(parsed.headers)) {
      if (typeof value !== 'string') continue;
      if (STRIPPED_REQUEST_HEADERS.has(key.toLowerCase())) continue;
      if (key.length > 200 || value.length > 8192) continue;
      headers[key] = value;
    }
  }
  headers['accept-encoding'] = 'identity';

  let body;
  if (method !== 'GET' && parsed.body !== undefined && parsed.body !== null) {
    body = typeof parsed.body === 'string' ? parsed.body : JSON.stringify(parsed.body);
    if (!headers['Content-Type'] && !headers['content-type']) headers['Content-Type'] = 'application/json';
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);

  try {
    const upstream = await fetch(target.url, {
      method,
      headers,
      body,
      redirect: 'manual',
      signal: controller.signal,
    });

    const responseHeaders = {
      'Content-Type': upstream.headers.get('content-type') || 'application/octet-stream',
      'Cache-Control': 'no-store, no-transform',
      'X-Accel-Buffering': 'no',
    };
    for (const name of PASSED_RESPONSE_HEADERS) {
      const value = upstream.headers.get(name);
      if (value) responseHeaders[name] = value;
    }

    res.writeHead(upstream.status, responseHeaders);
    if (typeof res.flushHeaders === 'function') res.flushHeaders();

    if (upstream.body) {
      const reader = upstream.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value && value.length > 0) {
          const ok = res.write(Buffer.from(value));
          if (!ok && typeof res.once === 'function') {
            await new Promise((resolve) => res.once('drain', resolve));
          }
        }
      }
    }
    res.end();
  } catch (error) {
    if (res.headersSent) {
      try {
        res.end();
      } catch {
        // ignore
      }
      return;
    }
    if (error && error.name === 'AbortError') {
      sendJson(res, 504, { error: 'upstream_timeout' });
    } else {
      sendJson(res, 502, { error: 'upstream_unreachable' });
    }
  } finally {
    clearTimeout(timeout);
  }
}

module.exports = handler;
module.exports.validateTarget = validateTarget;
module.exports.ALLOWED_HOSTS = ALLOWED_HOSTS;
module.exports.MAX_BODY_BYTES = MAX_BODY_BYTES;
