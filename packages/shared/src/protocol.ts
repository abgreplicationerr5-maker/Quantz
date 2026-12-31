/**
 * Quantz worker protocol.
 *
 * Transport: a single WebSocket carrying JSON text frames.
 *  - request:  { type: "req", id, method, params }
 *  - response: { type: "res", id, ok, result?, error? }
 *  - event:    { type: "event", event, payload }
 *  - hello:    { type: "hello", workerId, name, version, info }
 *
 * The same protocol is used over a direct WebSocket (worker `serve`) and over
 * the Quantz relay (self-hosted apps/api or Supabase Realtime).
 */

import type { FileEntry, LocalModelRecord, ModelDownloadState, ProviderMessage, TokenUsage, ToolCall, ToolDefinition } from './types';

export const WORKER_PROTOCOL_VERSION = '1.0';

export interface WorkerHello {
  type: 'hello';
  workerId: string;
  name: string;
  version: string;
  protocol: string;
  info: SystemInfo;
}

export interface RpcRequest {
  type: 'req';
  id: string;
  method: string;
  params?: unknown;
}

export interface RpcResponse {
  type: 'res';
  id: string;
  ok: boolean;
  result?: unknown;
  error?: { code: string; message: string };
}

export interface RpcEvent {
  type: 'event';
  event: string;
  payload: unknown;
}

export type WorkerFrame = RpcRequest | RpcResponse | RpcEvent | WorkerHello;

export interface SystemInfo {
  workerId: string;
  name: string;
  version: string;
  protocol: string;
  os: string;
  osVersion: string;
  arch: string;
  hostname: string;
  cpuModel: string;
  cpuCount: number;
  totalMemMb: number;
  freeMemMb: number;
  gpu?: string;
  vramMb?: number;
  storageFreeMb: number;
  storageTotalMb: number;
  workspaceRoot: string;
  tools: Record<string, string | undefined>;
  llamaServer?: string;
  lastSeen?: number;
}

/* ---------- Filesystem ---------- */

export interface FsListParams { path: string; depth?: number; maxEntries?: number }
export interface FsListResult { entries: FileEntry[]; truncated?: boolean }
export interface FsReadParams { path: string; maxBytes?: number }
export interface FsReadResult { content: string; encoding: 'utf8' | 'base64'; size: number; mtimeMs: number }
export interface FsWriteParams { path: string; content: string; encoding?: 'utf8' | 'base64' }
export interface FsWriteResult { size: number; mtimeMs: number }
export interface FsWatchEvent { path: string; kind: 'created' | 'changed' | 'deleted' }

/* ---------- Commands / PTY ---------- */

export interface ExecParams { command: string; cwd?: string; env?: Record<string, string>; timeoutMs?: number }
export interface ExecResult { exitCode: number; stdout: string; stderr: string; durationMs: number; timedOut?: boolean }
export interface ExecStartParams { command: string; cwd?: string; env?: Record<string, string>; label?: string }
export interface ExecStartResult { id: string }
export interface ExecOutputEvent { id: string; stream: 'stdout' | 'stderr'; data: string }
export interface ExecExitEvent { id: string; exitCode: number; durationMs: number }

export interface PtyOpenParams { cwd?: string; cols: number; rows: number; shell?: string; env?: Record<string, string> }
export interface PtyOpenResult { id: string; shell: string }
export interface PtyDataEvent { id: string; data: string }
export interface PtyExitEvent { id: string; exitCode: number }

/* ---------- Search ---------- */

export interface GrepParams {
  query: string;
  regex?: boolean;
  caseSensitive?: boolean;
  include?: string;
  exclude?: string;
  maxResults?: number;
  cwd?: string;
}
export interface GrepMatch { path: string; line: number; column: number; text: string }
export interface GrepResult { matches: GrepMatch[]; truncated: boolean; filesScanned: number }

/* ---------- Git ---------- */

export interface GitFileChange { path: string; status: string; staged: boolean; oldPath?: string }
export interface GitStatusResult {
  branch: string;
  upstream?: string;
  ahead: number;
  behind: number;
  changes: GitFileChange[];
  clean: boolean;
  repoRoot?: string;
}
export interface GitLogEntry { hash: string; shortHash: string; author: string; email: string; date: string; subject: string; refs?: string }
export interface GitBranchInfo { name: string; current: boolean; remote?: boolean; commit?: string; upstream?: string; ahead?: number; behind?: number }
export interface GitDiffResult { diff: string; files: string[] }
export interface GitCommitResult { hash: string; summary: string }
export interface GitBlameLine { line: number; hash: string; author: string; date: string; content: string }

/* ---------- Local models ---------- */

export interface ModelDownloadParams { repoId: string; filename: string; url?: string; sha256?: string; sizeBytes?: number }
export interface ModelDownloadResult { downloadId: string }
export interface ModelLoadParams { modelId: string; contextSize?: number; gpuLayers?: number; threads?: number; port?: number }
export interface ModelLoadResult { modelId: string; endpoint: string; port: number; pid?: number; loadedAt: number }
export interface ModelsListResult { models: LocalModelRecord[]; downloads: ModelDownloadState[]; llamaServer?: string }

/* ---------- Database ---------- */

export interface DbQueryParams { connectionUrl: string; sql: string; params?: unknown[]; maxRows?: number }
export interface DbQueryResult { columns: string[]; rows: unknown[][]; rowCount: number; durationMs: number; truncated?: boolean }

/* ---------- Inference through a loaded environment model ---------- */

