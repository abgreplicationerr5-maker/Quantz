import type { CustomTheme, EditorSettings, ThemeColors } from '@quantz/shared';

export const BUILT_IN_THEMES: Array<{ id: string; name: string; mode: 'dark' | 'light' | 'contrast' }> = [
  { id: 'quantz-dark', name: 'Quantz Dark', mode: 'dark' },
  { id: 'quantz-light', name: 'Quantz Light', mode: 'light' },
  { id: 'quantz-contrast', name: 'Quantz High Contrast', mode: 'contrast' },
];

export const BUILT_IN_FONTS = [
  { label: 'Geist', value: "'Geist Variable', 'Geist', 'Inter', ui-sans-serif, system-ui, sans-serif" },
  { label: 'Inter', value: "'Inter', ui-sans-serif, system-ui, sans-serif" },
  { label: 'System UI', value: "ui-sans-serif, system-ui, -apple-system, 'Segoe UI', sans-serif" },
];

export const BUILT_IN_CODE_FONTS = [
  { label: 'JetBrains Mono', value: "'JetBrains Mono Variable', 'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace" },
  { label: 'Geist Mono', value: "'Geist Mono Variable', 'Geist Mono', ui-monospace, monospace" },
  { label: 'System Mono', value: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace" },
];

export const DEFAULT_SETTINGS: EditorSettings = {
  theme: 'quantz-dark',
  accent: '#B9F36B',
  fontUi: BUILT_IN_FONTS[0].value,
  fontCode: BUILT_IN_CODE_FONTS[0].value,
  fontMono: BUILT_IN_CODE_FONTS[1].value,
  codeFontSize: 13,
  ligatures: true,
  density: 'comfortable',
  minimap: true,
  wordWrap: false,
  tabSize: 2,
  autoSave: 'afterDelay',
  autoSaveDelayMs: 1200,
  transparency: 1,
  customThemes: [],
  sidebarWidth: 252,
  rightPanelWidth: 396,
  bottomPanelHeight: 216,
  hiddenPanels: [],
  temperature: 0.2,
  maxTokens: 4096,
  contextWindowLimit: 96_000,
  reasoningEffort: 'medium',
  streaming: true,
  toolCalling: true,
  customInstructions: '',
  autonomy: 'auto-edit',
  toolPermissions: {},
  inlineCompletions: false,
  nextEditSuggestions: true,
  autoImport: true,
  stickyScroll: true,
  bracketPairColorization: true,
  confirmBeforeExit: false,
};

const BASE_COLORS: Record<string, ThemeColors> = {
  dark: {
    bg: '#101112',
    sidebar: '#141516',
    editor: '#111213',
    elevated: '#1B1C1E',
    border: '#292B2E',
    text: '#E8E9EB',
    muted: '#979BA1',
    accent: '#B9F36B',
    accentText: '#101112',
    danger: '#E86A6A',
    warn: '#E0B256',
    info: '#79A9E3',
    added: '#6EBE82',
    removed: '#E26E6E',
  },
  light: {
    bg: '#F4F4F1',
    sidebar: '#ECECE8',
    editor: '#FAFAF7',
    elevated: '#FFFFFD',
    border: '#D5D5CF',
    text: '#1B1C1D',
    muted: '#63676C',
    accent: '#5C8F14',
    accentText: '#FAFAF7',
    danger: '#BE3737',
    warn: '#96691A',
    info: '#3269B4',
    added: '#2D874B',
    removed: '#BE4141',
  },
};

export function hexToRgbTriplet(hex: string): string | null {
  const clean = hex.trim().replace('#', '');
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean;
  if (!/^[0-9a-fA-F]{6}$/.test(full)) return null;
  const r = parseInt(full.slice(0, 2), 16);
  const g = parseInt(full.slice(2, 4), 16);
  const b = parseInt(full.slice(4, 6), 16);
  return `${r} ${g} ${b}`;
}

export function isLightColor(hex: string): boolean {
  const clean = hex.replace('#', '');
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean;
  if (!/^[0-9a-fA-F]{6}$/.test(full)) return false;
  const r = parseInt(full.slice(0, 2), 16) / 255;
  const g = parseInt(full.slice(2, 4), 16) / 255;
  const b = parseInt(full.slice(4, 6), 16) / 255;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.55;
}

/** Apply theme, accent, typography and density to the document root. */
export function applySettingsToDocument(settings: EditorSettings): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  const custom = settings.customThemes.find((t) => t.id === settings.theme);
  let themeKey = settings.theme;
  if (custom) themeKey = custom.base === 'light' ? 'quantz-light' : 'quantz-dark';
  if (!['quantz-dark', 'quantz-light', 'quantz-contrast'].includes(themeKey)) themeKey = 'quantz-dark';
  root.dataset.theme = themeKey;
  root.dataset.density = settings.density;
  // Clear previous inline overrides before applying new ones.
  for (const key of ['bg', 'sidebar', 'editor', 'elevated', 'border', 'text', 'muted', 'accent', 'accentText', 'danger', 'warn', 'info', 'added', 'removed']) {
    root.style.removeProperty(`--qz-${key === 'accentText' ? 'accent-text' : key}`);
  }
  if (custom) {
    const base = BASE_COLORS[custom.base];
    const merged: ThemeColors = { ...base, ...custom.colors };
    const vars: Array<[string, string]> = [
      ['bg', merged.bg],
      ['sidebar', merged.sidebar],
      ['editor', merged.editor],
      ['elevated', merged.elevated],
      ['border', merged.border],
      ['text', merged.text],
      ['muted', merged.muted],
      ['accent', merged.accent],
      ['accent-text', merged.accentText],
      ['danger', merged.danger],
      ['warn', merged.warn],
      ['info', merged.info],
      ['added', merged.added],
      ['removed', merged.removed],
    ];
    for (const [name, hex] of vars) {
      const triplet = hexToRgbTriplet(hex);
      if (triplet) root.style.setProperty(`--qz-${name}`, triplet);
    }
    // Keep the surface/hover tokens derived from the base so the custom palette stays coherent.
    const surface = hexToRgbTriplet(base.bg);
    if (surface) {
      root.style.setProperty('--qz-surface', surface);
    }
  } else {
    const accent = hexToRgbTriplet(settings.accent);
    if (accent) {
      root.style.setProperty('--qz-accent', accent);
      root.style.setProperty('--qz-accent-text', isLightColor(settings.accent) ? '16 17 18' : '250 250 247');
    }
  }
  root.style.setProperty('--qz-font-ui', settings.fontUi);
  root.style.setProperty('--qz-font-code', settings.fontCode);
  root.style.setProperty('--qz-font-mono', settings.fontMono);
  root.style.setProperty('--qz-code-font-size', `${settings.codeFontSize}px`);
  document.body.style.fontFamily = settings.fontUi;
}

export function makeCustomTheme(id: string, name: string, base: 'dark' | 'light', colors: Partial<ThemeColors>): CustomTheme {
  return { id, name, base, colors };
}

export function loadSettingsFrom(storage: Pick<Storage, 'getItem'>): EditorSettings {
  try {
    const raw = storage.getItem('quantz.settings.v1');
    if (!raw) return { ...DEFAULT_SETTINGS };
    const parsed = JSON.parse(raw) as Partial<EditorSettings>;
    return { ...DEFAULT_SETTINGS, ...parsed, toolPermissions: { ...(parsed.toolPermissions ?? {}) } };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}
