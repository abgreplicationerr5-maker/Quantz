/**
 * Shared domain types for Quantz.
 * Used by the editor, AI engine, provider adapters, inference, agent runtime, API and worker clients.
 */

export type ProviderId =
  | 'openai'
  | 'anthropic'
  | 'google'
  | 'openrouter'
  | 'deepseek'
  | 'groq'
  | 'mistral'
  | 'xai'
  | 'together'
  | 'fireworks'
  | 'cerebras'
  | 'cohere'
  | 'huggingface'
  | 'azure-openai'
  | 'amazon-bedrock'
  | 'cloudflare-workers-ai'
  | 'ollama'
  | 'llamacpp'
  | 'custom-openai';

export type AuthStyle =
  | 'bearer'
  | 'x-api-key'
  | 'x-goog-api-key'
  | 'api-key'
  | 'sigv4'
  | 'none';

export interface ProviderMeta {
  id: ProviderId;
  label: string;
  /** Default API base URL (without trailing slash). */
  apiBase: string;
  docsUrl: string;
  keysUrl?: string;
  apiKeyRequired: boolean;
  authStyle: AuthStyle;
  /** True when the provider is normally reached on the user's own machine or network. */
  selfHosted?: boolean;
  /** Extra fields the credential form must collect (in addition to base URL / headers). */
  extraFields?: Array<{
    key: string;
    label: string;
    placeholder?: string;
    required?: boolean;
    secret?: boolean;
  }>;
}

/** Credential as stored in the (encrypted) vault. Never log this object. */
export interface ProviderCredential {
  id: string;
  provider: ProviderId;
  name: string;
  /** Secret value (API key, token, or AWS secret access key). Never persisted in plaintext by the editor. */
  secret: string;
  baseUrl?: string;
  /** Custom headers added to every request. */
  headers?: Record<string, string>;
  /** Provider-specific settings: resourceName, apiVersion, deployment, accountId, region, accessKeyId, sessionToken ... */
  extra?: Record<string, string>;
  createdAt: number;
  lastTestedAt?: number;
  lastTestOk?: boolean;
  lastTestMessage?: string;
}

export interface ModelCapabilities {
  contextWindow?: number;
  maxOutputTokens?: number;
  tools: boolean;
  vision: boolean;
  streaming: boolean;
  reasoning: boolean;
  jsonMode?: boolean;
  /** USD per million input tokens when reported by the provider. */
  inputCostPerMTok?: number;
  /** USD per million output tokens when reported by the provider. */
  outputCostPerMTok?: number;
  /** Where the numbers came from. Only 'provider' values are live. */
  source: 'provider' | 'inferred' | 'unknown';
}

export interface ModelInfo {
  id: string;
  provider: ProviderId;
  name: string;
  description?: string;
  capabilities: ModelCapabilities;
  /** Short labels shown in the model picker (Tools, Vision, Reasoning, 128K ...). */
  badges: string[];
  deprecated?: boolean;
  /** Provider-reported raw payload, kept for diagnostics. */
  raw?: unknown;
}

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  totalTokens?: number;
  reasoningTokens?: number;
}

/* ------------------------------------------------------------------ */
/* Inference                                                           */
/* ------------------------------------------------------------------ */

export interface ToolCall {
  id: string;
  name: string;
  /** JSON-encoded arguments. */
  arguments: string;
}

export interface ProviderMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  toolCalls?: ToolCall[];
  toolCallId?: string;
  name?: string;
  /** Optional image data URLs (vision models). */
  images?: string[];
}

export interface ToolDefinition {
  name: string;
  description: string;
  /** JSON Schema for the arguments object. */
  parameters: Record<string, unknown>;
}

export type ToolChoice = 'auto' | 'none' | 'required' | { name: string };

export interface InferenceRequest {
  model: string;
  messages: ProviderMessage[];
  system?: string;
  temperature?: number;
  maxTokens?: number;
  topP?: number;
  stop?: string[];
  tools?: ToolDefinition[];
  toolChoice?: ToolChoice;
  stream?: boolean;
  reasoningEffort?: 'none' | 'minimal' | 'low' | 'medium' | 'high';
  signal?: AbortSignal;
}

