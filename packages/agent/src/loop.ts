import {
  estimateTokens,
  truncate,
  uid,
  type AgentMode,
  type AgentTaskStep,
  type ProviderMessage,
  type StreamEvent,
  type TokenUsage,
  type ToolCall,
  type ToolDefinition,
} from '@quantz/shared';
import {
  ALL_TOOL_NAMES,
  DESTRUCTIVE_TOOLS,
  EDIT_TOOLS,
  EXEC_TOOLS,
  READ_ONLY_TOOLS,
  executeTool,
  getToolDefinitions,
  type ToolName,
} from './tools';
import type {
  AgentEvent,
  AgentLoopState,
  AgentRuntime,
  ApprovalRequest,
  Autonomy,
  ModeMeta,
  ModelCaller,
  PermissionMap,
} from './types';

const READ_TOOLS: string[] = [...READ_ONLY_TOOLS];
const EDIT_MODE_TOOLS: string[] = [...READ_TOOLS, ...EDIT_TOOLS];

export const AGENT_MODES: Record<AgentMode, ModeMeta> = {
  ask: {
    id: 'ask',
    label: 'Ask',
    description: 'Answer questions and inspect the codebase. Read-only.',
    tools: READ_TOOLS,
    destructive: false,
    systemHint:
      'You are in Ask mode. Inspect the workspace with read-only tools and answer the user. Do not propose file edits as if you made them; explain what you found and, when useful, show the exact change you recommend.',
  },
  edit: {
    id: 'edit',
    label: 'Edit',
    description: 'Make targeted file edits with apply_patch or create_file.',
    tools: EDIT_MODE_TOOLS,
    destructive: true,
    systemHint:
      'You are in Edit mode. Read the relevant files, then make focused edits with apply_patch (or create_file for new files). Do not run commands. Explain the changes briefly when finished.',
  },
  agent: {
    id: 'agent',
    label: 'Agent',
    description: 'Plan, edit, run commands and tests until the task is done.',
    tools: [...ALL_TOOL_NAMES],
    destructive: true,
    systemHint:
      'You are in Agent mode. Work autonomously until the task is complete: inspect the codebase, plan, edit, run builds and tests, diagnose failures, fix them, and re-run checks. Keep the user informed with short progress notes.',
  },
  plan: {
    id: 'plan',
    label: 'Plan',
    description: 'Inspect the codebase and write an implementation plan without changing files.',
    tools: READ_TOOLS,
    destructive: false,
    systemHint:
      'You are in Plan mode. Investigate the codebase with read-only tools, then produce a concrete, ordered implementation plan that names the files to change and the checks to run. Do not edit files.',
  },
  debug: {
    id: 'debug',
    label: 'Debug',
    description: 'Reproduce failures, run tests, edit code and fix errors.',
    tools: [...EDIT_MODE_TOOLS, ...EXEC_TOOLS],
    destructive: true,
    systemHint:
      'You are in Debug mode. Reproduce the failure first, form a hypothesis, inspect the relevant code, make a minimal fix, and re-run the failing check. Stop when the failure is resolved and verified.',
  },
  review: {
    id: 'review',
    label: 'Review',
    description: 'Review the current changeset and report issues. Read-only.',
    tools: READ_TOOLS,
    destructive: false,
    systemHint:
      'You are in Review mode. Read the diff and relevant files, then report concrete defects, risks and missing tests. Order findings by severity and cite file paths and line numbers. Do not edit files.',
  },
};

export const AGENT_MODE_LIST: ModeMeta[] = (Object.keys(AGENT_MODES) as AgentMode[]).map((id) => AGENT_MODES[id]);

export function getToolsForMode(mode: AgentMode): string[] {
  return [...(AGENT_MODES[mode] ?? AGENT_MODES.ask).tools];
}

export function resolvePermission(
  tool: string,
  opts: { permissions?: PermissionMap; autonomy?: Autonomy; destructive?: boolean } = {},
): 'allow' | 'ask' | 'deny' {
  const explicit = opts.permissions?.[tool] ?? opts.permissions?.['*'];
  if (explicit) return explicit;
  const destructive = opts.destructive ?? DESTRUCTIVE_TOOLS.has(tool);
  if (!destructive) return 'allow';
  if (tool === 'delete_file') return 'ask';
  const autonomy = opts.autonomy ?? 'ask';
  if (autonomy === 'full-auto') return 'allow';
  if (autonomy === 'auto-edit' && (tool === 'apply_patch' || tool === 'create_file')) return 'allow';
  return 'ask';
}

