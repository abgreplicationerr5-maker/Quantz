/** Server-Sent Events parser shared by all streaming adapters. */

export interface SSEMessage {
  event?: string;
  data: string;
  id?: string;
}

async function* iterateChunks(stream: ReadableStream<Uint8Array> | AsyncIterable<Uint8Array>): AsyncGenerator<Uint8Array> {
  if (typeof (stream as ReadableStream<Uint8Array>).getReader === 'function') {
    const reader = (stream as ReadableStream<Uint8Array>).getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value && value.byteLength) yield value;
      }
    } finally {
      try {
        reader.releaseLock();
      } catch {
        // The stream may already be closed.
      }
    }
  } else {
    for await (const chunk of stream as AsyncIterable<Uint8Array>) {
      if (chunk && chunk.byteLength) yield chunk;
    }
  }
}

/**
 * Parse a `text/event-stream` body into messages.
 * Handles CRLF/LF, multi-line `data:` fields, comments, `event:` and `id:` fields,
 * and chunk boundaries that split lines. `[DONE]` is yielded as ordinary data.
 */
export async function* parseSSE(
  stream: ReadableStream<Uint8Array> | AsyncIterable<Uint8Array>,
): AsyncGenerator<SSEMessage, void, unknown> {
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let dataLines: string[] = [];
  let eventName: string | undefined;
  let id: string | undefined;

  const dispatch = (): SSEMessage | null => {
    if (dataLines.length === 0) {
      eventName = undefined;
      id = undefined;
      return null;
    }
    const message: SSEMessage = { data: dataLines.join('\n') };
    if (eventName !== undefined) message.event = eventName;
    if (id !== undefined) message.id = id;
    dataLines = [];
    eventName = undefined;
    id = undefined;
    return message;
  };

  const processLine = (line: string): SSEMessage | null => {
    if (line === '') return dispatch();
    if (line.startsWith(':')) return null; // comment / heartbeat
    const colon = line.indexOf(':');
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? '' : line.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'data') dataLines.push(value);
    else if (field === 'event') eventName = value;
    else if (field === 'id') id = value;
    // `retry` and unknown fields are ignored.
    return null;
  };

  const handleText = function* (text: string): Generator<SSEMessage> {
    buffer += text;
    let start = 0;
    for (let i = 0; i < buffer.length; i++) {
      const ch = buffer[i];
      if (ch === '\n' || ch === '\r') {
        const line = buffer.slice(start, i);
        if (ch === '\r' && buffer[i + 1] === '\n') i++;
        start = i + 1;
        const msg = processLine(line);
        if (msg) yield msg;
      }
    }
    buffer = buffer.slice(start);
  };

  for await (const chunk of iterateChunks(stream)) {
    const text = decoder.decode(chunk, { stream: true });
    yield* handleText(text);
  }
  const tail = decoder.decode();
  if (tail) yield* handleText(tail);
  if (buffer.length) {
    const msg = processLine(buffer);
    buffer = '';
    if (msg) yield msg;
  }
  const last = dispatch();
  if (last) yield last;
}

/** Build a ReadableStream from a full text body. Useful for tests and non-network sources. */
export function streamFromString(text: string, chunkSize?: number): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  const bytes = encoder.encode(text);
  const size = chunkSize && chunkSize > 0 ? chunkSize : bytes.length || 1;
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (let i = 0; i < bytes.length; i += size) {
        controller.enqueue(bytes.slice(i, i + size));
      }
      controller.close();
    },
  });
}

/** Extract all `data:` payloads from a complete SSE body (used for non-stream fallbacks/tests). */
export function sseDataFromText(text: string): string[] {
  const out: string[] = [];
  for (const block of text.split(/\r?\n\r?\n/)) {
    const data = block
      .split(/\r?\n/)
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).replace(/^ /, ''))
      .join('\n');
    if (data) out.push(data);
  }
  return out;
}
