import type { AgentMode } from '@quantz/shared';
import { QZ, canExec } from './context';
import { openExternalUrl } from './desktop';
import { toast } from './toast-bridge';
import { BUILT_IN_THEMES } from './settings';
import { closeTerminal, openTerminal } from './environments';
import { startNewConversation, stopStreaming } from './chat';
import { createEntry, openDesktopFolder, openFileFromTree, openLocalFolder, restoreCheckpoint, saveAllDirty, saveFile, takeCheckpoint } from './workspace';
import { useAppStore, type ActivityId } from '../state/app-store';
import { useChatStore } from '../state/chat-store';
import { useEnvStore } from '../state/env-store';

const REPO_URL = 'https://github.com/abgreplicationerr5-maker/Quantz';

export interface EditorCommand {
  id: string;
  title: string;
  category: string;
  shortcut?: string;
  run: () => void | Promise<void>;
}

/** Send an action to the editor area (Monaco) or another component. */
export function dispatchEditor(action: string, detail: Record<string, unknown> = {}): void {
  window.dispatchEvent(new CustomEvent('quantz:editor', { detail: { action, ...detail } }));
}

function showView(view: ActivityId): void {
  useAppStore.setState({ sidebarView: view, sidebarVisible: true });
}

function setAgentMode(mode: AgentMode): void {
  useChatStore.getState().setAgentMode(mode);
}

async function newFileAtRoot(): Promise<void> {
  if (!QZ.fs) return;
  let name = 'untitled.txt';
  let i = 2;
  while (await QZ.fs.exists(name)) {
    name = `untitled-${i}.txt`;
    if (++i > 500) return;
  }
  const created = await createEntry('', name, 'file', '');
  if (created) await openFileFromTree(created);
}

async function openFolder(): Promise<void> {
  if (QZ.desktop) {
    const picked = await QZ.desktop.pickFolder();
    if (picked) await openDesktopFolder(picked);
    return;
  }
  await openLocalFolder();
}

function ensureTerminalPanel(): void {
  const s = useAppStore.getState();
  s.setBottomPanelTab('terminal');
  if (!s.bottomPanelVisible) s.toggleBottomPanel(true);
  const env = useEnvStore.getState();
  if (env.terminals.length === 0) {
    if (canExec()) void openTerminal().then((t) => { if (t?.status === 'error') toast({ title: 'Terminal failed to start', description: t.error, tone: 'error' }); });
    else toast({ title: 'No terminal runtime yet', description: 'Connect an environment in Cloud, or open the Quantz desktop app for a local shell.', tone: 'info' });
  }
}

const EDITOR_ONLY_IDS = new Set(['edit.goBack', 'edit.goForward']);

