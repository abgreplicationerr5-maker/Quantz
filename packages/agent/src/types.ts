import type {
  AgentMode,
  AgentTaskStep,
  FileEntry,
  GitStatusResult,
  GrepMatch,
  StreamEvent,
  TokenUsage,
  ToolCall,
  ToolDefinition,
  ToolPermission,
  ProviderMessage,
} from '@quantz/shared';

export interface Diagnostic {
  path: string;
  line: number;
  column?: number;
  severity: 'error' | 'warning' | 'info' | 'hint';
  message: string;
  source?: string;
}

export interface CommandResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  durationMs?: number;
  timedOut?: boolean;
}

export interface GrepOptions {
  regex?: boolean;
  caseSensitive?: boolean;
  include?: string;
  exclude?: string;
  maxResults?: number;
}

export interface CommandOptions {
  cwd?: string;
  timeoutMs?: number;
  label?: string;
}

/** Bridge to the MCP servers configured by the user. Tools come from `tools()`; calls run through `call()`. */
export interface AgentMcpBridge {
  /** Enabled MCP tool definitions for this turn. */
  tools(): ToolDefinition[];
  /** True when the tool can change state outside Quantz and needs approval by default. */
  isDestructive(name: string): boolean;
  /** Human-readable step title, for example "DeepWiki · ask_wiki_question". */
  title?(name: string, args: Record<string, unknown>): string;
  call(name: string, args: string | Record<string, unknown>, signal?: AbortSignal): Promise<ToolExecutionResult>;
}

/**
 * Everything the agent may touch in the user's project. The editor implements this over the
 * active filesystem + command runtime (worker, desktop backend, or browser workspace).
 */
export interface AgentRuntime {
  /** MCP tools the user connected. The loop offers them to the model and routes calls back here. */
  mcp?: AgentMcpBridge;
  readFile(path: string): Promise<string>;
  writeFile(path: string, content: string): Promise<void>;
  deleteFile(path: string): Promise<void>;
  listDir(path: string, depth?: number): Promise<FileEntry[]>;
  grep(query: string, opts?: GrepOptions): Promise<GrepMatch[]>;
  runCommand(command: string, opts?: CommandOptions): Promise<CommandResult>;
  getDiagnostics?(path?: string): Promise<Diagnostic[]>;
  gitStatus?(): Promise<GitStatusResult | null>;
  gitDiff?(opts?: { path?: string; staged?: boolean }): Promise<string>;
  openPreview?(): Promise<string>;
  /** Returns a data URL, a local file path, or an http(s) URL of the captured screenshot. */
  screenshot?(): Promise<string>;
  fetchDocs?(query: string): Promise<string>;
  installDependency?(manager: string, pkg: string, dev?: boolean): Promise<CommandResult>;
  /**
   * Called once before the first file edit of a turn. `previous` holds the content of each
   * touched file before the edit (null when the file does not exist yet). Resolves to a checkpoint id.
   */
  onCheckpoint?(paths: string[], label: string, previous: Record<string, string | null>): Promise<string>;
}

/** Streams one model response. Implemented by the editor on top of the selected provider / mode. */
export type ModelCaller = (
  messages: ProviderMessage[],
  tools: ToolDefinition[],
  signal?: AbortSignal,
) => AsyncGenerator<StreamEvent, void, unknown>;

export interface ToolExecutionResult {
  ok: boolean;
  output: string;
  error?: string;
  meta?: Record<string, unknown>;
}

export interface ApprovalRequest {
  call: ToolCall;
  tool: string;
  title: string;
  args: Record<string, unknown>;
  destructive: boolean;
  reason: string;
}

export interface AgentLoopState {
  status: 'running' | 'waiting_approval' | 'done' | 'aborted' | 'error' | 'max_iterations';
  messages: ProviderMessage[];
  iteration: number;
  usage: TokenUsage;
  steps: AgentTaskStep[];
  finalText: string;
  /** Partial assistant text of the in-flight model call, for display after an abort. */
  partialText: string;
  partialReasoning: string;
  startedAt: number;
  checkpointIds: string[];
  editCheckpointTaken: boolean;
  mode: AgentMode;
}

export type AgentEvent =
  | { type: 'turn_start'; iteration: number; mode: AgentMode }
  | { type: 'assistant_delta'; delta: string }
  | { type: 'reasoning_delta'; delta: string }
  | { type: 'assistant_message'; content: string; reasoning?: string; toolCalls: ToolCall[]; usage?: TokenUsage }
  | { type: 'step'; step: AgentTaskStep }
  | { type: 'tool_start'; call: ToolCall; title: string; kind: AgentTaskStep['kind']; destructive: boolean }
  | { type: 'approval_request'; request: ApprovalRequest }
  | { type: 'tool_result'; call: ToolCall; ok: boolean; output: string }
  | { type: 'checkpoint'; id: string; label: string; files: string[] }
  | { type: 'usage'; usage: TokenUsage }
  | { type: 'notice'; message: string }
  | { type: 'done'; content: string; state: AgentLoopState; finishReason?: string }
  | { type: 'error'; message: string; state: AgentLoopState }
  | { type: 'aborted'; state: AgentLoopState };

export type Autonomy = 'ask' | 'auto-edit' | 'full-auto';

export interface ModeMeta {
  id: AgentMode;
  label: string;
  description: string;
  /** Tools offered to the model in this mode. */
  tools: string[];
  destructive: boolean;
  systemHint: string;
}

/** Tool permission map keyed by tool name. `*` sets the default for unlisted tools. */
export type PermissionMap = Record<string, ToolPermission>;
