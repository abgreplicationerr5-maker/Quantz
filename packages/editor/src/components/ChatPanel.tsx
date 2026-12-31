import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  AlertCircle,
  ArrowUp,
  AtSign,
  Bot,
  Bug,
  Check,
  ChevronDown,
  ChevronRight,
  Circle,
  Cloud,
  Code2,
  Copy,
  Cpu,
  GitBranch,
  History,
  Image as ImageIcon,
  ListTree,
  Loader2,
  MessageSquare,
  Paperclip,
  Pencil,
  Pin,
  Plus,
  RefreshCw,
  ScanSearch,
  Square,
  Star,
  Trash2,
  Wrench,
  X,
  XCircle,
} from 'lucide-react';
import type { AgentMode, Attachment, ChatMessage, ContextRef, ContextRefKind } from '@quantz/shared';
import { basename, uid } from '@quantz/shared';
import { AGENT_MODES } from '@quantz/agent';
import {
  Badge,
  Button,
  CopyButton,
  IconButton,
  Kbd,
  MenuList,
  Popover,
  ProviderLogo,
  QuantzMark,
  Spinner,
  cn,
  menuPanelClass,
  type MenuItem,
} from '@quantz/ui';
import { QZ } from '../lib/context';
import { activeConversation, useChatStore } from '../state/chat-store';
import { useAppStore } from '../state/app-store';
import { useEnvStore } from '../state/env-store';
import {
  branchConversation,
  deleteConversation,
  editAndResend,
  sendMessage,
  startNewConversation,
  stopStreaming,
} from '../lib/chat';
import { ensureCatalogForActive, loadLocalModel, refreshFreeModels, refreshLocalModels, refreshModels, unlockVault } from '../lib/credentials';

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

