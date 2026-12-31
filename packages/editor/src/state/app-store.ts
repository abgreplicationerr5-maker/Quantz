import { create } from 'zustand';
import type { Checkpoint, EditorSettings, FileEntry, ProjectSettings } from '@quantz/shared';
import { basename, languageFromPath } from '@quantz/shared';
import { DEFAULT_SETTINGS, loadSettingsFrom } from '../lib/settings';
import { lsGet, lsSet } from '../lib/storage';

export type ActivityId = 'explorer' | 'search' | 'git' | 'run' | 'extensions' | 'cloud' | 'database' | 'models' | 'deployments' | 'settings';
export type BottomTab = 'terminal' | 'problems' | 'output' | 'debug' | 'ports' | 'tasks' | 'build' | 'tests' | 'agent';
export type OutputChannel = 'build' | 'tasks' | 'tests' | 'agent' | 'git' | 'system' | 'deploy' | 'providers';

export interface OpenFileState {
  content: string;
  original: string;
  language: string;
  dirty: boolean;
  loading?: boolean;
  error?: string;
}

export interface TabState {
  path: string;
  pinned?: boolean;
  preview?: boolean;
}

export interface ProblemItem {
  path: string;
  line: number;
  column: number;
  severity: 'error' | 'warning' | 'info' | 'hint';
  message: string;
  source?: string;
}

export interface OutputLine {
  id: number;
  channel: OutputChannel;
  text: string;
  ts: number;
}

export type RunStatus = 'running' | 'passed' | 'failed' | 'cancelled';

export interface RunRecord {
  id: string;
  kind: 'build' | 'test' | 'task';
  name: string;
  command: string;
  status: RunStatus;
  exitCode?: number;
  startedAt: number;
  endedAt?: number;
  output: string;
}

export interface PortInfo {
  port: number;
  url: string;
  label?: string;
  detectedAt: number;
  source: 'terminal' | 'manual' | 'preview';
}

export interface IndexStats {
  status: 'idle' | 'indexing' | 'ready' | 'error';
  files: number;
  symbols: number;
  chunks: number;
  updatedAt?: number;
  error?: string;
}

export interface AuthUser {
  id: string;
  email: string;
  name?: string | null;
  avatarUrl?: string | null;
  source: 'supabase' | 'api';
}

export interface AuthState {
  user: AuthUser | null;
  status: 'idle' | 'loading';
  /** Self-hosted Quantz API connection (apps/api). */
  apiBaseUrl: string;
  apiToken: string | null;
  apiUser: AuthUser | null;
}

export interface WorkspaceKind {
  kind: 'browser' | 'local' | 'worker' | 'desktop' | 'none';
}

export interface CommandPaletteState {
  open: boolean;
  mode: 'commands' | 'files' | 'symbols';
}

export interface AppState {
  /* layout */
  sidebarView: ActivityId;
  sidebarVisible: boolean;
  rightPanelVisible: boolean;
  bottomPanelVisible: boolean;
  bottomPanelTab: BottomTab;
  sidebarWidth: number;
  rightPanelWidth: number;
  bottomPanelHeight: number;
  commandPalette: CommandPaletteState;
  authDialogOpen: boolean;
  connectDialogOpen: boolean;
  shortcutsDialogOpen: boolean;

  /* workspace */
  workspaceName: string;
  workspaceKind: WorkspaceKind['kind'];
  workspaceId: string;
  workspaceRoot: string;
  environmentId: string | null;
  entries: Record<string, FileEntry[]>;
  expandedDirs: Record<string, boolean>;
  treeLoading: Record<string, boolean>;
  selectedPath: string | null;

  /* editor */
  tabs: TabState[];
  activeTab: string | null;
  splitTab: string | null;
  files: Record<string, OpenFileState>;
  problems: ProblemItem[];
  cursor: { line: number; column: number; selectionLength: number; selectedText: string; tabSize: number; language: string; encoding: string };
  editorFontSize: number;

  /* panels */
  output: OutputLine[];
  runs: RunRecord[];
  ports: PortInfo[];
  previewUrl: string | null;
  previewDevice: 'responsive' | 'desktop' | 'tablet' | 'mobile';
  indexStats: IndexStats;
  terminalHistory: string[];

  /* settings */
  settings: EditorSettings;
  projectSettings: ProjectSettings;

