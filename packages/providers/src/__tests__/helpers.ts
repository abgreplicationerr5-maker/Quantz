import type { HttpFetch, HttpRequest, HttpResponse, ProviderCredential, ProviderId, StreamEvent } from '@quantz/shared';

export interface MockReply {
  status?: number;
  statusText?: string;
  headers?: Record<string, string>;
  json?: unknown;
  text?: string;
  sse?: string | string[];
  error?: Error;
}

export type MockFetch = HttpFetch & { requests: HttpRequest[] };

/** Build an HttpFetch whose responses are defined by a handler. Records every request. */
export function createMockFetch(handler: (request: HttpRequest) => MockReply | Promise<MockReply>): MockFetch {
  const requests: HttpRequest[] = [];
  const fn = (async (request: HttpRequest): Promise<HttpResponse> => {
    requests.push(request);
    const reply = await handler(request);
    if (reply.error) throw reply.error;
    const status = reply.status ?? 200;
    const headers: Record<string, string> = {};
    for (const [key, value] of Object.entries(reply.headers ?? {})) headers[key.toLowerCase()] = value;

    let bodyText = '';
    let hasBody = false;
    if (reply.sse !== undefined) {
      bodyText = Array.isArray(reply.sse) ? reply.sse.join('') : reply.sse;
      headers['content-type'] ??= 'text/event-stream';
      hasBody = true;
    } else if (reply.json !== undefined) {
      bodyText = JSON.stringify(reply.json);
      headers['content-type'] ??= 'application/json';
      hasBody = true;
    } else if (reply.text !== undefined) {
      bodyText = reply.text;
      headers['content-type'] ??= 'text/plain';
      hasBody = true;
    }

    const bytes = new TextEncoder().encode(bodyText);
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        if (bytes.length) controller.enqueue(bytes);
        controller.close();
      },
    });
    let consumed = false;
    return {
      status,
      statusText: reply.statusText ?? (status >= 400 ? 'Error' : 'OK'),
      headers,
      body: hasBody ? stream : null,
      text: async () => {
        if (consumed) throw new Error('mock response body already consumed');
        consumed = true;
        return bodyText;
      },
    };
  }) as MockFetch;
  fn.requests = requests;
  return fn;
}

export function makeCredential(provider: ProviderId, overrides: Partial<ProviderCredential> = {}): ProviderCredential {
  return {
    id: `cred_${provider}`,
    provider,
    name: `${provider} test`,
    secret: 'test-secret',
    createdAt: 1700000000000,
    ...overrides,
  };
}

export async function collect(gen: AsyncGenerator<StreamEvent, void, unknown>): Promise<StreamEvent[]> {
  const events: StreamEvent[] = [];
  for await (const event of gen) events.push(event);
  return events;
}

export function sseLine(payload: unknown): string {
  return `data: ${typeof payload === 'string' ? payload : JSON.stringify(payload)}\n\n`;
}

export function parseBody(request: HttpRequest | undefined): Record<string, unknown> {
  if (!request?.body) throw new Error('Expected a request body');
  return JSON.parse(request.body) as Record<string, unknown>;
}
