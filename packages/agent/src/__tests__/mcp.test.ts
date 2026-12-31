import { describe, expect, it } from 'vitest';
import type { ToolDefinition } from '@quantz/shared';
import {
  McpClient,
  McpError,
  buildMcpTools,
  fetchMcpTools,
  filterEnabledMcpTools,
  formatMcpHeaders,
  formatMcpToolResult,
  mcpToToolDefinition,
  parseMcpHeaderLines,
  qualifiedMcpToolName,
  sanitizeMcpHeaders,
  type AgentMcpBridge,
  type McpServerConfig,
} from '../index';
import { runAgentTurn, resolvePermission } from '../loop';
import { MemoryRuntime, scriptedModel, type ScriptedResponse } from './helpers';
import type { ApprovalRequest } from '../types';

const encoder = new TextEncoder();

function jsonResponse(id: number | string, result: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify({ jsonrpc: '2.0', id, result }), {
    status: 200,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

function sseResponse(id: number | string, result: unknown, headers: Record<string, string> = {}): Response {
  const payload = `event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id, result })}\n\n`;
  const half = Math.floor(payload.length / 2);
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(payload.slice(0, half)));
      controller.enqueue(encoder.encode(payload.slice(half)));
      controller.close();
    },
  });
  return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream', ...headers } });
}

const SERVER: McpServerConfig = { id: 'srv_1', name: 'Docs Server', url: 'https://mcp.test/mcp', enabled: true };

describe('MCP helper functions', () => {
  it('builds provider-safe, unique tool names', () => {
    expect(qualifiedMcpToolName('DeepWiki', 'ask_wiki_question')).toBe('mcp__deepwiki__ask_wiki_question');
    expect(qualifiedMcpToolName('My Server!', 'do/thing.now')).toBe('mcp__my_server__do_thing_now');
    const used = new Set<string>(['mcp__deepwiki__ask']);
    expect(qualifiedMcpToolName('DeepWiki', 'ask', used)).toBe('mcp__deepwiki__ask_2');
    expect(qualifiedMcpToolName('x'.repeat(80), 'y'.repeat(80)).length).toBeLessThanOrEqual(64);
    expect(qualifiedMcpToolName('', '')).toBe('mcp__server__tool');
  });

  it('parses and sanitizes header lines', () => {
    const headers = parseMcpHeaderLines('# comment\nAuthorization: Bearer abc123\nX-Title : Demo \nbroken line\nHost: evil.test');
    expect(headers).toEqual({ Authorization: 'Bearer abc123', 'X-Title': 'Demo' });
    expect(formatMcpHeaders(headers)).toBe('Authorization: Bearer abc123\nX-Title: Demo');
    expect(sanitizeMcpHeaders({ 'Content-Length': '10', 'X-Key': 'v' })).toEqual({ 'X-Key': 'v' });
    expect(sanitizeMcpHeaders({ 'X-Newline': 'a\nb', 'Bad Name': 'v', 'X-Ok': ' yes ' })).toEqual({ 'X-Ok': 'yes' });
  });

  it('normalizes tools, annotations and schemas', () => {
    const tools = buildMcpTools({ id: 'srv_1', name: 'Docs' }, [
      {
        name: 'search',
        title: 'Search docs',
        description: 'Find pages',
        inputSchema: { properties: { q: { type: 'string' } } },
        readOnly: true,
        destructive: false,
      },
      {
        name: 'create_issue',
        description: 'Open an issue',
        inputSchema: { type: 'object', properties: {} },
        readOnly: false,
        destructive: true,
      },
    ]);
    expect(tools.map((tool) => tool.qualifiedName)).toEqual(['mcp__docs__search', 'mcp__docs__create_issue']);
    expect(tools[0].readOnly).toBe(true);
    expect(tools[1].destructive).toBe(true);
    const def = mcpToToolDefinition(tools[0]);
    expect(def.name).toBe('mcp__docs__search');
    expect(def.description).toContain('[MCP server: Docs]');
    expect(def.parameters).toMatchObject({ type: 'object', properties: { q: { type: 'string' } } });

    const config: McpServerConfig = { ...SERVER, enabledTools: ['search'] };
    expect(filterEnabledMcpTools(config, tools).map((tool) => tool.name)).toEqual(['search']);
    expect(filterEnabledMcpTools({ ...config, enabledTools: null }, tools)).toHaveLength(2);
  });

  it('formats tool results with text, images and structured content', () => {
    expect(
      formatMcpToolResult({
        content: [
          { type: 'text', text: 'Hello' },
          { type: 'image', mimeType: 'image/png', data: 'AAAA' },
          { type: 'resource', resource: { uri: 'file:///a', text: 'file body' } },
          { type: 'resource_link', name: 'Spec', uri: 'https://example.com/spec' },
        ],
      }),
    ).toBe('Hello\n[image: image/png, 3 bytes]\nfile body\n[resource link: Spec (https://example.com/spec)]');
    expect(formatMcpToolResult({ structuredContent: { ok: true } })).toBe('{\n  "ok": true\n}');
    expect(formatMcpToolResult({ isError: true })).toBe('The MCP tool reported an error.');
  });

  it('validates URLs', () => {
    const client = new McpClient(SERVER, { fetchImpl: (async () => new Response('')) as unknown as typeof fetch });
    expect(client.url).toBe('https://mcp.test/mcp');
    expect(() => new McpClient({ ...SERVER, url: 'ftp://x' })).toThrow(/must start with https/);
    expect(() => new McpClient({ ...SERVER, url: 'not a url' })).toThrow(McpError);
    expect(() => new McpClient({ ...SERVER, url: 'https://user:pass@mcp.test/mcp' })).toThrow(/headers/);
  });
});

