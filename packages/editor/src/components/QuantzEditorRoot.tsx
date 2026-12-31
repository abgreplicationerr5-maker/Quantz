import { useEffect, useRef, useState } from 'react';
import { ToastProvider, useToast } from '@quantz/ui';
import { handleGlobalKeydown, useQuantzRuntime } from '../lib/runtime';
import { bindToast } from '../lib/toast-bridge';
import { useAppStore } from '../state/app-store';
import { ActivityBar } from './ActivityBar';
import { TitleBar } from './TitleBar';
import { StatusBar } from './StatusBar';
import { EditorArea } from './EditorArea';
import { BottomPanel } from './BottomPanel';
import { ChatPanel } from './ChatPanel';
import { CommandPalette } from './CommandPalette';
import { AboutDialog, AuthDialog, ConnectDialog, ShortcutsDialog } from './Dialogs';
import { ExplorerPanel } from './ExplorerPanel';
import { SearchPanel } from './SearchPanel';
import { SourceControlPanel } from './SourceControlPanel';
import { RunDebugPanel } from './RunDebugPanel';
import { ExtensionsPanel } from './ExtensionsPanel';
import { CloudPanel } from './CloudPanel';
import { DatabasePanel } from './DatabasePanel';
import { ModelsPanel } from './ModelsPanel';
import { DeploymentsPanel } from './DeploymentsPanel';
import { SettingsPanel } from './SettingsPanel';

function RuntimeBridge() {
  const toastApi = useToast();
  useEffect(() => {
    bindToast((t) => {
      toastApi.push(t);
    });
    return () => bindToast(null);
  }, [toastApi]);
  useQuantzRuntime();
  return null;
}

function SidebarView() {
  const view = useAppStore((s) => s.sidebarView);
  switch (view) {
    case 'explorer':
      return <ExplorerPanel />;
    case 'search':
      return <SearchPanel />;
    case 'git':
      return <SourceControlPanel />;
    case 'run':
      return <RunDebugPanel />;
    case 'extensions':
      return <ExtensionsPanel />;
    case 'cloud':
      return <CloudPanel />;
    case 'database':
      return <DatabasePanel />;
    case 'models':
      return <ModelsPanel />;
    case 'deployments':
      return <DeploymentsPanel />;
    case 'settings':
      return <SettingsPanel />;
    default:
      return <ExplorerPanel />;
  }
}

