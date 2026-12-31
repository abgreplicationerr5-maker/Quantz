import { describe, expect, it } from 'vitest';
import type { AgentMode, ProviderMessage, StreamEvent } from '@quantz/shared';
import {
  AGENT_MODES,
  buildSystemPrompt,
  createModelSummarizer,
  getToolsForMode,
  resolvePermission,
  runAgentTurn,
} from '../loop';
import type { AgentEvent, AgentRuntime, ModelCaller, ApprovalRequest } from '../types';
import { MemoryRuntime, collect, scriptedModel } from './helpers';

describe('AGENT_MODES and permissions', () => {
  it('defines the six behaviours with the right tool access', () => {
    expect(Object.keys(AGENT_MODES).sort()).toEqual(['agent', 'ask', 'debug', 'edit', 'plan', 'review']);
    expect(getToolsForMode('ask')).not.toContain('apply_patch');
    expect(getToolsForMode('plan')).not.toContain('run_command');
    expect(getToolsForMode('review')).not.toContain('apply_patch');
    expect(getToolsForMode('edit')).toContain('apply_patch');
    expect(getToolsForMode('edit')).not.toContain('run_command');
    expect(getToolsForMode('debug')).toEqual(expect.arrayContaining(['apply_patch', 'run_tests', 'run_command']));
    expect(getToolsForMode('agent')).toEqual(expect.arrayContaining(['apply_patch', 'delete_file', 'run_tests', 'install_dependency']));
  });

  it('resolves permissions with defaults, autonomy and explicit overrides', () => {
    expect(resolvePermission('read_file', { autonomy: 'ask' })).toBe('allow');
    expect(resolvePermission('apply_patch', { autonomy: 'ask' })).toBe('ask');
    expect(resolvePermission('apply_patch', { autonomy: 'auto-edit' })).toBe('allow');
    expect(resolvePermission('run_command', { autonomy: 'auto-edit' })).toBe('ask');
    expect(resolvePermission('run_command', { autonomy: 'full-auto' })).toBe('allow');
    expect(resolvePermission('delete_file', { autonomy: 'full-auto' })).toBe('ask');
    expect(resolvePermission('apply_patch', { autonomy: 'full-auto', permissions: { apply_patch: 'deny' } })).toBe('deny');
    expect(resolvePermission('delete_file', { autonomy: 'ask', permissions: { delete_file: 'allow' } })).toBe('allow');
    expect(resolvePermission('run_command', { autonomy: 'full-auto', permissions: { '*': 'ask' } })).toBe('ask');
  });

  it('builds a mode-aware system prompt with rules, memory and custom instructions', () => {
    const prompt = buildSystemPrompt({
      mode: 'debug',
      rules: 'Always run the unit tests.',
      memory: 'The API lives in src/server.ts',
      customInstructions: 'Use tabs.',
      workspace: 'quantz-demo',
    });
    expect(prompt).toContain('You are in Debug mode');
    expect(prompt).toContain('Available tools in this mode');
    expect(prompt).toContain('Always run the unit tests.');
    expect(prompt).toContain('The API lives in src/server.ts');
    expect(prompt).toContain('Use tabs.');
    expect(prompt).toContain('quantz-demo');
    expect(prompt).toContain('run_tests');
    expect(prompt).not.toContain('You are in Ask mode');
  });
});