const TOOL_KIND: Record<string, AgentTaskStep['kind']> = {
  read_file: 'inspect',
  list_dir: 'inspect',
  search_code: 'inspect',
  get_diagnostics: 'inspect',
  git_status: 'inspect',
  git_diff: 'inspect',
  fetch_docs: 'inspect',
  apply_patch: 'edit',
  create_file: 'edit',
  delete_file: 'edit',
  run_command: 'command',
  run_build: 'command',
  install_dependency: 'command',
  run_tests: 'test',
  open_preview: 'review',
  take_screenshot: 'review',
};

function safeParseArgs(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export function toolTitle(call: ToolCall): string {
  const args = safeParseArgs(call.arguments || '{}');
  const path = typeof args.path === 'string' ? args.path : undefined;
  switch (call.name) {
    case 'read_file':
      return `Read ${path ?? 'file'}`;
    case 'list_dir':
      return `List ${path || '.'}`;
    case 'search_code':
      return `Search "${typeof args.query === 'string' ? truncate(args.query, 48, '…') : ''}"`;
    case 'apply_patch':
      return `Edit ${path ?? 'file'}`;
    case 'create_file':
      return `Create ${path ?? 'file'}`;
    case 'delete_file':
      return `Delete ${path ?? 'file'}`;
    case 'run_command':
      return `Run ${typeof args.command === 'string' ? truncate(args.command, 60, '…') : 'command'}`;
    case 'run_build':
      return typeof args.command === 'string' ? `Build: ${truncate(args.command, 50, '…')}` : 'Build project';
    case 'run_tests':
      return typeof args.command === 'string' ? `Test: ${truncate(args.command, 50, '…')}` : 'Run tests';
    case 'get_diagnostics':
      return 'Read diagnostics';
    case 'git_status':
      return 'Git status';
    case 'git_diff':
      return 'Git diff';
    case 'open_preview':
      return 'Open preview';
    case 'take_screenshot':
      return 'Capture screenshot';
    case 'fetch_docs':
      return `Docs: ${truncate(String(args.query ?? ''), 48, '…')}`;
    case 'install_dependency':
      return `Install ${String(args.package ?? 'package')}`;
    default:
      return call.name;
  }
}

function toolKind(name: string): AgentTaskStep['kind'] {
  return TOOL_KIND[name] ?? 'inspect';
}

export interface SystemPromptOptions {
  mode: AgentMode;
  rules?: string;
  memory?: string;
  customInstructions?: string;
  workspace?: string;
  platform?: string;
}

export function buildSystemPrompt(opts: SystemPromptOptions): string {
  const meta = AGENT_MODES[opts.mode] ?? AGENT_MODES.ask;
  const sections: string[] = [];
  sections.push(
    [
      'You are the coding agent inside Quantz, a cloud-first code editor.',
      'Work in the user\'s workspace using the provided tools. Be precise, concise and honest about what you verified.',
      'Tool rules:',
      '- Read a file before editing it. Prefer apply_patch with precise old_text/new_text edits over rewriting whole files.',
      '- Use search_code and list_dir to locate code instead of guessing paths.',
      '- Never invent file contents, command output or test results. If a tool fails, read the error and adapt.',
      '- Never print, exfiltrate or write secrets. Secret files such as .env are excluded from your context.',
      '- Destructive commands, dependency changes and deletions may require user approval; if approval is denied, stop that action and explain the alternative.',
      '- Do not run interactive commands (editors, prompts, watch modes).',
      '- When code changes are complete, run the relevant build or tests and fix the failures you caused.',
      '- When finished, summarize what changed, which checks ran, and anything that remains.',
    ].join('\n'),
  );
  sections.push(`Mode: ${meta.label}. ${meta.systemHint}`);
  sections.push(`Available tools in this mode: ${meta.tools.join(', ')}. Only call these tools.`);
  if (opts.workspace) sections.push(`Workspace: ${opts.workspace}`);
  if (opts.platform) sections.push(`Environment: ${opts.platform}`);
  if (opts.rules?.trim()) sections.push(`Project rules (AGENTS.md and project configuration — follow them):\n${opts.rules.trim()}`);
  if (opts.memory?.trim()) sections.push(`Project memory (notes saved from earlier sessions; verify before relying on them):\n${truncate(opts.memory.trim(), 8000, '\n… [memory truncated]')}`);
  if (opts.customInstructions?.trim()) sections.push(`User instructions:\n${opts.customInstructions.trim()}`);
  return sections.join('\n\n');
}

function estimateMessagesTokens(system: string | undefined, messages: ProviderMessage[]): number {
  let total = system ? estimateTokens(system) + 8 : 0;
  for (const m of messages) {
    total += estimateTokens(m.content ?? '') + 8;
    if (m.toolCalls) {
      for (const c of m.toolCalls) total += estimateTokens(c.name) + estimateTokens(c.arguments) + 6;
    }
  }
  return total;
}

/** Find tool calls in the last assistant message that do not have a tool result yet. */
export function findDanglingToolCalls(messages: ProviderMessage[]): ToolCall[] | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role !== 'assistant') continue;
    if (!m.toolCalls?.length) return null;
    const answered = new Set<string>();
    for (let j = i + 1; j < messages.length; j++) {
      const result = messages[j];
      if (result.role === 'tool' && result.toolCallId) answered.add(result.toolCallId);
    }
    const missing = m.toolCalls.filter((c) => !answered.has(c.id));
    return missing.length ? missing : null;
  }
  return null;
}

