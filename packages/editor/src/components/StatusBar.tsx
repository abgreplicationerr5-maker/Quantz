import { AlertCircle, AlertTriangle, Cloud, Cpu, Globe, Loader2, Monitor, Server } from 'lucide-react';
import { cn } from '@quantz/ui';
import { QZ, activeWorker } from '../lib/context';
import { useAppStore } from '../state/app-store';
import { useChatStore } from '../state/chat-store';
import { useEnvStore } from '../state/env-store';

function aiSummary(): { mode: string; model: string; local: boolean } {
  const chat = useChatStore.getState();
  const sel = chat.aiSelection;
  if (sel.category === 'local' || sel.cloudMode === 'Cloud Environment') {
    const model = chat.localModels.find((m) => m.id === chat.activeLocalModelId) ?? chat.localModels.find((m) => m.loaded);
    return {
      mode: sel.category === 'local' ? sel.localMode : sel.cloudMode,
      model: model?.displayName ?? 'No model selected',
      local: sel.category === 'local',
    };
  }
  if (sel.cloudMode === 'Free API') {
    const info = chat.freeModels.find((m) => m.id === chat.freeModel);
    return { mode: sel.cloudMode, model: info?.name ?? chat.freeModel ?? 'No model selected', local: false };
  }
  const cred = chat.credentials.find((c) => c.id === chat.activeCredentialId);
  const selected = chat.selectedModel;
  const model = selected ? chat.catalog[cred?.id ?? '']?.models.find((m) => m.id === selected.model)?.name ?? selected.model : cred ? 'No model selected' : 'No API key';
  return { mode: sel.cloudMode, model, local: false };
}

