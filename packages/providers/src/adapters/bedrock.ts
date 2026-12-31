/**
 * Amazon Bedrock adapter.
 *  - Model discovery: ListFoundationModels on bedrock.<region>.amazonaws.com (SigV4, service "bedrock").
 *  - Chat: Converse API on bedrock-runtime.<region>.amazonaws.com (SigV4, service "bedrock-runtime").
 *    Converse is used in non-streaming mode and its result is emitted as normalized events.
 */

import type {
  AdapterContext,
  InferenceRequest,
  ModelInfo,
  ProviderAdapter,
  ProviderCredential,
  StreamEvent,
  TokenUsage,
} from '@quantz/shared';
import { errorMessage } from '@quantz/shared';
import { buildModel } from '../capabilities';
import {
  asArray,
  asNumber,
  asRecord,
  asString,
  fetchJson,
  fetchOk,
  generateCallId,
  getFetch,
  guardStream,
  parseErrorMessage,
} from '../http';
import { PROVIDERS } from '../registry';
import { signAwsV4 } from '../sigv4';
import { upgradeModel } from '../think-tags';

const meta = PROVIDERS['amazon-bedrock'];

export interface AwsCredentials {
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string;
}

export function awsCredentials(cred: ProviderCredential): AwsCredentials {
  const region = cred.extra?.region?.trim() || 'us-east-1';
  const accessKeyId = cred.extra?.accessKeyId?.trim() || '';
  const secretAccessKey = cred.extra?.secretAccessKey || cred.secret || '';
  const sessionToken = cred.extra?.sessionToken?.trim() || undefined;
  if (!accessKeyId) throw new Error('Amazon Bedrock: Access key ID is missing (credential settings).');
  if (!secretAccessKey) throw new Error('Amazon Bedrock: Secret access key is missing (credential settings).');
  return { region, accessKeyId, secretAccessKey, sessionToken };
}

async function signedFetch(
  fetchFn: ReturnType<typeof getFetch>,
  cred: ProviderCredential,
  service: 'bedrock' | 'bedrock-runtime',
  method: 'GET' | 'POST',
  url: string,
  body?: string,
  signal?: AbortSignal,
) {
  const aws = awsCredentials(cred);
  const headers: Record<string, string> = { accept: 'application/json' };
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (cred.headers) Object.assign(headers, cred.headers);
  const signed = await signAwsV4({
    method,
    url,
    headers,
    body,
    region: aws.region,
    service,
    accessKeyId: aws.accessKeyId,
    secretAccessKey: aws.secretAccessKey,
    sessionToken: aws.sessionToken,
  });
  return fetchOk(fetchFn, { url, method, headers: signed, body, signal }, meta.label);
}

function parseDataUrl(url: string): { mediaType: string; data: string } | null {
  const match = /^data:([^;,]+);base64,(.*)$/s.exec(url);
  if (!match) return null;
  return { mediaType: match[1], data: match[2] };
}

async function listModels(cred: ProviderCredential, ctx: AdapterContext = {}): Promise<ModelInfo[]> {
  const aws = awsCredentials(cred);
  const fetchFn = getFetch(ctx);
  const url = `https://bedrock.${aws.region}.amazonaws.com/foundation-models`;
  const json = await fetchJson<unknown>(fetchFn, {
    url,
    method: 'GET',
    headers: await signAwsV4({ method: 'GET', url, headers: { accept: 'application/json' }, region: aws.region, service: 'bedrock', accessKeyId: aws.accessKeyId, secretAccessKey: aws.secretAccessKey, sessionToken: aws.sessionToken }),
  }, meta.label);

  const summaries = asArray(asRecord(json).modelSummaries);
  const models: ModelInfo[] = [];
  for (const row of summaries) {
    const raw = asRecord(row);
    const id = asString(raw.modelId);
    if (!id) continue;
    const outputs = asArray(raw.outputModalities).map(String);
    const inputs = asArray(raw.inputModalities).map(String);
    if (outputs.length && !outputs.includes('TEXT')) continue; // embeddings / image-only models
    if (/embed/i.test(id)) continue;
    const lifecycle = asRecord(raw.modelLifecycle);
    const providerName = asString(raw.providerName);
    const facts: { vision?: boolean } = {};
    if (inputs.includes('IMAGE')) facts.vision = true;
    const base = buildModel('amazon-bedrock', {
      id,
      name: asString(raw.modelName) || id,
      description: providerName || undefined,
      provider: Object.keys(facts).length ? facts : undefined,
      deprecated: lifecycle.status === 'LEGACY' ? true : undefined,
      raw,
    });
    models.push(upgradeModel(base, { tools: !/embed/i.test(id) }));
  }
  return models;
}