describe('MCP Streamable HTTP client', () => {
  function fakeServer() {
    const seen: Array<{ method: string; headers: Record<string, string>; url: string; body: Record<string, unknown> }> = [];
    const fakeFetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url = String(input);
      const headers: Record<string, string> = {};
      for (const [key, value] of Object.entries((init?.headers ?? {}) as Record<string, string>)) headers[key.toLowerCase()] = value;
      const message = JSON.parse(String(init?.body ?? '{}')) as { id?: number; method?: string; params?: Record<string, unknown> };
      seen.push({ method: message.method ?? '', headers, url, body: message });
      if (message.method === 'initialize') {
        return jsonResponse(message.id!, {
          protocolVersion: '2025-06-18',
          capabilities: { tools: {} },
          serverInfo: { name: 'Fake MCP', version: '1.2.3' },
        }, { 'mcp-session-id': 'sess-1' });
      }
      if (message.method === 'notifications/initialized') return new Response(null, { status: 202 });
      if (message.method === 'tools/list') {
        const cursor = message.params?.cursor;
        if (!cursor) {
          return jsonResponse(message.id!, {
            tools: [
              {
                name: 'search',
                description: 'Search the docs',
                inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
                annotations: { readOnlyHint: true },
              },
            ],
            nextCursor: 'page-2',
          });
        }
        return sseResponse(message.id!, {
          tools: [
            {
              name: 'create_page',
              title: 'Create page',
              description: 'Create a documentation page',
              inputSchema: { properties: { title: { type: 'string' } } },
              annotations: { destructiveHint: true },
            },
          ],
        });
      }
      if (message.method === 'tools/call') {
        const args = (message.params?.arguments ?? {}) as Record<string, unknown>;
        if (message.params?.name === 'fail') {
          return jsonResponse(message.id!, { isError: true, content: [{ type: 'text', text: 'not allowed' }] });
        }
        return sseResponse(message.id!, {
          content: [
            { type: 'text', text: `answer for ${String(args.query ?? args.title ?? '')}` },
            { type: 'image', mimeType: 'image/png', data: 'AAAA' },
          ],
        });
      }
      return new Response('unknown method', { status: 400, headers: { 'content-type': 'application/json' } });
    };
    return { fakeFetch: fakeFetch as unknown as typeof fetch, seen };
  }

  it('initializes, paginates tools and calls a tool over JSON and SSE responses', async () => {
    const { fakeFetch, seen } = fakeServer();
    const client = new McpClient({ ...SERVER, headers: { Authorization: 'Bearer token-1' } }, { fetchImpl: fakeFetch });
    const raw = await client.listTools();
    expect(client.isConnected).toBe(true);
    expect(client.transport).toBe('http');
    expect(client.serverInfo).toEqual({ name: 'Fake MCP', version: '1.2.3' });
    expect(raw).toHaveLength(2);
    expect(raw[0]).toMatchObject({ name: 'search', readOnly: true, destructive: false });
    expect(raw[1]).toMatchObject({ name: 'create_page', title: 'Create page', readOnly: false, destructive: true });
    expect(raw[1].inputSchema).toMatchObject({ type: 'object', properties: { title: { type: 'string' } } });

    const init = seen.find((entry) => entry.method === 'initialize')!;
    expect(init.headers['mcp-session-id']).toBeUndefined();
    expect(init.headers['mcp-protocol-version']).toBeUndefined();
    expect(init.headers.authorization).toBe('Bearer token-1');
    const notification = seen.find((entry) => entry.method === 'notifications/initialized')!;
    expect(notification.headers['mcp-session-id']).toBe('sess-1');
    const list = seen.find((entry) => entry.method === 'tools/list')!;
    expect(list.headers['mcp-session-id']).toBe('sess-1');
    expect(list.headers['mcp-protocol-version']).toBe('2025-06-18');

    const tools = buildMcpTools({ id: SERVER.id, name: SERVER.name }, raw);
    expect(tools[0].qualifiedName).toBe('mcp__docs_server__search');
    const result = await client.callTool('search', { query: 'quantz' });
    expect(result.ok).toBe(true);
    expect(result.output).toBe('answer for quantz\n[image: image/png, 3 bytes]');
    const failure = await client.callTool('fail', {});
    expect(failure.ok).toBe(false);
    expect(failure.error).toContain('not allowed');
    client.close();
  });

  it('reports HTTP errors with useful messages', async () => {
    const fakeFetch = (async () =>
      new Response(JSON.stringify({ error: 'invalid_token', error_description: 'Token expired' }), {
        status: 401,
        headers: { 'content-type': 'application/json' },
      })) as unknown as typeof fetch;
    const client = new McpClient(SERVER, { fetchImpl: fakeFetch });
    await expect(client.listTools()).rejects.toMatchObject({ status: 401 });
    await expect(client.listTools()).rejects.toThrow(/rejected the request \(HTTP 401\).*invalid_token: Token expired/);
  });

  it('reports network and CORS failures as a clear error', async () => {
    const fakeFetch = (async () => {
      throw new TypeError('Failed to fetch');
    }) as unknown as typeof fetch;
    const client = new McpClient(SERVER, { fetchImpl: fakeFetch });
    await expect(client.listTools()).rejects.toThrow(/allows browser requests \(CORS\)/);
  });

  it('fetches tools with a one-shot helper', async () => {
    const { fakeFetch } = fakeServer();
    const tools = await fetchMcpTools(SERVER, { fetchImpl: fakeFetch });
    expect(tools.map((tool) => tool.qualifiedName)).toEqual(['mcp__docs_server__search', 'mcp__docs_server__create_page']);
  });
});