describe('runAgentTurn', () => {
  it('inspects, edits and finishes, creating a checkpoint before the first edit', async () => {
    const runtime = new MemoryRuntime({ 'src/app.ts': 'export const value = 1;\n' });
    const { callModel, calls } = scriptedModel([
      { text: 'I will inspect the file first.', toolCalls: [{ name: 'read_file', args: { path: 'src/app.ts' } }] },
      { toolCalls: [{ name: 'apply_patch', args: { path: 'src/app.ts', edits: [{ old_text: 'export const value = 1;', new_text: 'export const value = 2;' }] } }] },
      { text: 'Updated value to 2.', usage: { inputTokens: 10, outputTokens: 4 } },
    ]);
    const events: AgentEvent[] = [];
    const result = await runAgentTurn({
      runtime,
      callModel,
      messages: [{ role: 'user', content: 'Change value to 2' }],
      mode: 'agent',
      autonomy: 'full-auto',
      system: 'Custom base instructions.',
      onEvent: (e) => {
        events.push(e);
      },
    });

    expect(result.status).toBe('done');
    expect(result.finalText).toBe('Updated value to 2.');
    expect(runtime.files.get('src/app.ts')).toBe('export const value = 2;\n');
    expect(calls).toHaveLength(3);
    expect(calls[0].tools.map((t) => t.name)).toEqual(expect.arrayContaining(['read_file', 'apply_patch', 'run_tests']));
    expect(calls[0].messages[0]).toMatchObject({ role: 'system' });
    expect(calls[0].messages[0].content).toContain('Custom base instructions.');
    expect(calls[0].messages[0].content).toContain('You are in Agent mode');

    expect(runtime.checkpoints).toHaveLength(1);
    expect(runtime.checkpoints[0].paths).toEqual(['src/app.ts']);
    expect(runtime.checkpoints[0].previous).toEqual({ 'src/app.ts': 'export const value = 1;\n' });
    expect(runtime.checkpoints[0].label).toContain('Before AI edits');

    const types = events.map((e) => e.type);
    expect(types).toContain('turn_start');
    expect(types).toContain('assistant_delta');
    expect(types).toContain('tool_start');
    expect(types).toContain('tool_result');
    expect(types).toContain('checkpoint');
    expect(types).toContain('done');
    expect(result.checkpointIds).toEqual(['cp_1']);
    expect(result.steps.map((s) => s.kind)).toEqual(['inspect', 'edit']);
    expect(result.steps.every((s) => s.status === 'done')).toBe(true);
    expect(result.usage.inputTokens).toBe(10);
    expect(result.usage.outputTokens).toBe(4);
    expect(result.messages.map((m) => m.role)).toEqual(['user', 'assistant', 'tool', 'assistant', 'tool', 'assistant']);
    const toolMessages = result.messages.filter((m) => m.role === 'tool');
    expect(toolMessages[0].name).toBe('read_file');
    expect(toolMessages[0].content).toContain('export const value = 1;');
    expect(toolMessages[1].content).toContain('Patched src/app.ts');
  });

  it('asks for approval on destructive tools and respects a denial', async () => {
    const runtime = new MemoryRuntime({ 'src/app.ts': 'export const value = 1;\n' });
    const { callModel } = scriptedModel([
      { toolCalls: [{ name: 'apply_patch', args: { path: 'src/app.ts', edits: [{ old_text: 'value = 1', new_text: 'value = 9' }] } }] },
      { text: 'Understood, I did not change the file.' },
    ]);
    const approvals: ApprovalRequest[] = [];
    const result = await runAgentTurn({
      runtime,
      callModel,
      messages: [{ role: 'user', content: 'Change value to 9' }],
      mode: 'agent',
      autonomy: 'ask',
      requestApproval: async (info) => {
        approvals.push(info);
        return false;
      },
    });
    expect(result.status).toBe('done');
    expect(approvals).toHaveLength(1);
    expect(approvals[0].tool).toBe('apply_patch');
    expect(approvals[0].destructive).toBe(true);
    expect(runtime.files.get('src/app.ts')).toBe('export const value = 1;\n');
    const toolResult = result.messages.find((m) => m.role === 'tool');
    expect(toolResult?.content).toContain('denied permission');
  });

  it('auto-edit approves file edits but still asks before running tests', async () => {
    const runtime = new MemoryRuntime({ 'a.ts': 'const a = 1;\n', 'package.json': '{"scripts":{"test":"vitest run"}}' });
    const { callModel } = scriptedModel([
      { toolCalls: [{ name: 'apply_patch', args: { path: 'a.ts', edits: [{ old_text: 'const a = 1;', new_text: 'const a = 2;' }] } }] },
      { toolCalls: [{ name: 'run_tests', args: {} }] },
      { text: 'Edited the file. Tests were not approved.' },
    ]);
    const approvals: string[] = [];
    const result = await runAgentTurn({
      runtime,
      callModel,
      messages: [{ role: 'user', content: 'Update a and run tests' }],
      mode: 'agent',
      autonomy: 'auto-edit',
      requestApproval: (info) => {
        approvals.push(info.tool);
        return false;
      },
    });
    expect(approvals).toEqual(['run_tests']);
    expect(runtime.files.get('a.ts')).toBe('const a = 2;\n');
    expect(runtime.commands).toHaveLength(0);
    expect(runtime.checkpoints).toHaveLength(1);
    expect(result.status).toBe('done');
  });

  it('enforces mode restrictions even if the model calls a forbidden tool', async () => {
    const runtime = new MemoryRuntime({ 'a.ts': 'const a = 1;\n' });
    const { callModel, calls } = scriptedModel([
      { toolCalls: [{ name: 'apply_patch', args: { path: 'a.ts', edits: [{ old_text: 'const a = 1;', new_text: 'const a = 2;' }] } }] },
      { text: 'I can only suggest the change.' },
    ]);
    const result = await runAgentTurn({ runtime, callModel, messages: [{ role: 'user', content: 'Edit a.ts' }], mode: 'ask', autonomy: 'full-auto' });
    expect(calls[0].tools.map((t) => t.name)).not.toContain('apply_patch');
    expect(runtime.files.get('a.ts')).toBe('const a = 1;\n');
    expect(result.status).toBe('done');
    const toolMsg = result.messages.find((m) => m.role === 'tool');
    expect(toolMsg?.content).toContain('not available in Ask mode');
  });

  it('summarizes context before calling the model when the budget is exceeded', async () => {
    const runtime = new MemoryRuntime();
    const { callModel, calls } = scriptedModel([{ text: 'Done.' }]);
    const events: AgentEvent[] = [];
    const result = await runAgentTurn({
      runtime,
      callModel,
      messages: [
        { role: 'user', content: 'old message '.repeat(200) },
        { role: 'assistant', content: 'old answer '.repeat(200) },
        { role: 'user', content: 'latest question' },
      ],
      mode: 'ask',
      maxContextTokens: 200,
      reserveOutputTokens: 20,
      summarize: async (msgs) => [{ role: 'user', content: `Compressed ${msgs.length} messages` }, msgs[msgs.length - 1]],
      onEvent: (e) => {
        events.push(e);
      },
    });
    expect(result.status).toBe('done');
    expect(events.some((e) => e.type === 'notice' && /summarized/i.test(e.message))).toBe(true);
    const sent = calls[0].messages;
    expect(sent[0].role).toBe('system');
    expect(sent[1]).toEqual({ role: 'user', content: 'Compressed 3 messages' });
    expect(sent).toHaveLength(3);
  });

  it('aborts mid-stream and resumes from the saved state', async () => {
    const runtime = new MemoryRuntime();
    const controller = new AbortController();
    const firstModel: ModelCaller = async function* () {
      yield { type: 'text', delta: 'Partial ' };
      controller.abort();
      yield { type: 'text', delta: 'should not appear' };
      yield { type: 'done' };
    };
    const events: AgentEvent[] = [];
    const first = await runAgentTurn({
      runtime,
      callModel: firstModel,
      messages: [{ role: 'user', content: 'Say hi' }],
      mode: 'ask',
      signal: controller.signal,
      onEvent: (e) => {
        events.push(e);
      },
    });
    expect(first.status).toBe('aborted');
    expect(first.state.partialText).toBe('Partial ');
    expect(first.state.messages).toEqual([{ role: 'user', content: 'Say hi' }]);
    expect(events.some((e) => e.type === 'aborted')).toBe(true);

    const { callModel, calls } = scriptedModel([{ text: 'Resumed answer.' }]);
    const second = await runAgentTurn({ runtime, callModel, messages: [], mode: 'ask', resumeState: first.state });
    expect(second.status).toBe('done');
    expect(second.finalText).toBe('Resumed answer.');
    expect(second.messages.map((m) => m.role)).toEqual(['user', 'assistant']);
    expect(calls[0].messages[1]).toEqual({ role: 'user', content: 'Say hi' });
  });

  it('re-executes pending tool calls after an interruption between tools', async () => {
    const controller = new AbortController();
    const runtime1 = new MemoryRuntime({ 'a.txt': 'AAA', 'b.txt': 'BBB' });
    const originalRead = runtime1.readFile.bind(runtime1);
    runtime1.readFile = async (path: string) => {
      const content = await originalRead(path);
      if (path === 'a.txt') controller.abort();
      return content;
    };
    const firstModel: ModelCaller = async function* () {
      yield { type: 'tool_call_start', index: 0, id: 'r1', name: 'read_file' };
      yield { type: 'tool_call_delta', index: 0, argumentsDelta: '{"path":"a.txt"}' };
      yield { type: 'tool_call_end', index: 0 };
      yield { type: 'tool_call_start', index: 1, id: 'r2', name: 'read_file' };
      yield { type: 'tool_call_delta', index: 1, argumentsDelta: '{"path":"b.txt"}' };
      yield { type: 'tool_call_end', index: 1 };
      yield { type: 'done' };
    };
    const first = await runAgentTurn({
      runtime: runtime1,
      callModel: firstModel,
      messages: [{ role: 'user', content: 'Read both files' }],
      mode: 'agent',
      signal: controller.signal,
    });
    expect(first.status).toBe('aborted');
    expect(first.messages.map((m) => m.role)).toEqual(['user', 'assistant', 'tool']);
    expect(first.messages[2].toolCallId).toBe('r1');

    const runtime2 = new MemoryRuntime({ 'a.txt': 'AAA', 'b.txt': 'BBB' });
    const { callModel, calls } = scriptedModel([{ text: 'Both files read: AAA and BBB.' }]);
    const second = await runAgentTurn({ runtime: runtime2, callModel, messages: [], mode: 'agent', resumeState: first.state });
    expect(second.status).toBe('done');
    expect(second.messages.map((m) => m.role)).toEqual(['user', 'assistant', 'tool', 'tool', 'assistant']);
    const tools = second.messages.filter((m) => m.role === 'tool');
    expect(tools.map((t) => t.toolCallId)).toEqual(['r1', 'r2']);
    expect(tools[1].content).toBe('BBB');
    expect(calls).toHaveLength(1);
    expect(calls[0].messages.filter((m) => m.role === 'tool')).toHaveLength(2);
  });

  it('stops at maxIterations and reports tool errors back to the model', async () => {
    const runtime = new MemoryRuntime();
    const { callModel } = scriptedModel([
      { toolCalls: [{ name: 'read_file', args: { path: 'missing.txt' } }] },
      { toolCalls: [{ name: 'read_file', args: { path: 'still-missing.txt' } }] },
      { text: 'never reached' },
    ]);
    const events: AgentEvent[] = [];
    const result = await runAgentTurn({
      runtime,
      callModel,
      messages: [{ role: 'user', content: 'loop' }],
      mode: 'ask',
      maxIterations: 2,
      onEvent: (e) => {
        events.push(e);
      },
    });
    expect(result.status).toBe('max_iterations');
    const toolResults = result.messages.filter((m) => m.role === 'tool');
    expect(toolResults).toHaveLength(2);
    expect(toolResults[0].content).toContain('File not found');
    expect(result.steps.every((s) => s.status === 'error')).toBe(true);
    expect(events.some((e) => e.type === 'error')).toBe(true);
  });

  it('turns a provider error event into an error result', async () => {
    const runtime = new MemoryRuntime();
    const { callModel } = scriptedModel([{ text: 'partial', error: 'Upstream 503: overloaded' }]);
    const events: AgentEvent[] = [];
    const result = await runAgentTurn({
      runtime,
      callModel,
      messages: [{ role: 'user', content: 'hi' }],
      mode: 'ask',
      onEvent: (e) => {
        events.push(e);
      },
    });
    expect(result.status).toBe('error');
    expect(result.error).toContain('overloaded');
    expect(events.some((e) => e.type === 'error' && e.message.includes('overloaded'))).toBe(true);
    expect(result.messages).toHaveLength(1);
  });

  it('emits reasoning deltas', async () => {
    const runtime = new MemoryRuntime();
    const { callModel } = scriptedModel([{ reasoning: 'Let me think.', text: 'Answer.' }]);
    const events: AgentEvent[] = [];
    await runAgentTurn({
      runtime,
      callModel,
      messages: [{ role: 'user', content: 'question' }],
      mode: 'ask',
      onEvent: (e) => {
        events.push(e);
      },
    });
    const reasoning = events.filter((e) => e.type === 'reasoning_delta').map((e) => (e as { delta: string }).delta).join('');
    expect(reasoning).toBe('Let me think.');
  });
});