function Shell() {
  const sidebarVisible = useAppStore((s) => s.sidebarVisible);
  const sidebarWidth = useAppStore((s) => s.sidebarWidth);
  const rightPanelVisible = useAppStore((s) => s.rightPanelVisible);
  const rightPanelWidth = useAppStore((s) => s.rightPanelWidth);
  const bottomPanelVisible = useAppStore((s) => s.bottomPanelVisible);
  const bottomPanelHeight = useAppStore((s) => s.bottomPanelHeight);
  const setSizes = useAppStore((s) => s.setSizes);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [hideActivity, setHideActivity] = useState(false);
  const [narrow, setNarrow] = useState(() => typeof window !== 'undefined' && window.innerWidth < 960);
  const [viewportHeight, setViewportHeight] = useState(() => (typeof window !== 'undefined' ? window.innerHeight : 900));
  const collapsedForNarrow = useRef(false);
  const drawerState = useRef({ sidebarVisible, rightPanelVisible });

  // Below 960px the side panels become overlay drawers so the editor keeps its width.
  useEffect(() => {
    const onResize = () => {
      setNarrow(window.innerWidth < 960);
      setViewportHeight(window.innerHeight);
    };
    window.addEventListener('resize', onResize);
    window.visualViewport?.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('resize', onResize);
      window.visualViewport?.removeEventListener('resize', onResize);
    };
  }, []);

  // On phone and tablet widths the workspace starts without drawers open, so the editor is visible.
  useEffect(() => {
    if (!narrow) {
      collapsedForNarrow.current = false;
      return;
    }
    if (!collapsedForNarrow.current) {
      collapsedForNarrow.current = true;
      const st = useAppStore.getState();
      if (st.sidebarVisible) st.toggleSidebar(false);
      if (st.rightPanelVisible) st.toggleRightPanel(false);
    }
  }, [narrow]);

  // On narrow screens only one drawer stays open at a time.
  useEffect(() => {
    const prev = drawerState.current;
    drawerState.current = { sidebarVisible, rightPanelVisible };
    if (!narrow) return;
    if (sidebarVisible && !prev.sidebarVisible && rightPanelVisible) useAppStore.getState().toggleRightPanel(false);
    else if (rightPanelVisible && !prev.rightPanelVisible && sidebarVisible) useAppStore.getState().toggleSidebar(false);
  }, [narrow, sidebarVisible, rightPanelVisible]);

  const effectiveBottomHeight = narrow ? Math.min(bottomPanelHeight, Math.max(140, Math.round(viewportHeight * 0.42))) : bottomPanelHeight;

  // Global keyboard shortcuts (capture phase so Monaco does not swallow Ctrl+P / Ctrl+K / Ctrl+Shift+P).
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      handleGlobalKeydown(e);
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, []);

  useEffect(() => {
    const onAbout = () => setAboutOpen(true);
    const onToggleActivity = () => setHideActivity((v) => !v);
    window.addEventListener('quantz:about', onAbout);
    document.addEventListener('quantz:toggle-activity-bar', onToggleActivity);
    return () => {
      window.removeEventListener('quantz:about', onAbout);
      document.removeEventListener('quantz:toggle-activity-bar', onToggleActivity);
    };
  }, []);

  const startResize = (kind: 'sidebar' | 'right' | 'bottom') => (e: React.MouseEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startY = e.clientY;
    const initial = useAppStore.getState();
    const startW = kind === 'sidebar' ? initial.sidebarWidth : initial.rightPanelWidth;
    const startH = initial.bottomPanelHeight;
    const onMove = (ev: MouseEvent) => {
      if (kind === 'sidebar') setSizes({ sidebarWidth: startW + (ev.clientX - startX) });
      else if (kind === 'right') setSizes({ rightPanelWidth: startW - (ev.clientX - startX) });
      else setSizes({ bottomPanelHeight: startH - (ev.clientY - startY) });
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      document.body.style.userSelect = '';
      document.body.style.cursor = '';
    };
    document.body.style.userSelect = 'none';
    document.body.style.cursor = kind === 'bottom' ? 'row-resize' : 'col-resize';
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  return (
    <div className="flex h-[100dvh] max-h-[100dvh] w-full flex-col overflow-hidden bg-bg text-ink" data-quantz-root>
      <TitleBar />
      <div className="relative flex min-h-0 flex-1">
        <ActivityBar hidden={hideActivity} />
        {sidebarVisible && narrow && (
          <div className="absolute inset-0 z-30 bg-black/45" onClick={() => useAppStore.getState().toggleSidebar(false)} data-drawer-backdrop />
        )}
        {sidebarVisible && (
          <>
            <div
              className={
                narrow
                  ? 'absolute bottom-0 left-11 top-0 z-40 flex min-h-0 w-[min(308px,calc(100vw-44px))] flex-col overflow-hidden border-r border-line bg-sidebar shadow-menu'
                  : 'flex min-h-0 shrink-0 flex-col overflow-hidden border-r border-line-soft bg-sidebar'
              }
              style={narrow ? undefined : { width: sidebarWidth }}
              data-sidebar
              data-overlay={narrow ? 'true' : undefined}
            >
              <SidebarView />
            </div>
            {!narrow && (
              <div className="qz-resizer w-[3px] cursor-col-resize" onMouseDown={startResize('sidebar')} role="separator" aria-orientation="vertical" aria-label="Resize sidebar" />
            )}
          </>
        )}

        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <EditorArea />
          {bottomPanelVisible && (
            <>
              {!narrow && (
                <div className="qz-resizer h-[3px] w-full shrink-0 cursor-row-resize" onMouseDown={startResize('bottom')} role="separator" aria-orientation="horizontal" aria-label="Resize bottom panel" />
              )}
              <div className="shrink-0 overflow-hidden" style={{ height: effectiveBottomHeight }} data-bottom-panel>
                <BottomPanel />
              </div>
            </>
          )}
        </div>

        {rightPanelVisible && narrow && (
          <div className="absolute inset-0 z-30 bg-black/45" onClick={() => useAppStore.getState().toggleRightPanel(false)} data-drawer-backdrop />
        )}
        {rightPanelVisible && (
          <>
            {!narrow && (
              <div className="qz-resizer w-[3px] cursor-col-resize" onMouseDown={startResize('right')} role="separator" aria-orientation="vertical" aria-label="Resize chat panel" />
            )}
            <div
              className={
                narrow
                  ? 'absolute bottom-0 right-0 top-0 z-40 min-h-0 w-[min(420px,100vw)] max-w-full overflow-hidden border-l border-line bg-sidebar shadow-menu'
                  : 'min-h-0 shrink-0 overflow-hidden border-l border-line-soft bg-sidebar'
              }
              style={narrow ? undefined : { width: rightPanelWidth }}
              data-right-panel
              data-overlay={narrow ? 'true' : undefined}
            >
              <ChatPanel />
            </div>
          </>
        )}
      </div>
      <StatusBar />

      <CommandPalette />
      <AuthDialog />
      <ConnectDialog />
      <ShortcutsDialog />
      <AboutDialog open={aboutOpen} onClose={() => setAboutOpen(false)} />
    </div>
  );
}

/** Full Quantz editor application (used by the web IDE and the desktop app). */
export function QuantzEditorRoot() {
  return (
    <ToastProvider>
      <RuntimeBridge />
      <Shell />
    </ToastProvider>
  );
}