export function getCommands(): EditorCommand[] {
  const cmds: EditorCommand[] = [
    // File
    { id: 'file.new', title: 'New File', category: 'File', shortcut: 'Ctrl+N', run: newFileAtRoot },
    { id: 'file.openFolder', title: 'Open Folder…', category: 'File', shortcut: 'Ctrl+O', run: openFolder },
    { id: 'file.openCloud', title: 'Connect Cloud Environment…', category: 'File', run: () => useAppStore.getState().setConnectDialogOpen(true) },
    { id: 'file.save', title: 'Save File', category: 'File', shortcut: 'Ctrl+S', run: async () => { const p = useAppStore.getState().activeTab; if (p) await saveFile(p); } },
    { id: 'file.saveAll', title: 'Save All Files', category: 'File', shortcut: 'Ctrl+Alt+S', run: saveAllDirty },
    { id: 'file.close', title: 'Close Editor', category: 'File', shortcut: 'Ctrl+W', run: () => { const p = useAppStore.getState().activeTab; if (p) useAppStore.getState().closeTab(p); } },
    // Edit / navigation
    { id: 'edit.find', title: 'Find in Editor', category: 'Edit', shortcut: 'Ctrl+F', run: () => dispatchEditor('find') },
    { id: 'edit.replace', title: 'Replace in Editor', category: 'Edit', shortcut: 'Ctrl+H', run: () => dispatchEditor('replace') },
    { id: 'edit.gotoLine', title: 'Go to Line…', category: 'Go', shortcut: 'Ctrl+G', run: () => dispatchEditor('gotoLine') },
    { id: 'edit.format', title: 'Format Document', category: 'Edit', shortcut: 'Shift+Alt+F', run: () => dispatchEditor('format') },
    { id: 'edit.goBack', title: 'Go Back', category: 'Go', run: () => dispatchEditor('goBack') },
    { id: 'edit.goForward', title: 'Go Forward', category: 'Go', run: () => dispatchEditor('goForward') },
    { id: 'edit.inlineAi', title: 'Inline AI Edit', category: 'AI', shortcut: 'Ctrl+K', run: () => dispatchEditor('inlineEdit') },
    // View
    { id: 'view.commandPalette', title: 'Show All Commands', category: 'View', shortcut: 'Ctrl+Shift+P', run: () => useAppStore.getState().setCommandPalette({ open: true, mode: 'commands' }) },
    { id: 'view.quickOpen', title: 'Go to File…', category: 'Go', shortcut: 'Ctrl+P', run: () => useAppStore.getState().setCommandPalette({ open: true, mode: 'files' }) },
    { id: 'view.goToSymbol', title: 'Go to Symbol in Editor…', category: 'Go', shortcut: 'Ctrl+Shift+O', run: () => useAppStore.getState().setCommandPalette({ open: true, mode: 'symbols' }) },
    { id: 'view.findInFiles', title: 'Search Across Files', category: 'Search', shortcut: 'Ctrl+Shift+F', run: () => { showView('search'); window.dispatchEvent(new CustomEvent('quantz:focus-search')); } },
    { id: 'view.toggleSidebar', title: 'Toggle Primary Sidebar', category: 'View', shortcut: 'Ctrl+B', run: () => useAppStore.getState().toggleSidebar() },
    { id: 'view.toggleChat', title: 'Toggle AI Chat', category: 'View', shortcut: 'Ctrl+Alt+B', run: () => useAppStore.getState().toggleRightPanel() },
    { id: 'view.toggleTerminal', title: 'Toggle Terminal', category: 'View', shortcut: 'Ctrl+`', run: () => { const s = useAppStore.getState(); if (s.bottomPanelVisible && s.bottomPanelTab === 'terminal') s.toggleBottomPanel(false); else ensureTerminalPanel(); } },
    { id: 'view.toggleBottomPanel', title: 'Toggle Bottom Panel', category: 'View', shortcut: 'Ctrl+J', run: () => useAppStore.getState().toggleBottomPanel() },
    { id: 'view.explorer', title: 'Show Explorer', category: 'View', run: () => showView('explorer') },
    { id: 'view.search', title: 'Show Search', category: 'View', run: () => showView('search') },
    { id: 'view.git', title: 'Show Source Control', category: 'View', run: () => showView('git') },
    { id: 'view.run', title: 'Show Run & Debug', category: 'View', run: () => showView('run') },
    { id: 'view.extensions', title: 'Show Extensions', category: 'View', run: () => showView('extensions') },
    { id: 'view.cloud', title: 'Show Cloud & Environments', category: 'View', run: () => showView('cloud') },
    { id: 'view.models', title: 'Show Models & Keys', category: 'View', run: () => showView('models') },
    { id: 'view.database', title: 'Show Database', category: 'View', run: () => showView('database') },
    { id: 'view.deployments', title: 'Show Deployments', category: 'View', run: () => showView('deployments') },
    { id: 'view.settings', title: 'Open Settings', category: 'View', shortcut: 'Ctrl+,', run: () => showView('settings') },
    { id: 'zoom.in', title: 'Increase Font Size', category: 'View', shortcut: 'Ctrl+=', run: () => { const s = useAppStore.getState(); s.setEditorFontSize(s.editorFontSize + 1); } },
    { id: 'zoom.out', title: 'Decrease Font Size', category: 'View', shortcut: 'Ctrl+-', run: () => { const s = useAppStore.getState(); s.setEditorFontSize(s.editorFontSize - 1); } },
    { id: 'zoom.reset', title: 'Reset Font Size', category: 'View', shortcut: 'Ctrl+0', run: () => useAppStore.getState().setEditorFontSize(13) },
    { id: 'theme.cycle', title: 'Cycle Color Theme', category: 'Preferences', run: () => { const s = useAppStore.getState(); const ids = BUILT_IN_THEMES.map((t) => t.id); const idx = ids.indexOf(s.settings.theme); const next = BUILT_IN_THEMES[(idx + 1) % BUILT_IN_THEMES.length]; s.updateSettings({ theme: next.id as typeof s.settings.theme }); toast({ title: `Theme: ${next.name}`, tone: 'info' }); } },
    // AI
    { id: 'ai.newChat', title: 'New Chat', category: 'AI', run: () => { if (useChatStore.getState().isStreaming) stopStreaming(); useAppStore.getState().toggleRightPanel(true); startNewConversation(); dispatchEditor('focusComposer'); } },
    { id: 'ai.focus', title: 'Focus AI Chat Input', category: 'AI', run: () => { useAppStore.getState().toggleRightPanel(true); window.dispatchEvent(new CustomEvent('quantz:focus-composer')); } },
    { id: 'ai.stop', title: 'Stop Generating', category: 'AI', run: stopStreaming },
    { id: 'ai.mode.ask', title: 'Agent Mode: Ask', category: 'AI', run: () => setAgentMode('ask') },
    { id: 'ai.mode.edit', title: 'Agent Mode: Edit', category: 'AI', run: () => setAgentMode('edit') },
    { id: 'ai.mode.agent', title: 'Agent Mode: Agent', category: 'AI', run: () => setAgentMode('agent') },
    { id: 'ai.mode.plan', title: 'Agent Mode: Plan', category: 'AI', run: () => setAgentMode('plan') },
    { id: 'ai.mode.debug', title: 'Agent Mode: Debug', category: 'AI', run: () => setAgentMode('debug') },
    { id: 'ai.mode.review', title: 'Agent Mode: Review', category: 'AI', run: () => setAgentMode('review') },
    { id: 'ai.cloud.apikey', title: 'AI Source: Cloud · API Key Mode', category: 'AI', run: () => useChatStore.getState().setAISelection({ category: 'cloud', cloudMode: 'API Key Mode' }) },
    { id: 'ai.cloud.free', title: 'AI Source: Cloud · Free API', category: 'AI', run: () => useChatStore.getState().setAISelection({ category: 'cloud', cloudMode: 'Free API' }) },
    { id: 'ai.cloud.environment', title: 'AI Source: Cloud · Cloud Environment', category: 'AI', run: () => useChatStore.getState().setAISelection({ category: 'cloud', cloudMode: 'Cloud Environment' }) },
    { id: 'ai.local', title: 'AI Source: Local · Local AI Model', category: 'AI', run: () => useChatStore.getState().setAISelection({ category: 'local', localMode: 'Local AI Model' }) },
    // Terminal
    { id: 'terminal.new', title: 'Create New Terminal', category: 'Terminal', shortcut: 'Ctrl+Shift+`', run: ensureTerminalPanel },
    { id: 'terminal.kill', title: 'Kill the Active Terminal', category: 'Terminal', run: () => { const env = useEnvStore.getState(); if (env.activeTerminalId) void closeTerminal(env.activeTerminalId); } },
    // Git & checkpoints
    { id: 'git.commit', title: 'Git: Focus Commit Message', category: 'Source Control', run: () => { showView('git'); window.dispatchEvent(new CustomEvent('quantz:git-commit')); } },
    { id: 'git.refresh', title: 'Git: Refresh Status', category: 'Source Control', run: () => window.dispatchEvent(new CustomEvent('quantz:git-refresh')) },
    { id: 'checkpoint.create', title: 'Checkpoints: Create Checkpoint', category: 'Checkpoints', run: async () => { const cp = await takeCheckpoint('Manual checkpoint'); toast({ title: 'Checkpoint saved', description: `${cp.files.length} file${cp.files.length === 1 ? '' : 's'}`, tone: 'success' }); } },
    { id: 'checkpoint.restoreLatest', title: 'Checkpoints: Restore Most Recent', category: 'Checkpoints', run: async () => { const cp = useAppStore.getState().checkpoints[0]; if (!cp) { toast({ title: 'No checkpoints yet', tone: 'info' }); return; } await restoreCheckpoint(cp.id); } },
    // Run
    { id: 'run.task', title: 'Run Project / Task', category: 'Run', shortcut: 'Ctrl+F5', run: () => { showView('run'); window.dispatchEvent(new CustomEvent('quantz:run-project')); } },
    // Account & help
    { id: 'account.signIn', title: 'Sign In / Account…', category: 'Account', run: () => useAppStore.getState().setAuthDialogOpen(true) },
    { id: 'help.shortcuts', title: 'Keyboard Shortcuts', category: 'Help', run: () => useAppStore.getState().setShortcutsDialogOpen(true) },
    { id: 'help.docs', title: 'Documentation', category: 'Help', run: () => openExternalUrl(REPO_URL) },
    { id: 'help.reportIssue', title: 'Report an Issue', category: 'Help', run: () => openExternalUrl(`${REPO_URL}/issues`) },
    { id: 'help.about', title: 'About Quantz', category: 'Help', run: () => window.dispatchEvent(new CustomEvent('quantz:about')) },
    { id: 'window.minimize', title: 'Minimize Window', category: 'Window', run: () => QZ.desktop?.windowMinimize() },
    { id: 'window.maximize', title: 'Zoom Window', category: 'Window', run: () => QZ.desktop?.windowToggleMaximize() },
    { id: 'window.close', title: 'Close Window', category: 'Window', run: () => QZ.desktop?.windowClose() },
  ];
  return cmds;
}