function relTime(ts: number): string {
  const diff = Date.now() - ts;
  if (diff < 45_000) return 'just now';
  if (diff < 3_600_000) return `${Math.max(1, Math.floor(diff / 60_000))}m ago`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h ago`;
  if (diff < 7 * 86_400_000) return `${Math.floor(diff / 86_400_000)}d ago`;
  return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

function formatContext(n?: number): string | null {
  if (!n) return null;
  if (n >= 1_000_000) return `${Math.round(n / 100_000) / 10}M`;
  return `${Math.round(n / 1024)}K`;
}

const AGENT_ICONS: Record<AgentMode, ReactNode> = {
  ask: <MessageSquare size={13} />,
  edit: <Pencil size={13} />,
  agent: <Bot size={13} />,
  plan: <ListTree size={13} />,
  debug: <Bug size={13} />,
  review: <ScanSearch size={13} />,
};

const AGENT_ORDER: AgentMode[] = ['agent', 'ask', 'edit', 'plan', 'debug', 'review'];

const CONTEXT_KINDS: Array<{ kind: ContextRefKind; label: string; needsValue: 'file' | 'optional' | null }> = [
  { kind: 'selection', label: 'Current selection', needsValue: null },
  { kind: 'file', label: 'Active file', needsValue: 'file' },
  { kind: 'problems', label: 'Problems in workspace', needsValue: null },
  { kind: 'git', label: 'Git changes', needsValue: null },
  { kind: 'terminal', label: 'Terminal output', needsValue: null },
  { kind: 'codebase', label: 'Codebase index', needsValue: 'optional' },
  { kind: 'web', label: 'Web search (Exa)', needsValue: 'optional' },
];

function contextIcon(kind: ContextRefKind): ReactNode {
  switch (kind) {
    case 'file':
      return <Code2 size={11} />;
    case 'web':
      return <ScanSearch size={11} />;
    case 'git':
      return <GitBranch size={11} />;
    default:
      return <AtSign size={11} />;
  }
}

function providerLogoForMessage(msg: ChatMessage): string {
  const label = (msg.provider ?? '').toLowerCase();
  if (label.includes('ai horde')) return 'aihorde';
  if (label.includes('gradio')) return 'gradio';
  if (label.includes('local') || label.includes('environment')) return 'local';
  if (label.includes('puter')) return 'puter';
  if (label.includes('custom free')) return 'custom-free';
  const map: Record<string, string> = {
    openai: 'openai',
    anthropic: 'anthropic',
    google: 'google',
    openrouter: 'openrouter',
    deepseek: 'deepseek',
    groq: 'groq',
    mistral: 'mistral',
    xai: 'xai',
    together: 'together',
    fireworks: 'fireworks',
    cerebras: 'cerebras',
    cohere: 'cohere',
    huggingface: 'huggingface',
    'azure openai': 'azure-openai',
    'amazon bedrock': 'amazon-bedrock',
    'cloudflare workers ai': 'cloudflare',
    ollama: 'ollama',
    'llama.cpp': 'llamacpp',
    'custom openai': 'custom-openai',
  };
  for (const [k, v] of Object.entries(map)) if (label.includes(k)) return v;
  return 'quantz';
}

/* ------------------------------------------------------------------ */
/* Markdown                                                            */
/* ------------------------------------------------------------------ */

function CodeBlock({ code, lang }: { code: string; lang: string }) {
  return (
    <div className="group/code my-2 overflow-hidden rounded-md border border-line bg-bg">
      <div className="flex h-7 items-center justify-between border-b border-line-soft bg-surface px-2.5">
        <span className="font-mono text-[10.5px] uppercase tracking-wide text-faint">{lang || 'code'}</span>
        <CopyButton text={code} label="Copy code" />
      </div>
      <pre className="overflow-x-auto p-2.5 text-xs leading-[19px]">
        <code className="font-code text-ink">{code}</code>
      </pre>
    </div>
  );
}

function MarkdownContent({ content }: { content: string }) {
  return (
    <div className="qz-md qz-chat-md break-words text-ink">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          pre({ children }) {
            const child = Array.isArray(children) ? children[0] : children;
            const props = (child as { props?: { className?: string; children?: ReactNode } } | null)?.props;
            const className = props?.className ?? '';
            const lang = /language-([\w+#-]+)/.exec(className)?.[1] ?? '';
            const raw = props?.children;
            const code = (Array.isArray(raw) ? raw.join('') : String(raw ?? '')).replace(/\n$/, '');
            return <CodeBlock code={code} lang={lang} />;
          },
          code({ children, className }) {
            if (className && /language-/.test(className)) {
              return <code className="font-code text-xs text-ink">{children}</code>;
            }
            return <code className="rounded bg-elevated px-1 py-0.5 font-code text-[12px] text-ink">{children}</code>;
          },
          a({ href, children }) {
            return (
              <a
                href={href}
                className="text-accent underline decoration-accent/40 underline-offset-2 hover:decoration-accent"
                onClick={(e) => {
                  e.preventDefault();
                  if (href) window.dispatchEvent(new CustomEvent('quantz:open-external', { detail: { url: href } }));
                }}
              >
                {children}
              </a>
            );
          },
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Steps / activity                                                    */
/* ------------------------------------------------------------------ */

function StepsList({ message }: { message: ChatMessage }) {
  const steps = message.steps ?? [];
  const [open, setOpen] = useState(false);
  if (!steps.length) return null;
  const running = steps.filter((s) => s.status === 'running').length;
  const failed = steps.filter((s) => s.status === 'error').length;
  const edits = steps.filter((s) => s.kind === 'edit').length;
  const commands = steps.filter((s) => s.kind === 'command' || s.kind === 'test').length;
  return (
    <div className="mb-2">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex items-center gap-1.5 text-2xs text-muted transition-colors hover:text-ink"
      >
        {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
        {running > 0 && <Loader2 size={11} className="animate-spin text-accent" />}
        <span className="font-medium">
          {running > 0 ? 'Working' : 'Activity'} · {steps.length} step{steps.length === 1 ? '' : 's'}
        </span>
        <span className="text-faint">
          {edits > 0 ? ` · ${edits} edit${edits === 1 ? '' : 's'}` : ''}
          {commands > 0 ? ` · ${commands} command${commands === 1 ? '' : 's'}` : ''}
          {failed > 0 ? ` · ${failed} failed` : ''}
        </span>
      </button>
      {open && (
        <div className="mt-1.5 space-y-1 rounded-md border border-line-soft bg-bg/50 p-2">
          {steps.map((s) => (
            <div key={s.id} className="flex items-start gap-2 text-xs">
              <span className="mt-0.5 shrink-0">
                {s.status === 'running' ? (
                  <Loader2 size={12} className="animate-spin text-accent" />
                ) : s.status === 'done' ? (
                  <Check size={12} className="text-added" />
                ) : s.status === 'error' ? (
                  <XCircle size={12} className="text-danger" />
                ) : s.status === 'skipped' ? (
                  <Circle size={12} className="text-faint" />
                ) : (
                  <Circle size={12} className="text-faint" />
                )}
              </span>
              <div className="min-w-0 flex-1">
                <div className={cn('truncate', s.status === 'error' ? 'text-danger' : 'text-ink')}>{s.title}</div>
                {s.detail && <div className="mt-0.5 line-clamp-2 break-words font-mono text-[11px] leading-4 text-faint">{s.detail}</div>}
              </div>
              <span className="shrink-0 text-[10px] uppercase tracking-wide text-faint">{s.kind}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Messages                                                            */
/* ------------------------------------------------------------------ */

function ContextChips({ refs }: { refs: ContextRef[] }) {
  if (!refs.length) return null;
  return (
    <div className="mb-1.5 flex flex-wrap gap-1">
      {refs.map((r) => {
        const included = Boolean(r.content && !r.content.startsWith('(Could not'));
        return (
          <span
            key={`${r.kind}:${r.value}:${r.label}`}
            title={included ? `${r.content?.length ?? 0} characters included${r.content?.includes('not included') ? ' (truncated)' : ''}` : (r.content ?? 'Not resolved')}
            className={cn(
              'inline-flex max-w-[220px] items-center gap-1 rounded border px-1.5 py-0.5 text-[10.5px]',
              included ? 'border-line bg-elevated text-muted' : 'border-warn/30 bg-warn/5 text-warn',
            )}
          >
            {contextIcon(r.kind)}
            <span className="truncate">@{r.kind === 'file' || r.kind === 'folder' ? r.label : r.kind}</span>
          </span>
        );
      })}
    </div>
  );
}

function UserMessage({
  message,
  canEdit,
  onEdit,
}: {
  message: ChatMessage;
  canEdit: boolean;
  onEdit: (text: string) => Promise<void>;
}) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(message.content);
  const [busy, setBusy] = useState(false);
  return (
    <div className="group flex flex-col items-end gap-1 py-2" data-message-id={message.id} data-message-role="user">
      <div className="max-w-[92%] rounded-lg rounded-br-sm border border-line bg-elevated px-3 py-2 shadow-inset-line">
        {(message.contextRefs?.length ?? 0) > 0 && <ContextChips refs={message.contextRefs!} />}
        {message.attachments && message.attachments.length > 0 && (
          <div className="mb-1.5 flex flex-wrap justify-end gap-1">
            {message.attachments.map((a) => (
              <span key={a.id} className="inline-flex max-w-[200px] items-center gap-1 rounded border border-line bg-surface px-1.5 py-0.5 text-[10.5px] text-muted">
                {a.kind === 'image' ? <ImageIcon size={11} /> : <Paperclip size={11} />}
                <span className="truncate">{a.name}</span>
              </span>
            ))}
          </div>
        )}
        {editing ? (
          <div className="w-[min(420px,70vw)]">
            <textarea
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  setEditing(false);
                  setText(message.content);
                } else if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  if (!text.trim() || busy) return;
                  setBusy(true);
                  void onEdit(text).finally(() => setBusy(false));
                }
              }}
              rows={Math.min(8, Math.max(2, Math.ceil(text.length / 48)))}
              className="w-full resize-none rounded border border-line bg-bg/70 px-2 py-1.5 text-sm text-ink outline-none focus:border-accent/60"
              autoFocus
            />
            <div className="mt-1.5 flex justify-end gap-1.5">
              <Button variant="ghost" size="xs" onClick={() => { setEditing(false); setText(message.content); }} disabled={busy}>
                Cancel
              </Button>
              <Button variant="primary" size="xs" loading={busy} onClick={() => { setBusy(true); void onEdit(text).finally(() => setBusy(false)); }}>
                Save & resend
              </Button>
            </div>
          </div>
        ) : (
          <div className="whitespace-pre-wrap break-words text-sm text-ink">{message.content}</div>
        )}
      </div>
      {!editing && (
        <div className="flex items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
          <span className="mr-1 text-[10px] text-faint">{relTime(message.createdAt)}</span>
          <CopyButton text={message.content} label="Copy message" />
          {canEdit && (
            <IconButton label="Edit and resend" size="sm" onClick={() => { setText(message.content); setEditing(true); }}>
              <Pencil size={12} />
            </IconButton>
          )}
        </div>
      )}
    </div>
  );
}

function AssistantMessage({
  message,
  isLast,
  canAct,
  onRetry,
  onBranch,
}: {
  message: ChatMessage;
  isLast: boolean;
  canAct: boolean;
  onRetry: () => void;
  onBranch: () => void;
}) {
  const [showReasoning, setShowReasoning] = useState(false);
  const streamingHere = useChatStore((s) => s.streamingMessageId === message.id);
  const streamStatus = useChatStore((s) => s.streamStatus);
  const errorAction = message.toolOutput as 'models' | 'connect' | 'settings' | undefined;
  const openAction = () => {
    const app = useAppStore.getState();
    if (errorAction === 'models') app.setSidebarView('models');
    else if (errorAction === 'connect') app.setConnectDialogOpen(true);
    else if (errorAction === 'settings') app.setSidebarView('settings');
  };
  const hasContent = message.content.trim().length > 0;
  return (
    <div className="group border-b border-line-soft/60 py-3 last:border-0" data-message-id={message.id} data-message-role="assistant">
      <div className="mb-1.5 flex items-center gap-2 text-2xs">
        <span className="flex h-[18px] w-[18px] shrink-0 items-center justify-center overflow-hidden rounded bg-elevated">
          <ProviderLogo provider={providerLogoForMessage(message)} size={12} />
        </span>
        {message.provider && <span className="font-medium text-muted">{message.provider}</span>}
        {message.model && <span className="truncate font-mono text-[10.5px] text-faint">{message.model}</span>}
        {message.mode && <span className="uppercase tracking-wide text-faint">· {message.mode}</span>}
        <span className="ml-auto shrink-0 text-[10px] text-faint">{streamingHere ? 'streaming' : relTime(message.createdAt)}</span>
      </div>

      {message.reasoning && message.reasoning.trim() && (
        <div className="mb-2">
          <button type="button" onClick={() => setShowReasoning((v) => !v)} className="flex items-center gap-1 text-2xs text-faint hover:text-muted">
            {showReasoning ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
            Reasoning
          </button>
          {showReasoning && (
            <pre className="mt-1 max-h-56 overflow-auto whitespace-pre-wrap break-words rounded-md border border-line-soft bg-bg/50 p-2 font-sans text-[11.5px] leading-[17px] text-muted">
              {message.reasoning}
            </pre>
          )}
        </div>
      )}

      <StepsList message={message} />

      {hasContent ? (
        <div className={cn(message.pending && 'qz-stream-caret')}>
          <MarkdownContent content={message.content} />
        </div>
      ) : message.pending ? (
        <div className="flex items-center gap-2 py-1 text-xs text-muted">
          <Loader2 size={13} className="animate-spin text-accent" />
          <span>{streamStatus || 'Thinking…'}</span>
        </div>
      ) : !message.error ? (
        <div className="py-1 text-xs italic text-faint">No response text.</div>
      ) : null}

      {message.pending && hasContent && streamStatus && <div className="mt-1 text-2xs text-faint">{streamStatus}</div>}

      {message.error && (
        <div className="qz-danger-soft mt-2 flex flex-col gap-2 rounded-md border p-2.5 text-xs">
          <div className="flex items-start gap-2 text-danger">
            <AlertCircle size={14} className="mt-0.5 shrink-0" />
            <div className="min-w-0 flex-1 whitespace-pre-wrap break-words">{message.error}</div>
          </div>
          <div className="flex flex-wrap items-center gap-1.5 pl-6">
            {errorAction && (
              <Button variant="secondary" size="xs" onClick={openAction}>
                {errorAction === 'models' ? 'Open Models & keys' : errorAction === 'connect' ? 'Connect environment' : 'Open settings'}
              </Button>
            )}
            {canAct && (
              <Button variant="ghost" size="xs" className="gap-1" onClick={onRetry}>
                <RefreshCw size={11} /> Retry
              </Button>
            )}
          </div>
        </div>
      )}

      {message.stopped && !message.pending && (
        <div className="mt-1.5 text-2xs italic text-faint">Stopped by you{hasContent ? ' — partial response kept' : ''}.</div>
      )}

      {!message.pending && (hasContent || message.usage) && (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          {hasContent && <CopyButton text={message.content} label="Copy response" />}
          {canAct && isLast && (
            <IconButton label="Regenerate response" size="sm" onClick={onRetry}>
              <RefreshCw size={12} />
            </IconButton>
          )}
          {hasContent && (
            <IconButton label="Branch conversation from here" size="sm" onClick={onBranch}>
              <GitBranch size={12} />
            </IconButton>
          )}
          {message.usage && (
            <span className="ml-auto font-mono text-[10px] text-faint" title="Token usage for this reply">
              ↑ {formatTokens(message.usage.inputTokens ?? 0)} · ↓ {formatTokens(message.usage.outputTokens ?? 0)} tokens
            </span>
          )}
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Model picker                                                        */
/* ------------------------------------------------------------------ */

function ModelButton({ onClick }: { onClick: () => void }) {
  const sel = useChatStore((s) => s.aiSelection);
  const selectedModel = useChatStore((s) => s.selectedModel);
  const catalog = useChatStore((s) => s.catalog);
  const credentials = useChatStore((s) => s.credentials);
  const activeCredentialId = useChatStore((s) => s.activeCredentialId);
  const freeModels = useChatStore((s) => s.freeModels);
  const freeModel = useChatStore((s) => s.freeModel);
  const localModels = useChatStore((s) => s.localModels);
  const activeLocalModelId = useChatStore((s) => s.activeLocalModelId);
  const workerMode = sel.category === 'local' || sel.cloudMode === 'Cloud Environment';

  let logo = 'quantz';
  let label = 'Select model';
  let ok = false;
  if (workerMode) {
    const m = localModels.find((x) => x.id === activeLocalModelId) ?? localModels.find((x) => x.loaded);
    logo = 'local';
    label = m?.displayName ?? (localModels.length ? 'Choose a local model' : 'No local model');
    ok = Boolean(m?.loaded);
  } else if (sel.cloudMode === 'Free API') {
    const kind = useChatStore.getState().freeKind;
    logo = kind === 'aihorde' ? 'aihorde' : kind === 'gradio' ? 'gradio' : kind === 'puter' ? 'puter' : 'custom-free';
    const info = freeModels.find((m) => m.id === freeModel);
    label = info?.name ?? (freeModel === 'puter' ? 'Puter account models' : 'Choose a free model');
    ok = kind === 'puter' ? true : Boolean(freeModel);
  } else {
    const cred = credentials.find((c) => c.id === activeCredentialId);
    logo = cred?.provider ?? 'quantz';
    if (!cred) {
      label = 'Add API key';
    } else if (selectedModel && selectedModel.provider === cred.provider) {
      const info = catalog[cred.id]?.models.find((m) => m.id === selectedModel.model);
      label = info?.name ?? selectedModel.model;
      ok = true;
    } else {
      label = 'Select model';
    }
  }
  return (
    <button
      type="button"
      onClick={onClick}
      data-model-picker
      className="flex h-7 w-full min-w-0 items-center gap-1.5 rounded px-1.5 text-xs text-muted transition-colors hover:bg-hover hover:text-ink"
      title={`Model: ${label}`}
    >
      <ProviderLogo provider={logo} size={14} />
      <span className="truncate text-ink">{label}</span>
      {ok ? <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-added" title="Ready" /> : <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-faint" />}
      <ChevronDown size={12} className="shrink-0 text-faint" />
    </button>
  );
}

function ModelPickerContent({ onClose }: { onClose: () => void }) {
  const sel = useChatStore((s) => s.aiSelection);
  const chat = useChatStore.getState();
  const [query, setQuery] = useState('');
  const [tab, setTab] = useState<'all' | 'recents' | 'favorites'>('all');
  const [loadingModel, setLoadingModel] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const credentials = useChatStore((s) => s.credentials);
  const activeCredentialId = useChatStore((s) => s.activeCredentialId);
  const catalog = useChatStore((s) => s.catalog);
  const selectedModel = useChatStore((s) => s.selectedModel);
  const favorites = useChatStore((s) => s.favorites);
  const recents = useChatStore((s) => s.recents);
  const freeModels = useChatStore((s) => s.freeModels);
  const freeStatus = useChatStore((s) => s.freeModelsStatus);
  const freeError = useChatStore((s) => s.freeModelsError);
  const freeModel = useChatStore((s) => s.freeModel);
  const localModels = useChatStore((s) => s.localModels);
  const activeLocalModelId = useChatStore((s) => s.activeLocalModelId);
  const vaultLocked = useChatStore((s) => s.vaultLocked);
  const workerMode = sel.category === 'local' || sel.cloudMode === 'Cloud Environment';

  useEffect(() => {
    if (workerMode) void refreshLocalModels();
    else if (sel.cloudMode === 'Free API' && useChatStore.getState().freeModelsStatus === 'idle') void refreshFreeModels();
    else if (sel.cloudMode === 'API Key Mode') ensureCatalogForActive();
  }, [workerMode, sel.cloudMode]);

  const openModelsSettings = () => {
    useAppStore.getState().setSidebarView('models');
    onClose();
  };

  const q = query.trim().toLowerCase();

  /* ---------- API Key Mode ---------- */
  if (sel.category === 'cloud' && sel.cloudMode === 'API Key Mode') {
    const cred = credentials.find((c) => c.id === activeCredentialId) ?? credentials[0];
    const entry = cred ? catalog[cred.id] : undefined;
    if (vaultLocked && credentials.length === 0) {
      return (
        <div className="p-3 text-xs text-muted">
          <div className="flex items-start gap-2">
            <AlertCircle size={14} className="mt-0.5 shrink-0 text-warn" />
            <div>
              <div className="font-medium text-ink">Your credential vault is locked</div>
              <div className="mt-0.5">Unlock it in Models &amp; keys to load your API keys for this session.</div>
            </div>
          </div>
          <Button variant="secondary" size="xs" className="mt-2.5" onClick={openModelsSettings}>
            Unlock vault
          </Button>
        </div>
      );
    }
    if (!cred) {
      return (
        <div className="p-3 text-xs text-muted">
          <div className="font-medium text-ink">No provider key yet</div>
          <div className="mt-0.5">Add a key for OpenAI, Anthropic, Google, OpenRouter, Groq, Mistral, DeepSeek and more. Keys stay encrypted in your vault or in memory.</div>
          <Button variant="primary" size="xs" className="mt-2.5" onClick={openModelsSettings}>
            Add API key
          </Button>
        </div>
      );
    }
    const models = entry?.models ?? [];
    const favSet = new Set(favorites);
    const recentSet = new Set(recents);
    let filtered = models.filter((m) => !q || m.id.toLowerCase().includes(q) || m.name.toLowerCase().includes(q));
    if (tab === 'recents') filtered = filtered.filter((m) => recentSet.has(`${cred.provider}::${m.id}`) || (selectedModel?.provider === cred.provider && selectedModel.model === m.id));
    if (tab === 'favorites') filtered = filtered.filter((m) => favSet.has(`${cred.provider}::${m.id}`));
    if (tab === 'recents' && filtered.length > 1) {
      const order = new Map(recents.map((r, i) => [r, i]));
      filtered = [...filtered].sort((a, b) => (order.get(`${cred.provider}::${a.id}`) ?? 999) - (order.get(`${cred.provider}::${b.id}`) ?? 999));
    }
    return (
      <div className="flex max-h-[380px] flex-col">
        <div className="border-b border-line-soft p-2">
          <div className="flex items-center gap-1.5">
            <ProviderLogo provider={cred.provider} size={16} />
            {credentials.length > 1 ? (
              <select
                value={cred.id}
                onChange={(e) => {
                  chat.setActiveCredential(e.target.value);
                  void refreshModels(e.target.value);
                }}
                className="h-7 min-w-0 flex-1 rounded border border-line bg-bg/60 px-1.5 text-xs text-ink outline-none focus:border-accent/60"
              >
                {credentials.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            ) : (
              <span className="min-w-0 flex-1 truncate text-xs font-medium text-ink">{cred.name}</span>
            )}
            <IconButton label="Refresh models" size="sm" onClick={() => void refreshModels(cred.id, true)}>
              <RefreshCw size={12} className={entry?.status === 'loading' ? 'animate-spin' : ''} />
            </IconButton>
          </div>
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search models…"
            autoFocus
            className="mt-2 h-7 w-full rounded border border-line bg-bg/60 px-2 text-xs text-ink outline-none placeholder:text-faint focus:border-accent/60"
            spellCheck={false}
          />
          <div className="mt-1.5 flex items-center gap-1">
            {(['all', 'recents', 'favorites'] as const).map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => setTab(t)}
                className={cn(
                  'rounded px-1.5 py-0.5 text-2xs capitalize transition-colors',
                  tab === t ? 'bg-active text-ink' : 'text-muted hover:bg-hover hover:text-ink',
                )}
              >
                {t === 'favorites' ? 'Favorites' : t}
              </button>
            ))}
            <span className="ml-auto text-[10px] text-faint">{models.length} models</span>
          </div>
        </div>
        <div className="qz-scroll min-h-0 flex-1 p-1">
          {entry?.status === 'loading' && models.length === 0 && (
            <div className="flex items-center gap-2 px-2 py-3 text-xs text-muted">
              <Spinner /> Loading models from {cred.name}…
            </div>
          )}
          {entry?.status === 'error' && (
            <div className="px-2 py-2 text-xs">
              <div className="flex items-start gap-1.5 text-danger">
                <AlertCircle size={13} className="mt-0.5 shrink-0" />
                <span className="break-words">{entry.error ?? 'Could not load models.'}</span>
              </div>
              <button type="button" onClick={() => void refreshModels(cred.id, true)} className="mt-1.5 text-accent hover:underline">
                Try again
              </button>
            </div>
          )}
          {entry?.status === 'ready' && filtered.length === 0 && (
            <div className="px-2 py-4 text-center text-xs text-faint">
              {tab === 'favorites' ? 'No favorite models yet. Star a model to pin it here.' : tab === 'recents' ? 'No recent models yet.' : q ? 'No models match your search.' : 'This provider returned no models.'}
            </div>
          )}
          {filtered.map((m) => {
            const key = `${cred.provider}::${m.id}`;
            const selected = selectedModel?.provider === cred.provider && selectedModel.model === m.id;
            const fav = favorites.includes(key);
            const ctx = formatContext(m.capabilities.contextWindow);
            return (
              <div key={m.id} className={cn('group flex items-start gap-2 rounded px-2 py-1.5', selected ? 'bg-active' : 'hover:bg-hover')}>
                <button
                  type="button"
                  onClick={() => {
                    chat.setSelectedModel({ provider: cred.provider, model: m.id });
                    chat.pushRecent(key);
                    onClose();
                  }}
                  className="flex min-w-0 flex-1 items-start gap-2 text-left"
                  data-model-id={m.id}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate text-xs text-ink">{m.name}</span>
                      {selected && <Check size={12} className="shrink-0 text-accent" />}
                    </div>
                    <div className="truncate font-mono text-[10.5px] text-faint">{m.id}</div>
                    <div className="mt-1 flex flex-wrap items-center gap-1 text-[10px] text-faint">
                      {ctx && <span className="rounded border border-line-soft px-1">{ctx} ctx</span>}
                      {m.capabilities.tools && <span className="rounded border border-line-soft px-1">tools</span>}
                      {m.capabilities.vision && <span className="rounded border border-line-soft px-1">vision</span>}
                      {m.capabilities.reasoning && <span className="rounded border border-line-soft px-1">reasoning</span>}
                      {m.capabilities.inputCostPerMTok != null && (
                        <span className="px-0.5">
                          ${m.capabilities.inputCostPerMTok}/${m.capabilities.outputCostPerMTok ?? '?'} per Mtok
                        </span>
                      )}
                      {m.deprecated && <span className="px-0.5 text-warn">deprecated</span>}
                    </div>
                  </div>
                </button>
                <button
                  type="button"
                  aria-label={fav ? 'Remove from favorites' : 'Add to favorites'}
                  onClick={() => chat.toggleFavorite(key)}
                  className={cn('mt-0.5 shrink-0 rounded p-1 transition-colors hover:bg-active', fav ? 'text-warn' : 'text-faint opacity-0 group-hover:opacity-100')}
                >
                  <Star size={12} fill={fav ? 'currentColor' : 'none'} />
                </button>
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  /* ---------- Free API ---------- */
  if (sel.category === 'cloud' && sel.cloudMode === 'Free API') {
    const kind = useChatStore.getState().freeKind;
    return (
      <div className="flex max-h-[380px] flex-col">
        <div className="flex items-center justify-between border-b border-line-soft px-2.5 py-2">
          <span className="text-xs font-medium text-ink">
            {kind === 'aihorde' ? 'AI Horde models' : kind === 'gradio' ? 'Gradio Space' : kind === 'puter' ? 'Puter' : 'Custom free endpoint'}
          </span>
          <IconButton label="Refresh free models" size="sm" onClick={() => void refreshFreeModels()}>
            <RefreshCw size={12} className={freeStatus === 'loading' ? 'animate-spin' : ''} />
          </IconButton>
        </div>
        <div className="qz-scroll min-h-0 flex-1 p-1">
          {freeStatus === 'loading' && (
            <div className="flex items-center gap-2 px-2 py-3 text-xs text-muted">
              <Spinner /> Loading models…
            </div>
          )}
          {freeStatus === 'error' && (
            <div className="px-2 py-2 text-xs">
              <div className="flex items-start gap-1.5 text-danger">
                <AlertCircle size={13} className="mt-0.5 shrink-0" />
                <span className="break-words">{freeError ?? 'Could not load models.'}</span>
              </div>
              <button type="button" onClick={openModelsSettings} className="mt-1.5 text-accent hover:underline">
                Open Free API settings
              </button>
            </div>
          )}
          {freeStatus !== 'loading' && freeModels.length === 0 && (
            <div className="px-2 py-3 text-xs text-muted">
              {kind === 'aihorde' && 'Load the model list from AI Horde, or configure the endpoint in Models & keys.'}
              {kind === 'gradio' && 'Enter a Hugging Face Space URL in Models & keys → Free API, then probe it.'}
              {kind === 'custom' && 'Set the free endpoint URL in Models & keys → Free API, then discover its models.'}
              {kind === 'puter' && 'Puter uses your Puter account and opens a sign-in window on first use.'}
              <div>
                <Button variant="secondary" size="xs" className="mt-2" onClick={openModelsSettings}>
                  Configure Free API
                </Button>
              </div>
            </div>
          )}
          {freeModels
            .filter((m) => !q || m.name.toLowerCase().includes(q) || m.id.toLowerCase().includes(q))
            .map((m) => {
              const selected = freeModel === m.id;
              const logo = m.provider === 'aihorde' ? 'aihorde' : m.provider === 'gradio' ? 'gradio' : m.provider === 'puter' ? 'puter' : 'custom-free';
              return (
                <button
                  key={m.id}
                  type="button"
                  data-model-id={m.id}
                  onClick={() => {
                    useChatStore.getState().setFree({ freeModel: m.id });
                    onClose();
                  }}
                  className={cn('flex w-full items-start gap-2 rounded px-2 py-1.5 text-left', selected ? 'bg-active' : 'hover:bg-hover')}
                >
                  <span className="mt-0.5 shrink-0">
                    <ProviderLogo provider={logo} size={14} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-1.5">
                      <span className="truncate text-xs text-ink">{m.name}</span>
                      {selected && <Check size={12} className="shrink-0 text-accent" />}
                    </span>
                    <span className="block truncate font-mono text-[10.5px] text-faint">{m.id}</span>
                    {m.description && <span className="mt-0.5 line-clamp-2 block text-[10.5px] text-muted">{m.description}</span>}
                    <span className="mt-1 flex flex-wrap items-center gap-1 text-[10px] text-faint">
                      {m.workers != null && <span className="rounded border border-line-soft px-1">{m.workers} workers</span>}
                      {m.queued != null && m.queued > 0 && <span className="rounded border border-line-soft px-1">{m.queued} queued</span>}
                      {formatContext(m.contextLength) && <span className="rounded border border-line-soft px-1">{formatContext(m.contextLength)} ctx</span>}
                      {m.capabilities.tools && <span className="rounded border border-line-soft px-1">tools</span>}
                      {m.badges.slice(0, 3).map((b) => (
                        <span key={b} className="px-0.5">
                          {b}
                        </span>
                      ))}
                    </span>
                  </span>
                </button>
              );
            })}
        </div>
        <div className="border-t border-line-soft px-2.5 py-1.5 text-[10.5px] text-faint">
          Free API uses no API key. AI Horde queues requests while its volunteers generate; a Gradio Space may sleep when idle.
        </div>
      </div>
    );
  }

  /* ---------- Worker modes (Cloud Environment / Local AI Model) ---------- */
  const filteredLocal = localModels.filter((m) => !q || m.displayName.toLowerCase().includes(q) || m.filename.toLowerCase().includes(q));
  return (
    <div className="flex max-h-[380px] flex-col">
      <div className="flex items-center justify-between border-b border-line-soft px-2.5 py-2">
        <span className="text-xs font-medium text-ink">Models on the connected environment</span>
        <IconButton label="Refresh local models" size="sm" onClick={() => void refreshLocalModels()}>
          <RefreshCw size={12} />
        </IconButton>
      </div>
      <div className="qz-scroll min-h-0 flex-1 p-1">
        {error && (
          <div className="flex items-start gap-1.5 px-2 py-2 text-xs text-danger">
            <AlertCircle size={13} className="mt-0.5 shrink-0" />
            <span className="break-words">{error}</span>
          </div>
        )}
        {localModels.length === 0 && (
          <div className="px-2 py-3 text-xs text-muted">
            No GGUF model is installed on this environment yet. Download one from Models &amp; keys → Local AI models (you confirm the size before any download).
            <div>
              <Button variant="primary" size="xs" className="mt-2" onClick={openModelsSettings}>
                Open Local AI models
              </Button>
            </div>
          </div>
        )}
        {localModels.length > 0 && filteredLocal.length === 0 && <div className="px-2 py-4 text-center text-xs text-faint">No models match your search.</div>}
        {filteredLocal.map((m) => {
          const selected = activeLocalModelId === m.id;
          const gb = m.sizeBytes ? `${(m.sizeBytes / 1e9).toFixed(2)} GB` : '';
          return (
            <div key={m.id} className={cn('flex items-center gap-2 rounded px-2 py-1.5', selected ? 'bg-active' : 'hover:bg-hover')}>
              <button
                type="button"
                data-model-id={m.id}
                onClick={async () => {
                  if (m.status !== 'downloaded') {
                    setError(`${m.displayName} is ${m.status}. Finish or remove it in Models & keys.`);
                    return;
                  }
                  useChatStore.getState().setActiveLocalModel(m.id);
                  if (m.loaded) {
                    onClose();
                    return;
                  }
                  setError(null);
                  setLoadingModel(m.id);
                  try {
                    await loadLocalModel(m.id);
                    onClose();
                  } catch (e) {
                    setError(e instanceof Error ? e.message : 'Could not load the model');
                  } finally {
                    setLoadingModel(null);
                  }
                }}
                className="flex min-w-0 flex-1 items-start gap-2 text-left"
              >
                <span className="mt-0.5 shrink-0">
                  <ProviderLogo provider="local" size={14} />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1.5">
                    <span className="truncate text-xs text-ink">{m.displayName}</span>
                    {selected && <Check size={12} className="shrink-0 text-accent" />}
                  </span>
                  <span className="block truncate font-mono text-[10.5px] text-faint">{m.filename}</span>
                  <span className="mt-1 flex flex-wrap items-center gap-1 text-[10px] text-faint">
                    {gb && <span className="rounded border border-line-soft px-1">{gb}</span>}
                    {m.quantization && <span className="rounded border border-line-soft px-1">{m.quantization}</span>}
                    {m.loaded ? <span className="rounded border border-added/40 px-1 text-added">loaded</span> : <span className="rounded border border-line-soft px-1">{m.status}</span>}
                  </span>
                </span>
              </button>
              {loadingModel === m.id && <Loader2 size={13} className="shrink-0 animate-spin text-accent" />}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Conversations history                                               */
/* ------------------------------------------------------------------ */

function HistoryList({ onClose }: { onClose: () => void }) {
  const conversations = useChatStore((s) => s.conversations);
  const activeConversationId = useChatStore((s) => s.activeConversationId);
  const setActiveConversation = useChatStore((s) => s.setActiveConversation);
  const upsertConversation = useChatStore((s) => s.upsertConversation);
  const isStreaming = useChatStore((s) => s.isStreaming);
  const sorted = useMemo(() => [...conversations].sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || b.updatedAt - a.updatedAt), [conversations]);
  if (!sorted.length) return <div className="px-3 py-5 text-center text-xs text-faint">No conversations yet.</div>;
  return (
    <div className="qz-scroll max-h-[340px] p-1">
      {sorted.map((c) => (
        <div
          key={c.id}
          className={cn('group flex items-center gap-1 rounded px-2 py-1.5', c.id === activeConversationId ? 'bg-active' : 'hover:bg-hover')}
        >
          <button
            type="button"
            onClick={() => {
              setActiveConversation(c.id);
              onClose();
            }}
            className="min-w-0 flex-1 text-left"
          >
            <div className="flex items-center gap-1.5">
              {c.pinned && <Pin size={10} className="shrink-0 text-accent" />}
              {c.parentId && <GitBranch size={10} className="shrink-0 text-faint" />}
              <span className="truncate text-xs text-ink">{c.title || 'New conversation'}</span>
            </div>
            <div className="mt-0.5 text-[10px] text-faint">
              {relTime(c.updatedAt)} · {c.messages.length} message{c.messages.length === 1 ? '' : 's'}
            </div>
          </button>
          <IconButton
            label={c.pinned ? 'Unpin conversation' : 'Pin conversation'}
            size="sm"
            className={cn(c.pinned ? 'text-accent' : 'opacity-0 group-hover:opacity-100')}
            onClick={() => upsertConversation({ ...c, pinned: !c.pinned })}
          >
            <Pin size={12} fill={c.pinned ? 'currentColor' : 'none'} />
          </IconButton>
          <IconButton
            label="Delete conversation"
            size="sm"
            tone="danger"
            className="opacity-0 group-hover:opacity-100"
            onClick={() => {
              if (c.id === useChatStore.getState().streamingConversationId && isStreaming) stopStreaming();
              void deleteConversation(c.id);
            }}
          >
            <Trash2 size={12} />
          </IconButton>
        </div>
      ))}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Welcome                                                             */
/* ------------------------------------------------------------------ */

const WELCOME_SUGGESTIONS = (activeTab: string | null, problemCount: number): Array<{ label: string; prompt: string }> => {
  const list: Array<{ label: string; prompt: string }> = [];
  if (activeTab) {
    list.push({ label: `Explain ${basename(activeTab)}`, prompt: `@file:${activeTab} Explain what this file does and point out anything risky.` });
    list.push({ label: `Write tests for ${basename(activeTab)}`, prompt: `@file:${activeTab} Write focused unit tests for this file using the project's test framework.` });
  }
  if (problemCount > 0) list.push({ label: `Fix ${problemCount} reported problem${problemCount === 1 ? '' : 's'}`, prompt: '@problems Find the cause of these problems and fix them.' });
  if (!list.length) list.push({ label: 'Create a starter app', prompt: 'Scaffold a small web app in this workspace with an index.html, styles.css and app.js, then tell me how to run it.' });
  list.push({ label: 'Review my uncommitted changes', prompt: '@git Review my uncommitted changes for bugs and suggest improvements.' });
  return list.slice(0, 4);
};