  /* checkpoints */
  checkpoints: Checkpoint[];

  /* auth */
  auth: AuthState;

  /* actions: layout */
  setSidebarView(view: ActivityId): void;
  toggleSidebar(force?: boolean): void;
  toggleRightPanel(force?: boolean): void;
  toggleBottomPanel(force?: boolean): void;
  setBottomPanelTab(tab: BottomTab): void;
  setSizes(sizes: Partial<Pick<AppState, 'sidebarWidth' | 'rightPanelWidth' | 'bottomPanelHeight'>>): void;
  resetLayout(): void;
  setCommandPalette(state: Partial<CommandPaletteState>): void;
  setAuthDialogOpen(open: boolean): void;
  setConnectDialogOpen(open: boolean): void;
  setShortcutsDialogOpen(open: boolean): void;

  /* actions: workspace & explorer */
  setWorkspace(input: { name: string; kind: WorkspaceKind['kind']; id?: string; root?: string; environmentId?: string | null }): void;
  setEntries(dir: string, entries: FileEntry[]): void;
  setExpanded(path: string, expanded: boolean): void;
  toggleDir(path: string): void;
  setTreeLoading(dir: string, loading: boolean): void;
  setSelectedPath(path: string | null): void;
  upsertEntry(path: string): void;

  /* actions: tabs & files */
  openFile(path: string, opts?: { pinned?: boolean; preview?: boolean }): void;
  closeTab(path: string): void;
  closeOtherTabs(path: string): void;
  closeAllTabs(): void;
  pinTab(path: string): void;
  setActiveTab(path: string | null): void;
  setSplitTab(path: string | null): void;
  setFileLoading(path: string, language?: string): void;
  loadFileContent(path: string, content: string, language?: string): void;
  setFileError(path: string, error: string): void;
  updateFileContent(path: string, content: string): void;
  markFileSaved(path: string, content?: string): void;
  closeTabsUnder(path: string): void;
  renameTabsUnder(from: string, to: string): void;

  /* actions: diagnostics & editor */
  setProblems(problems: ProblemItem[]): void;
  setCursor(cursor: Partial<AppState['cursor']>): void;
  setEditorFontSize(size: number): void;

  /* actions: panels */
  pushOutput(channel: OutputChannel, text: string): void;
  clearOutput(channel?: OutputChannel): void;
  startRun(record: Omit<RunRecord, 'status' | 'startedAt'>): void;
  updateRun(id: string, patch: Partial<RunRecord>): void;
  appendRunOutput(id: string, chunk: string): void;
  addPort(port: Omit<PortInfo, 'detectedAt'>): void;
  removePort(port: number): void;
  setPreviewUrl(url: string | null): void;
  setPreviewDevice(device: AppState['previewDevice']): void;
  setIndexStats(patch: Partial<IndexStats>): void;
  pushTerminalHistory(command: string): void;

  /* actions: settings */
  updateSettings(patch: Partial<EditorSettings>): void;
  setSettings(settings: EditorSettings): void;
  resetSettings(): void;
  updateProjectSettings(patch: Partial<ProjectSettings>): void;

  /* actions: checkpoints */
  setCheckpoints(list: Checkpoint[]): void;
  addCheckpoint(cp: Checkpoint): void;
  removeCheckpoint(id: string): void;

  /* actions: auth */
  setAuth(patch: Partial<AuthState>): void;
}

const LAYOUT_KEY = 'quantz.layout.v1';
const PROJECT_SETTINGS_KEY = 'quantz.projectSettings.v1';

interface StoredLayout {
  sidebarView?: ActivityId;
  sidebarVisible?: boolean;
  rightPanelVisible?: boolean;
  bottomPanelVisible?: boolean;
  bottomPanelTab?: BottomTab;
  sidebarWidth?: number;
  rightPanelWidth?: number;
  bottomPanelHeight?: number;
  workspaceKind?: WorkspaceKind['kind'];
}

function loadLayout(): StoredLayout {
  return lsGet<StoredLayout>(LAYOUT_KEY, {});
}

