/**
 * Convert VS Code color themes to Monaco editor themes and Quantz UI palettes.
 * Works with TextMate-style themes (colors map + tokenColors) found in Open VSX packages.
 */

import { parseJsonc } from './jsonc';

export interface VsCodeTokenColor {
  name?: string;
  scope?: string | string[];
  settings?: { foreground?: string; background?: string; fontStyle?: string };
}

export interface VsCodeTheme {
  name?: string;
  type?: string;
  colors?: Record<string, string>;
  tokenColors?: VsCodeTokenColor[];
  semanticTokenColors?: Record<string, unknown>;
  include?: string;
}

export interface MonacoThemeRule {
  token: string;
  foreground?: string;
  background?: string;
  fontStyle?: string;
}

export interface MonacoThemeData {
  base: 'vs' | 'vs-dark' | 'hc-black' | 'hc-light';
  inherit: true;
  rules: MonacoThemeRule[];
  colors: Record<string, string>;
}

export interface QuantzUiPalette {
  bg?: string;
  sidebar?: string;
  editor?: string;
  elevated?: string;
  border?: string;
  text?: string;
  muted?: string;
  accent?: string;
  accentText?: string;
}

export interface InstalledTheme {
  id: string;
  label: string;
  type: 'dark' | 'light' | 'hc';
  monaco: MonacoThemeData;
  ui: QuantzUiPalette;
  /** Raw VS Code theme, kept so the editor can re-derive tokens after updates. */
  source: string;
}

