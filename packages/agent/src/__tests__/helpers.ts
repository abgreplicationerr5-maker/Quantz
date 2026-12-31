import type { FileEntry, GitStatusResult, GrepMatch, ProviderMessage, StreamEvent, TokenUsage, ToolCall, ToolDefinition } from '@quantz/shared';
import { createIgnoreMatcher, normalizePath } from '@quantz/shared';
import type { AgentRuntime, CommandOptions, CommandResult, Diagnostic, GrepOptions, ModelCaller } from '../types';
import type { FileProvider } from '../codebase';

export interface CheckpointRecord {
  id: string;
  paths: string[];
  label: string;
  previous: Record<string, string | null>;
}

export class MemoryRuntime implements AgentRuntime {
  files = new Map<string, string>();
  commands: Array<{ command: string; opts?: CommandOptions }> = [];
  checkpoints: CheckpointRecord[] = [];
  deleted: string[] = [];
  diagnostics: Diagnostic[] = [];
  status: GitStatusResult | null = null;
  diff = '';
  previewUrl = 'http://localhost:5173';
  screenshotValue = 'data:image/png;base64,AAAA';
  docs = 'Example docs content';
  installs: Array<{ manager: string; pkg: string; dev?: boolean }> = [];
  commandHandler?: (command: string, opts?: CommandOptions) => CommandResult | Promise<CommandResult>;
  mcp?: AgentRuntime['mcp'];
  private checkpointSeq = 0;

  constructor(files: Record<string, string> = {}) {
    for (const [path, content] of Object.entries(files)) this.files.set(normalizePath(path), content);
  }

  async readFile(path: string): Promise<string> {
    const p = normalizePath(path);
    const content = this.files.get(p);
    if (content === undefined) throw new Error(`File not found: ${p}`);
    return content;
  }

  async writeFile(path: string, content: string): Promise<void> {
    this.files.set(normalizePath(path), content);
  }

  async deleteFile(path: string): Promise<void> {
    const p = normalizePath(path);
    if (!this.files.has(p)) throw new Error(`File not found: ${p}`);
    this.files.delete(p);
    this.deleted.push(p);
  }

  async listDir(path: string, depth = 1): Promise<FileEntry[]> {
    const base = normalizePath(path);
    const prefix = base ? `${base}/` : '';
    const entries = new Map<string, FileEntry>();
    for (const file of this.files.keys()) {
      if (prefix && !file.startsWith(prefix)) continue;
      if (file === base) continue;
      const rel = file.slice(prefix.length);
      const parts = rel.split('/');
      for (let i = 0; i < parts.length - 1; i++) {
        if (i + 1 <= depth) {
          const dir = prefix + parts.slice(0, i + 1).join('/');
          entries.set(dir, { path: dir, name: parts[i], type: 'dir' });
        }
      }
      if (parts.length <= depth) {
        const name = parts[parts.length - 1];
        entries.set(file, { path: file, name, type: 'file', size: this.files.get(file)!.length });
      }
    }
    return [...entries.values()].sort((a, b) => a.path.localeCompare(b.path));
  }

  async grep(query: string, opts: GrepOptions = {}): Promise<GrepMatch[]> {
    const flags = `${opts.caseSensitive === false ? 'i' : ''}g`;
    const pattern = opts.regex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    let re: RegExp;
    try {
      re = new RegExp(pattern, flags);
    } catch {
      return [];
    }
    const include = opts.include ? createIgnoreMatcher([opts.include], false) : null;
    const exclude = opts.exclude ? createIgnoreMatcher([opts.exclude], false) : null;
    const max = opts.maxResults ?? 100;
    const matches: GrepMatch[] = [];
    for (const [path, content] of this.files) {
      if (include && !include(path)) continue;
      if (exclude && exclude(path)) continue;
      const lines = content.split('\n');
      for (let i = 0; i < lines.length; i++) {
        re.lastIndex = 0;
        const m = re.exec(lines[i]);
        if (m) {
          matches.push({ path, line: i + 1, column: m.index + 1, text: lines[i] });
          if (matches.length >= max) return matches;
        }
      }
    }
    return matches;
  }

  async runCommand(command: string, opts?: CommandOptions): Promise<CommandResult> {
    this.commands.push({ command, opts });
    if (this.commandHandler) return this.commandHandler(command, opts);
    return { exitCode: 0, stdout: `ran: ${command}`, stderr: '', durationMs: 5 };
  }

  async getDiagnostics(path?: string): Promise<Diagnostic[]> {
    return path ? this.diagnostics.filter((d) => d.path === path) : this.diagnostics;
  }

