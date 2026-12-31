import { create } from 'zustand';
import type {
  AISelection,
  AgentMode,
  Attachment,
  ChatMessage,
  ContextRef,
  Conversation,
  LocalModelRecord,
  ModelDownloadState,
  ModelInfo,
  ProviderCredential,
  ProviderId,
  TokenUsage,
  UsageRecord,
  UsageInfo,
} from '@quantz/shared';
import { uid } from '@quantz/shared';
import { DEFAULT_AI_SELECTION, DEFAULT_CUSTOM_ENDPOINT } from '@quantz/ai';
import type { FreeEndpointConfig, FreeModelInfo, FreeProviderKind, GradioSpaceInfo } from '@quantz/ai';
import type { ApprovalRequest } from '@quantz/agent';
import { lsGet, lsSet } from '../lib/storage';

export interface CatalogEntry {
  models: ModelInfo[];
  status: 'idle' | 'loading' | 'ready' | 'error';
  error?: string;
  fetchedAt?: number;
}

export interface ChatState {
  aiSelection: AISelection;
  agentMode: AgentMode;

  conversations: Conversation[];
  activeConversationId: string | null;
  isStreaming: boolean;
  streamingConversationId: string | null;
  streamingMessageId: string | null;
  streamStatus: string | null;

  draft: string;
  attachments: Attachment[];
  contextRefs: ContextRef[];

  /* credentials & catalogs */
  credentials: ProviderCredential[];
  vaultLocked: boolean;
  activeCredentialId: string | null;
  selectedModel: { provider: ProviderId; model: string } | null;
  favorites: string[];
  recents: string[];
  catalog: Record<string, CatalogEntry>;

  /* local models */
  localModels: LocalModelRecord[];
  modelDownloads: ModelDownloadState[];
  activeLocalModelId: string | null;
  localMachineId: string | null;

  /* free API mode */
  freeKind: FreeProviderKind;
  freeModels: FreeModelInfo[];
  freeModelsStatus: 'idle' | 'loading' | 'ready' | 'error';
  freeModelsError: string | null;
  freeModel: string | null;
  freeSpaceUrl: string;
  freeSpaceInfo: GradioSpaceInfo | null;
  freeEndpoint: FreeEndpointConfig;

  /* usage & approvals */
  usage: UsageRecord[];
  usageTotals: UsageInfo;
  pendingApproval: ApprovalRequest | null;
  agentRunning: boolean;
  agentConversationId: string | null;
  agentMessageId: string | null;

  /* actions */
  setAISelection(patch: Partial<AISelection>): void;
  setAgentMode(mode: AgentMode): void;
  setDraft(draft: string): void;
  addAttachment(att: Attachment): void;
  removeAttachment(id: string): void;
  addContextRef(ref: ContextRef): void;
  removeContextRef(value: string): void;
  clearContextRefs(): void;

  setConversations(list: Conversation[]): void;
  upsertConversation(conv: Conversation): void;
  deleteConversation(id: string): void;
  setActiveConversation(id: string | null): void;
  newConversation(init?: Partial<Conversation>): Conversation;
  appendMessage(conversationId: string, message: ChatMessage): void;
  updateMessage(conversationId: string, messageId: string, patch: Partial<ChatMessage>): void;
  removeMessagesFrom(conversationId: string, messageId: string): void;
  setStreaming(patch: Partial<Pick<ChatState, 'isStreaming' | 'streamingConversationId' | 'streamingMessageId' | 'streamStatus'>>): void;

  setCredentials(list: ProviderCredential[]): void;
  upsertCredential(cred: ProviderCredential): void;
  removeCredential(id: string): void;
  setVaultLocked(locked: boolean): void;
  setActiveCredential(id: string | null): void;
  setSelectedModel(model: { provider: ProviderId; model: string } | null): void;
  toggleFavorite(key: string): void;
  pushRecent(key: string): void;
  setCatalogEntry(key: string, entry: Partial<CatalogEntry>): void;

  setLocalModels(models: LocalModelRecord[]): void;
  upsertDownload(download: ModelDownloadState): void;
  setDownloads(downloads: ModelDownloadState[]): void;
  setActiveLocalModel(id: string | null): void;
  setLocalMachine(id: string | null): void;

  setFree(patch: Partial<Pick<ChatState, 'freeKind' | 'freeModel' | 'freeSpaceUrl' | 'freeSpaceInfo' | 'freeEndpoint' | 'freeModels' | 'freeModelsStatus' | 'freeModelsError'>>): void;

  setUsage(records: UsageRecord[], totals: UsageInfo): void;
  addUsage(record: UsageRecord): void;
  setPendingApproval(request: ApprovalRequest | null): void;
  resolveApproval(ok: boolean): void;
  setAgentRunning(running: boolean, conversationId?: string | null, messageId?: string | null): void;
}

const FREE_KEY = 'quantz.free.v1';