/** Build a summarizer that compresses older messages with the active model (no tools). */
export function createModelSummarizer(
  callModel: ModelCaller,
  opts: { keepLastMessages?: number; maxSummaryChars?: number } = {},
): (messages: ProviderMessage[], signal?: AbortSignal) => Promise<ProviderMessage[]> {
  const keepLast = opts.keepLastMessages ?? 2;
  const maxSummaryChars = opts.maxSummaryChars ?? 4000;
  return async (messages, signal) => {
    const keep = messages.slice(Math.max(0, messages.length - keepLast));
    const older = messages.slice(0, Math.max(0, messages.length - keepLast));
    if (!older.length) return messages;
    const transcript = older
      .map((m) => {
        const tools = m.toolCalls?.length ? ` [tool calls: ${m.toolCalls.map((c) => `${c.name}(${truncate(c.arguments, 300, '…')})`).join('; ')}]` : '';
        return `${m.role.toUpperCase()}${m.name ? `(${m.name})` : ''}: ${truncate(m.content ?? '', 3000, '…')}${tools}`;
      })
      .join('\n\n');
    const summaryMessages: ProviderMessage[] = [
      {
        role: 'user',
        content: `Summarize the earlier part of this coding session for continuation. Keep: the user's goal and constraints, decisions made, files read or changed (with paths), commands run and their results, errors found, and what remains. Be concrete and brief.\n\n${truncate(transcript, 24000, '\n… [transcript truncated]')}`,
      },
    ];
    let summary = '';
    for await (const ev of callModel(summaryMessages, [], signal)) {
      if (ev.type === 'text') summary += ev.delta;
      else if (ev.type === 'error') throw new Error(ev.message);
    }
    summary = truncate(summary.trim(), maxSummaryChars, '…');
    if (!summary) return messages;
    return [{ role: 'user', content: `Summary of the earlier conversation:\n${summary}` }, ...keep];
  };
}

export interface RunAgentTurnOptions {
  runtime: AgentRuntime;
  callModel: ModelCaller;
  messages: ProviderMessage[];
  mode: AgentMode;
  system?: string;
  rules?: string;
  memory?: string;
  customInstructions?: string;
  workspace?: string;
  platform?: string;
  permissions?: PermissionMap;
  autonomy?: Autonomy;
  signal?: AbortSignal;
  onEvent?: (event: AgentEvent) => void | Promise<void>;
  maxIterations?: number;
  maxContextTokens?: number;
  reserveOutputTokens?: number;
  summarize?: (messages: ProviderMessage[], signal?: AbortSignal) => Promise<ProviderMessage[]>;
  requestApproval?: (info: ApprovalRequest) => Promise<boolean> | boolean;
  resumeState?: AgentLoopState;
  checkpointLabel?: string;
  tools?: ToolDefinition[];
  maxToolOutputChars?: number;
}

export interface RunAgentTurnResult {
  status: AgentLoopState['status'];
  messages: ProviderMessage[];
  finalText: string;
  reasoning: string;
  usage: TokenUsage;
  steps: AgentTaskStep[];
  checkpointIds: string[];
  state: AgentLoopState;
  error?: string;
}

function addUsage(total: TokenUsage, usage: TokenUsage): TokenUsage {
  return {
    inputTokens: total.inputTokens + (usage.inputTokens ?? 0),
    outputTokens: total.outputTokens + (usage.outputTokens ?? 0),
    totalTokens: (total.totalTokens ?? total.inputTokens + total.outputTokens) + (usage.totalTokens ?? (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0)),
    reasoningTokens: (total.reasoningTokens ?? 0) + (usage.reasoningTokens ?? 0),
  };
}