export interface InferChatParams {
  requestId: string;
  /** Local model id (as returned by models.list), or "active" for the loaded model. */
  modelId: string;
  messages: ProviderMessage[];
  temperature?: number;
  topP?: number;
  maxTokens?: number;
  stop?: string[];
  tools?: ToolDefinition[];
  toolChoice?: 'auto' | 'none' | 'required';
}
export interface InferDeltaEvent { requestId: string; delta: string }
export interface InferReasoningEvent { requestId: string; delta: string }
export interface InferToolCallEvent { requestId: string; call: ToolCall }
export interface InferUsageEvent { requestId: string; usage: TokenUsage }
export interface InferDoneEvent { requestId: string; finishReason?: string }
export interface InferErrorEvent { requestId: string; message: string; status?: number }

/* ---------- RPC method map ---------- */

export interface WorkerRpcMap {
  'ping': { params: Record<string, never>; result: { pong: true; time: number } };
  'sys.info': { params: Record<string, never>; result: SystemInfo };
  'fs.list': { params: FsListParams; result: FsListResult };
  'fs.read': { params: FsReadParams; result: FsReadResult };
  'fs.write': { params: FsWriteParams; result: FsWriteResult };
  'fs.mkdir': { params: { path: string }; result: { ok: true } };
  'fs.rename': { params: { from: string; to: string }; result: { ok: true } };
  'fs.delete': { params: { path: string; recursive?: boolean }; result: { ok: true } };
  'fs.watch': { params: { enable: boolean; path?: string }; result: { watching: boolean } };
  'exec': { params: ExecParams; result: ExecResult };
  'exec.start': { params: ExecStartParams; result: ExecStartResult };
  'exec.kill': { params: { id: string }; result: { ok: true } };
  'pty.open': { params: PtyOpenParams; result: PtyOpenResult };
  'pty.write': { params: { id: string; data: string }; result: { ok: true } };
  'pty.resize': { params: { id: string; cols: number; rows: number }; result: { ok: true } };
  'pty.close': { params: { id: string }; result: { ok: true } };
  'search.grep': { params: GrepParams; result: GrepResult };
  'git.status': { params: { cwd?: string }; result: GitStatusResult };
  'git.diff': { params: { cwd?: string; path?: string; staged?: boolean }; result: GitDiffResult };
  'git.log': { params: { cwd?: string; limit?: number }; result: { entries: GitLogEntry[] } };
  'git.branches': { params: { cwd?: string }; result: { branches: GitBranchInfo[] } };
  'git.branch.create': { params: { cwd?: string; name: string; checkout?: boolean }; result: { ok: true } };
  'git.checkout': { params: { cwd?: string; name: string }; result: { ok: true } };
  'git.add': { params: { cwd?: string; paths: string[] }; result: { ok: true } };
  'git.unstage': { params: { cwd?: string; paths: string[] }; result: { ok: true } };
  'git.commit': { params: { cwd?: string; message: string; all?: boolean }; result: GitCommitResult };
  'git.push': { params: { cwd?: string; remote?: string; branch?: string; setUpstream?: boolean }; result: { output: string } };
  'git.pull': { params: { cwd?: string }; result: { output: string } };
  'git.fetch': { params: { cwd?: string }; result: { output: string } };
  'git.clone': { params: { url: string; dir: string; branch?: string }; result: { dir: string; output: string } };
  'git.init': { params: { cwd?: string; branch?: string }; result: { ok: true } };
  'git.show': { params: { cwd?: string; ref: string; path?: string }; result: { content: string } };
  'git.blame': { params: { cwd?: string; path: string }; result: { lines: GitBlameLine[] } };
  'git.merge': { params: { cwd?: string; branch: string }; result: { output: string; conflicts: string[] } };
  'git.remotes': { params: { cwd?: string }; result: { remotes: Array<{ name: string; url: string }> } };
  'models.list': { params: Record<string, never>; result: ModelsListResult };
  'models.download': { params: ModelDownloadParams; result: ModelDownloadResult };
  'models.pause': { params: { downloadId: string }; result: { ok: true } };
  'models.resume': { params: { downloadId: string }; result: { ok: true } };
  'models.cancel': { params: { downloadId: string }; result: { ok: true } };
  'models.remove': { params: { modelId: string }; result: { ok: true } };
  'models.load': { params: ModelLoadParams; result: ModelLoadResult };
  'models.unload': { params: { modelId: string }; result: { ok: true } };
  'db.query': { params: DbQueryParams; result: DbQueryResult };
  'infer.chat': { params: InferChatParams; result: { started: true } };
  'infer.cancel': { params: { requestId: string }; result: { ok: true } };
}

export type WorkerMethod = keyof WorkerRpcMap;

/** Events emitted by the worker. */
export interface WorkerEventMap {
  'fs.changed': FsWatchEvent;
  'exec.output': ExecOutputEvent;
  'exec.exit': ExecExitEvent;
  'pty.data': PtyDataEvent;
  'pty.exit': PtyExitEvent;
  'models.download': ModelDownloadState;
  'infer.delta': InferDeltaEvent;
  'infer.reasoning': InferReasoningEvent;
  'infer.tool_call': InferToolCallEvent;
  'infer.usage': InferUsageEvent;
  'infer.done': InferDoneEvent;
  'infer.error': InferErrorEvent;
}

/** Methods that change files or run code. Used by the UI to require explicit user approval where needed. */
export const DESTRUCTIVE_METHODS: WorkerMethod[] = [
  'fs.write',
  'fs.delete',
  'fs.rename',
  'fs.mkdir',
  'exec',
  'exec.start',
  'git.commit',
  'git.push',
  'git.checkout',
  'git.merge',
  'git.add',
  'git.unstage',
  'git.branch.create',
  'models.remove',
  'models.download',
  'models.cancel',
  'pty.open',
  'pty.write',
  'db.query',
  'infer.chat',
];