function loadInitialSettings(): EditorSettings {
  try {
    return typeof localStorage !== 'undefined' ? loadSettingsFrom(localStorage) : { ...DEFAULT_SETTINGS };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

function initialAuth(): AuthState {
  const apiBaseUrl = lsGet<string>('quantz.apiBaseUrl', '');
  return { user: null, status: 'idle', apiBaseUrl, apiToken: null, apiUser: null };
}

let outputSeq = 1;
const MAX_OUTPUT_LINES = 1200;

export const useAppStore = create<AppState>((set, get) => {
  const layout = typeof localStorage !== 'undefined' ? loadLayout() : {};
  const settings = loadInitialSettings();
  const projectSettings = typeof localStorage !== 'undefined' ? lsGet<ProjectSettings>(PROJECT_SETTINGS_KEY, {}) : {};
  return {
    /* layout */
    sidebarView: layout.sidebarView ?? 'explorer',
    sidebarVisible: layout.sidebarVisible ?? true,
    rightPanelVisible: layout.rightPanelVisible ?? true,
    bottomPanelVisible: layout.bottomPanelVisible ?? false,
    bottomPanelTab: layout.bottomPanelTab ?? 'terminal',
    sidebarWidth: clampWidth(layout.sidebarWidth ?? settings.sidebarWidth, 180, 520),
    rightPanelWidth: clampWidth(layout.rightPanelWidth ?? settings.rightPanelWidth, 300, 720),
    bottomPanelHeight: clampWidth(layout.bottomPanelHeight ?? settings.bottomPanelHeight, 120, 640),
    commandPalette: { open: false, mode: 'commands' },
    authDialogOpen: false,
    connectDialogOpen: false,
    shortcutsDialogOpen: false,

    /* workspace */
    workspaceName: '',
    workspaceKind: layout.workspaceKind ?? 'none',
    workspaceId: '',
    workspaceRoot: '',
    environmentId: null,
    entries: {},
    expandedDirs: { '': true },
    treeLoading: {},
    selectedPath: null,

    /* editor */
    tabs: [],
    activeTab: null,
    splitTab: null,
    files: {},
    problems: [],
    cursor: { line: 1, column: 1, selectionLength: 0, selectedText: '', tabSize: settings.tabSize, language: 'plaintext', encoding: 'UTF-8' },
    editorFontSize: settings.codeFontSize,

    /* panels */
    output: [],
    runs: [],
    ports: [],
    previewUrl: null,
    previewDevice: 'responsive',
    indexStats: { status: 'idle', files: 0, symbols: 0, chunks: 0 },
    terminalHistory: typeof localStorage !== 'undefined' ? lsGet<string[]>('quantz.terminalHistory', []).slice(-100) : [],

    /* settings */
    settings,
    projectSettings,

    /* checkpoints */
    checkpoints: [],

    /* auth */
    auth: initialAuth(),

    /* ---------------- layout actions ---------------- */
    setSidebarView(view) {
      const s = get();
      if (s.sidebarVisible && s.sidebarView === view) {
        set({ sidebarVisible: false });
      } else {
        set({ sidebarView: view, sidebarVisible: true });
      }
    },
    toggleSidebar(force) {
      set((s) => ({ sidebarVisible: force ?? !s.sidebarVisible }));
    },
    toggleRightPanel(force) {
      set((s) => ({ rightPanelVisible: force ?? !s.rightPanelVisible }));
    },
    toggleBottomPanel(force) {
      set((s) => ({ bottomPanelVisible: force ?? !s.bottomPanelVisible }));
    },
    setBottomPanelTab(tab) {
      set({ bottomPanelTab: tab, bottomPanelVisible: true });
    },
    setSizes(sizes) {
      set((s) => {
        const next = { ...sizes };
        if (next.sidebarWidth != null) next.sidebarWidth = clampWidth(next.sidebarWidth, 180, 560);
        if (next.rightPanelWidth != null) next.rightPanelWidth = clampWidth(next.rightPanelWidth, 300, 760);
        if (next.bottomPanelHeight != null) next.bottomPanelHeight = clampWidth(next.bottomPanelHeight, 112, 700);
        return next;
      });
    },
    resetLayout() {
      set({ sidebarView: 'explorer', sidebarVisible: true, rightPanelVisible: true, bottomPanelVisible: false, sidebarWidth: 252, rightPanelWidth: 396, bottomPanelHeight: 216 });
    },
    setCommandPalette(state) {
      set((s) => ({ commandPalette: { ...s.commandPalette, ...state } }));
    },
    setAuthDialogOpen(open) {
      set({ authDialogOpen: open });
    },
    setConnectDialogOpen(open) {
      set({ connectDialogOpen: open });
    },
    setShortcutsDialogOpen(open) {
      set({ shortcutsDialogOpen: open });
    },

    /* ---------------- workspace actions ---------------- */
    setWorkspace(input) {
      set({
        workspaceName: input.name,
        workspaceKind: input.kind,
        workspaceId: input.id ?? '',
        workspaceRoot: input.root ?? '',
        environmentId: input.environmentId ?? null,
        entries: {},
        expandedDirs: { '': true },
        treeLoading: {},
        selectedPath: null,
        tabs: [],
        activeTab: null,
        splitTab: null,
        files: {},
        problems: [],
        ports: [],
        previewUrl: null,
        indexStats: { status: 'idle', files: 0, symbols: 0, chunks: 0 },
      });
    },
    setEntries(dir, entries) {
      set((s) => ({ entries: { ...s.entries, [dir]: entries } }));
    },
    setExpanded(path, expanded) {
      set((s) => ({ expandedDirs: { ...s.expandedDirs, [path]: expanded } }));
    },
    toggleDir(path) {
      set((s) => ({ expandedDirs: { ...s.expandedDirs, [path]: !s.expandedDirs[path] } }));
    },
    setTreeLoading(dir, loading) {
      set((s) => ({ treeLoading: { ...s.treeLoading, [dir]: loading } }));
    },
    setSelectedPath(path) {
      set({ selectedPath: path });
    },
    upsertEntry(_path) {
      // Tree refresh is coordinated by the explorer; kept as a hook for other panels.
    },

    /* ---------------- tabs & files ---------------- */
    openFile(path, opts = {}) {
      const s = get();
      const existing = s.tabs.find((t) => t.path === path);
      if (existing) {
        set({ activeTab: path, selectedPath: path });
        return;
      }
      let tabs = [...s.tabs];
      const preview = opts.preview && !opts.pinned;
      if (preview) {
        const idx = tabs.findIndex((t) => t.preview && !t.pinned);
        if (idx !== -1) tabs.splice(idx, 1);
      }
      tabs.push({ path, pinned: opts.pinned, preview });
      const language = languageFromPath(path);
      const files = { ...s.files };
      if (!files[path]) {
        files[path] = { content: '', original: '', language, dirty: false, loading: true };
      }
      set({ tabs, activeTab: path, selectedPath: path, files });
    },
    closeTab(path) {
      set((s) => {
        const idx = s.tabs.findIndex((t) => t.path === path);
        if (idx === -1) return s;
        const tabs = s.tabs.filter((t) => t.path !== path);
        let activeTab = s.activeTab;
        if (s.activeTab === path) activeTab = tabs[Math.min(idx, tabs.length - 1)]?.path ?? null;
        const splitTab = s.splitTab === path ? null : s.splitTab;
        return { tabs, activeTab, splitTab };
      });
    },
    closeOtherTabs(path) {
      set((s) => ({ tabs: s.tabs.filter((t) => t.path === path || t.pinned), activeTab: path, splitTab: s.splitTab === path ? s.splitTab : null }));
    },
    closeAllTabs() {
      set((s) => ({ tabs: s.tabs.filter((t) => t.pinned), activeTab: s.tabs.find((t) => t.pinned)?.path ?? null, splitTab: null }));
    },
    pinTab(path) {
      set((s) => ({ tabs: s.tabs.map((t) => (t.path === path ? { ...t, pinned: true, preview: false } : t)) }));
    },
    setActiveTab(path) {
      set({ activeTab: path, selectedPath: path ?? get().selectedPath });
    },
    setSplitTab(path) {
      set({ splitTab: path });
    },
    setFileLoading(path, language) {
      set((s) => ({
        files: {
          ...s.files,
          [path]: s.files[path] ?? { content: '', original: '', language: language ?? languageFromPath(path), dirty: false, loading: true },
        },
      }));
    },
    loadFileContent(path, content, language) {
      set((s) => {
        const prev = s.files[path];
        const lang = language ?? prev?.language ?? languageFromPath(path);
        return {
          files: { ...s.files, [path]: { content, original: content, language: lang, dirty: false, loading: false } },
        };
      });
    },
    setFileError(path, error) {
      set((s) => ({
        files: {
          ...s.files,
          [path]: { ...(s.files[path] ?? { content: '', original: '', language: languageFromPath(path), dirty: false }), loading: false, error },
        },
      }));
    },
    updateFileContent(path, content) {
      set((s) => {
        const prev = s.files[path];
        if (!prev) return s;
        return { files: { ...s.files, [path]: { ...prev, content, dirty: content !== prev.original } } };
      });
    },
    markFileSaved(path, content) {
      set((s) => {
        const prev = s.files[path];
        if (!prev) return s;
        const saved = content ?? prev.content;
        return { files: { ...s.files, [path]: { ...prev, content: saved, original: saved, dirty: false } } };
      });
    },
    closeTabsUnder(path) {
      set((s) => {
        const prefix = path.endsWith('/') ? path : `${path}/`;
        const keep = (p: string) => p !== path && !p.startsWith(prefix);
        const tabs = s.tabs.filter((t) => keep(t.path));
        const activeTab = s.activeTab && keep(s.activeTab) ? s.activeTab : tabs[tabs.length - 1]?.path ?? null;
        const splitTab = s.splitTab && keep(s.splitTab) ? s.splitTab : null;
        const files: Record<string, OpenFileState> = {};
        for (const [k, v] of Object.entries(s.files)) if (keep(k)) files[k] = v;
        return { tabs, activeTab, splitTab, files };
      });
    },
    renameTabsUnder(from, to) {
      set((s) => {
        const replace = (p: string) => {
          if (p === from) return to;
          if (p.startsWith(`${from}/`)) return `${to}${p.slice(from.length)}`;
          return p;
        };
        const tabs = s.tabs.map((t) => ({ ...t, path: replace(t.path) }));
        const files: Record<string, OpenFileState> = {};
        for (const [k, v] of Object.entries(s.files)) files[replace(k)] = v;
        return {
          tabs,
          files,
          activeTab: s.activeTab ? replace(s.activeTab) : null,
          splitTab: s.splitTab ? replace(s.splitTab) : null,
          selectedPath: s.selectedPath ? replace(s.selectedPath) : null,
        };
      });
    },

    /* ---------------- diagnostics & cursor ---------------- */
    setProblems(problems) {
      set({ problems });
    },
    setCursor(cursor) {
      set((s) => ({ cursor: { ...s.cursor, ...cursor } }));
    },
    setEditorFontSize(size) {
      const clamped = Math.min(28, Math.max(9, Math.round(size)));
      set((s) => ({ editorFontSize: clamped, settings: { ...s.settings, codeFontSize: clamped } }));
      // Keep the persisted settings in sync with the zoom shortcut.
      const st = get();
      try {
        lsSet('quantz.settings.v1', st.settings);
      } catch {
        // ignore
      }
    },

    /* ---------------- panels ---------------- */
    pushOutput(channel, text) {
      const clean = text.replace(/\r\n/g, '\n');
      if (!clean) return;
      set((s) => {
        const lines = clean.split('\n');
        const next: OutputLine[] = lines.map((line) => ({ id: outputSeq++, channel, text: line, ts: Date.now() }));
        const all = [...s.output, ...next];
        return { output: all.length > MAX_OUTPUT_LINES ? all.slice(all.length - MAX_OUTPUT_LINES) : all };
      });
    },
    clearOutput(channel) {
      set((s) => ({ output: channel ? s.output.filter((l) => l.channel !== channel) : [] }));
    },
    startRun(record) {
      set((s) => ({ runs: [{ ...record, status: 'running' as RunStatus, startedAt: Date.now() }, ...s.runs].slice(0, 40) }));
    },
    updateRun(id, patch) {
      set((s) => ({ runs: s.runs.map((r) => (r.id === id ? { ...r, ...patch } : r)) }));
    },
    appendRunOutput(id, chunk) {
      set((s) => {
        const max = 200_000;
        return {
          runs: s.runs.map((r) => {
            if (r.id !== id) return r;
            const output = r.output + chunk;
            return { ...r, output: output.length > max ? output.slice(output.length - max) : output };
          }),
        };
      });
    },
    addPort(port) {
      set((s) => {
        if (s.ports.some((p) => p.port === port.port && p.url === port.url)) return s;
        return { ports: [...s.ports.filter((p) => p.port !== port.port), { ...port, detectedAt: Date.now() }] };
      });
    },
    removePort(port) {
      set((s) => ({ ports: s.ports.filter((p) => p.port !== port) }));
    },
    setPreviewUrl(url) {
      set({ previewUrl: url });
    },
    setPreviewDevice(device) {
      set({ previewDevice: device });
    },
    setIndexStats(patch) {
      set((s) => ({ indexStats: { ...s.indexStats, ...patch } }));
    },
    pushTerminalHistory(command) {
      set((s) => {
        const history = [...s.terminalHistory.filter((c) => c !== command), command].slice(-100);
        lsSet('quantz.terminalHistory', history);
        return { terminalHistory: history };
      });
    },

    /* ---------------- settings ---------------- */
    updateSettings(patch) {
      const next = { ...get().settings, ...patch };
      set({ settings: next, editorFontSize: next.codeFontSize });
      try {
        lsSet('quantz.settings.v1', next);
      } catch {
        // ignore
      }
    },
    setSettings(settings) {
      set({ settings, editorFontSize: settings.codeFontSize });
      try {
        lsSet('quantz.settings.v1', settings);
      } catch {
        // ignore
      }
    },
    resetSettings() {
      const fresh = { ...DEFAULT_SETTINGS };
      set({ settings: fresh, editorFontSize: fresh.codeFontSize });
      try {
        lsSet('quantz.settings.v1', fresh);
      } catch {
        // ignore
      }
    },
    updateProjectSettings(patch) {
      const next = { ...get().projectSettings, ...patch };
      set({ projectSettings: next });
      lsSet(PROJECT_SETTINGS_KEY, next);
    },

    /* ---------------- checkpoints ---------------- */
    setCheckpoints(list) {
      set({ checkpoints: [...list].sort((a, b) => b.createdAt - a.createdAt) });
    },
    addCheckpoint(cp) {
      set((s) => ({ checkpoints: [cp, ...s.checkpoints.filter((c) => c.id !== cp.id)].sort((a, b) => b.createdAt - a.createdAt) }));
    },
    removeCheckpoint(id) {
      set((s) => ({ checkpoints: s.checkpoints.filter((c) => c.id !== id) }));
    },

    /* ---------------- auth ---------------- */
    setAuth(patch) {
      set((s) => {
        const next = { ...s.auth, ...patch };
        if (patch.apiBaseUrl !== undefined) lsSet('quantz.apiBaseUrl', patch.apiBaseUrl);
        return { auth: next };
      });
    },
  };
});

function clampWidth(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.round(value)));
}