export async function runCommand(id: string): Promise<void> {
  const cmd = getCommands().find((c) => c.id === id);
  if (!cmd) return;
  try {
    await cmd.run();
  } catch (error) {
    toast({ title: cmd.title, description: error instanceof Error ? error.message : 'Command failed', tone: 'error' });
  }
}

/** Map native desktop menu item ids to editor commands. */
export const MENU_ACTION_MAP: Record<string, string> = {
  new_file: 'file.new',
  open_folder: 'file.openFolder',
  open_workspace: 'file.openCloud',
  save: 'file.save',
  save_all: 'file.saveAll',
  settings: 'view.settings',
  find: 'edit.find',
  replace: 'edit.replace',
  command_palette: 'view.commandPalette',
  toggle_sidebar: 'view.toggleSidebar',
  toggle_chat: 'view.toggleChat',
  toggle_terminal: 'view.toggleTerminal',
  toggle_bottom_panel: 'view.toggleBottomPanel',
  zoom_in: 'zoom.in',
  zoom_out: 'zoom.out',
  zoom_reset: 'zoom.reset',
  go_back: 'edit.goBack',
  go_forward: 'edit.goForward',
  go_to_file: 'view.quickOpen',
  go_to_symbol: 'view.goToSymbol',
  go_to_line: 'edit.gotoLine',
  run: 'run.task',
  debug: 'run.task',
  stop: 'ai.stop',
  shortcuts: 'help.shortcuts',
  docs: 'help.docs',
  report_issue: 'help.reportIssue',
  about: 'help.about',
  close_window: 'window.close',
  minimize: 'window.minimize',
  toggle_maximize: 'window.maximize',
  check_updates: 'help.about',
};