export type StreamEvent =
  | { type: 'text'; delta: string }
  | { type: 'reasoning'; delta: string }
  | { type: 'tool_call_start'; index: number; id: string; name: string }
  | { type: 'tool_call_delta'; index: number; argumentsDelta: string }
  | { type: 'tool_call_end'; index: number }
  | { type: 'usage'; usage: TokenUsage }
  | { type: 'done'; finishReason?: string }
  | { type: 'error'; message: string; status?: number; retryable?: boolean };

/** HTTP transport used by adapters. The editor either calls providers directly or via the Quantz proxy. */
export interface HttpRequest {
  url: string;
  method: 'GET' | 'POST';
  headers: Record<string, string>;
  body?: string;
  signal?: AbortSignal;
}

export interface HttpResponse {
  status: number;
  statusText: string;
  headers: Record<string, string>;
  /** Streaming body. Present for successful streaming responses. */
  body?: ReadableStream<Uint8Array> | null;
  /** Full text body when not streaming. */
  text(): Promise<string>;
}

export type HttpFetch = (request: HttpRequest) => Promise<HttpResponse>;

/* ------------------------------------------------------------------ */
/* Chat / editor                                                       */
/* ------------------------------------------------------------------ */

export type ContextRefKind =
  | 'file'
  | 'folder'
  | 'selection'
  | 'terminal'
  | 'git'
  | 'problems'
  | 'docs'
  | 'codebase'
  | 'web';

export interface ContextRef {
  kind: ContextRefKind;
  /** Path, query, URL or URI scheme value. */
  value: string;
  label: string;
  /** Resolved text included in the prompt (truncated to the context budget). */
  content?: string;
  size?: number;
}

export interface Attachment {
  id: string;
  name: string;
  mime: string;
  size: number;
  kind: 'file' | 'image';
  /** For images: data URL. */
  dataUrl?: string;
  /** For text files: UTF-8 content. */
  text?: string;
  path?: string;
}

export type AgentMode = 'ask' | 'edit' | 'agent' | 'plan' | 'debug' | 'review';

/** Primary execution category for AI requests. */
export type AICategory = 'cloud' | 'local';

/** Cloud options — names are part of the product contract. */
export type CloudMode = 'API Key Mode' | 'Cloud Environment' | 'Free API';
/** Local options. */
export type LocalMode = 'Local AI Model';

export interface AISelection {
  category: AICategory;
  cloudMode: CloudMode;
  localMode: LocalMode;
}

export type ToolPermission = 'allow' | 'ask' | 'deny';

export interface AgentTaskStep {
  id: string;
  kind: 'inspect' | 'plan' | 'edit' | 'command' | 'test' | 'fix' | 'review' | 'message';
  title: string;
  detail?: string;
  status: 'pending' | 'running' | 'done' | 'error' | 'skipped';
  startedAt?: number;
  endedAt?: number;
}

export interface UsageInfo {
  inputTokens: number;
  outputTokens: number;
  reasoningTokens?: number;
  totalTokens?: number;
  requests?: number;
  costUsd?: number;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'tool' | 'system';
  content: string;
  reasoning?: string;
  createdAt: number;
  mode?: AgentMode;
  model?: string;
  provider?: string;
  category?: AICategory;
  attachments?: Attachment[];
  contextRefs?: ContextRef[];
  toolCalls?: ToolCall[];
  toolCallId?: string;
  toolName?: string;
  toolOk?: boolean;
  toolOutput?: string;
  usage?: TokenUsage;
  error?: string;
  /** Streaming state for live generation. */
  pending?: boolean;
  stopped?: boolean;
  /** Steps recorded by the agent loop. */
  steps?: AgentTaskStep[];
}

export interface Conversation {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  pinned?: boolean;
  parentId?: string;
  /** Message id this conversation branched from. */
  branchOfMessageId?: string;
  messages: ChatMessage[];
  workspaceId?: string | null;
}