/* Persist layout changes (and remember the workspace kind so a reload restores the right shell). */
if (typeof window !== 'undefined') {
  let timer: ReturnType<typeof setTimeout> | null = null;
  useAppStore.subscribe((s, prev) => {
    if (
      s.sidebarView === prev.sidebarView &&
      s.sidebarVisible === prev.sidebarVisible &&
      s.rightPanelVisible === prev.rightPanelVisible &&
      s.bottomPanelVisible === prev.bottomPanelVisible &&
      s.bottomPanelTab === prev.bottomPanelTab &&
      s.sidebarWidth === prev.sidebarWidth &&
      s.rightPanelWidth === prev.rightPanelWidth &&
      s.bottomPanelHeight === prev.bottomPanelHeight &&
      s.workspaceKind === prev.workspaceKind
    ) {
      return;
    }
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      const cur = useAppStore.getState();
      const layout: StoredLayout = {
        sidebarView: cur.sidebarView,
        sidebarVisible: cur.sidebarVisible,
        rightPanelVisible: cur.rightPanelVisible,
        bottomPanelVisible: cur.bottomPanelVisible,
        bottomPanelTab: cur.bottomPanelTab,
        sidebarWidth: cur.sidebarWidth,
        rightPanelWidth: cur.rightPanelWidth,
        bottomPanelHeight: cur.bottomPanelHeight,
        workspaceKind: cur.workspaceKind,
      };
      lsSet(LAYOUT_KEY, layout);
    }, 250);
  });
}

/* Convenience selectors */
export function tabTitle(path: string): string {
  return basename(path);
}

export function getFileState(path: string): OpenFileState | undefined {
  return useAppStore.getState().files[path];
}
