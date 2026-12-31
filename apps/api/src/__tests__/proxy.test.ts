import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const proxy = require('../../vercel/api/proxy.js') as {
  validateTarget: (url: unknown) => { ok: boolean; error?: string; host?: string; url?: string };
  ALLOWED_HOSTS: Set<string>;
  (req: any, res: any): Promise<void>;
};

describe('Vercel stateless proxy allowlist', () => {
  it('accepts https URLs on allowed provider hosts', () => {
    for (const url of [
      'https://api.openai.com/v1/chat/completions',
      'https://api.anthropic.com/v1/messages',
      'https://generativelanguage.googleapis.com/v1beta/models/gemini:streamGenerateContent?alt=sse',
      'https://openrouter.ai/api/v1/chat/completions',
      'https://router.huggingface.co/v1/chat/completions',
      'https://api.cloudflare.com/client/v4/accounts/abc/ai/v1/chat/completions',
      'https://bedrock-runtime.us-east-1.amazonaws.com/model/x/converse',
      'https://bedrock.eu-west-1.amazonaws.com/foundation-models',
      'https://api.cohere.com/v2/chat',
    ]) {
      const result = proxy.validateTarget(url);
      expect(result.ok, url).toBe(true);
    }
  });

  it('rejects non-https, other hosts, credentials in URLs and odd ports', () => {
    expect(proxy.validateTarget('http://api.openai.com/v1/models').ok).toBe(false);
    expect(proxy.validateTarget('https://example.com/v1/chat').ok).toBe(false);
    expect(proxy.validateTarget('https://api.openai.com.evil.example/v1').ok).toBe(false);
    expect(proxy.validateTarget('https://bedrock-runtime.evil.com/model/x').ok).toBe(false);
    expect(proxy.validateTarget('https://user:pass@api.openai.com/v1').ok).toBe(false);
    expect(proxy.validateTarget('https://api.openai.com:8443/v1').ok).toBe(false);
    expect(proxy.validateTarget('not a url').ok).toBe(false);
    expect(proxy.validateTarget(undefined).ok).toBe(false);
    expect(proxy.validateTarget('https://localhost:11434/v1').ok).toBe(false);
  });

  it('handles OPTIONS preflight and GET info without touching upstream', async () => {
    const headers: Record<string, string> = {};
    let status = 0;
    let body = '';
    const res = {
      headersSent: false,
      setHeader(k: string, v: string) {
        headers[k.toLowerCase()] = v;
      },
      writeHead(code: number) {
        status = code;
        this.headersSent = true;
      },
      end(chunk?: string) {
        if (chunk) body += chunk;
      },
    };
    await proxy({ method: 'OPTIONS', headers: {} } as any, res as any);
    expect(status).toBe(204);
    expect(headers['access-control-allow-origin']).toBe('*');

    status = 0;
    body = '';
    const res2 = {
      headersSent: false,
      setHeader() {},
      writeHead(code: number) {
        status = code;
        this.headersSent = true;
      },
      end(chunk?: string) {
        if (chunk) body += chunk;
      },
    };
    await proxy({ method: 'GET', headers: {} } as any, res2 as any);
    expect(status).toBe(200);
    expect(JSON.parse(body).service).toBe('quantz-proxy');
  });

  it('rejects disallowed targets before making any request', async () => {
    const req = new EventEmitter() as any;
    req.method = 'POST';
    let status = 0;
    let body = '';
    const res = {
      headersSent: false,
      setHeader() {},
      writeHead(code: number) {
        status = code;
        this.headersSent = true;
      },
      end(chunk?: string) {
        if (chunk) body += chunk;
      },
    };
    const pending = proxy(req, res as any);
    req.emit('data', Buffer.from(JSON.stringify({ url: 'https://evil.example/steal', headers: { Authorization: 'Bearer x' } })));
    req.emit('end');
    await pending;
    expect(status).toBe(400);
    expect(JSON.parse(body)).toEqual({ error: 'target_not_allowed', code: 'host_not_allowed' });
  });
});