export interface UsageRecord {
  id: string;
  timestamp: number;
  provider: string;
  model: string;
  mode: string;
  inputTokens: number;
  outputTokens: number;
  costUsd?: number;
  conversationId?: string;
}

export interface Checkpoint {
  id: string;
  label: string;
  createdAt: number;
  files: Array<{ path: string; content: string | null; previous: string | null }>;
  /** Optional conversation / tool call that produced it. */
  source?: string;
}

/* ------------------------------------------------------------------ */
/* Workspaces, environments, models                                    */
/* ------------------------------------------------------------------ */

export interface FileEntry {
  path: string;
  name: string;
  type: 'file' | 'dir';
  size?: number;
  mtimeMs?: number;
}

export interface WorkspaceRecord {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  environmentId?: string | null;
  root?: string;
  kind: 'browser' | 'desktop' | 'worker' | 'cloud';
  gitRemote?: string | null;
  branch?: string | null;
}

export interface LocalModelRecord {
  id: string;
  repoId: string;
  filename: string;
  displayName: string;
  path: string;
  sizeBytes: number;
  sha256?: string;
  quantization?: string;
  parameters?: string;
  license?: string;
  downloadedAt: number;
  status: 'downloaded' | 'partial' | 'missing' | 'error';
  loaded?: boolean;
  endpoint?: string;
}

export interface ModelDownloadState {
  downloadId: string;
  repoId: string;
  filename: string;
  state: 'queued' | 'downloading' | 'paused' | 'verifying' | 'completed' | 'cancelled' | 'error';
  receivedBytes: number;
  totalBytes: number;
  speedBps?: number;
  sha256?: string;
  error?: string;
  target: 'worker' | 'browser' | 'desktop';
}

export interface ServerHealth {
  name: string;
  url: string;
  status: 'operational' | 'degraded' | 'down' | 'unknown';
  checkedAt: number;
  latencyMs?: number;
  detail?: string;
}

/* ------------------------------------------------------------------ */
/* Settings                                                            */
/* ------------------------------------------------------------------ */

export type ThemeId = 'quantz-dark' | 'quantz-light' | 'quantz-contrast' | string;

export interface ThemeColors {
  bg: string;
  sidebar: string;
  editor: string;
  elevated: string;
  border: string;
  text: string;
  muted: string;
  accent: string;
  accentText: string;
  danger: string;
  warn: string;
  info: string;
  added: string;
  removed: string;
}

export interface CustomTheme {
  id: string;
  name: string;
  base: 'dark' | 'light';
  colors: Partial<ThemeColors>;
}

export interface EditorSettings {
  theme: ThemeId;
  accent: string;
  fontUi: string;
  fontCode: string;
  fontMono: string;
  codeFontSize: number;
  ligatures: boolean;
  density: 'compact' | 'comfortable';
  minimap: boolean;
  wordWrap: boolean;
  tabSize: number;
  inlineCompletions: boolean;
  nextEditSuggestions: boolean;
  autoImport: boolean;
  stickyScroll: boolean;
  bracketPairColorization: boolean;
  confirmBeforeExit: boolean;
  autoSave: 'off' | 'afterDelay' | 'onFocusChange';
  autoSaveDelayMs: number;
  transparency: number;
  customThemes: CustomTheme[];
  sidebarWidth: number;
  rightPanelWidth: number;
  bottomPanelHeight: number;
  hiddenPanels: string[];
  providerDefaultModel?: string;
  providerFallback?: string;
  temperature: number;
  maxTokens: number;
  contextWindowLimit: number;
  reasoningEffort: 'none' | 'minimal' | 'low' | 'medium' | 'high';
  streaming: boolean;
  toolCalling: boolean;
  spendingLimitUsd?: number;
  customInstructions: string;
  autonomy: 'ask' | 'auto-edit' | 'full-auto';
  toolPermissions: Record<string, ToolPermission>;
}

export interface ProjectSettings {
  model?: string;
  rules?: string;
  toolPermissions?: Record<string, ToolPermission>;
  instructionsFile?: string;
}

export interface UserProfile {
  id: string;
  email: string;
  name?: string;
  avatarUrl?: string;
  createdAt: string;
}
