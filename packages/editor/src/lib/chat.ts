import type {
  Attachment,
  ChatMessage,
  ContextRef,
  Conversation,
  InferenceRequest,
  ProviderMessage,
  StreamEvent,
  TokenUsage,
  ToolDefinition,
  UsageRecord,
} from '@quantz/shared';
import { uid, truncate } from '@quantz/shared';
import { createAdapter } from '@quantz/providers';
import type { ProviderAdapter } from '@quantz/providers';
import { streamAiHordeChat, streamCustomEndpointChat, streamGradioChat, streamPuterChat } from '@quantz/ai';
import type { FreeRequestStatus } from '@quantz/ai';
import { createModelSummarizer, parseReferences, runAgentTurn, stripReferences } from '@quantz/agent';
import type { AgentEvent, ApprovalRequest, ModelCaller } from '@quantz/agent';
import type { WorkerClient } from '@quantz/environments';
import type { InferChatParams } from '@quantz/shared';
import { QZ, activeWorker, requireFs } from './context';
import { getCredential, refreshModels, loadLocalModel, refreshLocalModels } from './credentials';
import { createAgentRuntime, runtimePlatform } from './agent-runtime';
import { ensureMcpReady } from './mcp-runtime';
import { getEditorSelection } from './selection';
import { getTerminalBuffer } from './environments';
import { gitDiff, gitStatus } from './environments';
import { codebaseContext, getIndex, loadProjectRules } from './workspace';
import { deleteCloudConversation, syncConversation } from './auth';
import { idbDel, idbSet } from './storage';
import { useAppStore } from '../state/app-store';
import { useChatStore } from '../state/chat-store';
import { useEnvStore } from '../state/env-store';

/* ------------------------------------------------------------------ */
/* Errors                                                              */
/* ------------------------------------------------------------------ */

export type SetupAction = 'models' | 'connect' | 'settings';

export class ChatSetupError extends Error {
  action?: SetupAction;
  constructor(message: string, action?: SetupAction) {
    super(message);
    this.name = 'ChatSetupError';
    this.action = action;
  }
}

/* ------------------------------------------------------------------ */
/* Caller construction                                                 */
/* ------------------------------------------------------------------ */

export interface CallerInfo {
  caller: ModelCaller;
  providerKey: string;
  providerLabel: string;
  modelId: string;
  modelName: string;
  category: 'cloud' | 'local';
  mode: string;
  supportsTools: boolean;
  supportsVision: boolean;
  priceIn?: number;
  priceOut?: number;
}

function statusText(status: FreeRequestStatus): string | null {
  switch (status.phase) {
    case 'connecting':
      return 'Connecting…';
    case 'queued':
      return status.position != null ? `Queued (position ${status.position})…` : status.message ?? 'Queued…';
    case 'generating':
      return 'Generating…';
    default:
      return null;
  }
}

function setStreamStatus(text: string | null) {
  useChatStore.getState().setStreaming({ streamStatus: text });
}

function adapterFor(provider: Parameters<typeof createAdapter>[0]): { adapter: ProviderAdapter; label: string } {
  const adapter = createAdapter(provider);
  const meta = adapter.meta as { label?: string; name?: string };
  return { adapter, label: meta.label ?? meta.name ?? provider };
}

async function buildApiKeyCaller(): Promise<CallerInfo> {
  const chat = useChatStore.getState();
  const cred = getCredential();
  if (!cred) throw new ChatSetupError('API Key Mode needs a provider key. Open Models & keys to add one.', 'models');
  let modelId = chat.selectedModel?.provider === cred.provider ? chat.selectedModel.model : null;
  if (!modelId) {
    const entry = chat.catalog[cred.id];
    if (!entry || entry.models.length === 0) await refreshModels(cred.id);
    const refreshed = useChatStore.getState();
    const models = refreshed.catalog[cred.id]?.models ?? [];
    modelId = refreshed.selectedModel?.provider === cred.provider ? refreshed.selectedModel.model : models.find((m) => !m.deprecated)?.id ?? models[0]?.id ?? null;
    if (modelId) refreshed.setSelectedModel({ provider: cred.provider, model: modelId });
  }
  if (!modelId) {
    const err = useChatStore.getState().catalog[cred.id]?.error;
    throw new ChatSetupError(err ? `Could not load models: ${err}` : 'No model is available for this provider. Pick one in the model picker.', 'models');
  }
  const finalModel = modelId;
  const { adapter, label } = adapterFor(cred.provider);
  const modelInfo = useChatStore.getState().catalog[cred.id]?.models.find((m) => m.id === finalModel);
  const caps = modelInfo?.capabilities;
  const supportsTools = caps?.tools ?? true;
  const supportsVision = caps?.vision ?? false;
  const settings = useAppStore.getState().settings;
  const caller: ModelCaller = async function* (messages, tools, sig) {
    const useTools = tools.length > 0 && supportsTools;
    const req: InferenceRequest = {
      model: finalModel,
      messages,
      stream: true,
      tools: useTools ? tools : undefined,
      toolChoice: useTools ? 'auto' : undefined,
      temperature: settings.temperature,
      maxTokens: settings.maxTokens > 0 ? settings.maxTokens : undefined,
      reasoningEffort: settings.reasoningEffort === 'none' ? undefined : settings.reasoningEffort,
    };
    req.signal = sig;
    yield* adapter.streamChat(cred, req, { fetch: QZ.aiHttp });
  };
  return {
    caller,
    providerKey: cred.provider,
    providerLabel: label,
    modelId: finalModel,
    modelName: modelInfo?.name ?? finalModel,
    category: 'cloud',
    mode: 'API Key Mode',
    supportsTools,
    supportsVision,
    priceIn: caps?.inputCostPerMTok,
    priceOut: caps?.outputCostPerMTok,
  };
}

