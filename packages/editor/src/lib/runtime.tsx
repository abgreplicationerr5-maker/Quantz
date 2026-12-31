import { useEffect } from 'react';
import type { Conversation } from '@quantz/shared';
import { basename } from '@quantz/shared';
import { QZ } from './context';
import { handleOAuthRedirect, initSupabase, restoreApiSession, syncSettings } from './auth';
import { applySettingsToDocument } from './settings';
import { idbAll, idbGet, lsSet } from './storage';
import { bootWorkspace, loadCheckpoints, saveAllDirty, scheduleAutoSave } from './workspace';
import { autoUnlockFromKeychain, vaultExists, vaultIsPersistent } from './credentials';
import { MENU_ACTION_MAP, runCommand } from './commands';
import { openExternalUrl } from './desktop';
import { toast } from './toast-bridge';
import { useAppStore } from '../state/app-store';
import { useChatStore } from '../state/chat-store';
import { useEnvStore } from '../state/env-store';

let bootPromise: Promise<void> | null = null;

async function loadStoredConversations(): Promise<Conversation[]> {
  const byId = new Map<string, Conversation>();
  const list = await idbGet<Conversation[]>('kv', 'conversations').catch(() => undefined);
  if (Array.isArray(list)) {
    for (const c of list) {
      if (c && typeof c.id === 'string' && Array.isArray(c.messages)) byId.set(c.id, c);
    }
  }
  const rows = await idbAll<unknown>('kv').catch(() => []);
  for (const row of rows) {
    if (!row.key.startsWith('conv:')) continue;
    const c = row.value as Conversation | undefined;
    if (c && typeof c.id === 'string' && Array.isArray(c.messages)) {
      const existing = byId.get(c.id);
      if (!existing || (c.updatedAt ?? 0) >= (existing.updatedAt ?? 0)) byId.set(c.id, c);
    }
  }
  return [...byId.values()].sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
}

function itemKey(e: { ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; altKey: boolean; key: string }): string {
  const mods: string[] = [];
  if (e.ctrlKey || e.metaKey) mods.push('mod');
  if (e.shiftKey) mods.push('shift');
  if (e.altKey) mods.push('alt');
  return `${mods.join('+')}+${e.key.toLowerCase()}`;
}

/** Global shortcuts. Monaco and text inputs that need the key call preventDefault first; our handler runs in capture. */
export const SHORTCUTS: Record<string, string> = {
  'mod+shift+p': 'view.commandPalette',
  'mod+p': 'view.quickOpen',
  'mod+shift+o': 'view.goToSymbol',
  'mod+shift+f': 'view.findInFiles',
  'mod+s': 'file.save',
  'mod+alt+s': 'file.saveAll',
  'mod+b': 'view.toggleSidebar',
  'mod+alt+b': 'view.toggleChat',
  'mod+j': 'view.toggleBottomPanel',
  'mod+shift+j': 'view.toggleBottomPanel',
  'mod+`': 'view.toggleTerminal',
  'mod+shift+`': 'terminal.new',
  'mod+,': 'view.settings',
  'mod+shift+e': 'view.explorer',
  'mod+shift+g': 'view.git',
  'mod+shift+d': 'view.run',
  'mod+shift+x': 'view.extensions',
  'mod+shift+m': 'view.models',
  'mod+=': 'zoom.in',
  'mod+-': 'zoom.out',
  'mod+0': 'zoom.reset',
  'mod+alt+n': 'ai.newChat',
  'mod+alt+i': 'ai.focus',
  'mod+i': 'edit.inlineAi',
  'mod+k': 'edit.inlineAi',
  'mod+shift+[': 'checkpoint.restoreLatest',
};

/** Keyboard event handler shared by the web and desktop shells. Returns true when a command ran. */
export function handleGlobalKeydown(e: KeyboardEvent): boolean {
  if (e.key === 'Escape') return false;
  const app = useAppStore.getState();
  // Quick open / command palette keys inside Monaco are handled by Monaco itself when focused (mod+p is bound to our palette via capture).
  const key = itemKey(e);
  let id = SHORTCUTS[key];
  if (e.shiftKey && (key === 'mod+shift+=' || e.code === 'Equal')) id = 'zoom.in';
  if (!id) return false;
  const target = e.target as HTMLElement | null;
  const inMonaco = Boolean(target?.closest?.('.monaco-editor'));
  const isTyping = !inMonaco && Boolean(target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable));
  // Let Ctrl+S etc. work while typing in the composer; avoid hijacking plain editing keys like Ctrl+I in inputs.
  if (isTyping && ['mod+i', 'mod+k', 'mod+b'].includes(key)) return false;
  // Monaco handles mod+p, mod+s, mod+f itself in some cases; we preventDefault for commands we own.
  if (e.repeat && id.startsWith('zoom.')) return false;
  e.preventDefault();
  e.stopPropagation();
  void runCommand(id);
  void app;
  return true;
}