interface StoredFree {
  freeKind?: FreeProviderKind;
  freeModel?: string | null;
  freeSpaceUrl?: string;
  freeEndpoint?: FreeEndpointConfig;
}

function loadFree(): StoredFree {
  return typeof localStorage !== 'undefined' ? lsGet<StoredFree>(FREE_KEY, {}) : {};
}

function emptyTotals(): UsageInfo {
  return { inputTokens: 0, outputTokens: 0, totalTokens: 0, requests: 0, costUsd: 0 };
}

function persistFree(state: ChatState) {
  lsSet(FREE_KEY, {
    freeKind: state.freeKind,
    freeModel: state.freeModel,
    freeSpaceUrl: state.freeSpaceUrl,
    freeEndpoint: state.freeEndpoint,
  } satisfies StoredFree);
}

export const useChatStore = create<ChatState>((set, get) => {
  const free = typeof localStorage !== 'undefined' ? loadFree() : {};
  return {
    aiSelection: { ...DEFAULT_AI_SELECTION },
    agentMode: 'agent',

    conversations: [],
    activeConversationId: null,
    isStreaming: false,
    streamingConversationId: null,
    streamingMessageId: null,
    streamStatus: null,

    draft: '',
    attachments: [],
    contextRefs: [],

    credentials: [],
    vaultLocked: false,
    activeCredentialId: null,
    selectedModel: null,
    favorites: typeof localStorage !== 'undefined' ? lsGet<string[]>('quantz.favorites', []) : [],
    recents: typeof localStorage !== 'undefined' ? lsGet<string[]>('quantz.recents', []) : [],
    catalog: {},

    localModels: [],
    modelDownloads: [],
    activeLocalModelId: null,
    localMachineId: null,

    freeKind: free.freeKind ?? 'aihorde',
    freeModels: [],
    freeModelsStatus: 'idle',
    freeModelsError: null,
    freeModel: free.freeModel ?? null,
    freeSpaceUrl: free.freeSpaceUrl ?? '',
    freeSpaceInfo: null,
    freeEndpoint: { ...DEFAULT_CUSTOM_ENDPOINT, ...(free.freeEndpoint ?? {}) },

    usage: [],
    usageTotals: emptyTotals(),
    pendingApproval: null,
    agentRunning: false,
    agentConversationId: null,
    agentMessageId: null,

    setAISelection(patch) {
      set((s) => ({ aiSelection: { ...s.aiSelection, ...patch } }));
    },
    setAgentMode(mode) {
      set({ agentMode: mode });
    },
    setDraft(draft) {
      set({ draft });
    },
    addAttachment(att) {
      set((s) => ({ attachments: [...s.attachments, att] }));
    },
    removeAttachment(id) {
      set((s) => ({ attachments: s.attachments.filter((a) => a.id !== id) }));
    },
    addContextRef(ref) {
      set((s) => ({ contextRefs: [...s.contextRefs.filter((r) => r.value !== ref.value || r.kind !== ref.kind), ref] }));
    },
    removeContextRef(value) {
      set((s) => ({ contextRefs: s.contextRefs.filter((r) => r.value !== value) }));
    },
    clearContextRefs() {
      set({ contextRefs: [] });
    },

    setConversations(list) {
      const sorted = [...list].sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || b.updatedAt - a.updatedAt);
      set({ conversations: sorted });
    },
    upsertConversation(conv) {
      set((s) => {
        const exists = s.conversations.some((c) => c.id === conv.id);
        const list = exists ? s.conversations.map((c) => (c.id === conv.id ? conv : c)) : [conv, ...s.conversations];
        list.sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || b.updatedAt - a.updatedAt);
        return { conversations: list };
      });
    },
    deleteConversation(id) {
      set((s) => {
        const conversations = s.conversations.filter((c) => c.id !== id);
        const activeConversationId = s.activeConversationId === id ? conversations[0]?.id ?? null : s.activeConversationId;
        return { conversations, activeConversationId };
      });
    },
    setActiveConversation(id) {
      set({ activeConversationId: id });
    },
    newConversation(init = {}) {
      const now = Date.now();
      const conv: Conversation = {
        id: uid('conv'),
        title: 'New conversation',
        createdAt: now,
        updatedAt: now,
        messages: [],
        ...init,
      };
      get().upsertConversation(conv);
      set({ activeConversationId: conv.id });
      return conv;
    },
    appendMessage(conversationId, message) {
      set((s) => ({
        conversations: s.conversations.map((c) => (c.id === conversationId ? { ...c, messages: [...c.messages, message], updatedAt: Date.now() } : c)),
      }));
    },
    updateMessage(conversationId, messageId, patch) {
      set((s) => ({
        conversations: s.conversations.map((c) =>
          c.id === conversationId ? { ...c, messages: c.messages.map((m) => (m.id === messageId ? { ...m, ...patch } : m)), updatedAt: Date.now() } : c,
        ),
      }));
    },
    removeMessagesFrom(conversationId, messageId) {
      set((s) => ({
        conversations: s.conversations.map((c) => {
          if (c.id !== conversationId) return c;
          const idx = c.messages.findIndex((m) => m.id === messageId);
          if (idx === -1) return c;
          return { ...c, messages: c.messages.slice(0, idx), updatedAt: Date.now() };
        }),
      }));
    },
    setStreaming(patch) {
      set(patch);
    },

    setCredentials(list) {
      set((s) => ({
        credentials: list,
        activeCredentialId: s.activeCredentialId && list.some((c) => c.id === s.activeCredentialId) ? s.activeCredentialId : list[0]?.id ?? null,
      }));
    },
    upsertCredential(cred) {
      set((s) => {
        const exists = s.credentials.some((c) => c.id === cred.id);
        const credentials = exists ? s.credentials.map((c) => (c.id === cred.id ? cred : c)) : [...s.credentials, cred];
        return { credentials, activeCredentialId: s.activeCredentialId ?? cred.id };
      });
    },
    removeCredential(id) {
      set((s) => {
        const credentials = s.credentials.filter((c) => c.id !== id);
        const catalog = { ...s.catalog };
        delete catalog[id];
        const activeCredentialId = s.activeCredentialId === id ? credentials[0]?.id ?? null : s.activeCredentialId;
        const selectedModel = s.selectedModel && s.selectedModel.provider === s.credentials.find((c) => c.id === id)?.provider ? null : s.selectedModel;
        return { credentials, catalog, activeCredentialId, selectedModel };
      });
    },
    setVaultLocked(locked) {
      set({ vaultLocked: locked });
    },
    setActiveCredential(id) {
      set({ activeCredentialId: id });
    },
    setSelectedModel(model) {
      set({ selectedModel: model });
    },
    toggleFavorite(key) {
      set((s) => {
        const favorites = s.favorites.includes(key) ? s.favorites.filter((f) => f !== key) : [...s.favorites, key];
        lsSet('quantz.favorites', favorites);
        return { favorites };
      });
    },
    pushRecent(key) {
      set((s) => {
        const recents = [key, ...s.recents.filter((r) => r !== key)].slice(0, 12);
        lsSet('quantz.recents', recents);
        return { recents };
      });
    },
    setCatalogEntry(key, entry) {
      set((s) => {
        const prev = s.catalog[key];
        const next: CatalogEntry = {
          models: entry.models ?? prev?.models ?? [],
          status: entry.status ?? prev?.status ?? 'idle',
          error: entry.error ?? prev?.error,
          fetchedAt: entry.fetchedAt ?? prev?.fetchedAt,
        };
        return { catalog: { ...s.catalog, [key]: next } };
      });
    },

    setLocalModels(models) {
      set({ localModels: models });
    },
    upsertDownload(download) {
      set((s) => ({ modelDownloads: [...s.modelDownloads.filter((d) => d.downloadId !== download.downloadId), download] }));
    },
    setDownloads(downloads) {
      set({ modelDownloads: downloads });
    },
    setActiveLocalModel(id) {
      set({ activeLocalModelId: id });
    },
    setLocalMachine(id) {
      set({ localMachineId: id });
    },

    setFree(patch) {
      set(patch);
      persistFree(get());
    },

    setUsage(records, totals) {
      set({ usage: records, usageTotals: totals });
    },
    addUsage(record) {
      set((s) => {
        const usage = [record, ...s.usage].slice(0, 500);
        const totals: UsageInfo = {
          inputTokens: (s.usageTotals.inputTokens ?? 0) + record.inputTokens,
          outputTokens: (s.usageTotals.outputTokens ?? 0) + record.outputTokens,
          totalTokens: (s.usageTotals.totalTokens ?? 0) + record.inputTokens + record.outputTokens,
          requests: (s.usageTotals.requests ?? 0) + 1,
          costUsd: (s.usageTotals.costUsd ?? 0) + (record.costUsd ?? 0),
        };
        return { usage, usageTotals: totals };
      });
    },
    setPendingApproval(request) {
      set({ pendingApproval: request });
    },
    resolveApproval(ok) {
      const pending = get().pendingApproval as (ApprovalRequest & { resolve?: (ok: boolean) => void }) | null;
      if (pending?.resolve) pending.resolve(ok);
      set({ pendingApproval: null });
    },
    setAgentRunning(running, conversationId = null, messageId = null) {
      set({ agentRunning: running, agentConversationId: conversationId, agentMessageId: messageId });
    },
  };
});

export function activeConversation(): Conversation | null {
  const s = useChatStore.getState();
  return s.conversations.find((c) => c.id === s.activeConversationId) ?? null;
}

export function tokenUsageTotal(usage: Partial<TokenUsage>): number {
  return (usage.totalTokens ?? (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0)) || 0;
}