function buildFreeCaller(): CallerInfo {
  const chat = useChatStore.getState();
  const kind = chat.freeKind;
  const onStatus = (s: FreeRequestStatus) => setStreamStatus(statusText(s));
  if (kind === 'aihorde') {
    const modelId = chat.freeModel;
    if (!modelId) throw new ChatSetupError('Pick an AI Horde model in the model picker. The list loads from aihorde.net.', 'models');
    const info = chat.freeModels.find((m) => m.id === modelId);
    const supportsTools = info?.capabilities.tools ?? false;
    const caller: ModelCaller = async function* (messages, tools, sig) {
      const useTools = tools.length > 0 && supportsTools;
      const req: InferenceRequest = {
        model: modelId,
        messages,
        stream: true,
        tools: useTools ? tools : undefined,
        toolChoice: useTools ? 'auto' : undefined,
        maxTokens: Math.min(useAppStore.getState().settings.maxTokens || 2048, 4096),
      };
      yield* streamAiHordeChat(req, { signal: sig, onStatus });
    };
    return {
      caller,
      providerKey: 'free:aihorde',
      providerLabel: 'AI Horde',
      modelId,
      modelName: info?.name ?? modelId,
      category: 'cloud',
      mode: 'Free API',
      supportsTools,
      supportsVision: info?.capabilities.vision ?? false,
    };
  }
  if (kind === 'gradio') {
    const ref = chat.freeSpaceInfo?.reference ?? chat.freeModels[0]?.name ?? chat.freeSpaceUrl.trim();
    if (!ref) throw new ChatSetupError('Set the Hugging Face Space URL in Free API settings and load its endpoint.', 'settings');
    const caller: ModelCaller = async function* (messages, _tools, sig) {
      yield* streamGradioChat(ref, { model: 'gradio', messages, stream: true }, { signal: sig, onStatus });
    };
    return {
      caller,
      providerKey: 'free:gradio',
      providerLabel: 'Gradio Space',
      modelId: ref,
      modelName: ref,
      category: 'cloud',
      mode: 'Free API',
      supportsTools: false,
      supportsVision: false,
    };
  }
  if (kind === 'custom') {
    const modelId = chat.freeModel && chat.freeModel !== 'default' ? chat.freeModel : chat.freeEndpoint.modelId;
    if (!chat.freeEndpoint.url.trim()) throw new ChatSetupError('Set the endpoint URL in Free API settings, then discover its models.', 'settings');
    const config = { ...chat.freeEndpoint, modelId: modelId || chat.freeEndpoint.modelId };
    const info = chat.freeModels.find((m) => m.id === modelId);
    const supportsTools = info?.capabilities.tools ?? true;
    const supportsVision = info?.capabilities.vision ?? false;
    const caller: ModelCaller = async function* (messages, tools, sig) {
      const useTools = tools.length > 0 && supportsTools;
      const req: InferenceRequest = {
        model: config.modelId,
        messages,
        stream: config.streaming,
        tools: useTools ? tools : undefined,
        toolChoice: useTools ? 'auto' : undefined,
        temperature: useAppStore.getState().settings.temperature,
      };
      yield* streamCustomEndpointChat(config, req, { signal: sig, onStatus });
    };
    return {
      caller,
      providerKey: 'free:custom',
      providerLabel: 'Custom Free Endpoint',
      modelId: config.modelId || 'default',
      modelName: info?.name ?? chat.freeEndpoint.name ?? config.modelId ?? 'Custom endpoint',
      category: 'cloud',
      mode: 'Free API',
      supportsTools,
      supportsVision,
    };
  }
  // Puter
  const caller: ModelCaller = async function* (messages, _tools, sig) {
    yield* streamPuterChat({ model: 'puter', messages, stream: true, temperature: useAppStore.getState().settings.temperature }, { signal: sig, onStatus });
  };
  return {
    caller,
    providerKey: 'free:puter',
    providerLabel: 'Puter',
    modelId: 'puter',
    modelName: 'Puter account models',
    category: 'cloud',
    mode: 'Free API',
    supportsTools: false,
    supportsVision: false,
  };
}