describe('MCP legacy HTTP+SSE fallback', () => {
  it('falls back to the legacy SSE transport when POST is not supported', async () => {
    let sseController: ReadableStreamDefaultController<Uint8Array> | null = null;
    const send = (event: string, data: unknown) => {
      sseController?.enqueue(encoder.encode(`event: ${event}\ndata: ${typeof data === 'string' ? data : JSON.stringify(data)}\n\n`));
    };
    const requests: string[] = [];
    const fakeFetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();
      requests.push(`${method} ${url}`);
      if (url === 'https://legacy.test/sse' && method === 'POST') {
        return new Response(JSON.stringify({ error: 'method_not_allowed' }), { status: 405, headers: { 'content-type': 'application/json' } });
      }
      if (url === 'https://legacy.test/sse' && method === 'GET') {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            sseController = controller;
            controller.enqueue(encoder.encode('event: endpoint\ndata: /messages?session=abc123\n\n'));
            init?.signal?.addEventListener('abort', () => {
              try {
                controller.error(new DOMException('Aborted', 'AbortError'));
              } catch {
                // already closed
              }
            });
          },
        });
        return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
      }
      if (url.startsWith('https://legacy.test/messages') && method === 'POST') {
        const message = JSON.parse(String(init?.body ?? '{}')) as { id?: number; method?: string; params?: Record<string, unknown> };
        if (message.method === 'notifications/initialized') return new Response(null, { status: 202 });
        let result: unknown;
        if (message.method === 'initialize') {
          result = { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'Legacy', version: '0.9' } };
        } else if (message.method === 'tools/list') {
          result = {
            tools: [{ name: 'echo', description: 'Echo text', inputSchema: { type: 'object', properties: { text: { type: 'string' } } }, annotations: { readOnlyHint: true } }],
          };
        } else if (message.method === 'tools/call') {
          const args = (message.params?.arguments ?? {}) as Record<string, unknown>;
          result = { content: [{ type: 'text', text: `echo:${String(args.text ?? '')}` }] };
        }
        send('message', { jsonrpc: '2.0', id: message.id, result });
        return new Response(null, { status: 202 });
      }
      throw new Error(`Unexpected request ${method} ${url}`);
    };
    const client = new McpClient(
      { id: 'legacy', name: 'Legacy', url: 'https://legacy.test/sse', enabled: true, transport: 'auto' },
      { fetchImpl: fakeFetch as unknown as typeof fetch, timeoutMs: 4000 },
    );
    const tools = await client.listTools();
    expect(client.transport).toBe('sse');
    expect(client.serverInfo).toEqual({ name: 'Legacy', version: '0.9' });
    expect(tools.map((tool) => tool.name)).toEqual(['echo']);
    expect(tools[0].readOnly).toBe(true);
    const result = await client.callTool('echo', { text: 'hello' });
    expect(result).toEqual({ ok: true, output: 'echo:hello', error: undefined });
    expect(requests[0]).toBe('POST https://legacy.test/sse');
    expect(requests).toContain('GET https://legacy.test/sse');
    expect(requests.some((entry) => entry.startsWith('POST https://legacy.test/messages?session=abc123'))).toBe(true);
    client.close();
  });
});