  async gitStatus(): Promise<GitStatusResult | null> {
    return this.status;
  }

  async gitDiff(): Promise<string> {
    return this.diff;
  }

  async openPreview(): Promise<string> {
    return this.previewUrl;
  }

  async screenshot(): Promise<string> {
    return this.screenshotValue;
  }

  async fetchDocs(): Promise<string> {
    return this.docs;
  }

  async installDependency(manager: string, pkg: string, dev?: boolean): Promise<CommandResult> {
    this.installs.push({ manager, pkg, dev });
    return { exitCode: 0, stdout: `installed ${pkg}`, stderr: '', durationMs: 1 };
  }

  async onCheckpoint(paths: string[], label: string, previous: Record<string, string | null>): Promise<string> {
    this.checkpointSeq += 1;
    const id = `cp_${this.checkpointSeq}`;
    this.checkpoints.push({ id, paths, label, previous });
    return id;
  }

  fileProvider(): FileProvider {
    return {
      listFiles: async () => {
        const entries: FileEntry[] = [];
        const dirs = new Set<string>();
        for (const path of this.files.keys()) {
          entries.push({ path, name: path.split('/').pop()!, type: 'file', size: this.files.get(path)!.length });
          const parts = path.split('/');
          for (let i = 1; i < parts.length; i++) {
            const dir = parts.slice(0, i).join('/');
            if (!dirs.has(dir)) {
              dirs.add(dir);
              entries.push({ path: dir, name: parts[i - 1], type: 'dir' });
            }
          }
        }
        return entries;
      },
      readFile: async (path) => {
        const content = this.files.get(normalizePath(path));
        if (content === undefined) throw new Error(`File not found: ${path}`);
        return content;
      },
    };
  }
}

export interface ScriptedResponse {
  text?: string;
  reasoning?: string;
  toolCalls?: Array<{ id?: string; name: string; args: unknown }>;
  usage?: TokenUsage;
  error?: string;
}

export interface ModelCall {
  messages: ProviderMessage[];
  tools: ToolDefinition[];
}

/** Build a ModelCaller that replays a scripted list of responses. */
export function scriptedModel(responses: ScriptedResponse[]): { callModel: ModelCaller; calls: ModelCall[] } {
  const calls: ModelCall[] = [];
  let index = 0;
  const callModel: ModelCaller = async function* (messages, tools) {
    calls.push({ messages: messages.map((m) => ({ ...m })), tools: tools.map((t) => ({ ...t })) });
    const response = responses[Math.min(index, responses.length - 1)];
    index += 1;
    if (!response) {
      yield { type: 'error', message: 'No scripted response available' };
      return;
    }
    if (response.reasoning) {
      const half = Math.ceil(response.reasoning.length / 2);
      yield { type: 'reasoning', delta: response.reasoning.slice(0, half) };
      yield { type: 'reasoning', delta: response.reasoning.slice(half) };
    }
    if (response.text) {
      const words = response.text.split(/(\s+)/).filter(Boolean);
      for (const word of words) yield { type: 'text', delta: word };
    }
    if (response.toolCalls) {
      let i = 0;
      for (const call of response.toolCalls) {
        const id = call.id ?? `call_${index}_${i}`;
        const args = JSON.stringify(call.args ?? {});
        const mid = Math.ceil(args.length / 2);
        yield { type: 'tool_call_start', index: i, id, name: call.name };
        yield { type: 'tool_call_delta', index: i, argumentsDelta: args.slice(0, mid) };
        yield { type: 'tool_call_delta', index: i, argumentsDelta: args.slice(mid) };
        yield { type: 'tool_call_end', index: i };
        i += 1;
      }
    }
    if (response.usage) yield { type: 'usage', usage: response.usage };
    if (response.error) {
      yield { type: 'error', message: response.error };
      return;
    }
    yield { type: 'done', finishReason: response.toolCalls?.length ? 'tool_calls' : 'stop' };
  };
  return { callModel, calls };
}

/** Collect StreamEvents from a ModelCaller for direct tests. */
export async function collect(callModel: ModelCaller, messages: ProviderMessage[] = [], tools: ToolDefinition[] = []): Promise<StreamEvent[]> {
  const events: StreamEvent[] = [];
  for await (const ev of callModel(messages, tools)) events.push(ev);
  return events;
}

export function toolCall(name: string, args: unknown, id?: string): ToolCall {
  return { id: id ?? `call_${name}`, name, arguments: JSON.stringify(args) };
}