function isAbort(error: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  const name = (error as { name?: string } | null)?.name;
  return name === 'AbortError';
}

/**
 * Run one user turn through the autonomous loop. Resumable: pass the returned `state` as
 * `resumeState` after an abort or crash to continue answering pending tool calls.
 */
export async function runAgentTurn(opts: RunAgentTurnOptions): Promise<RunAgentTurnResult> {
  const {
    runtime,
    callModel,
    mode,
    autonomy = 'ask',
    permissions = {},
    signal,
    onEvent,
    maxIterations = 24,
    maxContextTokens = 120_000,
    reserveOutputTokens = 8_000,
    summarize,
    requestApproval,
    resumeState,
    maxToolOutputChars,
  } = opts;

  const emit = async (event: AgentEvent) => {
    if (onEvent) await onEvent(event);
  };

  const baseMessages: ProviderMessage[] = resumeState ? [...resumeState.messages] : opts.messages.map((m) => ({ ...m }));
  let messages: ProviderMessage[] = baseMessages;
  let iteration = resumeState?.iteration ?? 0;
  let usage: TokenUsage = resumeState?.usage ?? { inputTokens: 0, outputTokens: 0, totalTokens: 0, reasoningTokens: 0 };
  const steps: AgentTaskStep[] = resumeState?.steps ?? [];
  const checkpointIds: string[] = resumeState?.checkpointIds ?? [];
  let editCheckpointTaken = resumeState?.editCheckpointTaken ?? false;
  let lastText = resumeState?.finalText ?? '';
  let lastReasoning = '';

  const state: AgentLoopState = {
    status: 'running',
    messages,
    iteration,
    usage,
    steps,
    finalText: lastText,
    partialText: '',
    partialReasoning: '',
    startedAt: resumeState?.startedAt ?? Date.now(),
    checkpointIds,
    editCheckpointTaken,
    mode,
  };

  const meta = AGENT_MODES[mode] ?? AGENT_MODES.ask;
  const mcpBridge = runtime.mcp;
  // Read-only modes only get read-only MCP tools; edit, agent and debug modes get all of them.
  const mcpTools = (mcpBridge?.tools() ?? []).filter((tool) => meta.destructive || !mcpBridge?.isDestructive(tool.name));
  const mcpToolNames = new Set(mcpTools.map((tool) => tool.name));
  const modeTools = new Set(meta.tools);
  for (const name of mcpToolNames) modeTools.add(name);
  const toolDefs = [...(opts.tools ?? getToolDefinitions()).filter((d) => meta.tools.includes(d.name)), ...mcpTools];
  const basePrompt = opts.system
    ? `${opts.system}\n\n${buildSystemPrompt({ ...opts, mode })}`
    : buildSystemPrompt({ ...opts, mode });
  const systemPrompt = mcpTools.length
    ? `${basePrompt}\n\nMCP tools available: ${mcpTools.map((tool) => tool.name).join(', ')}. These come from Model Context Protocol servers the user connected. Call them like any other tool when they help with the task.`
    : basePrompt;

  const finish = async (status: AgentLoopState['status'], extra: { error?: string } = {}): Promise<RunAgentTurnResult> => {
    state.status = status;
    state.messages = messages;
    state.iteration = iteration;
    state.usage = usage;
    state.finalText = status === 'done' ? lastText : state.finalText || lastText;
    return {
      status,
      messages,
      finalText: state.finalText,
      reasoning: lastReasoning,
      usage,
      steps,
      checkpointIds,
      state,
      error: extra.error,
    };
  };

  const abortTurn = async (): Promise<RunAgentTurnResult> => {
    if (signal?.aborted) state.status = 'aborted';
    await emit({ type: 'aborted', state });
    return finish('aborted');
  };

  let pending: ToolCall[] | null = findDanglingToolCalls(messages);

  for (;;) {
    if (signal?.aborted) return abortTurn();

    if (!pending) {
      if (iteration >= maxIterations) {
        await emit({ type: 'notice', message: `Stopped after ${maxIterations} model iterations.` });
        const result = await finish('max_iterations', { error: `Reached the maximum of ${maxIterations} iterations.` });
        await emit({ type: 'error', message: result.error!, state });
        return result;
      }

      // Context budgeting: summarize earlier messages when the request would exceed the budget.
      const estimated = estimateMessagesTokens(systemPrompt, messages);
      if (estimated > maxContextTokens - reserveOutputTokens && summarize) {
        try {
          const shorter = await summarize(messages, signal);
          if (shorter.length < messages.length) {
            messages = shorter;
            state.messages = messages;
            await emit({ type: 'notice', message: `Context summarized to stay within the ${maxContextTokens.toLocaleString()} token budget.` });
          }
        } catch (error) {
          if (isAbort(error, signal)) return abortTurn();
          await emit({ type: 'notice', message: `Context summarization failed: ${(error as Error).message}` });
        }
      } else if (estimated > maxContextTokens - reserveOutputTokens) {
        await emit({ type: 'notice', message: 'Context is close to the configured limit; older messages were not summarized because no summarizer is configured.' });
      }

      await emit({ type: 'turn_start', iteration: iteration + 1, mode });
      const requestMessages: ProviderMessage[] = [{ role: 'system', content: systemPrompt }, ...messages];
      let assistantText = '';
      let reasoningText = '';
      let finishReason: string | undefined;
      const partialCalls = new Map<number, { id: string; name: string; args: string }>();

      try {
        const stream = callModel(requestMessages, toolDefs, signal);
        for await (const ev of stream as AsyncGenerator<StreamEvent, void, unknown>) {
          if (signal?.aborted) {
            state.partialText = assistantText;
            state.partialReasoning = reasoningText;
            return abortTurn();
          }
          switch (ev.type) {
            case 'text':
              assistantText += ev.delta;
              await emit({ type: 'assistant_delta', delta: ev.delta });
              break;
            case 'reasoning':
              reasoningText += ev.delta;
              await emit({ type: 'reasoning_delta', delta: ev.delta });
              break;
            case 'tool_call_start':
              partialCalls.set(ev.index, { id: ev.id || `call_${uid().slice(0, 8)}`, name: ev.name, args: '' });
              break;
            case 'tool_call_delta': {
              const entry = partialCalls.get(ev.index);
              if (entry) entry.args += ev.argumentsDelta;
              break;
            }
            case 'tool_call_end':
              break;
            case 'usage':
              usage = addUsage(usage, ev.usage);
              await emit({ type: 'usage', usage });
              break;
            case 'done':
              finishReason = ev.finishReason;
              break;
            case 'error': {
              const err = new Error(ev.message);
              (err as Error & { status?: number }).status = ev.status;
              throw err;
            }
          }
        }
      } catch (error) {
        if (isAbort(error, signal)) {
          state.partialText = assistantText;
          state.partialReasoning = reasoningText;
          return abortTurn();
        }
        const message = error instanceof Error ? error.message : String(error);
        const result = await finish('error', { error: message });
        await emit({ type: 'error', message, state });
        return result;
      }

      const toolCalls: ToolCall[] = [...partialCalls.entries()]
        .sort((a, b) => a[0] - b[0])
        .map(([, c]) => ({ id: c.id, name: c.name, arguments: c.args.trim() ? c.args : '{}' }));

      const assistantMessage: ProviderMessage = {
        role: 'assistant',
        content: assistantText,
        ...(reasoningText ? { reasoning: reasoningText } : {}),
        ...(toolCalls.length ? { toolCalls } : {}),
      } as ProviderMessage;
      messages = [...messages, assistantMessage];
      iteration += 1;
      state.messages = messages;
      state.iteration = iteration;
      state.partialText = '';
      state.partialReasoning = '';
      lastText = assistantText;
      lastReasoning = reasoningText;
      await emit({ type: 'assistant_message', content: assistantText, reasoning: reasoningText || undefined, toolCalls });

      if (!toolCalls.length) {
        state.finalText = assistantText;
        const result = await finish('done');
        await emit({ type: 'done', content: assistantText, state, finishReason });
        return result;
      }
      pending = toolCalls;
    }

    // Execute pending tool calls in order.
    for (const call of pending) {
      if (signal?.aborted) return abortTurn();
      const isMcp = mcpToolNames.has(call.name);
      const args = safeParseArgs(call.arguments || '{}');
      const kind = isMcp ? (mcpBridge?.isDestructive(call.name) ? 'command' : 'inspect') : toolKind(call.name);
      const title = isMcp ? (mcpBridge?.title?.(call.name, args) ?? call.name) : toolTitle(call);
      const destructive = isMcp ? Boolean(mcpBridge?.isDestructive(call.name)) : DESTRUCTIVE_TOOLS.has(call.name);
      const step: AgentTaskStep = {
        id: uid('step'),
        kind,
        title,
        detail: call.name,
        status: 'running',
        startedAt: Date.now(),
      };
      steps.push(step);
      await emit({ type: 'step', step: { ...step } });
      await emit({ type: 'tool_start', call, title, kind, destructive });

      let result: { ok: boolean; output: string; error?: string };

      if (!modeTools.has(call.name)) {
        result = {
          ok: false,
          output: `Error: tool "${call.name}" is not available in ${meta.label} mode.`,
          error: 'tool_not_allowed',
        };
      } else {
        const decision = resolvePermission(call.name, { permissions, autonomy, destructive });
        let permitted = decision === 'allow';
        if (decision === 'deny') {
          result = { ok: false, output: `Error: tool "${call.name}" is disabled by the user's tool permissions.`, error: 'permission_denied' };
        } else if (decision === 'ask') {
          const approval: ApprovalRequest = {
            call,
            tool: call.name,
            title,
            args,
            destructive,
            reason: destructive
              ? isMcp
                ? `The agent wants to use the MCP tool "${title}", which can act outside your workspace.`
                : `The agent wants to run "${call.name}" which changes your workspace or executes code.`
              : `The agent wants to run "${call.name}".`,
          };
          state.status = 'waiting_approval';
          await emit({ type: 'approval_request', request: approval });
          let approved = false;
          if (requestApproval) {
            try {
              approved = await requestApproval(approval);
            } catch {
              approved = false;
            }
          }
          if (signal?.aborted) return abortTurn();
          state.status = 'running';
          if (!approved) {
            result = {
              ok: false,
              output: requestApproval
                ? `Error: the user denied permission to run "${call.name}". Do not retry this action; continue without it or ask the user.`
                : `Error: "${call.name}" requires user approval, but no approval handler is configured.`,
              error: 'approval_denied',
            };
          } else {
            permitted = true;
            result = { ok: false, output: '' };
          }
        } else {
          result = { ok: false, output: '' };
        }

        if (permitted) {
          // Automatic checkpoint before the first edit of the turn.
          if ((call.name === 'apply_patch' || call.name === 'create_file' || call.name === 'delete_file') && !editCheckpointTaken && runtime.onCheckpoint) {
            const path = typeof args.path === 'string' ? args.path : 'file';
            let previous: string | null = null;
            try {
              previous = await runtime.readFile(path);
            } catch {
              previous = null;
            }
            try {
              const label = opts.checkpointLabel ?? `Before AI edits (${meta.label})`;
              const id = await runtime.onCheckpoint([path], label, { [path]: previous });
              checkpointIds.push(id);
              editCheckpointTaken = true;
              state.checkpointIds = checkpointIds;
              state.editCheckpointTaken = true;
              await emit({ type: 'checkpoint', id, label, files: [path] });
            } catch (error) {
              await emit({ type: 'notice', message: `Could not create a checkpoint: ${(error as Error).message}` });
            }
          }
          if (isMcp) {
            if (!mcpBridge) {
              result = { ok: false, output: `Error: MCP tool "${call.name}" is not available.`, error: 'mcp_unavailable' };
            } else {
              try {
                const res = await mcpBridge.call(call.name, call.arguments, signal);
                result = {
                  ok: res.ok,
                  output: res.ok
                    ? truncate(res.output, maxToolOutputChars ?? 16_000, '\n… [output truncated]')
                    : res.output || `Error: ${res.error ?? 'The MCP tool failed.'}`,
                  error: res.error,
                };
              } catch (error) {
                const message = error instanceof Error ? error.message : String(error);
                result = { ok: false, output: `Error: ${message}`, error: message };
              }
            }
          } else {
            result = await executeTool(call.name, call.arguments, runtime, { maxOutputChars: maxToolOutputChars });
          }
        }
      }

      const toolMessage: ProviderMessage = {
        role: 'tool',
        toolCallId: call.id,
        name: call.name,
        content: result.ok ? result.output : result.output || `Error: ${result.error ?? 'tool failed'}`,
      };
      messages = [...messages, toolMessage];
      state.messages = messages;
      step.status = result.ok ? 'done' : 'error';
      step.endedAt = Date.now();
      step.detail = truncate(result.ok ? result.output.replace(/\s+/g, ' ').trim() : result.error ?? result.output, 160, '…');
      await emit({ type: 'step', step: { ...step } });
      await emit({ type: 'tool_result', call, ok: result.ok, output: toolMessage.content });
    }
    pending = null;
  }
}