export function StatusBar() {
  const workspaceName = useAppStore((s) => s.workspaceName);
  const workspaceKind = useAppStore((s) => s.workspaceKind);
  const sidebarVisible = useAppStore((s) => s.sidebarVisible);
  const setSidebarView = useAppStore((s) => s.setSidebarView);
  const setConnectDialogOpen = useAppStore((s) => s.setConnectDialogOpen);
  const problems = useAppStore((s) => s.problems);
  const indexStats = useAppStore((s) => s.indexStats);
  const cursor = useAppStore((s) => s.cursor);
  const activeTab = useAppStore((s) => s.activeTab);
  const files = useAppStore((s) => s.files);
  const settings = useAppStore((s) => s.settings);
  const toggleBottomPanel = useAppStore((s) => s.toggleBottomPanel);
  const setBottomPanelTab = useAppStore((s) => s.setBottomPanelTab);
  const toggleRightPanel = useAppStore((s) => s.toggleRightPanel);
  // Subscribe to chat state updates.
  useChatStore((s) => s.aiSelection);
  useChatStore((s) => s.selectedModel);
  useChatStore((s) => s.activeLocalModelId);
  useChatStore((s) => s.localModels.length);
  useChatStore((s) => s.freeModel);
  useChatStore((s) => s.credentials.length);
  useChatStore((s) => s.catalog);
  const envTimeline = useEnvStore((s) => s.timeline.length);
  useEnvStore((s) => s.activeEnvironmentId);
  useEnvStore((s) => s.environments);
  const worker = activeWorker();
  const errors = problems.filter((p) => p.severity === 'error').length;
  const warnings = problems.filter((p) => p.severity === 'warning').length;
  const ai = aiSummary();
  const file = activeTab ? files[activeTab] : undefined;
  const language = file?.language ?? 'plaintext';
  const languageLabel = language === 'plaintext' ? 'Plain Text' : language.charAt(0).toUpperCase() + language.slice(1);

  const openProblems = () => {
    setBottomPanelTab('problems');
    if (!useAppStore.getState().bottomPanelVisible) toggleBottomPanel(true);
  };

  let envLabel: string;
  let envIcon: React.ReactNode;
  if (worker) {
    envLabel = worker.env.name;
    envIcon = <Server size={12} className="text-accent" />;
  } else if (QZ.platform === 'desktop') {
    envLabel = workspaceKind === 'desktop' ? 'Desktop folder' : 'Desktop';
    envIcon = <Monitor size={12} />;
  } else {
    envLabel = workspaceKind === 'browser' ? 'Browser workspace' : 'No workspace';
    envIcon = <Globe size={12} />;
  }

  return (
    <footer className="flex h-[23px] shrink-0 items-center justify-between gap-1 overflow-hidden border-t border-line-soft bg-sidebar px-1 text-2xs text-muted">
      <div className="flex min-w-0 items-center gap-0.5 overflow-hidden">
        <button
          type="button"
          onClick={() => {
            useAppStore.setState({ sidebarView: 'explorer', sidebarVisible: true });
          }}
          className="hidden h-full items-center gap-1 rounded px-1.5 py-0.5 transition-colors hover:bg-hover hover:text-ink sm:flex"
          title="Workspace"
        >
          <span className="max-w-[150px] truncate">{workspaceName || 'No workspace'}</span>
        </button>
        <button
          type="button"
          onClick={() => (worker || QZ.platform === 'desktop' ? setSidebarView('cloud') : setConnectDialogOpen(true))}
          className="flex h-full shrink-0 items-center gap-1 rounded px-1.5 py-0.5 transition-colors hover:bg-hover hover:text-ink"
          title={worker ? `Connected environment: ${worker.env.name}` : 'Connect an environment'}
          data-env-count={envTimeline}
        >
          {envIcon}
          <span className="hidden max-w-[130px] truncate sm:inline">{envLabel}</span>
        </button>
        <button
          type="button"
          onClick={openProblems}
          className={cn('flex h-full shrink-0 items-center gap-1 rounded px-1.5 py-0.5 transition-colors hover:bg-hover hover:text-ink', errors > 0 && 'text-danger/90')}
          title="Problems"
        >
          <AlertCircle size={12} />
          <span>{errors}</span>
          <AlertTriangle size={12} className={cn('ml-1', warnings > 0 && 'text-warn')} />
          <span>{warnings}</span>
        </button>
        {indexStats.status === 'indexing' && (
          <span className="hidden items-center gap-1 px-1.5 text-faint sm:flex">
            <Loader2 size={11} className="animate-spin" />
            Indexing…
          </span>
        )}
        {indexStats.status === 'ready' && indexStats.files > 0 && (
          <span className="hidden items-center gap-1 px-1.5 text-faint md:flex" title="Files in the codebase index used by @codebase and the agent">
            Indexed {indexStats.files} files · {indexStats.symbols} symbols
          </span>
        )}
      </div>

      <div className="flex min-w-0 shrink items-center justify-end gap-0.5">
        <button
          type="button"
          onClick={() => {
            toggleRightPanel(true);
            window.dispatchEvent(new CustomEvent('quantz:focus-composer'));
          }}
          className="flex h-full min-w-0 max-w-[150px] items-center gap-1.5 rounded px-1.5 py-0.5 transition-colors hover:bg-hover hover:text-ink sm:max-w-[280px]"
          title={`AI: ${ai.mode} — ${ai.model}`}
        >
          {ai.local ? <Cpu size={12} className="shrink-0 text-accent" /> : <Cloud size={12} className="shrink-0 text-muted" />}
          <span className="truncate">{ai.model}</span>
          <span className="hidden shrink-0 text-faint lg:inline">· {ai.mode}</span>
        </button>
        {activeTab && (
          <>
            <span className="hidden items-center md:flex">
              <span className="mx-1 h-3 w-px bg-line" />
              <span className="px-1.5" title="Cursor position">
                Ln {cursor.line}, Col {cursor.column}
                {cursor.selectionLength > 0 ? ` (${cursor.selectionLength} selected)` : ''}
              </span>
              <span className="hidden px-1.5 sm:inline" title="Indentation">
                Spaces: {settings.tabSize}
              </span>
              <span className="hidden px-1.5 lg:inline" title="Encoding">
                {cursor.encoding || 'UTF-8'}
              </span>
              <span className="hidden px-1.5 sm:inline" title="Language mode">
                {languageLabel}
              </span>
            </span>
            <span className="px-1.5 md:hidden" title="Language mode">
              {languageLabel}
            </span>
          </>
        )}
        {!activeTab && sidebarVisible === false && <span className="hidden px-1.5 text-faint sm:inline">Sidebar hidden</span>}
      </div>
    </footer>
  );
}