function currentWindowTitle(): string {
  const s = useAppStore.getState();
  const active = s.activeTab ? s.files[s.activeTab] : undefined;
  const dirty = s.tabs.some((t) => s.files[t.path]?.dirty);
  const file = s.activeTab ? basename(s.activeTab) : '';
  const ws = s.workspaceName || 'Quantz';
  return `${dirty ? '● ' : ''}${file ? `${file} — ` : ''}${ws} — Quantz`;
}

async function boot(): Promise<void> {
  // Settings & theme first so the UI paints in the right palette.
  const app = useAppStore.getState();
  applySettingsToDocument(app.settings);
  initSupabase();
  restoreApiSession();
  void handleOAuthRedirect().catch(() => undefined);

  const conversations = await loadStoredConversations();
  if (conversations.length) {
    useChatStore.getState().setConversations(conversations);
    if (!useChatStore.getState().activeConversationId) useChatStore.getState().setActiveConversation(conversations[0].id);
  }
  await loadCheckpoints().catch(() => undefined);

  const hasVault = await vaultExists().catch(() => false);
  if (hasVault) {
    useChatStore.getState().setVaultLocked(true);
    await autoUnlockFromKeychain().catch(() => false);
  }

  await bootWorkspace().catch((error) => {
    toast({ title: 'Could not open the workspace', description: error instanceof Error ? error.message : 'Unknown error', tone: 'error' });
  });

  wireRuntime();
}

function wireRuntime(): void {
  // Settings side effects: theme/fonts + cloud sync.
  useAppStore.subscribe((state, prev) => {
    if (state.settings !== prev.settings) {
      applySettingsToDocument(state.settings);
      window.dispatchEvent(new CustomEvent('quantz:theme-applied'));
      try {
        lsSet('quantz.settingsUpdatedAt', Date.now());
      } catch {
        // ignore
      }
      syncSettings(state.settings);
    }
    if (QZ.desktop && (state.activeTab !== prev.activeTab || state.tabs !== prev.tabs || state.workspaceName !== prev.workspaceName || state.files !== prev.files)) {
      const title = currentWindowTitle();
      QZ.desktop.setWindowTitle(title).catch(() => undefined);
    }
    // Autosave after delay when the active file becomes dirty.
    if (state.settings.autoSave === 'afterDelay') {
      const tab = state.activeTab;
      if (tab && state.files[tab]?.dirty) {
        const prevFile = prev.files[tab];
        if (!prevFile || prevFile.content !== state.files[tab].content) scheduleAutoSave(tab);
      }
    }
    // Keep the active conversation valid.
    if (state.auth.user && prev.auth.user?.id !== state.auth.user.id) {
      // Cloud data is pulled by the auth subscription; nothing else to do here.
    }
  });

  // Disconnect worker environments on unload.
  window.addEventListener('beforeunload', (e) => {
    const s = useAppStore.getState();
    const dirty = s.tabs.some((t) => s.files[t.path]?.dirty);
    if (dirty) {
      void saveAllDirty().catch(() => undefined);
      if (s.settings.confirmBeforeExit) {
        e.preventDefault();
        e.returnValue = '';
      }
    }
  });

  window.addEventListener('blur', () => {
    const s = useAppStore.getState();
    if (s.settings.autoSave === 'onFocusChange') void saveAllDirty().catch(() => undefined);
  });

  // External links inside markdown / chat open in the system browser on desktop.
  if (QZ.desktop) {
    QZ.desktop
      .onMenuAction((action) => {
        const id = MENU_ACTION_MAP[action];
        if (id) void runCommand(id);
        else if (action === 'toggle_activity_bar') {
          document.dispatchEvent(new CustomEvent('quantz:toggle-activity-bar'));
        } else if (action === 'run_task') {
          void runCommand('run.task');
        }
      })
      .catch(() => undefined);
  }

  window.addEventListener('quantz:vault-changed', () => {
    void (async () => {
      const exists = await vaultExists().catch(() => false);
      if (exists && !vaultIsPersistent()) useChatStore.getState().setVaultLocked(true);
    })();
  });

  window.addEventListener('quantz:open-external', (e) => {
    const url = (e as CustomEvent<{ url?: string }>).detail?.url;
    if (url) {
      if (QZ.desktop) void openExternalUrl(url);
      else window.open(url, '_blank', 'noopener,noreferrer');
    }
  });

  // Restore saved direct environments list into runtime state (already from env store) and refresh title once.
  if (QZ.desktop) QZ.desktop.setWindowTitle(currentWindowTitle()).catch(() => undefined);
  void useEnvStore.getState();
}

/** Start the editor runtime exactly once. Safe to call from React strict mode effects. */
export function bootQuantz(): Promise<void> {
  if (!bootPromise) bootPromise = boot();
  return bootPromise;
}

export function useQuantzRuntime(): void {
  useEffect(() => {
    void bootQuantz();
  }, []);
}