/** Normalize #rgb/#rgba/#rrggbb/#rrggbbaa to uppercase #RRGGBB. Returns undefined for invalid values. */
export function normalizeHexColor(input: string | undefined | null): string | undefined {
  if (!input) return undefined;
  let v = input.trim().replace(/^["']|["']$/g, '');
  if (!v.startsWith('#')) return undefined;
  v = v.slice(1);
  if (/^[0-9a-fA-F]{3}$/.test(v)) {
    return `#${v[0]}${v[0]}${v[1]}${v[1]}${v[2]}${v[2]}`.toUpperCase();
  }
  if (/^[0-9a-fA-F]{4}$/.test(v)) {
    return `#${v[0]}${v[0]}${v[1]}${v[1]}${v[2]}${v[2]}`.toUpperCase();
  }
  if (/^[0-9a-fA-F]{6}$/.test(v)) return `#${v.toUpperCase()}`;
  if (/^[0-9a-fA-F]{8}$/.test(v)) return `#${v.slice(0, 6).toUpperCase()}`;
  return undefined;
}

export function hexToRgb(hex: string): { r: number; g: number; b: number } | null {
  const norm = normalizeHexColor(hex);
  if (!norm) return null;
  return {
    r: parseInt(norm.slice(1, 3), 16),
    g: parseInt(norm.slice(3, 5), 16),
    b: parseInt(norm.slice(5, 7), 16),
  };
}

export function relativeLuminance(hex: string): number {
  const rgb = hexToRgb(hex);
  if (!rgb) return 0;
  const channel = (v: number) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * channel(rgb.r) + 0.7152 * channel(rgb.g) + 0.0722 * channel(rgb.b);
}

export function isDarkColor(hex: string): boolean {
  return relativeLuminance(hex) < 0.35;
}

/** Workbench color → Monaco color id mapping. First defined source key wins. */
const MONACO_COLOR_MAP: Record<string, string[]> = {
  'editor.background': ['editor.background'],
  'editor.foreground': ['editor.foreground'],
  'editor.lineHighlightBackground': ['editor.lineHighlightBackground'],
  'editor.lineHighlightBorder': ['editor.lineHighlightBorder'],
  'editor.selectionBackground': ['editor.selectionBackground'],
  'editor.inactiveSelectionBackground': ['editor.inactiveSelectionBackground'],
  'editor.selectionHighlightBackground': ['editor.selectionHighlightBackground'],
  'editor.wordHighlightBackground': ['editor.wordHighlightBackground'],
  'editor.findMatchBackground': ['editor.findMatchBackground'],
  'editor.findMatchHighlightBackground': ['editor.findMatchHighlightBackground'],
  'editor.findMatchBorder': ['editor.findMatchBorder'],
  'editorLineNumber.foreground': ['editorLineNumber.foreground'],
  'editorLineNumber.activeForeground': ['editorLineNumber.activeForeground'],
  'editorCursor.foreground': ['editorCursor.foreground'],
  'editorIndentGuide.background': ['editorIndentGuide.background1', 'editorIndentGuide.background'],
  'editorIndentGuide.activeBackground': ['editorIndentGuide.activeBackground1', 'editorIndentGuide.activeBackground'],
  'editorWhitespace.foreground': ['editorWhitespace.foreground'],
  'editorGutter.background': ['editorGutter.background'],
  'editorWidget.background': ['editorWidget.background'],
  'editorWidget.border': ['editorWidget.border'],
  'editorSuggestWidget.background': ['editorSuggestWidget.background'],
  'editorSuggestWidget.border': ['editorSuggestWidget.border'],
  'editorSuggestWidget.foreground': ['editorSuggestWidget.foreground'],
  'editorSuggestWidget.highlightForeground': ['editorSuggestWidget.highlightForeground'],
  'editorSuggestWidget.selectedBackground': ['editorSuggestWidget.selectedBackground'],
  'editorHoverWidget.background': ['editorHoverWidget.background'],
  'editorHoverWidget.border': ['editorHoverWidget.border'],
  'editorError.foreground': ['editorError.foreground'],
  'editorWarning.foreground': ['editorWarning.foreground'],
  'editorInfo.foreground': ['editorInfo.foreground'],
  'editorBracketMatch.background': ['editorBracketMatch.background'],
  'editorBracketMatch.border': ['editorBracketMatch.border'],
  'editorBracketHighlight.foreground1': ['editorBracketHighlight.foreground1'],
  'editorBracketHighlight.foreground2': ['editorBracketHighlight.foreground2'],
  'editorBracketHighlight.foreground3': ['editorBracketHighlight.foreground3'],
  'editorOverviewRuler.border': ['editorOverviewRuler.border'],
  'scrollbarSlider.background': ['scrollbarSlider.background'],
  'scrollbarSlider.hoverBackground': ['scrollbarSlider.hoverBackground'],
  'scrollbarSlider.activeBackground': ['scrollbarSlider.activeBackground'],
  'focusBorder': ['focusBorder'],
  'contrastBorder': ['contrastBorder'],
  'widget.shadow': ['widget.shadow'],
  'list.hoverBackground': ['list.hoverBackground'],
  'list.activeSelectionBackground': ['list.activeSelectionBackground'],
  'list.activeSelectionForeground': ['list.activeSelectionForeground'],
  'list.inactiveSelectionBackground': ['list.inactiveSelectionBackground'],
  'button.background': ['button.background'],
  'button.foreground': ['button.foreground'],
  'input.background': ['input.background'],
  'input.foreground': ['input.foreground'],
  'input.border': ['input.border'],
  'dropdown.background': ['dropdown.background'],
  'dropdown.border': ['dropdown.border'],
  'menu.background': ['menu.background'],
  'menu.foreground': ['menu.foreground'],
  'menu.selectionBackground': ['menu.selectionBackground'],
  'badge.background': ['badge.background'],
  'badge.foreground': ['badge.foreground'],
  'peekView.border': ['peekView.border'],
  'peekViewEditor.background': ['peekViewEditor.background'],
  'peekViewResult.background': ['peekViewResult.background'],
};

/** Map a TextMate scope to a Monaco token type. Returns null when unsupported. */
export function scopeToMonacoToken(scope: string): string | null {
  const s = scope.trim().toLowerCase();
  if (!s) return null;
  if (s.includes('invalid')) return 'invalid';
  if (s.startsWith('comment') || s.includes('.comment')) return 'comment';
  if (s.startsWith('string') || s.includes('.string')) return 'string';
  if (s.startsWith('regexp') || s.includes('regexp')) return 'regexp';
  if (s.includes('constant.numeric') || s.includes('numeric')) return 'number';
  if (s.includes('constant.character') || s.includes('constant.escape')) return 'string.escape';
  if (s.includes('constant.language')) return 'constant';
  if (s.includes('constant')) return 'constant';
  if (s.includes('keyword.operator')) return 'operator';
  if (s.includes('keyword') || s.includes('storage')) return 'keyword';
  if (s.includes('entity.name.function') || s.includes('support.function') || s.includes('meta.function-call')) return 'function';
  if (s.includes('entity.name.type') || s.includes('entity.name.class') || s.includes('entity.name.struct') || s.includes('entity.name.enum') || s.includes('support.type') || s.includes('support.class') || s.includes('entity.other.inherited-class') || s.includes('entity.name.interface')) return 'type';
  if (s.includes('entity.name.namespace') || s.includes('entity.name.module')) return 'namespace';
  if (s.includes('entity.name.tag') || s.includes('punctuation.definition.tag')) return 'tag';
  if (s.includes('entity.other.attribute-name')) return 'attribute.name';
  if (s.includes('entity.name') || s.includes('support.constant')) return 'identifier';
  if (s.includes('variable.parameter') || s.includes('meta.parameter')) return 'parameter';
  if (s.includes('variable') || s.includes('meta.definition.variable')) return 'variable';
  if (s.includes('punctuation') || s.includes('meta.brace') || s.includes('delimiter')) return 'delimiter';
  if (s.includes('markup.heading') || s.includes('markup.bold')) return 'keyword';
  if (s.includes('markup.inserted')) return 'string';
  if (s.includes('markup.deleted')) return 'invalid';
  if (s.startsWith('entity') || s.startsWith('support')) return 'identifier';
  return null;
}

function toMonacoFontStyle(style?: string): string | undefined {
  if (!style) return undefined;
  const parts = style
    .split(/\s+/)
    .map((p) => p.trim().toLowerCase())
    .filter((p) => p === 'italic' || p === 'bold' || p === 'underline' || p === 'strikethrough');
  return parts.length > 0 ? parts.join(' ') : undefined;
}

/** Convert VS Code theme tokenColors into Monaco rules. Last matching rule per token wins. */
export function convertTokenColors(tokenColors: VsCodeTokenColor[] | undefined): MonacoThemeRule[] {
  const rules = new Map<string, MonacoThemeRule>();
  for (const entry of tokenColors ?? []) {
    const settings = entry.settings;
    if (!settings) continue;
    const foreground = normalizeHexColor(settings.foreground)?.slice(1);
    const fontStyle = toMonacoFontStyle(settings.fontStyle);
    if (!foreground && !fontStyle) continue;
    const scopes = Array.isArray(entry.scope) ? entry.scope : entry.scope ? entry.scope.split(',') : [];
    for (const scope of scopes) {
      const token = scopeToMonacoToken(scope);
      if (!token) continue;
      const existing = rules.get(token);
      rules.set(token, {
        token,
        foreground: foreground ?? existing?.foreground,
        fontStyle: fontStyle ?? existing?.fontStyle,
      });
    }
  }
  return Array.from(rules.values());
}

export function detectThemeType(theme: VsCodeTheme): { type: 'dark' | 'light' | 'hc'; monacoBase: MonacoThemeData['base'] } {
  const raw = (theme.type ?? '').toLowerCase();
  const bg = normalizeHexColor(theme.colors?.['editor.background']);
  if (raw === 'hc' || raw === 'high contrast') return { type: 'hc', monacoBase: 'hc-black' };
  if (raw === 'hclight' || raw === 'hc-light') return { type: 'hc', monacoBase: 'hc-light' };
  if (raw === 'light') return { type: 'light', monacoBase: 'vs' };
  if (raw === 'dark') return { type: 'dark', monacoBase: 'vs-dark' };
  if (bg) return isDarkColor(bg) ? { type: 'dark', monacoBase: 'vs-dark' } : { type: 'light', monacoBase: 'vs' };
  return { type: 'dark', monacoBase: 'vs-dark' };
}

/** Build a Monaco theme definition from a VS Code theme. */
export function vsCodeThemeToMonaco(theme: VsCodeTheme): MonacoThemeData {
  const { monacoBase } = detectThemeType(theme);
  const colors: Record<string, string> = {};
  const source = theme.colors ?? {};
  for (const [monacoKey, sourceKeys] of Object.entries(MONACO_COLOR_MAP)) {
    for (const key of sourceKeys) {
      const value = normalizeHexColor(source[key]);
      if (value) {
        colors[monacoKey] = value;
        break;
      }
    }
  }
  return {
    base: monacoBase,
    inherit: true,
    rules: convertTokenColors(theme.tokenColors),
    colors,
  };
}

/** Derive the Quantz application palette from a VS Code theme so the whole UI follows the theme. */
export function deriveUiPalette(theme: VsCodeTheme): QuantzUiPalette {
  const c = theme.colors ?? {};
  const pick = (...keys: string[]): string | undefined => {
    for (const k of keys) {
      const v = normalizeHexColor(c[k]);
      if (v) return v;
    }
    return undefined;
  };
  const { type } = detectThemeType(theme);
  const dark = type !== 'light';
  const editor = pick('editor.background');
  const sidebar = pick('sideBar.background', 'activityBar.background', 'editorGroupHeader.tabsBackground', 'editor.background');
  const elevated = pick('editorWidget.background', 'panel.background', 'dropdown.background', 'menu.background', 'editor.background');
  const border = pick('panel.border', 'editorWidget.border', 'sideBar.border', 'contrastBorder', 'tab.border');
  const text = pick('foreground', 'editor.foreground', 'sideBar.foreground');
  const muted = pick('descriptionForeground', 'editorLineNumber.foreground', 'tab.inactiveForeground');
  const accent = pick('button.background', 'activityBarBadge.background', 'textLink.foreground', 'focusBorder', 'badge.background');
  const accentText = pick('button.foreground', 'activityBarBadge.foreground', 'badge.foreground');
  const palette: QuantzUiPalette = {};
  if (editor) palette.editor = editor;
  if (sidebar) palette.sidebar = sidebar;
  if (elevated) palette.elevated = elevated;
  if (border) palette.border = border;
  if (text) palette.text = text;
  if (muted) palette.muted = muted;
  if (accent) palette.accent = accent;
  if (accentText) palette.accentText = accentText;
  if (!palette.editor && dark) palette.editor = '#111213';
  return palette;
}

export function vsCodeThemeToQuantzTheme(theme: VsCodeTheme, id: string, displayName?: string): InstalledTheme {
  const { type } = detectThemeType(theme);
  return {
    id,
    label: displayName ?? theme.name ?? id,
    type,
    monaco: vsCodeThemeToMonaco(theme),
    ui: deriveUiPalette(theme),
    source: theme.name ?? '',
  };
}

/** Parse a theme JSON file (JSONC allowed). Throws a descriptive error when the file is not a theme. */
export function parseThemeJson(text: string): VsCodeTheme {
  const parsed = parseJsonc<VsCodeTheme>(text);
  if (!parsed || typeof parsed !== 'object' || (!parsed.colors && !parsed.tokenColors)) {
    throw new Error('File is not a VS Code color theme (missing colors and tokenColors)');
  }
  return parsed;
}