/** Stream one worker-side inference request as normalized StreamEvents. */
function workerInferCaller(client: WorkerClient, modelId: string, signal?: AbortSignal): ModelCaller {
  return async function* (messages, tools) {
    const requestId = uid('inf');
    const queue: StreamEvent[] = [];
    let finished = false;
    let toolIndex = 0;
    const offs = [
      client.on('infer.delta', (e) => {
        if (e.requestId === requestId) queue.push({ type: 'text', delta: e.delta });
      }),
      client.on('infer.reasoning', (e) => {
        if (e.requestId === requestId) queue.push({ type: 'reasoning', delta: e.delta });
      }),
      client.on('infer.tool_call', (e) => {
        if (e.requestId !== requestId) return;
        const index = toolIndex++;
        queue.push({ type: 'tool_call_start', index, id: e.call.id, name: e.call.name });
        queue.push({ type: 'tool_call_delta', index, argumentsDelta: e.call.arguments });
        queue.push({ type: 'tool_call_end', index });
      }),
      client.on('infer.usage', (e) => {
        if (e.requestId === requestId) queue.push({ type: 'usage', usage: e.usage });
      }),
      client.on('infer.done', (e) => {
        if (e.requestId !== requestId) {
          return;
        }
        queue.push({ type: 'done', finishReason: e.finishReason });
        finished = true;
      }),
      client.on('infer.error', (e) => {
        if (e.requestId !== requestId) return;
        queue.push({ type: 'error', message: e.message, status: e.status });
        finished = true;
      }),
    ];
    let disconnected = false;
    const offStatus = client.onStatus((s) => {
      if (s === 'disconnected' && !finished) {
        queue.push({ type: 'error', message: 'The environment disconnected during generation.' });
        finished = true;
        disconnected = true;
      }
    });
    const onAbort = () => {
      client.request('infer.cancel', { requestId }).catch(() => undefined);
      queue.push({ type: 'done', finishReason: 'aborted' });
      finished = true;
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    const settings = useAppStore.getState().settings;
    const params: Omit<InferChatParams, 'requestId'> = {
      modelId,
      messages,
      temperature: settings.temperature,
      maxTokens: settings.maxTokens > 0 ? Math.min(settings.maxTokens, 8192) : undefined,
      tools: tools.length ? tools : undefined,
      toolChoice: tools.length ? 'auto' : undefined,
    };
    try {
      await client.request('infer.chat', { ...params, requestId });
      if (!signal?.aborted) setStreamStatus('Generating…');
      for (;;) {
        if (queue.length) {
          const ev = queue.shift()!;
          const terminal = ev.type === 'done' || ev.type === 'error';
          if (!(ev.type === 'done' && signal?.aborted && !disconnected)) yield ev;
          else if (terminal) yield ev;
          else yield ev;
          if (finished && queue.length === 0) break;
          continue;
        }
        if (finished) break;
        await new Promise((r) => setTimeout(r, 12));
      }
      if (signal?.aborted) {
        // Ensure the loop sees an aborted signal; nothing more to yield.
      }
    } catch (error) {
      yield { type: 'error', message: error instanceof Error ? error.message : 'Worker inference failed' };
    } finally {
      for (const off of offs) off();
      offStatus();
      signal?.removeEventListener('abort', onAbort);
    }
  };
}

async function buildWorkerCaller(localCategory: boolean): Promise<CallerInfo> {
  const chat = useChatStore.getState();
  const worker = activeWorker();
  if (!worker) throw new ChatSetupError('Connect an environment to run inference inside it. Open Cloud → Connect environment.', 'connect');
  // Refresh the model list from the environment.
  await refreshLocalModels().catch(() => false);
  const store = useChatStore.getState();
  let model = store.localModels.find((m) => m.id === store.activeLocalModelId) ?? store.localModels.find((m) => m.loaded) ?? null;
  if (!model) {
    const downloaded = store.localModels.find((m) => m.status === 'downloaded');
    if (downloaded) {
      setStreamStatus(`Loading ${downloaded.displayName}…`);
      try {
        await loadLocalModel(downloaded.id);
        model = useChatStore.getState().localModels.find((m) => m.id === downloaded.id) ?? downloaded;
      } finally {
        setStreamStatus(null);
      }
    }
  }
  if (!model) throw new ChatSetupError('No local model is downloaded on this environment. Open Models → Local models to download one.', 'models');
  if (model.status !== 'downloaded' || !model.loaded) {
    setStreamStatus(`Loading ${model.displayName}…`);
    try {
      await loadLocalModel(model.id);
    } catch (error) {
      throw new ChatSetupError(`Could not load ${model.displayName}: ${error instanceof Error ? error.message : 'unknown error'}`, 'models');
    } finally {
      setStreamStatus(null);
    }
  }
  const client = worker.client;
  const caller = workerInferCaller(client, model.id);
  return {
    caller,
    providerKey: `local:${worker.env.id}`,
    providerLabel: localCategory ? `Local AI · ${worker.env.name}` : `Cloud Environment · ${worker.env.name}`,
    modelId: model.id,
    modelName: model.displayName,
    category: localCategory ? 'local' : 'cloud',
    mode: localCategory ? 'Local AI Model' : 'Cloud Environment',
    supportsTools: true,
    supportsVision: false,
  };
}

/** Resolve the active AI mode into a streaming model caller. */
export async function buildCaller(): Promise<CallerInfo> {
  const sel = useChatStore.getState().aiSelection;
  if (sel.category === 'local') return buildWorkerCaller(true);
  if (sel.cloudMode === 'Cloud Environment') return buildWorkerCaller(false);
  if (sel.cloudMode === 'Free API') return buildFreeCaller();
  return buildApiKeyCaller();
}

export function describeActiveMode(): string {
  const sel = useChatStore.getState().aiSelection;
  return sel.category === 'local' ? sel.localMode : sel.cloudMode;
}

/* ------------------------------------------------------------------ */
/* Message composition                                                 */
/* ------------------------------------------------------------------ */

function composeUserContent(msg: ChatMessage, supportsVision = true): string {
  const parts: string[] = [];
  if (msg.contextRefs?.length) {
    const blocks = msg.contextRefs
      .filter((r) => r.content && r.content.trim())
      .map((r) => `<context kind="${r.kind}" ref="${r.value || r.label}">\n${r.content}\n</context>`);
    if (blocks.length) parts.push(`Context included with this message:\n${blocks.join('\n')}`);
  }
  if (msg.attachments?.length) {
    for (const att of msg.attachments) {
      if (att.kind === 'image') {
        parts.push(supportsVision ? `[Image attached: ${att.name}]` : `[Image attached: ${att.name} — the active model does not accept images, so it was not sent.]`);
      } else if (att.text != null) {
        parts.push(`<attachment name="${att.name}">\n${truncate(att.text, 30000, '\n… [truncated]')}\n</attachment>`);
      }
    }
  }
  parts.push(msg.content);
  return parts.join('\n\n');
}

function toProviderMessages(messages: ChatMessage[], supportsVision = true): ProviderMessage[] {
  const out: ProviderMessage[] = [];
  for (const m of messages) {
    if (m.role === 'user') {
      const pm: ProviderMessage = { role: 'user', content: composeUserContent(m, supportsVision) };
      const images = (m.attachments ?? []).filter((a) => a.kind === 'image' && a.dataUrl).map((a) => a.dataUrl as string);
      if (images.length && supportsVision) pm.images = images;
      out.push(pm);
    } else if (m.role === 'assistant' && m.content.trim() && !m.pending) {
      out.push({ role: 'assistant', content: m.content });
    }
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Context references                                                  */
/* ------------------------------------------------------------------ */

const MAX_REF_TOKENS = 6000;
const MAX_CONTEXT_TOKENS = 24_000;

function refLabel(kind: ContextRef['kind'], value: string): string {
  if (!value) return kind;
  if (kind === 'file' || kind === 'folder') return value.split('/').pop() || value;
  return value;
}

async function resolveRefContent(ref: ContextRef, query: string): Promise<ContextRef> {
  const fs = requireFs;
  let content = ref.content ?? '';
  const value = ref.value.trim();
  try {
    switch (ref.kind) {
      case 'file': {
        if (!value) throw new Error('No file path given. Use @file:path/to/file.');
        const { text } = await import('./fs').then((m) => m.readTextFileSafe(requireFs(), value, 128 * 1024));
        content = `File: ${value}\n\`\`\`\n${text}\n\`\`\``;
        break;
      }
      case 'folder': {
        const dir = value || '';
        const lines: string[] = [];
        const walk = async (d: string, depth: number): Promise<void> => {
          if (lines.length >= 300) return;
          const entries = await requireFs().list(d).catch(() => []);
          for (const e of entries) {
            if (lines.length >= 300) return;
            lines.push(e.path + (e.type === 'dir' ? '/' : ''));
            if (e.type === 'dir' && depth < 3) await walk(e.path, depth + 1);
          }
        };
        await walk(dir, 1);
        content = `Folder listing: ${dir || '.'}\n${lines.join('\n') || '(empty)'}`;
        break;
      }
      case 'selection': {
        const sel = getEditorSelection();
        content = sel?.text ? `Selection from ${sel.path} (lines ${sel.startLine}–${sel.endLine}):\n\`\`\`\n${sel.text}\n\`\`\`` : '(No editor text is selected.)';
        break;
      }
      case 'terminal': {
        const buf = getTerminalBuffer();
        content = buf ? `Recent terminal output:\n\`\`\`\n${buf.slice(-6000)}\n\`\`\`` : '(No terminal output is available yet. Open a terminal and run a command first.)';
        break;
      }
      case 'git': {
        try {
          const status = await gitStatus();
          const [unstaged, staged] = await Promise.all([gitDiff({}), gitDiff({ staged: true })]);
          const changes = status.changes.map((c) => `${c.staged ? 'staged' : 'unstaged'} ${c.status} ${c.path}`).join('\n') || '(clean)';
          content = `Git branch: ${status.branch}${status.upstream ? ` → ${status.upstream}` : ''} (ahead ${status.ahead}, behind ${status.behind})\nChanges:\n${changes}\n\nDiff:\n${truncate(`${unstaged.diff}\n${staged.diff}`.trim() || '(no diff)', 12000, '\n… [truncated]')}`;
        } catch (error) {
          content = `(Git is not available: ${error instanceof Error ? error.message : 'unknown error'})`;
        }
        break;
      }
      case 'problems': {
        const problems = useAppStore.getState().problems;
        content = problems.length
          ? `Problems (${problems.length}):\n${problems.slice(0, 80).map((p) => `${p.path}:${p.line}:${p.column} [${p.severity}] ${p.message}`).join('\n')}`
          : '(No problems are reported by the editor.)';
        break;
      }
      case 'codebase': {
        const q = value || stripReferences(query).trim();
        if (!getIndex()) await import('./workspace').then((m) => m.buildIndex()).catch(() => undefined);
        const hits = codebaseContext(q, 5000, 6);
        content = hits.length ? hits.map((h) => `File: ${h.path}\n\`\`\`\n${h.content}\n\`\`\``).join('\n\n') : '(No indexed files matched. Open a project folder so Quantz can index it.)';
        break;
      }
      case 'docs':
      case 'web': {
        const runtime = createAgentRuntime();
        const q = value || stripReferences(query).trim();
        if (!q) throw new Error('Add a search query, for example @web:react useEffect cleanup.');
        content = await runtime.fetchDocs!(q);
        break;
      }
      default:
        content = ref.content ?? '';
    }
  } catch (error) {
    content = `(Could not include @${ref.kind}${value ? `:${value}` : ''}: ${error instanceof Error ? error.message : 'unknown error'})`;
  }
  const limited = truncate(content, MAX_REF_TOKENS * 4, '\n… [truncated to fit context budget]');
  return { ...ref, content: limited, size: limited.length };
}

/** Resolve explicit chips + @mentions in the message text into context blocks within the token budget. */
export async function resolveContextRefs(text: string, existing: ContextRef[]): Promise<ContextRef[]> {
  const mentions = parseReferences(text);
  const list: ContextRef[] = [];
  const seen = new Set<string>();
  const add = (kind: ContextRef['kind'], value: string, content?: string) => {
    const key = `${kind}\u0000${value}`;
    if (seen.has(key)) return;
    seen.add(key);
    list.push({ kind, value, label: refLabel(kind, value), content });
  };
  for (const r of existing) add(r.kind, r.value, r.content);
  for (const m of mentions) add(m.kind, m.value);
  const resolved: ContextRef[] = [];
  let usedTokens = 0;
  for (const ref of list) {
    if (!ref.content || ref.content.startsWith('(No editor text is selected') || ref.kind === 'file' || ref.kind === 'folder' || ref.kind === 'git' || ref.kind === 'problems' || ref.kind === 'codebase' || ref.kind === 'web' || ref.kind === 'docs' || ref.kind === 'terminal' || ref.kind === 'selection') {
      const done = await resolveRefContent(ref, text);
      const tokens = Math.ceil((done.content?.length ?? 0) / 4);
      if (usedTokens + tokens > MAX_CONTEXT_TOKENS) {
        const remaining = Math.max(0, MAX_CONTEXT_TOKENS - usedTokens);
        if (remaining < 200) {
          resolved.push({ ...done, content: undefined, label: `${done.label} (not included — context budget full)` });
          continue;
        }
        done.content = truncate(done.content ?? '', remaining * 4, '\n… [truncated to fit context budget]');
        usedTokens = MAX_CONTEXT_TOKENS;
      } else {
        usedTokens += tokens;
      }
      resolved.push(done);
    } else {
      resolved.push(ref);
    }
  }
  return resolved;
}

function filesInContext(refs: ContextRef[] | undefined): string[] {
  return (refs ?? []).filter((r) => r.kind === 'file' && r.value).map((r) => r.value);
}

/* ------------------------------------------------------------------ */
/* Conversations                                                       */
/* ------------------------------------------------------------------ */

const CONV_PREFIX = 'conv:';

export function saveConversation(conv: Conversation): void {
  void idbSet('kv', `${CONV_PREFIX}${conv.id}`, conv).catch(() => undefined);
  const all = useChatStore.getState().conversations;
  void idbSet('kv', 'conversations', all.some((c) => c.id === conv.id) ? all : [conv, ...all]).catch(() => undefined);
  syncConversation(conv);
}

export async function deleteConversation(id: string): Promise<void> {
  idbDel('kv', `${CONV_PREFIX}${id}`).catch(() => undefined);
  deleteCloudConversation(id);
  const chat = useChatStore.getState();
  chat.deleteConversation(id);
  if (chat.activeConversationId === id) {
    const next = useChatStore.getState().conversations[0] ?? null;
    useChatStore.getState().setActiveConversation(next?.id ?? null);
  }
}

export function startNewConversation(): Conversation {
  const chat = useChatStore.getState();
  const conv = chat.newConversation({ workspaceId: useEnvStore.getState().activeEnvironmentId });
  chat.setActiveConversation(conv.id);
  saveConversation(conv);
  return conv;
}

export function branchConversation(messageId: string): Conversation | null {
  const chat = useChatStore.getState();
  const src = chat.conversations.find((c) => c.id === chat.activeConversationId);
  if (!src) return null;
  const idx = src.messages.findIndex((m) => m.id === messageId);
  if (idx < 0) return null;
  const conv = chat.newConversation({
    title: `${src.title} (branch)`,
    parentId: src.id,
    branchOfMessageId: messageId,
    messages: src.messages.slice(0, idx + 1).map((m) => ({ ...m })),
    workspaceId: src.workspaceId ?? useEnvStore.getState().activeEnvironmentId,
  });
  chat.setActiveConversation(conv.id);
  saveConversation(conv);
  return conv;
}

function titleFrom(text: string): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return 'New conversation';
  return clean.length > 56 ? `${clean.slice(0, 55)}…` : clean;
}

/* ------------------------------------------------------------------ */
/* Streaming state                                                     */
/* ------------------------------------------------------------------ */

let activeAbort: AbortController | null = null;

export function stopStreaming(): void {
  const chat = useChatStore.getState();
  if (chat.pendingApproval) chat.resolveApproval(false);
  activeAbort?.abort();
}

function addUsageRecord(info: CallerInfo, usage: TokenUsage, conversationId?: string): void {
  const inputTokens = usage.inputTokens ?? 0;
  const outputTokens = usage.outputTokens ?? 0;
  if (inputTokens === 0 && outputTokens === 0) return;
  let costUsd: number | undefined;
  if (info.priceIn != null || info.priceOut != null) {
    costUsd = ((info.priceIn ?? 0) * inputTokens + (info.priceOut ?? 0) * outputTokens) / 1_000_000;
  }
  const record: UsageRecord = {
    id: uid('use'),
    timestamp: Date.now(),
    provider: info.providerKey,
    model: info.modelId,
    mode: info.mode,
    inputTokens,
    outputTokens,
    costUsd,
    conversationId,
  };
  useChatStore.getState().addUsage(record);
}

function recordModelUse(info: CallerInfo): void {
  const key = `${info.providerKey}::${info.modelId}`;
  const chat = useChatStore.getState();
  if (info.category === 'cloud' && info.mode === 'API Key Mode') chat.pushRecent(key);
}

/** Record usage for a completed model call made outside sendMessage (inline edit, completion). */
export function recordCallUsage(info: CallerInfo, usage?: TokenUsage, conversationId?: string): void {
  if (usage && (usage.inputTokens || usage.outputTokens)) addUsageRecord(info, usage, conversationId);
  recordModelUse(info);
}

/* ------------------------------------------------------------------ */
/* Sending messages                                                    */
/* ------------------------------------------------------------------ */

export interface SendOptions {
  text?: string;
  attachments?: Attachment[];
  conversationId?: string | null;
  regenerate?: boolean;
}

export async function sendMessage(opts: SendOptions = {}): Promise<void> {
  const chat = useChatStore.getState();
  if (chat.isStreaming || chat.agentRunning) return;
  const settings = useAppStore.getState().settings;
  if (settings.spendingLimitUsd != null && settings.spendingLimitUsd > 0 && (chat.usageTotals.costUsd ?? 0) >= settings.spendingLimitUsd) {
    const ev = new ChatSetupError(`Spending limit reached ($${settings.spendingLimitUsd.toFixed(2)}). Raise it in Settings → AI & Models.`, 'settings');
    showSetupError(ev);
    return;
  }

  let conv = chat.conversations.find((c) => c.id === (opts.conversationId ?? chat.activeConversationId)) ?? null;
  const isRegenerate = Boolean(opts.regenerate);
  let userMessage: ChatMessage | null = null;

  if (isRegenerate) {
    if (!conv) return;
    const lastUserIdx = [...conv.messages].reverse().findIndex((m) => m.role === 'user');
    if (lastUserIdx < 0) return;
    const idx = conv.messages.length - 1 - lastUserIdx;
    userMessage = conv.messages[idx];
    // Remove everything after the last user message.
    const trailing = conv.messages.slice(idx + 1).map((m) => m.id);
    if (trailing.length) {
      useChatStore.getState().removeMessagesFrom(conv.id, trailing[0]);
      conv = useChatStore.getState().conversations.find((c) => c.id === conv!.id) ?? conv;
    }
  } else {
    const typed = (opts.text ?? useChatStore.getState().draft).trim();
    const attachments = opts.attachments ?? useChatStore.getState().attachments;
    if (!typed && attachments.length === 0) return;
    const chipRefs = opts.text ? [] : [...useChatStore.getState().contextRefs];
    const refs = await resolveContextRefs(typed, chipRefs);
    userMessage = {
      id: uid('msg'),
      role: 'user',
      content: typed || '(attachments only)',
      createdAt: Date.now(),
      attachments: attachments.length ? attachments.map((a) => ({ ...a })) : undefined,
      contextRefs: refs.length ? refs : undefined,
    };
    if (!conv) {
      conv = useChatStore.getState().newConversation({ workspaceId: useEnvStore.getState().activeEnvironmentId });
      useChatStore.getState().setActiveConversation(conv.id);
    }
    const activeId = conv.id;
    useChatStore.getState().appendMessage(activeId, userMessage);
    if (conv.title === 'New conversation' || !conv.title) {
      const nextTitle = titleFrom(userMessage.content);
      // Re-read the conversation so the title update never overwrites the message appended above.
      const fresh = useChatStore.getState().conversations.find((c) => c.id === activeId) ?? conv;
      useChatStore.getState().upsertConversation({ ...fresh, title: nextTitle, updatedAt: Date.now() });
    }
    if (!opts.text) {
      const s = useChatStore.getState();
      s.setDraft('');
      for (const a of [...s.attachments]) s.removeAttachment(a.id);
      s.clearContextRefs();
    }
  }
  if (!conv || !userMessage) return;
  const conversationId = conv.id;

  const agentMode = useChatStore.getState().agentMode;
  const assistant: ChatMessage = {
    id: uid('msg'),
    role: 'assistant',
    content: '',
    createdAt: Date.now(),
    mode: agentMode,
    pending: true,
  };
  useChatStore.getState().appendMessage(conversationId, assistant);
  useChatStore.getState().setStreaming({ isStreaming: true, streamingConversationId: conversationId, streamingMessageId: assistant.id, streamStatus: null });
  useChatStore.getState().setAgentRunning(true, conversationId, assistant.id);

  const controller = new AbortController();
  activeAbort = controller;
  const signal = controller.signal;
  const patch = (p: Partial<ChatMessage>) => useChatStore.getState().updateMessage(conversationId, assistant.id, p);

  let info: CallerInfo | null = null;
  try {
    // Build history from the conversation including the new user message.
    const current = useChatStore.getState().conversations.find((c) => c.id === conversationId);
    const historyMessages = (current?.messages ?? []).filter((m) => m.id !== assistant.id);
    info = await buildCaller();
    patch({ model: info.modelId, provider: info.providerLabel, category: info.category });
    const history = toProviderMessages(historyMessages, info.supportsVision);
    if (!history.length) throw new ChatSetupError('Nothing to send.');

    const useAgentLoop = agentMode !== 'ask' && info.supportsTools;
    let finalText = '';
    let finalReasoning = '';
    let usage: TokenUsage | undefined;
    let steps: ChatMessage['steps'] = [];
    let errorMessage: string | undefined;
    let stopped = false;
    let notice: string | undefined;

    if (!useAgentLoop) {
      let text = '';
      let reasoning = '';
      for await (const ev of info.caller(history, [], signal)) {
        if (signal.aborted) break;
        if (ev.type === 'text') {
          text += ev.delta;
          patch({ content: text, reasoning: reasoning || undefined, pending: true });
        } else if (ev.type === 'reasoning') {
          reasoning += ev.delta;
          patch({ reasoning, pending: true });
        } else if (ev.type === 'usage') {
          usage = ev.usage;
        } else if (ev.type === 'error') {
          errorMessage = ev.message;
        }
      }
      if (agentMode !== 'ask' && !info.supportsTools) notice = `${info.modelName} does not support tool calls, so this reply used plain chat. Switch to a tool-capable model or use Ask mode.`;
      finalText = text;
      finalReasoning = reasoning;
      if (signal.aborted) stopped = true;
    } else {
      await ensureMcpReady().catch(() => undefined);
      const runtime = createAgentRuntime();
      const rules = await loadProjectRules().catch(() => '');
      const requestApproval = (req: ApprovalRequest) =>
        new Promise<boolean>((resolve) => {
          useChatStore.getState().setPendingApproval({ ...req, resolve } as ApprovalRequest);
        });
      let narration = '';
      let current = '';
      let reasoning = '';
      const upsertStep = (step: NonNullable<ChatMessage['steps']>[number]) => {
        const idx = steps!.findIndex((s) => s.id === step.id);
        if (idx >= 0) steps = steps!.map((s) => (s.id === step.id ? { ...s, ...step } : s));
        else steps = [...(steps ?? []), step];
      };
      const onEvent = async (ev: AgentEvent) => {
        switch (ev.type) {
          case 'turn_start':
            if (current.trim()) narration += `${narration ? '\n\n' : ''}${current.trim()}`;
            current = '';
            reasoning = '';
            break;
          case 'assistant_delta':
            current += ev.delta;
            patch({ content: narration ? `${narration}\n\n${current}` : current, reasoning: reasoning || undefined, steps: steps?.length ? steps : undefined, pending: true });
            break;
          case 'reasoning_delta':
            reasoning += ev.delta;
            patch({ reasoning, pending: true });
            break;
          case 'tool_start':
            upsertStep({ id: ev.call.id, kind: ev.kind, title: ev.title, status: 'running', startedAt: Date.now() });
            patch({ steps: [...(steps ?? [])] });
            break;
          case 'tool_result':
            upsertStep({
              id: ev.call.id,
              kind: steps?.find((s) => s.id === ev.call.id)?.kind ?? 'inspect',
              title: steps?.find((s) => s.id === ev.call.id)?.title ?? ev.call.name,
              status: ev.ok ? 'done' : 'error',
              detail: truncate((ev.ok ? '' : 'Failed: ') + ev.output.replace(/\s+/g, ' ').trim(), 400, '…'),
              endedAt: Date.now(),
            });
            patch({ steps: [...(steps ?? [])] });
            break;
          case 'checkpoint':
            upsertStep({ id: uid('cp'), kind: 'review', title: `Checkpoint saved: ${ev.label}`, detail: ev.files.join(', '), status: 'done' });
            patch({ steps: [...(steps ?? [])] });
            break;
          case 'notice':
            upsertStep({ id: uid('note'), kind: 'message', title: ev.message, status: 'done' });
            patch({ steps: [...(steps ?? [])] });
            break;
          case 'done':
            finalText = ev.content;
            break;
          case 'error':
            errorMessage = ev.message;
            break;
          default:
            break;
        }
      };
      const result = await runAgentTurn({
        runtime,
        callModel: info.caller,
        messages: history,
        mode: agentMode,
        rules: rules || undefined,
        customInstructions: settings.customInstructions || undefined,
        workspace: useAppStore.getState().workspaceName,
        platform: runtimePlatform(),
        permissions: settings.toolPermissions ?? {},
        autonomy: settings.autonomy,
        signal,
        onEvent,
        maxContextTokens: settings.contextWindowLimit > 0 ? settings.contextWindowLimit : 120_000,
        summarize: createModelSummarizer(info.caller, { keepLastMessages: 2 }),
        requestApproval,
      });
      usage = result.usage;
      steps = result.steps;
      finalReasoning = result.reasoning || reasoning;
      if (result.status === 'aborted' || signal.aborted) {
        stopped = true;
        finalText = result.finalText || result.state.partialText || current;
      } else if (result.status === 'error') {
        errorMessage = result.error ?? 'The agent stopped with an error.';
        finalText = result.finalText || current;
      } else if (result.status === 'max_iterations') {
        notice = 'Stopped after reaching the step limit for one turn. Send "continue" to keep going.';
        finalText = result.finalText || current;
      } else {
        finalText = result.finalText || current;
      }
      if (!finalText) finalText = narration;
    }

    // Final message update.
    patch({
      content: finalText,
      reasoning: finalReasoning || undefined,
      steps: steps && steps.length ? steps : undefined,
      usage: usage && (usage.inputTokens || usage.outputTokens) ? usage : undefined,
      pending: false,
      stopped: stopped || undefined,
      error: errorMessage,
    });
    if (errorMessage && !finalText) {
      // error already shown in the bubble
    }
    if (notice) {
      const cur = useChatStore.getState().conversations.find((c) => c.id === conversationId)?.messages.find((m) => m.id === assistant.id);
      if (cur) patch({ content: cur.content ? `${cur.content}\n\n> ${notice}` : `> ${notice}` });
    }
    if (usage && (usage.inputTokens || usage.outputTokens)) addUsageRecord(info, usage, conversationId);
    recordModelUse(info);
  } catch (error) {
    const aborted = signal.aborted || (error instanceof DOMException && error.name === 'AbortError');
    if (aborted) {
      patch({ pending: false, stopped: true });
    } else {
      const message = error instanceof Error ? error.message : 'The request failed.';
      const action = error instanceof ChatSetupError ? error.action : undefined;
      patch({ pending: false, error: message, stopped: undefined });
      if (error instanceof ChatSetupError && action) {
        useChatStore.getState().updateMessage(conversationId, assistant.id, { toolOutput: action });
      }
    }
  } finally {
    activeAbort = null;
    useChatStore.getState().setStreaming({ isStreaming: false, streamingConversationId: null, streamingMessageId: null, streamStatus: null });
    useChatStore.getState().setPendingApproval(null);
    useChatStore.getState().setAgentRunning(false, null, null);
    const done = useChatStore.getState().conversations.find((c) => c.id === conversationId);
    if (done) {
      useChatStore.getState().upsertConversation({ ...done, updatedAt: Date.now() });
      saveConversation({ ...done, updatedAt: Date.now() });
    }
  }
}

function showSetupError(error: ChatSetupError): void {
  const chat = useChatStore.getState();
  const conv = chat.conversations.find((c) => c.id === chat.activeConversationId) ?? chat.newConversation();
  if (!chat.conversations.some((c) => c.id === conv.id)) {
    chat.upsertConversation(conv);
    chat.setActiveConversation(conv.id);
  }
  const msg: ChatMessage = { id: uid('msg'), role: 'assistant', content: '', createdAt: Date.now(), error: error.message, toolOutput: error.action };
  chat.appendMessage(conv.id, msg);
  saveConversation({ ...conv, messages: [...conv.messages, msg], updatedAt: Date.now() });
}

/** Edit a previous user message and resend from that point. */
export async function editAndResend(conversationId: string, messageId: string, newText: string): Promise<void> {
  const chat = useChatStore.getState();
  if (chat.isStreaming || chat.agentRunning) return;
  const conv = chat.conversations.find((c) => c.id === conversationId);
  if (!conv) return;
  const idx = conv.messages.findIndex((m) => m.id === messageId);
  if (idx < 0) return;
  const original = conv.messages[idx];
  const removed = conv.messages.slice(idx).map((m) => m.id);
  if (removed.length) {
    chat.removeMessagesFrom(conversationId, messageId);
    saveConversation({ ...conv, messages: conv.messages.slice(0, idx), updatedAt: Date.now() });
  }
  // Re-resolve refs from the edited text; reuse original attachments.
  await sendMessage({ text: newText, attachments: original.attachments, conversationId });
}

/* ------------------------------------------------------------------ */
/* Inline editing & completions                                        */
/* ------------------------------------------------------------------ */

function stripCodeFences(text: string): string {
  const trimmed = text.trim();
  const fence = /^```[a-zA-Z0-9_+-]*\n([\s\S]*?)\n?```$/.exec(trimmed);
  if (fence) return fence[1];
  return trimmed;
}

async function collectText(info: CallerInfo, messages: ProviderMessage[], signal?: AbortSignal): Promise<{ text: string; usage?: TokenUsage }> {
  let text = '';
  let usage: TokenUsage | undefined;
  for await (const ev of info.caller(messages, [], signal)) {
    if (ev.type === 'text') text += ev.delta;
    else if (ev.type === 'usage') usage = ev.usage;
    else if (ev.type === 'error') throw new Error(ev.message);
  }
  return { text, usage };
}

export interface InlineEditInput {
  path: string;
  language: string;
  instruction: string;
  /** Selected text to rewrite. When empty, the model returns code to insert at the cursor. */
  selection: string;
  before: string;
  after: string;
  startLine: number;
  endLine: number;
  signal?: AbortSignal;
}

export interface InlineEditResult {
  text: string;
  kind: 'replace' | 'insert';
  info: CallerInfo;
  usage?: TokenUsage;
}

/** Ask the active model to rewrite a selection or insert new code. Returns the replacement without fences. */
export async function requestInlineEdit(input: InlineEditInput): Promise<InlineEditResult> {
  const info = await buildCaller();
  const isInsert = !input.selection.trim();
  const system = [
    'You are Quantz Inline Edit, a precise code editing engine.',
    isInsert
      ? 'Return ONLY the code to insert at the cursor. No markdown fences, no explanations, no surrounding file content.'
      : 'Return ONLY the complete replacement for the selected code. No markdown fences, no explanations, no commentary outside the code.',
    'Match the indentation, quotes, naming and style of the surrounding code. Do not repeat unchanged surrounding lines unless needed for context.',
  ].join(' ');
  const user = [
    `File: ${input.path} (${input.language})`,
    `Instruction: ${input.instruction}`,
    '',
    '<before>',
    truncate(input.before, 8000, '\n…[earlier content truncated]'),
    '</before>',
    isInsert ? '<cursor>' : `<selection lines="${input.startLine}-${input.endLine}">\n${truncate(input.selection, 12000, '\n…[selection truncated]')}\n</selection>`,
    '</after>',
    truncate(input.after, 4000, '\n…[later content truncated]'),
  ].join('\n');
  const { text, usage } = await collectText(
    info,
    [
      { role: 'system', content: system },
      { role: 'user', content: user },
    ],
    input.signal,
  );
  return { text: stripCodeFences(text), kind: isInsert ? 'insert' : 'replace', info, usage };
}

/** Inline ghost-text completion from the active model. Returns null when the model has nothing to add. */
export async function requestCompletion(input: { path: string; language: string; prefix: string; suffix: string; signal?: AbortSignal }): Promise<string | null> {
  const info = await buildCaller();
  if (info.category === 'local' || info.mode === 'Cloud Environment') return null; // avoid blocking the local model server while chatting
  const system =
    'You are a code completion engine inside an IDE. Predict the code that continues from the cursor. Return only the code to insert at the cursor — no fences, no explanations. Usually one short line; at most a few lines. If nothing useful can be completed, return an empty string.';
  const user = [
    `File: ${input.path} (${input.language})`,
    '<prefix>',
    input.prefix.slice(-6000),
    '<cursor>',
    input.suffix.slice(0, 2000),
    '</suffix>',
  ].join('\n');
  const { text } = await collectText(
    info,
    [
      { role: 'system', content: system },
      { role: 'user', content: user },
    ],
    input.signal,
  );
  let out = stripCodeFences(text).replace(/\r\n/g, '\n');
  out = out.replace(/^<cursor>/, '');
  if (!out.trim()) return null;
  if (out.length > 800) out = out.slice(0, 800);
  return out;
}

/** Generate a chat prompt for a built-in inline action (explain, fix, tests, document). */
export function promptForInlineAction(action: 'explain' | 'fix' | 'tests' | 'docs' | 'refactor' | 'review', path: string, language: string, code: string, extra?: string): string {
  const block = `\`\`\`${language}\n${truncate(code, 8000, '\n…[truncated]')}\n\`\`\``;
  switch (action) {
    case 'explain':
      return `Explain this ${language} code from \`${path}\` clearly and concisely. Cover what it does, how it works, and any edge cases worth knowing.\n\n${block}`;
    case 'fix':
      return `Find and fix the bug in this ${language} code from \`${path}\`. Explain the cause briefly, then give the corrected code.\n\n${block}`;
    case 'tests':
      return `Write thorough unit tests for this ${language} code from \`${path}\`. Use the project's existing test framework if it has one. Reply with the test code and note the exact file path to save it to.\n\n${block}`;
    case 'docs':
      return `Add clear documentation comments to this ${language} code from \`${path}\` without changing its behavior. Reply with the updated code.\n\n${block}`;
    case 'refactor':
      return `Refactor this ${language} code from \`${path}\` for clarity and maintainability without changing its behavior. Reply with the refactored code.\n\n${block}`;
    case 'review':
      return `Review this ${language} code from \`${path}\` for bugs, security issues, performance and readability. List concrete findings with severity and suggested fixes.\n\n${block}${extra ? `\n\nExtra context: ${extra}` : ''}`;
    default:
      return block;
  }
}

/** Build a ToolDefinition list for the active mode (used by tests / diagnostics). */
export function activeToolsForDisplay(tools: ToolDefinition[]): string[] {
  return tools.map((t) => t.name);
}

export function selectedCredentialProvider(): Parameters<typeof createAdapter>[0] | null {
  return getCredential()?.provider ?? null;
}