describe('createModelSummarizer', () => {
  it('replaces older messages with a summary and keeps the latest ones', async () => {
    const { callModel } = scriptedModel([{ text: 'The user wants to fix a bug in src/a.ts.' }]);
    const summarize = createModelSummarizer(callModel, { keepLastMessages: 1 });
    const messages: ProviderMessage[] = [
      { role: 'user', content: 'Fix the bug in src/a.ts. '.repeat(50) },
      { role: 'assistant', content: 'I will inspect it.' },
      { role: 'user', content: 'Also run the tests.' },
    ];
    const out = await summarize(messages);
    expect(out).toHaveLength(2);
    expect(out[0].role).toBe('user');
    expect(out[0].content).toContain('src/a.ts');
    expect(out[1]).toEqual(messages[2]);
  });

  it('returns the original messages when there is nothing to compress', async () => {
    const { callModel, calls } = scriptedModel([{ text: 'unused' }]);
    const summarize = createModelSummarizer(callModel, { keepLastMessages: 5 });
    const messages: ProviderMessage[] = [{ role: 'user', content: 'only one' }];
    expect(await summarize(messages)).toEqual(messages);
    expect(calls).toHaveLength(0);
  });
});

describe('tool streaming assembly', () => {
  it('collects streamed events from the scripted model helper', async () => {
    const { callModel } = scriptedModel([{ text: 'ok', toolCalls: [{ id: 't1', name: 'list_dir', args: { path: '' } }] }]);
    const events: StreamEvent[] = await collect(callModel);
    expect(events.filter((e) => e.type === 'text').map((e) => (e as { delta: string }).delta).join('')).toBe('ok');
    expect(events.some((e) => e.type === 'tool_call_start' && e.name === 'list_dir' && e.id === 't1')).toBe(true);
    expect(events.at(-1)).toEqual({ type: 'done', finishReason: 'tool_calls' });
  });
});

// Keep an explicit unused import check for AgentRuntime typing usage.
const _runtimeTypeCheck: AgentRuntime | null = null;
void _runtimeTypeCheck;
const _modeCheck: AgentMode = 'agent';
void _modeCheck;