function Welcome() {
  const activeTab = useAppStore((s) => s.activeTab);
  const problemCount = useAppStore((s) => s.problems.length);
  const suggestions = WELCOME_SUGGESTIONS(activeTab, problemCount);
  const pick = (prompt: string) => {
    useChatStore.getState().setDraft(prompt);
    window.dispatchEvent(new CustomEvent('quantz:focus-composer'));
  };
  return (
    <div className="flex flex-col items-center px-4 py-8 text-center">
      <QuantzMark className="h-9 w-9 text-accent" />
      <h3 className="mt-3 text-sm font-medium text-ink">How can I help with your code?</h3>
      <p className="mt-1 max-w-[280px] text-xs leading-[18px] text-muted">
        Ask questions, edit with reviewable diffs, or let the agent inspect files, run commands and fix problems.
      </p>
      <div className="mt-5 flex w-full flex-col gap-1.5">
        {suggestions.map((s) => (
          <button
            key={s.label}
            type="button"
            onClick={() => pick(s.prompt)}
            className="w-full rounded-md border border-line-soft bg-bg/40 px-3 py-2 text-left text-xs text-muted transition-colors hover:border-line hover:bg-hover hover:text-ink"
          >
            {s.label}
          </button>
        ))}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Composer                                                            */
/* ------------------------------------------------------------------ */

function Composer() {
  const draft = useChatStore((s) => s.draft);
  const setDraft = useChatStore((s) => s.setDraft);
  const attachments = useChatStore((s) => s.attachments);
  const contextRefs = useChatStore((s) => s.contextRefs);
  const addAttachment = useChatStore((s) => s.addAttachment);
  const removeAttachment = useChatStore((s) => s.removeAttachment);
  const addContextRef = useChatStore((s) => s.addContextRef);
  const removeContextRef = useChatStore((s) => s.removeContextRef);
  const aiSelection = useChatStore((s) => s.aiSelection);
  const agentMode = useChatStore((s) => s.agentMode);
  const isStreaming = useChatStore((s) => s.isStreaming);
  const streamingConversationId = useChatStore((s) => s.streamingConversationId);
  const activeConversationId = useChatStore((s) => s.activeConversationId);
  const pendingApproval = useChatStore((s) => s.pendingApproval);
  const vaultLocked = useChatStore((s) => s.vaultLocked);
  const credentialsCount = useChatStore((s) => s.credentials.length);
  const activeTab = useAppStore((s) => s.activeTab);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [menu, setMenu] = useState<'agent' | 'category' | 'mode' | 'model' | 'context' | null>(null);
  const [dragging, setDragging] = useState(false);
  const anchorRef = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<string | null>(null);

  const streamingHere = isStreaming && streamingConversationId === activeConversationId;
  const modeLabel = aiSelection.category === 'local' ? aiSelection.localMode : aiSelection.cloudMode;
  const AgentIcon = AGENT_ICONS[agentMode];

  useEffect(() => {
    const focus = () => {
      textareaRef.current?.focus();
    };
    window.addEventListener('quantz:focus-composer', focus);
    return () => window.removeEventListener('quantz:focus-composer', focus);
  }, []);

  // Auto-resize the textarea.
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(200, Math.max(40, el.scrollHeight))}px`;
  }, [draft]);

  const attachFiles = async (files: FileList | File[]) => {
    const list = Array.from(files);
    for (const file of list) {
      if (file.size > 6 * 1024 * 1024) {
        setError(`${file.name} is larger than 6 MB and was not attached.`);
        continue;
      }
      try {
        const isImage = file.type.startsWith('image/');
        const att: Attachment = {
          id: uid('att'),
          name: file.name,
          mime: file.type || 'application/octet-stream',
          size: file.size,
          kind: isImage ? 'image' : 'file',
        };
        if (isImage) {
          att.dataUrl = await new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result));
            reader.onerror = () => reject(new Error('Could not read image'));
            reader.readAsDataURL(file);
          });
        } else {
          const text = await file.text();
          att.text = text.length > 300_000 ? `${text.slice(0, 300_000)}\n… [truncated]` : text;
        }
        addAttachment(att);
      } catch (e) {
        setError(e instanceof Error ? e.message : `Could not attach ${file.name}`);
      }
    }
  };

  const addContext = (kind: ContextRefKind) => {
    const state = useChatStore.getState();
    if (kind === 'file') {
      if (!activeTab) {
        setError('Open a file first to reference it.');
        return;
      }
      if (state.contextRefs.some((r) => r.kind === 'file' && r.value === activeTab)) return;
      addContextRef({ kind, value: activeTab, label: basename(activeTab) });
    } else if (kind === 'codebase' || kind === 'web') {
      if (state.contextRefs.some((r) => r.kind === kind)) return;
      addContextRef({ kind, value: '', label: kind === 'web' ? 'Web search' : 'Codebase' });
    } else {
      if (state.contextRefs.some((r) => r.kind === kind)) return;
      const labels: Record<string, string> = { selection: 'Selection', problems: 'Problems', git: 'Git changes', terminal: 'Terminal' };
      addContextRef({ kind, value: '', label: labels[kind] ?? kind });
    }
  };

  const submit = () => {
    if (isStreaming) return;
    const text = draft.trim();
    if (!text && attachments.length === 0) return;
    setError(null);
    void sendMessage();
  };

  const agentItems: MenuItem[] = AGENT_ORDER.map((id) => ({
    id,
    label: AGENT_MODES[id].label,
    description: AGENT_MODES[id].description,
    checked: agentMode === id,
    icon: AGENT_ICONS[id],
    onSelect: () => useChatStore.getState().setAgentMode(id),
  }));
  const categoryItems: MenuItem[] = [
    { id: 'cloud', label: 'Cloud — hosted API, Free API or a connected environment', checked: aiSelection.category === 'cloud', icon: <Cloud size={13} />, onSelect: () => useChatStore.getState().setAISelection({ category: 'cloud' }) },
    { id: 'local', label: 'Local — Local AI Model on your own machine', checked: aiSelection.category === 'local', icon: <Cpu size={13} />, onSelect: () => useChatStore.getState().setAISelection({ category: 'local', localMode: 'Local AI Model' }) },
  ];
  const modeItems: MenuItem[] =
    aiSelection.category === 'cloud'
      ? [
          { id: 'API Key Mode', label: 'API Key Mode — your provider API key', checked: aiSelection.cloudMode === 'API Key Mode', onSelect: () => useChatStore.getState().setAISelection({ cloudMode: 'API Key Mode' }) },
          { id: 'Cloud Environment', label: 'Cloud Environment — inference inside a connected environment', checked: aiSelection.cloudMode === 'Cloud Environment', onSelect: () => useChatStore.getState().setAISelection({ cloudMode: 'Cloud Environment' }) },
          { id: 'Free API', label: 'Free API — AI Horde, Gradio Spaces, custom endpoints, Puter', checked: aiSelection.cloudMode === 'Free API', onSelect: () => useChatStore.getState().setAISelection({ cloudMode: 'Free API' }) },
        ]
      : [{ id: 'Local AI Model', label: 'Local AI Model — a GGUF model on a connected machine', checked: true, onSelect: () => useChatStore.getState().setAISelection({ category: 'local', localMode: 'Local AI Model' }) }];
  const contextItems: MenuItem[] = CONTEXT_KINDS.map((c) => ({
    id: c.kind,
    label: c.label,
    icon: contextIcon(c.kind),
    onSelect: () => addContext(c.kind),
  }));

  const [unlockPass, setUnlockPass] = useState('');
  const [unlockBusy, setUnlockBusy] = useState(false);
  const [unlockError, setUnlockError] = useState<string | null>(null);

  return (
    <div className="shrink-0 border-t border-line-soft bg-sidebar p-2" ref={anchorRef}>
      {pendingApproval && (
        <div className="mb-2 rounded-md border border-warn/40 bg-warn/5 p-2.5 text-xs" data-approval-card>
          <div className="flex items-start gap-2">
            <Wrench size={13} className="mt-0.5 shrink-0 text-warn" />
            <div className="min-w-0 flex-1">
              <div className="font-medium text-ink">{pendingApproval.title}</div>
              <div className="mt-0.5 text-muted">{pendingApproval.reason}</div>
              <div className="mt-1 font-mono text-[10.5px] text-faint">
                {pendingApproval.tool}
                {Object.keys(pendingApproval.args ?? {}).length > 0 ? ` · ${JSON.stringify(pendingApproval.args).slice(0, 240)}` : ''}
              </div>
              {pendingApproval.destructive && <div className="mt-1 text-warn">This action can change files or run commands in your workspace.</div>}
            </div>
          </div>
          <div className="mt-2 flex justify-end gap-1.5">
            <Button variant="secondary" size="xs" onClick={() => useChatStore.getState().resolveApproval(false)}>
              Deny
            </Button>
            <Button variant="primary" size="xs" onClick={() => useChatStore.getState().resolveApproval(true)}>
              Approve
            </Button>
          </div>
        </div>
      )}

      {vaultLocked && aiSelection.category === 'cloud' && aiSelection.cloudMode === 'API Key Mode' && credentialsCount === 0 && (
        <div className="mb-2 rounded-md border border-line bg-bg/50 p-2 text-xs">
          <div className="flex items-center gap-1.5 text-muted">
            <AlertCircle size={12} className="text-warn" />
            <span>Vault is locked. Unlock it to use your saved API keys.</span>
          </div>
          <div className="mt-1.5 flex gap-1.5">
            <input
              type="password"
              value={unlockPass}
              onChange={(e) => setUnlockPass(e.target.value)}
              placeholder="Vault passphrase"
              className="h-6 min-w-0 flex-1 rounded border border-line bg-bg/60 px-1.5 text-xs outline-none focus:border-accent/60"
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  setUnlockBusy(true);
                  setUnlockError(null);
                  void unlockVault(unlockPass, { remember: true })
                    .then(() => setUnlockPass(''))
                    .catch((err) => setUnlockError(err instanceof Error ? err.message : 'Could not unlock'))
                    .finally(() => setUnlockBusy(false));
                }
              }}
            />
            <Button
              variant="secondary"
              size="xs"
              loading={unlockBusy}
              disabled={!unlockPass}
              onClick={() => {
                setUnlockBusy(true);
                setUnlockError(null);
                void unlockVault(unlockPass, { remember: true })
                  .then(() => setUnlockPass(''))
                  .catch((err) => setUnlockError(err instanceof Error ? err.message : 'Could not unlock'))
                  .finally(() => setUnlockBusy(false));
              }}
            >
              Unlock
            </Button>
          </div>
          {unlockError && <div className="mt-1 text-danger">{unlockError}</div>}
        </div>
      )}

      <div
        className={cn(
          'rounded-lg border bg-editor transition-colors',
          dragging ? 'border-accent/70' : 'border-line focus-within:border-faint/70',
        )}
        onDragOver={(e) => {
          if (e.dataTransfer?.types.includes('Files')) {
            e.preventDefault();
            setDragging(true);
          }
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          if (e.dataTransfer?.files?.length) {
            e.preventDefault();
            setDragging(false);
            void attachFiles(e.dataTransfer.files);
          }
        }}
      >
        {(contextRefs.length > 0 || attachments.length > 0) && (
          <div className="flex flex-wrap gap-1 px-2 pt-2">
            {contextRefs.map((r) => (
              <span key={`${r.kind}:${r.value}`} className="inline-flex max-w-[200px] items-center gap-1 rounded border border-line bg-elevated px-1.5 py-0.5 text-[10.5px] text-muted">
                {contextIcon(r.kind)}
                <span className="truncate">{r.kind === 'file' ? `@file:${r.value}` : `@${r.kind}`}</span>
                <button type="button" aria-label={`Remove ${r.label}`} onClick={() => removeContextRef(r.value)} className="text-faint hover:text-ink">
                  <X size={10} />
                </button>
              </span>
            ))}
            {attachments.map((a) => (
              <span key={a.id} className="inline-flex max-w-[200px] items-center gap-1 rounded border border-line bg-elevated px-1.5 py-0.5 text-[10.5px] text-muted">
                {a.kind === 'image' ? <ImageIcon size={11} /> : <Paperclip size={11} />}
                <span className="truncate">{a.name}</span>
                <button type="button" aria-label={`Remove ${a.name}`} onClick={() => removeAttachment(a.id)} className="text-faint hover:text-ink">
                  <X size={10} />
                </button>
              </span>
            ))}
          </div>
        )}

        <textarea
          ref={textareaRef}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              submit();
            } else if (e.key === 'ArrowUp' && !draft && !isStreaming) {
              const conv = activeConversation();
              const lastUser = [...(conv?.messages ?? [])].reverse().find((m) => m.role === 'user');
              if (lastUser) setDraft(lastUser.content);
            }
          }}
          onPaste={(e) => {
            const files = e.clipboardData?.files;
            if (files && files.length) {
              e.preventDefault();
              void attachFiles(files);
            }
          }}
          rows={1}
          placeholder={isStreaming ? 'Generating… press the stop button to cancel' : 'Ask, edit, or build…  Use @ to include files, git, problems or the codebase'}
          className="block max-h-[200px] min-h-[40px] w-full resize-none bg-transparent px-2.5 pb-1 pt-2 text-sm text-ink outline-none placeholder:text-faint"
          data-chat-input
          spellCheck={false}
        />

        {/* Mode row: [+][Agent ▾][Cloud ▾][API Key Mode ▾] ... [Provider Model ▾][Send] */}
        <div className="flex items-center gap-0.5 px-1.5 pb-1">
          <IconButton label="Attach files" size="sm" onClick={() => fileInputRef.current?.click()}>
            <Paperclip size={14} />
          </IconButton>
          <input
            ref={fileInputRef}
            type="file"
            multiple
            className="hidden"
            onChange={(e) => {
              if (e.target.files?.length) void attachFiles(e.target.files);
              e.target.value = '';
            }}
          />
          <IconButton label="Add context" size="sm" onClick={() => setMenu(menu === 'context' ? null : 'context')}>
            <Plus size={14} />
          </IconButton>

          <button
            type="button"
            onClick={() => setMenu(menu === 'agent' ? null : 'agent')}
            className="flex h-6 items-center gap-1 rounded px-1.5 text-xs text-muted transition-colors hover:bg-hover hover:text-ink"
            title="Agent mode"
            data-agent-mode
          >
            <span className="text-accent">{AgentIcon}</span>
            <span className="text-ink">{AGENT_MODES[agentMode]?.label ?? agentMode}</span>
            <ChevronDown size={11} className="text-faint" />
          </button>

          <button
            type="button"
            onClick={() => setMenu(menu === 'category' ? null : 'category')}
            className="flex h-6 items-center gap-1 rounded px-1.5 text-xs text-muted transition-colors hover:bg-hover hover:text-ink"
            title="Inference source: Cloud or Local"
            data-ai-category
          >
            {aiSelection.category === 'local' ? <Cpu size={12} /> : <Cloud size={12} />}
            <span className="text-ink">{aiSelection.category === 'local' ? 'Local' : 'Cloud'}</span>
            <ChevronDown size={11} className="text-faint" />
          </button>

          <button
            type="button"
            onClick={() => setMenu(menu === 'mode' ? null : 'mode')}
            className="flex h-6 min-w-0 items-center gap-1 rounded px-1.5 text-xs text-muted transition-colors hover:bg-hover hover:text-ink"
            title="AI mode"
            data-ai-mode
          >
            <span className="truncate text-ink">{modeLabel}</span>
            <ChevronDown size={11} className="shrink-0 text-faint" />
          </button>

        </div>
        <div className="flex items-center gap-1 px-1.5 pb-1.5 pt-0.5">
            <div className="flex min-w-0 flex-1 items-center">
              <ModelButton onClick={() => setMenu(menu === 'model' ? null : 'model')} />
            </div>
            {isStreaming ? (
              <button
                type="button"
                onClick={() => stopStreaming()}
                aria-label="Stop generating"
                title="Stop generating"
                data-send-button
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded bg-elevated text-ink transition-colors hover:bg-danger hover:text-white"
              >
                <Square size={11} fill="currentColor" />
              </button>
            ) : (
              <button
                type="button"
                onClick={submit}
                disabled={(!draft.trim() && attachments.length === 0) || isStreaming}
                aria-label="Send message"
                title="Send (Enter)"
                data-send-button
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded bg-accent text-accent-ink transition-[filter,opacity] hover:brightness-95 disabled:cursor-not-allowed disabled:opacity-35"
              >
                <ArrowUp size={15} strokeWidth={2.4} />
              </button>
            )}
          </div>
      </div>

      {error && (
        <div className="mt-1.5 flex items-start gap-1.5 text-xs text-danger">
          <AlertCircle size={12} className="mt-0.5 shrink-0" />
          <span className="break-words">{error}</span>
        </div>
      )}
      {streamingHere && (
        <div className="mt-1 flex items-center gap-2 text-[10.5px] text-faint">
          <Loader2 size={11} className="animate-spin text-accent" />
          <span>Streaming reply — Enter is paused while generating.</span>
        </div>
      )}

      <Popover open={menu !== null} onClose={() => setMenu(null)} anchorRef={anchorRef} side="top" align="start" width={menu === 'model' ? 400 : menu === 'agent' ? 330 : 340}>
        {menu === 'agent' && (
          <MenuList items={agentItems} onClose={() => setMenu(null)} className={cn(menuPanelClass, 'max-h-[min(70vh,460px)] overflow-y-auto')} />
        )}
        {menu === 'category' && <MenuList items={categoryItems} onClose={() => setMenu(null)} className={menuPanelClass} />}
        {menu === 'mode' && <MenuList items={modeItems} onClose={() => setMenu(null)} className={menuPanelClass} />}
        {menu === 'context' && <MenuList items={contextItems} onClose={() => setMenu(null)} className={menuPanelClass} />}
        {menu === 'model' && (
          <div className={cn(menuPanelClass, 'p-0')}>
            <ModelPickerContent onClose={() => setMenu(null)} />
          </div>
        )}
      </Popover>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* ChatPanel                                                           */
/* ------------------------------------------------------------------ */

export function ChatPanel() {
  const conversations = useChatStore((s) => s.conversations);
  const activeConversationId = useChatStore((s) => s.activeConversationId);
  const streamingConversationId = useChatStore((s) => s.streamingConversationId);
  const isStreaming = useChatStore((s) => s.isStreaming);
  const toggleRightPanel = useAppStore((s) => s.toggleRightPanel);
  const [historyOpen, setHistoryOpen] = useState(false);
  const historyAnchor = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const atBottomRef = useRef(true);
  const [showJump, setShowJump] = useState(false);
  const conv = conversations.find((c) => c.id === activeConversationId) ?? null;
  const messages = conv?.messages ?? [];
  const lastAssistantId = useMemo(() => [...messages].reverse().find((m) => m.role === 'assistant')?.id ?? null, [messages]);

  useEffect(() => {
    if (atBottomRef.current) {
      bottomRef.current?.scrollIntoView({ block: 'end' });
    }
  }, [messages.length, activeConversationId, conv?.updatedAt]);

  // When streaming deltas change the last message content, keep pinned to bottom if the user is there.
  const lastContentLength = messages[messages.length - 1]?.content.length ?? 0;
  useEffect(() => {
    if (atBottomRef.current) bottomRef.current?.scrollIntoView({ block: 'end' });
  }, [lastContentLength]);

  useEffect(() => {
    atBottomRef.current = true;
    setShowJump(false);
    bottomRef.current?.scrollIntoView({ block: 'end' });
  }, [activeConversationId]);

  const newChat = () => {
    if (isStreaming) stopStreaming();
    startNewConversation();
  };

  const lastIsStreaming = isStreaming && conv?.id === streamingConversationId;
  useEnvStore((s) => s.activeEnvironmentId);

  return (
    <aside className="flex h-full min-h-0 w-full flex-col bg-sidebar" aria-label="AI chat" data-chat-panel>
      <header className="flex h-[35px] shrink-0 items-center gap-1.5 border-b border-line-soft px-2.5">
        <span className="text-xs font-medium text-ink">Chat</span>
        {conv && <span className="min-w-0 flex-1 truncate text-2xs text-faint">· {conv.title}</span>}
        {!conv && <span className="flex-1" />}
        <div ref={historyAnchor}>
          <IconButton label="Conversation history" size="sm" active={historyOpen} onClick={() => setHistoryOpen((v) => !v)}>
            <History size={14} />
          </IconButton>
        </div>
        <IconButton label="New chat (Ctrl+Alt+N)" size="sm" onClick={newChat}>
          <Plus size={15} />
        </IconButton>
        <IconButton label="Close chat (Ctrl+Alt+B)" size="sm" onClick={() => toggleRightPanel(false)}>
          <X size={14} />
        </IconButton>
      </header>

      <div
        ref={scrollRef}
        className="qz-scroll relative min-h-0 flex-1 px-3"
        onScroll={(e) => {
          const el = e.currentTarget;
          const near = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
          atBottomRef.current = near;
          if (near !== !showJump) setShowJump(!near && messages.length > 0);
        }}
        data-chat-messages
      >
        {!conv || messages.length === 0 ? (
          <Welcome />
        ) : (
          <>
            {messages.map((m) =>
              m.role === 'user' ? (
                <UserMessage
                  key={m.id}
                  message={m}
                  canEdit={!isStreaming && conv.id === activeConversationId}
                  onEdit={async (text) => {
                    await editAndResend(conv.id, m.id, text);
                  }}
                />
              ) : (
                <AssistantMessage
                  key={m.id}
                  message={m}
                  isLast={m.id === lastAssistantId}
                  canAct={!isStreaming && Boolean(conv.messages.some((x) => x.role === 'user'))}
                  onRetry={() => void sendMessage({ regenerate: true, conversationId: conv.id })}
                  onBranch={() => {
                    const created = branchConversation(m.id);
                    if (created) setShowJump(false);
                  }}
                />
              ),
            )}
            <div ref={bottomRef} className="h-2" />
          </>
        )}
        {showJump && (
          <button
            type="button"
            onClick={() => {
              atBottomRef.current = true;
              bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
            }}
            className="sticky bottom-2 left-1/2 z-10 -translate-x-1/2 rounded-full border border-line bg-elevated px-2.5 py-1 text-2xs text-muted shadow-menu hover:text-ink"
          >
            Jump to latest
          </button>
        )}
      </div>

      {conv && messages.length > 0 && lastIsStreaming === false && isStreaming && conv.id !== streamingConversationId && (
        <div className="flex items-center gap-2 border-t border-line-soft bg-surface px-3 py-1.5 text-2xs text-muted">
          <Loader2 size={11} className="animate-spin text-accent" />
          <span>Another conversation is generating.</span>
          <button type="button" className="ml-auto text-accent hover:underline" onClick={() => useChatStore.getState().setActiveConversation(streamingConversationId)}>
            View
          </button>
        </div>
      )}

      <Composer />

      <Popover open={historyOpen} onClose={() => setHistoryOpen(false)} anchorRef={historyAnchor} align="end" side="bottom" width={320}>
        <div className={cn(menuPanelClass, 'p-0')}>
          <div className="flex items-center justify-between border-b border-line-soft px-2.5 py-2">
            <span className="text-xs font-medium text-ink">Conversations</span>
            <span className="text-[10px] text-faint">{conversations.length} saved</span>
          </div>
          <HistoryList onClose={() => setHistoryOpen(false)} />
        </div>
      </Popover>
    </aside>
  );
}

