import { Cloud, Minus, PanelBottom, PanelRight, Search, Server, Square, User, X } from 'lucide-react';
import { Button, IconButton, Kbd, ProviderLogo, QuantzLogo, StatusDot, cn } from '@quantz/ui';
import { QZ, activeWorker } from '../lib/context';
import { useAppStore } from '../state/app-store';
import { useEnvStore } from '../state/env-store';

function workspaceKindLabel(kind: string): string {
  switch (kind) {
    case 'worker':
      return 'Environment';
    case 'local':
      return 'Local folder';
    case 'desktop':
      return 'Desktop folder';
    case 'browser':
      return 'Browser workspace';
    default:
      return 'No workspace';
  }
}

export function TitleBar() {
  const workspaceName = useAppStore((s) => s.workspaceName);
  const workspaceKind = useAppStore((s) => s.workspaceKind);
  const workspaceId = useAppStore((s) => s.workspaceId);
  const rightPanelVisible = useAppStore((s) => s.rightPanelVisible);
  const bottomPanelVisible = useAppStore((s) => s.bottomPanelVisible);
  const auth = useAppStore((s) => s.auth);
  const toggleRightPanel = useAppStore((s) => s.toggleRightPanel);
  const toggleBottomPanel = useAppStore((s) => s.toggleBottomPanel);
  const setCommandPalette = useAppStore((s) => s.setCommandPalette);
  const setAuthDialogOpen = useAppStore((s) => s.setAuthDialogOpen);
  const setSidebarView = useAppStore((s) => s.setSidebarView);
  const setConnectDialogOpen = useAppStore((s) => s.setConnectDialogOpen);
  const environments = useEnvStore((s) => s.environments);
  const activeEnvironmentId = useEnvStore((s) => s.activeEnvironmentId);
  // Re-render when a worker connects/disconnects.
  useEnvStore((s) => s.timeline.length);
  const worker = activeWorker();
  const activeEnv = environments.find((e) => e.id === activeEnvironmentId) ?? null;
  const isDesktop = QZ.platform === 'desktop';
  const desktop = QZ.desktop;

  let wsIcon: React.ReactNode;
  if (workspaceKind === 'worker' && activeEnv) {
    wsIcon = <Server size={13} className="text-muted" />;
  } else if (workspaceKind === 'browser') {
    wsIcon = <span className="text-[10px] font-semibold tracking-wide text-muted">WEB</span>;
  } else {
    wsIcon = <span className="text-[10px] font-semibold tracking-wide text-muted">DIR</span>;
  }

  return (
    <header
      data-tauri-drag-region
      className="flex h-[36px] shrink-0 items-center gap-1.5 border-b border-line-soft bg-sidebar pl-2 pr-1 sm:gap-2 sm:pl-2.5 sm:pr-1.5"
    >
      <div data-tauri-drag-region className="flex min-w-0 items-center gap-1.5 sm:gap-2">
        <QuantzLogo
          className="gap-1.5"
          markClassName="h-[17px] w-[17px]"
          onClick={() => void import('../lib/commands').then((m) => m.runCommand('help.about'))}
        />
        <span className="mx-0.5 h-4 w-px bg-line sm:mx-1" />
        <button
          type="button"
          onClick={() => setSidebarView('explorer')}
          className="flex min-w-0 items-center gap-1.5 rounded px-1 py-1 text-xs text-muted transition-colors hover:bg-hover hover:text-ink sm:px-1.5"
          title={`${workspaceKindLabel(workspaceKind)}: ${workspaceName || 'none'}`}
        >
          {wsIcon}
          <span className="max-w-[92px] truncate text-ink sm:max-w-[180px]">{workspaceName || 'No workspace'}</span>
          <span className="hidden text-faint lg:inline">{workspaceKindLabel(workspaceKind)}</span>
        </button>
      </div>

      <div className="hidden min-w-0 flex-1 justify-center px-2 md:flex" data-tauri-drag-region>
        <button
          type="button"
          onClick={() => setCommandPalette({ open: true, mode: 'files' })}
          className="group flex h-[24px] w-full max-w-[360px] items-center gap-2 rounded border border-line bg-bg/50 px-2 text-xs text-faint transition-colors hover:border-line hover:bg-hover hover:text-muted"
        >
          <Search size={12} />
          <span className="flex-1 truncate text-left">Search files and symbols</span>
          <Kbd>Ctrl P</Kbd>
        </button>
      </div>

      <div className="ml-auto flex shrink-0 items-center gap-0.5 sm:gap-1" data-tauri-drag-region>
        <IconButton label="Search files and symbols (Ctrl+P)" size="sm" className="md:hidden" onClick={() => setCommandPalette({ open: true, mode: 'files' })}>
          <Search size={14} />
        </IconButton>
        {worker ? (
          <button
            type="button"
            onClick={() => setSidebarView('cloud')}
            className="flex h-6 items-center gap-1.5 rounded px-1.5 text-2xs text-muted transition-colors hover:bg-hover hover:text-ink"
            title="Connected environment"
          >
            <StatusDot tone="ok" />
            <span className="hidden max-w-[130px] truncate sm:inline">{worker.env.name}</span>
          </button>
        ) : (
          <Button variant="ghost" size="xs" onClick={() => setConnectDialogOpen(true)} className="gap-1.5">
            <Cloud size={13} />
            <span className="hidden sm:inline">Connect</span>
          </Button>
        )}

        <IconButton
          label={auth.user ? `Account: ${auth.user.email}` : 'Sign in'}
          size="sm"
          onClick={() => setAuthDialogOpen(true)}
        >
          {auth.user ? (
            <span className="flex h-5 w-5 items-center justify-center rounded-full bg-accent/15 text-[10px] font-semibold text-accent">
              {(auth.user.name || auth.user.email || '?').slice(0, 1).toUpperCase()}
            </span>
          ) : (
            <User size={14} />
          )}
        </IconButton>

        <span className="mx-0.5 h-4 w-px bg-line" />

        <IconButton label="Toggle AI chat (Ctrl+Alt+B)" size="sm" active={rightPanelVisible} onClick={() => toggleRightPanel()} tone="accent">
          <PanelRight size={15} />
        </IconButton>
        <IconButton label="Toggle bottom panel (Ctrl+J)" size="sm" active={bottomPanelVisible} onClick={() => toggleBottomPanel()}>
          <PanelBottom size={15} />
        </IconButton>

        {isDesktop && desktop && (
          <>
            <span className="mx-0.5 h-4 w-px bg-line" />
            <button
              type="button"
              aria-label="Minimize"
              onClick={() => desktop.windowMinimize().catch(() => undefined)}
              className="flex h-7 w-8 items-center justify-center text-muted transition-colors hover:bg-hover hover:text-ink"
            >
              <Minus size={14} />
            </button>
            <button
              type="button"
              aria-label="Maximize"
              onClick={() => desktop.windowToggleMaximize().catch(() => undefined)}
              className="flex h-7 w-8 items-center justify-center text-muted transition-colors hover:bg-hover hover:text-ink"
            >
              <Square size={11} />
            </button>
            <button
              type="button"
              aria-label="Close"
              onClick={() => desktop.windowClose().catch(() => undefined)}
              className={cn('flex h-7 w-8 items-center justify-center text-muted transition-colors hover:bg-danger hover:text-white')}
            >
              <X size={14} />
            </button>
          </>
        )}
      </div>
    </header>
  );
}

/** Small logo strip used inside empty states. */
export function WorkspaceBadge({ className }: { className?: string }) {
  const workspaceId = useAppStore((s) => s.workspaceId);
  return (
    <span className={cn('inline-flex items-center gap-1.5 rounded border border-line bg-elevated px-1.5 py-0.5 text-2xs text-muted', className)}>
      <ProviderLogo provider="quantz" size={11} />
      {workspaceId || 'workspace'}
    </span>
  );
}