describe('MCP tools in the agent loop', () => {
  const searchTool: ToolDefinition = {
    name: 'mcp__docs__search',
    description: '[MCP server: Docs] Search the docs',
    parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
  };
  const writeTool: ToolDefinition = {
    name: 'mcp__tracker__create_issue',
    description: '[MCP server: Tracker] Create an issue',
    parameters: { type: 'object', properties: { title: { type: 'string' } }, required: ['title'] },
  };

  function bridge() {
    const calls: Array<{ name: string; args: unknown }> = [];
    const mcp: AgentMcpBridge = {
      tools: () => [searchTool, writeTool],
      isDestructive: (name) => name === writeTool.name,
      title: (name) => (name === searchTool.name ? 'Docs · search' : 'Tracker · create_issue'),
      call: async (name, args) => {
        calls.push({ name, args });
        return { ok: true, output: `MCP result from ${name}` };
      },
    };
    return { mcp, calls };
  }

  it('offers MCP tools, asks approval for destructive ones and returns their output', async () => {
    const runtime = new MemoryRuntime();
    const { mcp, calls } = bridge();
    runtime.mcp = mcp;
    const { callModel, calls: modelCalls } = scriptedModel([
      { toolCalls: [{ name: writeTool.name, args: { title: 'Bug report' } }] },
      { text: 'Created the issue.' },
    ] as ScriptedResponse[]);
    const approvals: ApprovalRequest[] = [];
    const events: string[] = [];
    const result = await runAgentTurn({
      runtime,
      callModel,
      messages: [{ role: 'user', content: 'File a bug titled Bug report' }],
      mode: 'agent',
      autonomy: 'ask',
      requestApproval: async (info) => {
        approvals.push(info);
        return true;
      },
      onEvent: (event) => {
        events.push(event.type);
      },
    });
    expect(result.status).toBe('done');
    expect(modelCalls[0].tools.map((tool) => tool.name)).toEqual(expect.arrayContaining([searchTool.name, writeTool.name]));
    expect(modelCalls[0].messages[0].content).toContain('MCP tools available');
    expect(modelCalls[0].messages[0].content).toContain(writeTool.name);
    expect(approvals).toHaveLength(1);
    expect(approvals[0].destructive).toBe(true);
    expect(approvals[0].title).toBe('Tracker · create_issue');
    expect(approvals[0].reason).toContain('MCP tool');
    expect(calls).toEqual([{ name: writeTool.name, args: '{"title":"Bug report"}' }]);
    const toolMessage = result.messages.find((message) => message.role === 'tool');
    expect(toolMessage?.content).toBe(`MCP result from ${writeTool.name}`);
    expect(result.steps.map((step) => step.kind)).toEqual(['command']);
    expect(events).toContain('approval_request');
  });

  it('limits read-only modes to read-only MCP tools', async () => {
    const runtime = new MemoryRuntime();
    const { mcp, calls } = bridge();
    runtime.mcp = mcp;
    const { callModel, calls: modelCalls } = scriptedModel([
      { toolCalls: [{ name: searchTool.name, args: { query: 'auth' } }] },
      { toolCalls: [{ name: writeTool.name, args: { title: 'Should not run' } }] },
      { text: 'Done.' },
    ] as ScriptedResponse[]);
    const result = await runAgentTurn({
      runtime,
      callModel,
      messages: [{ role: 'user', content: 'Look up auth docs' }],
      mode: 'ask',
      autonomy: 'full-auto',
    });
    expect(result.status).toBe('done');
    expect(modelCalls[0].tools.map((tool) => tool.name)).toContain(searchTool.name);
    expect(modelCalls[0].tools.map((tool) => tool.name)).not.toContain(writeTool.name);
    expect(calls).toEqual([{ name: searchTool.name, args: '{"query":"auth"}' }]);
    const toolMessages = result.messages.filter((message) => message.role === 'tool');
    expect(toolMessages[0].content).toBe(`MCP result from ${searchTool.name}`);
    expect(toolMessages[1].content).toContain('not available in Ask mode');
    expect(result.steps[0].kind).toBe('inspect');
  });

  it('honors explicit MCP permissions and autonomous mode', () => {
    expect(resolvePermission(writeTool.name, { destructive: true, autonomy: 'ask' })).toBe('ask');
    expect(resolvePermission(writeTool.name, { destructive: true, autonomy: 'full-auto' })).toBe('allow');
    expect(resolvePermission(writeTool.name, { destructive: true, autonomy: 'full-auto', permissions: { [writeTool.name]: 'deny' } })).toBe('deny');
    expect(resolvePermission(searchTool.name, { destructive: false, autonomy: 'ask' })).toBe('allow');
  });
});