function buildConverseBody(request: InferenceRequest): Record<string, unknown> {
  const systemParts: string[] = [];
  if (request.system && request.system.trim()) systemParts.push(request.system.trim());
  const messages: Array<{ role: 'user' | 'assistant'; content: unknown[] }> = [];
  const push = (role: 'user' | 'assistant', content: unknown[]) => {
    if (!content.length) return;
    const last = messages[messages.length - 1];
    if (last && last.role === role) last.content.push(...content);
    else messages.push({ role, content: [...content] });
  };

  for (const m of request.messages) {
    if (m.role === 'system') {
      if (m.content.trim()) systemParts.push(m.content.trim());
      continue;
    }
    if (m.role === 'user') {
      const content: unknown[] = [];
      if (m.content) content.push({ text: m.content });
      for (const image of m.images ?? []) {
        const parsed = parseDataUrl(image);
        if (parsed) content.push({ image: { format: parsed.mediaType.split('/')[1] || 'png', source: { bytes: parsed.data } } });
      }
      if (!content.length) content.push({ text: '' });
      push('user', content);
      continue;
    }
    if (m.role === 'assistant') {
      const content: unknown[] = [];
      if (m.content) content.push({ text: m.content });
      for (const tc of m.toolCalls ?? []) {
        let input: Record<string, unknown> = {};
        try {
          input = asRecord(JSON.parse(tc.arguments || '{}'));
        } catch {
          input = {};
        }
        content.push({ toolUse: { toolUseId: tc.id, name: tc.name, input } });
      }
      if (content.length) push('assistant', content);
      continue;
    }
    if (m.role === 'tool') {
      push('user', [{ toolResult: { toolUseId: m.toolCallId ?? '', content: [{ text: m.content || '(no output)' }], status: 'success' } }]);
    }
  }

  const body: Record<string, unknown> = { messages };
  if (systemParts.length) body.system = systemParts.map((text) => ({ text }));

  const inferenceConfig: Record<string, unknown> = {};
  if (request.temperature !== undefined) inferenceConfig.temperature = request.temperature;
  if (request.topP !== undefined) inferenceConfig.topP = request.topP;
  if (request.maxTokens !== undefined && request.maxTokens > 0) inferenceConfig.maxTokens = request.maxTokens;
  if (request.stop && request.stop.length) inferenceConfig.stopSequences = request.stop;
  if (Object.keys(inferenceConfig).length) body.inferenceConfig = inferenceConfig;

  if (request.tools && request.tools.length && request.toolChoice !== 'none') {
    const toolConfig: Record<string, unknown> = {
      tools: request.tools.map((t) => ({
        toolSpec: { name: t.name, description: t.description, inputSchema: { json: t.parameters } },
      })),
    };
    if (request.toolChoice === 'required') toolConfig.toolChoice = { any: {} };
    else if (request.toolChoice === 'auto') toolConfig.toolChoice = { auto: {} };
    else if (request.toolChoice && typeof request.toolChoice === 'object') toolConfig.toolChoice = { tool: { name: request.toolChoice.name } };
    body.toolConfig = toolConfig;
  }
  return body;
}

/** Map a Converse API response onto normalized events. */
export function* mapConverseResponse(json: unknown): Generator<StreamEvent> {
  const obj = asRecord(json);
  // Error responses from the Converse API have no `output` and carry `message`/`Message`.
  if (!obj.output && (obj.error || obj.message || obj.Message)) {
    const message = asString(obj.message) || asString(obj.Message) || parseErrorMessage(JSON.stringify(json), 'request failed');
    yield { type: 'error', message: `Amazon Bedrock: ${message}`, retryable: false };
    return;
  }
  const outputMessage = asRecord(asRecord(obj.output).message);
  let toolIndex = 0;
  for (const blockRaw of asArray(outputMessage.content)) {
    const block = asRecord(blockRaw);
    const text = asString(block.text);
    if (text) yield { type: 'text', delta: text };
    const reasoningText = asRecord(asRecord(block.reasoningContent).reasoningText);
    if (asString(reasoningText.text)) yield { type: 'reasoning', delta: asString(reasoningText.text) };
    const toolUse = asRecord(block.toolUse);
    if (Object.keys(toolUse).length) {
      const index = toolIndex++;
      const name = asString(toolUse.name) || 'tool';
      yield { type: 'tool_call_start', index, id: asString(toolUse.toolUseId) || generateCallId(index, name), name };
      yield { type: 'tool_call_delta', index, argumentsDelta: JSON.stringify(toolUse.input ?? {}) };
      yield { type: 'tool_call_end', index };
    }
  }
  const usage = asRecord(obj.usage);
  const input = asNumber(usage.inputTokens);
  const output = asNumber(usage.outputTokens);
  if (input !== undefined || output !== undefined) {
    const u: TokenUsage = { inputTokens: input ?? 0, outputTokens: output ?? 0 };
    u.totalTokens = asNumber(usage.totalTokens) ?? u.inputTokens + u.outputTokens;
    yield { type: 'usage', usage: u };
  }
  yield { type: 'done', finishReason: asString(obj.stopReason) || undefined };
}

async function testConnection(cred: ProviderCredential, ctx: AdapterContext = {}): Promise<{ ok: boolean; message: string; latencyMs: number; modelCount?: number }> {
  const started = Date.now();
  try {
    const models = await listModels(cred, ctx);
    return { ok: true, message: `Connected. ${models.length} foundation models available.`, latencyMs: Date.now() - started, modelCount: models.length };
  } catch (error) {
    return { ok: false, message: errorMessage(error), latencyMs: Date.now() - started };
  }
}

async function* streamBedrockEvents(cred: ProviderCredential, request: InferenceRequest, ctx: AdapterContext): AsyncGenerator<StreamEvent> {
  const aws = awsCredentials(cred);
  const fetchFn = getFetch(ctx);
  const url = `https://bedrock-runtime.${aws.region}.amazonaws.com/model/${encodeURIComponent(request.model)}/converse`;
  const body = JSON.stringify(buildConverseBody(request));
  const res = await signedFetch(fetchFn, cred, 'bedrock-runtime', 'POST', url, body, request.signal);
  const text = await res.text();
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(`${meta.label}: provider returned a non-JSON response (${text.slice(0, 120)})`);
  }
  yield* mapConverseResponse(json);
}

export const bedrockAdapter: ProviderAdapter = {
  meta,
  listModels,
  streamChat(cred, request, ctx = {}) {
    return guardStream(() => streamBedrockEvents(cred, request, ctx));
  },
  testConnection,
};
