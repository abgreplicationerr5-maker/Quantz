import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as monaco from 'monaco-editor';
import EditorWorker from 'monaco-editor/editor/editor.worker?worker';
import TsWorker from 'monaco-editor/language/typescript/ts.worker?worker';
import JsonWorker from 'monaco-editor/language/json/json.worker?worker';
import CssWorker from 'monaco-editor/language/css/css.worker?worker';
import HtmlWorker from 'monaco-editor/language/html/html.worker?worker';
import {
  AlertCircle,
  ChevronRight,
  Columns2,
  ExternalLink,
  FileCode2,
  FilePlus2,
  FolderOpen,
  Loader2,
  MessageSquare,
  Monitor,
  PenLine,
  RefreshCw,
  Smartphone,
  Tablet,
  X,
} from 'lucide-react';
import { basename } from '@quantz/shared';
import { applyHunkSelection, computeFileHunks, diffStats, createUnifiedDiff, type DiffHunk } from '@quantz/agent';
import { applyInlineText } from '../lib/selection';
import { Button, IconButton, Kbd, QuantzMark, cn, useToast, type ToastItem } from '@quantz/ui';
import { QZ, requireFs } from '../lib/context';
import { requestInlineEdit, requestCompletion, recordCallUsage } from '../lib/chat';
import { setEditorSelection } from '../lib/selection';
import { fileLanguage, openFileFromTree, takeCheckpoint } from '../lib/workspace';
import { dispatchEditor } from '../lib/commands';
import { useAppStore } from '../state/app-store';
import { useChatStore } from '../state/chat-store';

/* ------------------------------------------------------------------ */
/* Monaco environment                                                  */
/* ------------------------------------------------------------------ */

interface MonacoEnv {
  getWorker(moduleId: string, label: string): Worker;
}
(self as unknown as { MonacoEnvironment: MonacoEnv }).MonacoEnvironment = {
  getWorker(_moduleId, label) {
    if (label === 'json') return new JsonWorker();
    if (label === 'css' || label === 'scss' || label === 'less') return new CssWorker();
    if (label === 'html' || label === 'handlebars' || label === 'razor') return new HtmlWorker();
    if (label === 'typescript' || label === 'javascript') return new TsWorker();
    return new EditorWorker();
  },
};

const MONACO_LANG: Record<string, string> = {
  typescript: 'typescript',
  tsx: 'typescript',
  javascript: 'javascript',
  jsx: 'javascript',
  json: 'json',
  jsonc: 'json',
  css: 'css',
  scss: 'scss',
  less: 'less',
  html: 'html',
  vue: 'html',
  markdown: 'markdown',
  python: 'python',
  rust: 'rust',
  go: 'go',
  java: 'java',
  cpp: 'cpp',
  c: 'cpp',
  h: 'cpp',
  csharp: 'csharp',
  php: 'php',
  ruby: 'ruby',
  shell: 'shell',
  bash: 'shell',
  sql: 'sql',
  yaml: 'yaml',
  toml: 'toml',
  xml: 'xml',
  dockerfile: 'dockerfile',
};

function monacoLanguage(lang: string, path: string): string {
  if (lang === 'toml' || /\.toml$/i.test(path)) return 'toml';
  return MONACO_LANG[lang] ?? 'plaintext';
}

let monacoConfigured = false;

function configureMonaco(): void {
  if (monacoConfigured) return;
  monacoConfigured = true;
  // TOML syntax highlighting (Monaco ships no TOML grammar).
  if (!monaco.languages.getLanguages().some((l) => l.id === 'toml')) {
    monaco.languages.register({ id: 'toml', extensions: ['.toml'], aliases: ['TOML'] });
    monaco.languages.setMonarchTokensProvider('toml', {
      tokenizer: {
        root: [
          [/^\s*#.*$/, 'comment'],
          [/^\s*\[\[?[^\]]+\]\]?/, 'type.identifier'],
          [/^\s*[A-Za-z0-9_.-]+\s*(?==)/, 'key'],
          [/"/, { token: 'string', next: '@dq' }],
          [/'/, { token: 'string', next: '@sq' }],
          [/\b(true|false)\b/, 'keyword'],
          [/\b\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}:\d{2}(\.\d+)?)?\b/, 'number'],
          [/\b\d[\d_]*(\.\d+)?([eE][+-]?\d+)?\b/, 'number'],
        ],
        dq: [
          [/[^"\\]+/, 'string'],
          [/\\./, 'string.escape'],
          [/"/, { token: 'string', next: '@pop' }],
        ],
        sq: [
          [/[^']+/, 'string'],
          [/''/, 'string.escape'],
          [/'/, { token: 'string', next: '@pop' }],
        ],
      },
    });
    monaco.languages.setLanguageConfiguration('toml', {
      comments: { lineComment: '#' },
      brackets: [['[', ']'], ['{', '}']],
      autoClosingPairs: [{ open: '[', close: ']' }, { open: '{', close: '}' }, { open: '"', close: '"' }, { open: "'", close: "'" }],
    });
  }

  const ts = monaco.typescript;
  const compiler: monaco.typescript.CompilerOptions = {
    target: ts.ScriptTarget.ES2020,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.NodeJs,
    jsx: ts.JsxEmit.ReactJSX,
    allowNonTsExtensions: true,
    allowJs: true,
    checkJs: false,
    esModuleInterop: true,
    allowSyntheticDefaultImports: true,
    resolveJsonModule: true,
    strict: true,
    skipLibCheck: true,
    noEmit: true,
  };
  ts.typescriptDefaults.setCompilerOptions(compiler);
  ts.javascriptDefaults.setCompilerOptions({ ...compiler, strict: false });
  ts.typescriptDefaults.setDiagnosticsOptions({ noSemanticValidation: false, noSyntaxValidation: false });
  ts.javascriptDefaults.setDiagnosticsOptions({ noSemanticValidation: false, noSyntaxValidation: false });
  ts.typescriptDefaults.setEagerModelSync(true);
  ts.javascriptDefaults.setEagerModelSync(true);
}

function tripletToHex(raw: string, fallback: string): string {
  const parts = raw.trim().split(/[\s,]+/).map(Number);
  if (parts.length >= 3 && parts.slice(0, 3).every((n) => Number.isFinite(n))) {
    return `#${parts
      .slice(0, 3)
      .map((n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0'))
      .join('')}`;
  }
  return /^#[0-9a-f]{6}$/i.test(raw.trim()) ? raw.trim() : fallback;
}

function readToken(name: string, fallback: string): string {
  const raw = getComputedStyle(document.documentElement).getPropertyValue(name);
  return tripletToHex(raw || '', fallback);
}

/** Define the Monaco theme from the active CSS tokens so it follows every app theme and accent. */
function applyMonacoTheme(): void {
  const root = document.documentElement;
  const light = root.dataset.theme === 'quantz-light';
  const bg = readToken('--qz-bg', '#101112');
  const editorBg = readToken('--qz-editor', '#111213');
  const elevated = readToken('--qz-elevated', '#1B1C1E');
  const active = readToken('--qz-active', '#26282B');
  const border = readToken('--qz-border', '#292B2E');
  const borderSoft = readToken('--qz-border-soft', '#202225');
  const text = readToken('--qz-text', '#E8E9EB');
  const muted = readToken('--qz-muted', '#979BA1');
  const faint = readToken('--qz-faint', '#64686E');
  const accent = readToken('--qz-accent', '#B9F36B');
  const accentInk = readToken('--qz-accent-text', '#101112');
  const danger = readToken('--qz-danger', '#E86A6A');
  const warn = readToken('--qz-warn', '#E0B256');
  const info = readToken('--qz-info', '#79A9E3');
  const added = readToken('--qz-added', '#6EBE82');
  const removed = readToken('--qz-removed', '#E26E6E');

  monaco.editor.defineTheme('quantz-current', {
    base: light ? 'vs' : 'vs-dark',
    inherit: true,
    rules: [
      { token: '', foreground: text.slice(1) },
      { token: 'comment', foreground: muted.slice(1), fontStyle: 'italic' },
      { token: 'keyword', foreground: info.slice(1) },
      { token: 'keyword.control', foreground: info.slice(1) },
      { token: 'operator', foreground: muted.slice(1) },
      { token: 'string', foreground: added.slice(1) },
      { token: 'string.escape', foreground: warn.slice(1) },
      { token: 'number', foreground: warn.slice(1) },
      { token: 'regexp', foreground: warn.slice(1) },
      { token: 'type', foreground: text.slice(1), fontStyle: 'bold' },
      { token: 'type.identifier', foreground: text.slice(1) },
      { token: 'identifier', foreground: text.slice(1) },
      { token: 'delimiter', foreground: muted.slice(1) },
      { token: 'delimiter.bracket', foreground: muted.slice(1) },
      { token: 'tag', foreground: info.slice(1) },
      { token: 'attribute.name', foreground: accent.slice(1) },
      { token: 'attribute.value', foreground: added.slice(1) },
      { token: 'metatag', foreground: muted.slice(1) },
      { token: 'variable', foreground: text.slice(1) },
      { token: 'variable.predefined', foreground: info.slice(1) },
      { token: 'key', foreground: text.slice(1) },
      { token: 'invalid', foreground: danger.slice(1) },
      { token: 'string.key.json', foreground: text.slice(1) },
      { token: 'string.value.json', foreground: added.slice(1) },
    ],
    colors: {
      'editor.background': editorBg,
      'editor.foreground': text,
      'editorLineNumber.foreground': faint,
      'editorLineNumber.activeForeground': text,
      'editorCursor.foreground': accent,
      'editor.selectionBackground': `${accent}3D`,
      'editor.inactiveSelectionBackground': `${accent}22`,
      'editor.selectionHighlightBackground': `${accent}22`,
      'editor.wordHighlightBackground': `${accent}1F`,
      'editor.wordHighlightStrongBackground': `${accent}30`,
      'editor.findMatchBackground': `${warn}55`,
      'editor.findMatchHighlightBackground': `${warn}2A`,
      'editor.lineHighlightBackground': light ? '#0000000A' : '#FFFFFF07',
      'editor.lineHighlightBorder': '#00000000',
      'editorIndentGuide.background1': borderSoft,
      'editorIndentGuide.activeBackground1': border,
      'editorWhitespace.foreground': `${faint}66`,
      'editorBracketMatch.background': `${accent}22`,
      'editorBracketMatch.border': accent,
      'editorBracketHighlight.foreground1': info,
      'editorBracketHighlight.foreground2': accent,
      'editorBracketHighlight.foreground3': warn,
      'editorGutter.background': editorBg,
      'editorError.foreground': danger,
      'editorWarning.foreground': warn,
      'editorInfo.foreground': info,
      'editorWidget.background': elevated,
      'editorWidget.border': border,
      'editorSuggestWidget.background': elevated,
      'editorSuggestWidget.border': border,
      'editorSuggestWidget.selectedBackground': active,
      'editorSuggestWidget.highlightForeground': accent,
      'editorSuggestWidget.focusHighlightForeground': accent,
      'editorHoverWidget.background': elevated,
      'editorHoverWidget.border': border,
      'editorInput.background': bg,
      'editorInput.border': border,
      'focusBorder': accent,
      'input.background': bg,
      'input.border': border,
      'input.foreground': text,
      'inputOption.activeBorder': accent,
      'dropdown.background': elevated,
      'dropdown.border': border,
      'list.hoverBackground': active,
      'list.activeSelectionBackground': active,
      'list.activeSelectionForeground': text,
      'list.inactiveSelectionBackground': `${active}AA`,
      'list.highlightForeground': accent,
      'menu.background': elevated,
      'menu.foreground': text,
      'menu.selectionBackground': active,
      'menu.border': border,
      'scrollbarSlider.background': `${border}AA`,
      'scrollbarSlider.hoverBackground': `${faint}CC`,
      'scrollbarSlider.activeBackground': faint,
      'minimap.background': editorBg,
      'quickInput.background': elevated,
      'quickInputList.focusBackground': active,
      'peekView.border': border,
      'peekViewEditor.background': editorBg,
      'peekViewResult.background': elevated,
      'diffEditor.insertedTextBackground': `${added}22`,
      'diffEditor.removedTextBackground': `${removed}22`,
      'gitDecoration.addedResourceForeground': added,
      'gitDecoration.modifiedResourceForeground': warn,
      'gitDecoration.deletedResourceForeground': removed,
      'gitDecoration.untrackedResourceForeground': added,
      'widget.shadow': '#00000066',
      'editorStickyScroll.background': editorBg,
      'editorStickyScrollHover.background': elevated,
      'editorGhostText.foreground': faint,
      'button.background': accent,
      'button.foreground': accentInk,
      'progressBar.background': accent,
    },
  });
  monaco.editor.setTheme('quantz-current');
}

/* ------------------------------------------------------------------ */
/* Model cache                                                         */
/* ------------------------------------------------------------------ */

const models = new Map<string, monaco.editor.ITextModel>();
const viewStates = new Map<string, monaco.editor.ICodeEditorViewState | null>();

function getModel(path: string, content: string, language: string): monaco.editor.ITextModel {
  const existing = models.get(path);
  const langId = monacoLanguage(language, path);
  if (existing && !existing.isDisposed()) {
    if (existing.getLanguageId() !== langId) monaco.editor.setModelLanguage(existing, langId);
    if (existing.getValue() !== content) existing.setValue(content);
    return existing;
  }
  const uri = monaco.Uri.parse(`file:///${path.split('/').map(encodeURIComponent).join('/')}`);
  const model = monaco.editor.createModel(content, langId, uri);
  models.set(path, model);
  return model;
}

function disposeModel(path: string): void {
  const model = models.get(path);
  if (model && !model.isDisposed()) model.dispose();
  models.delete(path);
  viewStates.delete(path);
}

/* ------------------------------------------------------------------ */
/* Pane API shared with EditorArea                                     */
/* ------------------------------------------------------------------ */

interface PaneApi {
  path: string;
  isFocused(): boolean;
  runAction(action: string, detail?: Record<string, unknown>): void;
  openInlineEdit(prefill?: string): void;
}

interface ReviewState {
  path: string;
  original: string;
  proposed: string;
  hunks: DiffHunk[];
  accepted: Set<string>;
  instruction: string;
  paneId: string;
}

/* ------------------------------------------------------------------ */
/* Monaco pane (one per editor split)                                  */
/* ------------------------------------------------------------------ */

function MonacoPane({
  path,
  paneId,
  primary,
  review,
  setReview,
  onRegister,
  onCloseReview,
}: {
  path: string;
  paneId: string;
  primary: boolean;
  review: ReviewState | null;
  setReview: (r: ReviewState | null) => void;
  onRegister: (paneId: string, api: PaneApi | null) => void;
  onCloseReview: () => void;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const focusedRef = useRef(false);
  const pathRef = useRef(path);
  pathRef.current = path;
  const settings = useAppStore((s) => s.settings);
  const editorFontSize = useAppStore((s) => s.editorFontSize);
  const [prompt, setPrompt] = useState<{ open: boolean; x: number; y: number; instruction: string; busy: boolean; error: string | null; selectionLabel: string; insertMode: boolean }>({
    open: false,
    x: 24,
    y: 24,
    instruction: '',
    busy: false,
    error: null,
    selectionLabel: '',
    insertMode: false,
  });
  const promptInputRef = useRef<HTMLTextAreaElement>(null);
  const promptRef = useRef(prompt);
  promptRef.current = prompt;
  const inlineAbortRef = useRef<AbortController | null>(null);
  const ghostRef = useRef<{ text: string; line: number; column: number; version: number; widget: monaco.editor.IContentWidget; node: HTMLSpanElement } | null>(null);
  const ghostAbortRef = useRef<AbortController | null>(null);
  const ghostTimerRef = useRef<number | null>(null);
  const reviewOpenRef = useRef(false);
  reviewOpenRef.current = Boolean(review && review.paneId === paneId);
  const [nextEditHint, setNextEditHint] = useState<{ instruction: string; x: number; y: number } | null>(null);
  const [foreground, setForeground] = useState(true);
  const [narrowViewport, setNarrowViewport] = useState(() => typeof window !== 'undefined' && window.innerWidth < 768);

  useEffect(() => {
    const onResize = () => setNarrowViewport(window.innerWidth < 768);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const toastApi = useToast();
  const toast = useCallback((t: Omit<ToastItem, 'id'>) => {
    toastApi.push(t);
  }, [toastApi]);
  const submitInlineRef = useRef<(instruction: string) => Promise<void>>(async () => undefined);
  const suppressGhostDismissRef = useRef(false);

  /* ---------------- editor lifecycle ---------------- */
  useEffect(() => {
    configureMonaco();
    applyMonacoTheme();
    const host = hostRef.current;
    if (!host) return;
    const hostEl = host;
    const state = useAppStore.getState();
    const file = state.files[pathRef.current];
    const content = file?.content ?? '';
    const model = getModel(pathRef.current, content, file?.language ?? fileLanguage(pathRef.current));
    const editor = monaco.editor.create(host, {
      model,
      theme: 'quantz-current',
      automaticLayout: true,
      fontFamily: `'${useAppStore.getState().settings.fontCode}', 'JetBrains Mono Variable', ui-monospace, monospace`,
      fontSize: useAppStore.getState().editorFontSize,
      fontLigatures: useAppStore.getState().settings.ligatures,
      lineHeight: Math.round(useAppStore.getState().editorFontSize * 1.6),
      minimap: { enabled: useAppStore.getState().settings.minimap && window.innerWidth >= 768, renderCharacters: false, maxColumn: 90, scale: 1 },
      wordWrap: useAppStore.getState().settings.wordWrap ? 'on' : 'off',
      tabSize: useAppStore.getState().settings.tabSize,
      stickyScroll: { enabled: useAppStore.getState().settings.stickyScroll },
      bracketPairColorization: { enabled: useAppStore.getState().settings.bracketPairColorization },
      padding: { top: 10, bottom: 24 },
      scrollBeyondLastLine: false,
      smoothScrolling: true,
      cursorBlinking: 'smooth',
      cursorSmoothCaretAnimation: 'on',
      renderLineHighlight: 'line',
      renderWhitespace: 'selection',
      guides: { bracketPairs: true, indentation: true },
      autoClosingBrackets: 'languageDefined',
      autoClosingQuotes: 'languageDefined',
      autoIndent: 'full',
      formatOnPaste: true,
      linkedEditing: true,
      inlineSuggest: { enabled: false },
      quickSuggestions: { other: true, comments: false, strings: true },
      suggestSelection: 'first',
      suggest: { preview: true, showStatusBar: true, shareSuggestSelections: true },
      parameterHints: { enabled: true },
      folding: window.innerWidth >= 768,
      showFoldingControls: 'mouseover',
      foldingHighlight: true,
      unicodeHighlight: { ambiguousCharacters: false, invisibleCharacters: true },
      fixedOverflowWidgets: true,
      overviewRulerBorder: false,
      hideCursorInOverviewRuler: true,
      scrollbar: { verticalScrollbarSize: 10, horizontalScrollbarSize: 10, useShadows: false },
      mouseWheelZoom: false,
      contextmenu: true,
      dragAndDrop: true,
      multiCursorModifier: 'alt',
      occurrencesHighlight: 'singleFile',
      selectionHighlight: true,
      codeLens: true,
      inlayHints: { enabled: 'on' },
      renderFinalNewline: 'dimmed',
    } as monaco.editor.IStandaloneEditorConstructionOptions);
    editorRef.current = editor;
    const saved = viewStates.get(pathRef.current);
    if (saved) editor.restoreViewState(saved);

    const publishSelection = () => {
      const modelNow = editor.getModel();
      const sel = editor.getSelection();
      if (!modelNow) return;
      const pos = editor.getPosition() ?? new monaco.Position(1, 1);
      const stateNow = useAppStore.getState();
      const selectedText = sel ? modelNow.getValueInRange(sel) : '';
      if (primary || focusedRef.current) {
        setEditorSelection(
          sel && sel.isEmpty() === false
            ? {
                path: pathRef.current,
                text: selectedText,
                startLine: sel.startLineNumber,
                endLine: sel.endLineNumber,
                startColumn: sel.startColumn,
                endColumn: sel.endColumn,
              }
            : null,
        );
        stateNow.setCursor({
          line: pos.lineNumber,
          column: pos.column,
          selectionLength: selectedText.length,
          selectedText: selectedText.slice(0, 200),
          tabSize: modelNow.getOptions().tabSize,
          language: fileLanguage(pathRef.current),
        });
      }
    };

    const d1 = editor.onDidChangeModelContent(() => {
      const modelNow = editor.getModel();
      if (!modelNow) return;
      const p = pathRef.current;
      if (models.get(p) !== modelNow) return;
      const text = modelNow.getValue();
      const st = useAppStore.getState();
      st.updateFileContent(p, text);
      if (!suppressGhostDismissRef.current) dismissGhost();
    });
    const d2 = editor.onDidChangeCursorSelection(() => {
      publishSelection();
      scheduleGhost();
    });
    const d3 = editor.onDidFocusEditorText(() => {
      focusedRef.current = true;
      setForeground(true);
      const s = useAppStore.getState();
      if (s.activeTab !== pathRef.current) s.setActiveTab(pathRef.current);
      publishSelection();
    });
    const d4 = editor.onDidBlurEditorText(() => {
      focusedRef.current = false;
      setForeground(false);
      saveCurrentViewState();
    });

    /* ---------------- ghost text ---------------- */
    function dismissGhost() {
      ghostRef.current?.widget && editor.removeContentWidget(ghostRef.current.widget);
      ghostRef.current = null;
      if (ghostTimerRef.current) {
        window.clearTimeout(ghostTimerRef.current);
        ghostTimerRef.current = null;
      }
      ghostAbortRef.current?.abort();
      ghostAbortRef.current = null;
    }

    function scheduleGhost() {
      if (ghostRef.current) dismissGhost();
      if (ghostTimerRef.current) window.clearTimeout(ghostTimerRef.current);
      const s = useAppStore.getState();
      const chat = useChatStore.getState();
      const mode = chat.aiSelection.category === 'local' || chat.aiSelection.cloudMode === 'Cloud Environment';
      if (!s.settings.inlineCompletions || reviewOpenRef.current || mode || chat.isStreaming) return;
      const modelNow = editor.getModel();
      const sel = editor.getSelection();
      if (!modelNow || !sel || !sel.isEmpty()) return;
      if (!['typescript', 'javascript', 'python', 'rust', 'go', 'java', 'cpp', 'csharp', 'php', 'ruby', 'sql', 'html', 'css'].includes(modelNow.getLanguageId())) return;
      const pos = sel.getPosition();
      if (!pos) return;
      ghostTimerRef.current = window.setTimeout(() => {
        void fetchGhost();
      }, 950);
    }

    async function fetchGhost() {
      const modelNow = editor.getModel();
      const sel = editor.getSelection();
      if (!modelNow || !sel || !sel.isEmpty() || !focusedRef.current) return;
      if (useChatStore.getState().isStreaming) return;
      const pos = sel.getPosition();
      const p = pathRef.current;
      const version = modelNow.getVersionId();
      const lineText = modelNow.getLineContent(pos.lineNumber);
      // Do not complete inside comments at the end of a line.
      const beforeCursorLine = lineText.slice(0, pos.column - 1);
      if (trimTrailing(beforeCursorLine).length < 1 && pos.lineNumber === 1) return;
      const tokenBefore = /(?:^|[\s({[,;=])(?:const|let|var|function|return|def|fn|func|struct|pub|import|from|class)$/.test(beforeCursorLine.trim());
      if (tokenBefore) return;
      const prefix = modelNow.getValueInRange(new monaco.Range(Math.max(1, pos.lineNumber - 120), 1, pos.lineNumber, pos.column));
      const suffix = modelNow.getValueInRange(new monaco.Range(pos.lineNumber, pos.column, Math.min(modelNow.getLineCount(), pos.lineNumber + 40), modelNow.getLineMaxColumn(Math.min(modelNow.getLineCount(), pos.lineNumber + 40))));
      const controller = new AbortController();
      ghostAbortRef.current = controller;
      try {
        const text = await requestCompletion({ path: p, language: modelNow.getLanguageId(), prefix, suffix: suffix.slice(0, 1500), signal: controller.signal });
        if (!text || controller.signal.aborted) return;
        const m = editor.getModel();
        const s = editor.getSelection();
        if (!m || m.getVersionId() !== version || !s || !s.isEmpty() || s.getPosition().lineNumber !== pos.lineNumber || s.getPosition().column !== pos.column) return;
        if (!focusedRef.current || reviewOpenRef.current) return;
        const node = document.createElement('span');
        node.className = 'qz-ghost-text';
        node.textContent = text;
        const widget: monaco.editor.IContentWidget = {
          getId: () => `quantz.ghost.${paneId}`,
          getDomNode: () => node,
          getPosition: () => {
            const g = ghostRef.current;
            return g ? { position: new monaco.Position(g.line, g.column), preference: [monaco.editor.ContentWidgetPositionPreference.EXACT] } : null;
          },
        };
        ghostRef.current = { text, line: pos.lineNumber, column: pos.column, version, widget, node };
        editor.addContentWidget(widget);
      } catch {
        // Silent: completions should never interrupt typing.
      }
    }

    function acceptGhost(partialWord: boolean): boolean {
      const ghost = ghostRef.current;
      const m = editor.getModel();
      const s = editor.getSelection();
      if (!ghost || !m || !s) return false;
      if (m.getVersionId() !== ghost.version || !s.isEmpty() || s.getPosition().lineNumber !== ghost.line || s.getPosition().column !== ghost.column) {
        dismissGhost();
        return false;
      }
      let insertText = ghost.text;
      let remainder = '';
      if (partialWord) {
        const match = /^(\s*[^\s]+)([\s\S]*)$/.exec(ghost.text);
        if (match && match[2]) {
          insertText = match[1];
          remainder = match[2];
        }
      }
      if (!insertText) {
        dismissGhost();
        return false;
      }
      const pos = s.getPosition();
      suppressGhostDismissRef.current = true;
      editor.executeEdits('quantz.ghost', [{ range: new monaco.Range(pos.lineNumber, pos.column, pos.lineNumber, pos.column), text: insertText, forceMoveMarkers: true }]);
      suppressGhostDismissRef.current = false;
      const current = ghostRef.current;
      if (!current) return true;
      if (remainder) {
        const newPos = editor.getPosition();
        const modelNow = editor.getModel();
        if (newPos && modelNow) {
          current.text = remainder;
          current.line = newPos.lineNumber;
          current.column = newPos.column;
          current.version = modelNow.getVersionId();
          current.node.textContent = remainder;
          editor.layoutContentWidget(current.widget);
          editor.focus();
          return true;
        }
      }
      ghostRef.current = null;
      editor.removeContentWidget(current.widget);
      ghostAbortRef.current?.abort();
      ghostTimerRef.current = null;
      editor.focus();
      return true;
    }

    const onKeyDownCapture = (e: KeyboardEvent) => {
      if (e.isComposing) return;
      const ghost = ghostRef.current;
      if (ghost) {
        if (e.key === 'Tab' && !e.shiftKey) {
          e.preventDefault();
          e.stopPropagation();
          acceptGhost(false);
          return;
        }
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          dismissGhost();
          return;
        }
        if (e.key === 'ArrowRight' && (e.ctrlKey || e.metaKey)) {
          e.preventDefault();
          e.stopPropagation();
          acceptGhost(true);
          return;
        }
        if (e.key.length === 1 || e.key === 'Enter' || e.key === 'Backspace' || e.key === 'Delete' || e.key === 'ArrowLeft' || e.key === 'ArrowUp' || e.key === 'ArrowDown') {
          dismissGhost();
        }
      }
    };
    host.addEventListener('keydown', onKeyDownCapture, true);

    /* ---------------- actions ---------------- */
    function openInlinePrompt(prefill?: string, insertModeOverride?: boolean) {
      const modelNow = editor.getModel();
      const sel = editor.getSelection();
      if (!modelNow) return;
      const pos = sel?.getPosition() ?? new monaco.Position(1, 1);
      const visible = editor.getScrolledVisiblePosition(pos);
      const width = hostEl.clientWidth;
      const height = hostEl.clientHeight;
      const selText = sel ? modelNow.getValueInRange(sel) : '';
      const isEmpty = selText.trim().length === 0;
      const x = Math.max(8, Math.min((visible?.left ?? 40) + 12, Math.max(8, width - 400)));
      const y = Math.max(8, Math.min((visible?.top ?? 40) + (visible?.height ?? 20) + 6, Math.max(8, height - 150)));
      setNextEditHint(null);
      setPrompt({
        open: true,
        x,
        y,
        instruction: prefill ?? '',
        busy: false,
        error: null,
        selectionLabel: isEmpty ? 'Insert at cursor' : `${sel!.endLineNumber - sel!.startLineNumber + 1} line${sel!.endLineNumber - sel!.startLineNumber + 1 === 1 ? '' : 's'} selected`,
        insertMode: insertModeOverride ?? isEmpty,
      });
      window.setTimeout(() => promptInputRef.current?.focus(), 0);
    }

    async function submitInlinePrompt(instruction: string) {
      const trimmed = instruction.trim();
      if (!trimmed || promptRef.current.busy) return;
      const modelNow = editor.getModel();
      const sel = editor.getSelection();
      if (!modelNow || !sel) return;
      const p = pathRef.current;
      const full = modelNow.getValue();
      const startOffset = modelNow.getOffsetAt(sel.getStartPosition());
      const endOffset = modelNow.getOffsetAt(sel.getEndPosition());
      const selectedText = modelNow.getValueInRange(sel);
      const before = full.slice(Math.max(0, startOffset - 4500), startOffset);
      const after = full.slice(endOffset, endOffset + 2500);
      const startLine = sel.startLineNumber;
      const endLine = sel.endLineNumber;
      const controller = new AbortController();
      inlineAbortRef.current = controller;
      setPrompt((cur) => ({ ...cur, busy: true, error: null, instruction }));
      try {
        const res = await requestInlineEdit({
          path: p,
          language: monacoLanguage(fileLanguage(p), p),
          instruction: trimmed,
          selection: selectedText,
          before,
          after,
          startLine,
          endLine,
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        recordCallUsage(res.info, res.usage);
        const proposed = applyInlineText(full, startOffset, endOffset, selectedText, res.text);
        if (proposed === full) {
          setPrompt((cur) => ({ ...cur, busy: false, error: 'The model suggested no changes.' }));
          return;
        }
        const hunks = computeFileHunks(full, proposed, p, 3);
        if (!hunks.length) {
          setPrompt((cur) => ({ ...cur, busy: false, error: 'No applicable changes were produced. Try a more specific instruction.' }));
          return;
        }
        setReview({ path: p, original: full, proposed, hunks, accepted: new Set(hunks.map((h) => h.id)), instruction: trimmed, paneId });
        setPrompt({ open: false, x: 24, y: 24, instruction: '', busy: false, error: null, selectionLabel: '', insertMode: true });
      } catch (error) {
        if (controller.signal.aborted) return;
        setPrompt((cur) => ({ ...cur, busy: false, error: error instanceof Error ? error.message : 'Inline edit failed.' }));
      }
    }
    submitInlineRef.current = submitInlinePrompt;

    function runAction(action: string, detail: Record<string, unknown> = {}) {
      switch (action) {
        case 'find':
          editor.getAction('actions.find')?.run();
          break;
        case 'replace':
          editor.getAction('editor.action.startFindReplaceAction')?.run();
          break;
        case 'gotoLine': {
          const line = Number(detail.line);
          if (Number.isFinite(line)) {
            editor.revealLineInCenter(line);
            editor.setPosition({ lineNumber: line, column: 1 });
            editor.focus();
          } else {
            editor.getAction('editor.action.gotoLine')?.run();
          }
          break;
        }
        case 'format': {
          const action = editor.getAction('editor.action.formatDocument');
          if (action && action.isSupported()) void action.run();
          else toast({ title: 'No formatter available', description: 'The built-in formatter supports TypeScript, JavaScript, JSON, CSS and HTML.', tone: 'info' });
          break;
        }
        case 'revealLine': {
          const line = Math.max(1, Number(detail.line) || 1);
          const column = Math.max(1, Number(detail.column) || 1);
          editor.revealLineInCenter(line);
          editor.setPosition({ lineNumber: line, column });
          editor.focus();
          break;
        }
        case 'inlineEdit':
          openInlinePrompt(typeof detail.prefill === 'string' ? detail.prefill : undefined);
          break;
        case 'focusComposer':
          break;
        default:
          break;
      }
    }

    const api: PaneApi = {
      path: pathRef.current,
      isFocused: () => focusedRef.current || editor.hasTextFocus(),
      runAction,
      openInlineEdit: (prefill?: string) => openInlinePrompt(prefill),
    };
    onRegister(paneId, api);
    editor.focus();
    publishSelection();

    return () => {
      saveCurrentViewState();
      d1.dispose();
      d2.dispose();
      d3.dispose();
      d4.dispose();
      host.removeEventListener('keydown', onKeyDownCapture, true);
      dismissGhost();
      editor.dispose();
      editorRef.current = null;
      onRegister(paneId, null);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function trimTrailing(s: string): string {
    return s.replace(/\s+$/, '');
  }

  function saveCurrentViewState() {
    const editor = editorRef.current;
    if (!editor || !editor.getModel()) return;
    try {
      viewStates.set(pathRef.current, editor.saveViewState());
    } catch {
      // ignore
    }
  }

  /* ---------------- switch model when path changes ---------------- */
  useEffect(() => {
    const editor = editorRef.current;
    if (!editor) return;
    saveCurrentViewState();
    const state = useAppStore.getState();
    const file = state.files[path];
    if (!file) return;
    const model = getModel(path, file.content, file.language ?? fileLanguage(path));
    if (editor.getModel() !== model) editor.setModel(model);
    const saved = viewStates.get(path);
    if (saved) editor.restoreViewState(saved);
    setPrompt((cur) => ({ ...cur, open: false }));
    if (inlineAbortRef.current) inlineAbortRef.current.abort();
    const st = useAppStore.getState();
    if (primary) st.setCursor({ line: 1, column: 1, selectionLength: 0, selectedText: '', language: file.language ?? fileLanguage(path), tabSize: st.settings.tabSize });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path]);

  /* ---------------- external content sync ---------------- */
  const fileContent = useAppStore((s) => s.files[path]?.content);
  const fileLanguageId = useAppStore((s) => s.files[path]?.language);
  useEffect(() => {
    const editor = editorRef.current;
    if (!editor) return;
    const model = models.get(path);
    if (!model || model.isDisposed()) return;
    if (fileContent != null && model.getValue() !== fileContent) {
      model.setValue(fileContent);
      if (path === pathRef.current) viewStates.delete(path);
    }
  }, [fileContent, path]);
  useEffect(() => {
    const model = models.get(path);
    if (!model || model.isDisposed()) return;
    const langId = monacoLanguage(fileLanguageId ?? fileLanguage(path), path);
    if (model.getLanguageId() !== langId) monaco.editor.setModelLanguage(model, langId);
  }, [fileLanguageId, path]);

  /* ---------------- options & theme sync ---------------- */
  useEffect(() => {
    const editor = editorRef.current;
    if (!editor) return;
    editor.updateOptions({
      fontFamily: `'${settings.fontCode}', 'JetBrains Mono Variable', ui-monospace, monospace`,
      fontSize: editorFontSize,
      fontLigatures: settings.ligatures,
      lineHeight: Math.round(editorFontSize * 1.6),
      minimap: { enabled: settings.minimap && !narrowViewport, renderCharacters: false, maxColumn: 90, scale: 1 },
      wordWrap: settings.wordWrap || narrowViewport ? 'on' : 'off',
      tabSize: settings.tabSize,
      stickyScroll: { enabled: settings.stickyScroll && !narrowViewport },
      bracketPairColorization: { enabled: settings.bracketPairColorization },
      folding: !narrowViewport,
    });
  }, [settings.fontCode, settings.ligatures, settings.minimap, settings.wordWrap, settings.tabSize, settings.stickyScroll, settings.bracketPairColorization, settings.autoImport, editorFontSize, narrowViewport]);

  useEffect(() => {
    applyMonacoTheme();
  }, [settings.theme, settings.accent, settings.customThemes]);

  /* ---------------- inline prompt input focus ---------------- */
  useEffect(() => {
    if (prompt.open) window.setTimeout(() => promptInputRef.current?.focus(), 0);
  }, [prompt.open]);

  /* ---------------- review handling ---------------- */
  const myReview = review && review.paneId === paneId ? review : null;

  const toggleHunk = (id: string) => {
    if (!myReview) return;
    const next = new Set(myReview.accepted);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setReview({ ...myReview, accepted: next });
  };

  const applyReview = async () => {
    if (!myReview) return;
    const editor = editorRef.current;
    const model = editor?.getModel();
    if (!editor || !model) return;
    if (model.getValue() !== myReview.original) {
      toast({ title: 'The file changed while reviewing', description: 'Run the inline edit again to get fresh changes.', tone: 'warn' });
      onCloseReview();
      return;
    }
    if (myReview.accepted.size === 0) {
      onCloseReview();
      return;
    }
    try {
      const result = applyHunkSelection(myReview.original, myReview.hunks, myReview.accepted, myReview.path);
      if (result.content === myReview.original) {
        onCloseReview();
        return;
      }
      await takeCheckpoint('Before inline AI edit', [myReview.path], 'inline').catch(() => undefined);
      const fullRange = model.getFullModelRange();
      const startPos = model.getPositionAt(0);
      editor.pushUndoStop();
      editor.executeEdits('quantz-inline-ai', [{ range: fullRange, text: result.content, forceMoveMarkers: true }], [new monaco.Selection(startPos.lineNumber, startPos.column, startPos.lineNumber, startPos.column)]);
      editor.pushUndoStop();
      editor.focus();
      const instruction = myReview.instruction;
      onCloseReview();
      if (useAppStore.getState().settings.nextEditSuggestions) {
        const pos = editor.getScrolledVisiblePosition(editor.getPosition() ?? new monaco.Position(1, 1));
        setNextEditHint({ instruction, x: Math.max(8, Math.min(pos?.left ?? 40, Math.max(8, (hostRef.current?.clientWidth ?? 600) - 280))), y: Math.max(8, (pos?.top ?? 40) + 34) });
      }
      toast({ title: `Applied ${result.accepted.length} of ${myReview.hunks.length} change${myReview.hunks.length === 1 ? '' : 's'}`, description: 'A checkpoint was saved before the edit. Restore it from Explorer → Checkpoints or Ctrl+Shift+[.', tone: 'success' });
    } catch (error) {
      toast({ title: 'Could not apply the edit', description: error instanceof Error ? error.message : 'Unknown error', tone: 'error' });
    }
  };

  const rejectReview = () => {
    onCloseReview();
    editorRef.current?.focus();
  };

  /* ---------------- keyboard inside inline prompt ---------------- */
  const onPromptKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      if (inlineAbortRef.current) inlineAbortRef.current.abort();
      setPrompt({ open: false, x: 24, y: 24, instruction: '', busy: false, error: null, selectionLabel: '', insertMode: true });
      editorRef.current?.focus();
    } else if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      e.stopPropagation();
      void submitInlineRef.current(prompt.instruction);
    }
  };

  const stats = useMemo(() => (myReview ? diffStats(createUnifiedDiff(myReview.path, myReview.original, myReview.proposed, 3)) : null), [myReview]);

  return (
    <div className="relative flex min-h-0 min-w-0 flex-1 flex-col bg-editor" data-pane={paneId}>
      <div ref={hostRef} className="qz-monaco-host" data-editor-host={paneId} />
      {!foreground && primary && <div className="pointer-events-none absolute inset-x-0 top-0 h-px bg-transparent" />}

      {/* Inline AI prompt widget */}
      {prompt.open && (
        <div className="qz-inline-input absolute z-40 w-[390px] max-w-[calc(100%-16px)] rounded-lg border border-line bg-elevated p-2 text-sm animate-scale-in" style={{ left: prompt.x, top: prompt.y }}>
          <div className="mb-1.5 flex items-center gap-2 text-2xs text-muted">
            <PenLine size={12} className="text-accent" />
            <span className="font-medium text-ink">Inline edit</span>
            <span className="text-faint">· {prompt.selectionLabel}</span>
            <span className="ml-auto flex items-center gap-1 text-faint">
              <Kbd>Esc</Kbd>
            </span>
          </div>
          <textarea
            ref={promptInputRef}
            value={prompt.instruction}
            onChange={(e) => setPrompt((cur) => ({ ...cur, instruction: e.target.value }))}
            onKeyDown={onPromptKeyDown}
            disabled={prompt.busy}
            rows={2}
            placeholder={prompt.insertMode ? 'Describe the code to insert…' : 'Describe the change to make…'}
            className="w-full resize-none rounded border border-line bg-bg/60 px-2 py-1.5 text-sm text-ink outline-none placeholder:text-faint focus:border-accent/60 disabled:opacity-60"
            spellCheck={false}
          />
          {prompt.error && <div className="mt-1.5 flex items-start gap-1.5 text-xs text-danger"><AlertCircle size={13} className="mt-0.5 shrink-0" /><span className="break-words">{prompt.error}</span></div>}
          <div className="mt-2 flex items-center justify-between">
            <span className="text-2xs text-faint">{prompt.busy ? 'Generating change…' : 'Enter to generate · Shift+Enter for a new line'}</span>
            <div className="flex items-center gap-1.5">
              <Button variant="ghost" size="xs" onClick={() => { if (inlineAbortRef.current) inlineAbortRef.current.abort(); setPrompt((cur) => ({ ...cur, open: false, busy: false })); editorRef.current?.focus(); }}>
                Cancel
              </Button>
              <Button variant="primary" size="xs" loading={prompt.busy} disabled={!prompt.instruction.trim()} onClick={() => void submitInlineRef.current(prompt.instruction)}>
                {prompt.busy ? 'Generating' : 'Generate'}
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Next edit suggestion hint */}
      {nextEditHint && !myReview && (
        <div className="absolute z-30 flex items-center gap-2 rounded-md border border-line bg-elevated px-2 py-1.5 text-xs shadow-menu animate-slide-up" style={{ left: nextEditHint.x, top: nextEditHint.y }}>
          <PenLine size={12} className="text-accent" />
          <span className="text-muted">Next edit suggestion?</span>
          <Button
            variant="subtle"
            size="xs"
            onClick={() => {
              const hint = nextEditHint;
              setNextEditHint(null);
              editorRef.current?.focus();
              window.setTimeout(() => openInlineEditFromApi(`Continue the change you just made: ${hint.instruction.slice(0, 160)}`), 0);
            }}
          >
            Suggest next edit
          </Button>
          <button type="button" aria-label="Dismiss" onClick={() => setNextEditHint(null)} className="text-faint hover:text-ink">
            <X size={12} />
          </button>
        </div>
      )}

      {/* Diff review dock */}
      {myReview && (
        <div className="absolute inset-x-0 bottom-0 z-40 flex max-h-[52%] flex-col border-t border-line bg-elevated shadow-panel animate-slide-up" data-inline-review>
          <div className="flex h-9 shrink-0 items-center gap-2 border-b border-line-soft px-3">
            <PenLine size={13} className="text-accent" />
            <span className="text-xs font-medium text-ink">Review inline edit</span>
            <span className="truncate text-2xs text-faint">{myReview.path}</span>
            {stats && (
              <span className="ml-1 shrink-0 font-mono text-2xs">
                <span className="text-added">+{stats.additions}</span> <span className="text-removed">−{stats.deletions}</span>
              </span>
            )}
            <span className="ml-auto text-2xs text-faint">{myReview.accepted.size} of {myReview.hunks.length} hunks selected</span>
            <Button variant="ghost" size="xs" onClick={rejectReview}>
              Reject
            </Button>
            <Button variant="primary" size="xs" onClick={() => void applyReview()} disabled={myReview.accepted.size === 0}>
              Apply {myReview.accepted.size > 0 ? `(${myReview.accepted.size})` : ''}
            </Button>
            <IconButton label="Close review" size="sm" onClick={rejectReview}>
              <X size={14} />
            </IconButton>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto font-code text-xs leading-[19px]">
            {myReview.hunks.map((hunk) => {
              const on = myReview.accepted.has(hunk.id);
              return (
                <div key={hunk.id} className={cn('border-b border-line-soft/60', !on && 'opacity-45')}>
                  <label className="flex cursor-pointer items-center gap-2 bg-surface px-3 py-1 text-2xs text-muted">
                    <input type="checkbox" checked={on} onChange={() => toggleHunk(hunk.id)} className="h-3 w-3 accent-[rgb(var(--qz-accent))]" />
                    <span className="font-mono">{hunk.header}</span>
                    <span className="text-faint">· {hunk.lines.filter((l) => l.startsWith('+') && !l.startsWith('+++')).length} added, {hunk.lines.filter((l) => l.startsWith('-') && !l.startsWith('---')).length} removed</span>
                  </label>
                  <div>
                    {hunk.lines
                      .filter((l) => !l.startsWith('\\'))
                      .map((line, i) => {
                        const marker = line[0];
                        const cls = marker === '+' ? 'bg-added/10 text-added' : marker === '-' ? 'bg-removed/10 text-removed' : 'text-muted';
                        return (
                          <div key={i} className={cn('flex whitespace-pre-wrap break-all px-3', cls)}>
                            <span className="w-4 shrink-0 select-none opacity-70">{marker === ' ' ? ' ' : marker}</span>
                            <span className="min-w-0">{line.slice(1) || ' '}</span>
                          </div>
                        );
                      })}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

// Bridge so the "Suggest next edit" button can call into the current pane's inline prompt.
let openInlineEditBridge: ((prefill?: string) => void) | null = null;
function openInlineEditFromApi(prefill?: string) {
  openInlineEditBridge?.(prefill);
}

/* ------------------------------------------------------------------ */
/* Tabs                                                                */
/* ------------------------------------------------------------------ */

function tabIcon(language: string) {
  const color =
    language === 'typescript' || language === 'tsx'
      ? 'text-info'
      : language === 'javascript' || language === 'jsx'
        ? 'text-warn'
        : language === 'json'
          ? 'text-warn'
          : language === 'css' || language === 'scss' || language === 'html'
            ? 'text-info'
            : language === 'python'
              ? 'text-added'
              : language === 'rust' || language === 'go'
                ? 'text-removed'
                : 'text-muted';
  return <FileCode2 size={13} className={cn('shrink-0', color)} />;
}

function TabStrip({ onSplit }: { onSplit: (path: string) => void }) {
  const tabs = useAppStore((s) => s.tabs);
  const activeTab = useAppStore((s) => s.activeTab);
  const files = useAppStore((s) => s.files);
  const closeTab = useAppStore((s) => s.closeTab);
  const setActiveTab = useAppStore((s) => s.setActiveTab);
  const setSplitTab = useAppStore((s) => s.setSplitTab);
  const pinTab = useAppStore((s) => s.pinTab);
  const closeOtherTabs = useAppStore((s) => s.closeOtherTabs);
  const closeAllTabs = useAppStore((s) => s.closeAllTabs);
  const splitTab = useAppStore((s) => s.splitTab);
  const [menu, setMenu] = useState<{ x: number; y: number; path: string } | null>(null);

  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    window.addEventListener('mousedown', close);
    window.addEventListener('blur', close);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('blur', close);
    };
  }, [menu]);

  if (tabs.length === 0) return null;

  const item = (label: string, onClick: () => void, danger = false) => (
    <button
      type="button"
      key={label}
      onClick={() => {
        setMenu(null);
        onClick();
      }}
      className={cn('flex w-full items-center rounded px-2 py-1 text-left text-xs hover:bg-hover', danger ? 'text-danger' : 'text-ink')}
    >
      {label}
    </button>
  );

  return (
    <div className="flex h-[35px] shrink-0 items-stretch border-b border-line-soft bg-sidebar">
      <div className="qz-scroll flex min-w-0 flex-1 items-stretch overflow-x-auto overflow-y-hidden" role="tablist">
        {tabs.map((tab) => {
          const file = files[tab.path];
          const active = tab.path === activeTab;
          const dirty = Boolean(file?.dirty);
          return (
            <div
              key={tab.path}
              role="tab"
              aria-selected={active}
              data-tab-path={tab.path}
              onMouseDown={(e) => {
                if (e.button === 1) {
                  e.preventDefault();
                  closeTab(tab.path);
                }
              }}
              onClick={() => setActiveTab(tab.path)}
              onContextMenu={(e) => {
                e.preventDefault();
                setMenu({ x: e.clientX, y: e.clientY, path: tab.path });
              }}
              className={cn(
                'group relative flex h-full max-w-[200px] shrink-0 cursor-pointer items-center gap-1.5 border-r border-line-soft pl-2.5 pr-1.5 text-xs transition-colors',
                active ? 'bg-editor text-ink' : 'bg-sidebar text-muted hover:bg-hover hover:text-ink',
                tab.preview && 'italic',
              )}
              title={tab.path}
            >
              {active && <span className="absolute inset-x-0 top-0 h-[2px] bg-accent" />}
              {tabIcon(file?.language ?? fileLanguage(tab.path))}
              <span className="truncate">{basename(tab.path)}</span>
              {tab.pinned && <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-faint" title="Pinned" />}
              <button
                type="button"
                aria-label={`Close ${basename(tab.path)}`}
                onClick={(e) => {
                  e.stopPropagation();
                  closeTab(tab.path);
                }}
                className={cn(
                  'ml-auto flex h-4.5 w-4.5 shrink-0 items-center justify-center rounded text-faint hover:bg-active hover:text-ink',
                  dirty ? 'opacity-100' : 'opacity-0 group-hover:opacity-100',
                )}
              >
                {dirty ? <span className="h-2 w-2 rounded-full bg-ink group-hover:hidden" /> : null}
                <X size={12} className={dirty ? 'hidden group-hover:block' : ''} />
              </button>
            </div>
          );
        })}
      </div>
      {menu && (
        <div className="fixed z-[90] w-44 rounded-md border border-line bg-elevated p-1 shadow-menu" style={{ left: menu.x, top: menu.y }} onMouseDown={(e) => e.stopPropagation()}>
          {item('Split Right', () => {
            setActiveTab(menu.path);
            onSplit(menu.path);
          })}
          {item('Pin Tab', () => pinTab(menu.path))}
          {item('Close Others', () => closeOtherTabs(menu.path))}
          {item('Close All', () => closeAllTabs())}
          <div className="my-1 h-px bg-line-soft" />
          {item('Copy Path', () => void navigator.clipboard?.writeText(menu.path).catch(() => undefined))}
        </div>
      )}
      {splitTab && (
        <div className="flex shrink-0 items-center gap-1 border-l border-line-soft px-1.5 text-2xs text-faint">
          <Columns2 size={12} />
          <span className="max-w-[90px] truncate">{basename(splitTab)}</span>
          <button type="button" aria-label="Close split" onClick={() => setSplitTab(null)} className="rounded p-0.5 hover:bg-hover hover:text-ink">
            <X size={11} />
          </button>
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Empty state                                                         */
/* ------------------------------------------------------------------ */

function EmptyEditor() {
  const workspaceName = useAppStore((s) => s.workspaceName);
  const sidebarVisible = useAppStore((s) => s.sidebarVisible);
  return (
    <div className="qz-scroll flex min-h-0 flex-1 items-center justify-center bg-editor">
      <div className="flex w-full max-w-[460px] flex-col items-center px-8 text-center">
        <QuantzMark className="h-12 w-12 text-accent" />
        <h2 className="mt-4 text-lg font-medium tracking-[-0.02em] text-ink">{workspaceName || 'Quantz'}</h2>
        <p className="mt-1 text-xs text-muted">Open a file from the explorer, or start something new.</p>
        <div className="mt-5 flex flex-wrap justify-center gap-2">
          <Button variant="primary" size="sm" className="gap-1.5" onClick={() => void import('../lib/commands').then((m) => m.runCommand('file.new'))}>
            <FilePlus2 size={14} /> New file
          </Button>
          <Button variant="secondary" size="sm" className="gap-1.5" onClick={() => void import('../lib/commands').then((m) => m.runCommand('file.openFolder'))}>
            <FolderOpen size={14} /> Open folder
          </Button>
          <Button variant="secondary" size="sm" className="gap-1.5" onClick={() => void import('../lib/commands').then((m) => m.runCommand('ai.focus'))}>
            <MessageSquare size={14} /> AI chat
          </Button>
        </div>
        <div className="mt-8 grid w-full grid-cols-1 gap-1.5 rounded-lg border border-line-soft bg-sidebar/60 p-3 text-left text-xs sm:grid-cols-2">
          {[
            ['Inline edit selection', 'Ctrl K'],
            ['AI chat', 'Ctrl Alt B'],
            ['Command palette', 'Ctrl Shift P'],
            ['Quick open file', 'Ctrl P'],
            ['Toggle terminal', 'Ctrl `'],
            ['Save file', 'Ctrl S'],
          ].map(([label, keys]) => (
            <div key={label} className="flex items-center justify-between gap-3 px-1 py-0.5">
              <span className="text-muted">{label}</span>
              <Kbd>{keys}</Kbd>
            </div>
          ))}
        </div>
        {!sidebarVisible && <p className="mt-4 text-2xs text-faint">Press Ctrl+B to show the explorer.</p>}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Preview overlay                                                     */
/* ------------------------------------------------------------------ */

function PreviewOverlay() {
  const previewUrl = useAppStore((s) => s.previewUrl);
  const device = useAppStore((s) => s.previewDevice);
  const setPreviewUrl = useAppStore((s) => s.setPreviewUrl);
  const setPreviewDevice = useAppStore((s) => s.setPreviewDevice);
  const [reloadKey, setReloadKey] = useState(0);
  if (!previewUrl) return null;
  const widths: Record<string, string> = { responsive: '100%', desktop: '1280px', tablet: '768px', mobile: '390px' };
  const devices: Array<{ id: typeof device; label: string; icon: React.ReactNode }> = [
    { id: 'responsive', label: 'Responsive', icon: <Monitor size={13} /> },
    { id: 'desktop', label: 'Desktop 1280', icon: <Monitor size={13} /> },
    { id: 'tablet', label: 'Tablet 768', icon: <Tablet size={13} /> },
    { id: 'mobile', label: 'Mobile 390', icon: <Smartphone size={13} /> },
  ];
  return (
    <div className="absolute inset-0 z-30 flex flex-col bg-bg">
      <div className="flex h-8 shrink-0 items-center gap-1.5 border-b border-line-soft bg-sidebar px-2">
        <span className="text-2xs font-medium uppercase tracking-wide text-faint">Preview</span>
        <span className="min-w-0 flex-1 truncate font-mono text-2xs text-muted">{previewUrl}</span>
        <div className="flex items-center gap-0.5">
          {devices.map((d) => (
            <IconButton key={d.id} label={d.label} size="sm" active={device === d.id} onClick={() => setPreviewDevice(d.id)}>
              {d.icon}
            </IconButton>
          ))}
        </div>
        <span className="mx-1 h-4 w-px bg-line" />
        <IconButton label="Reload preview" size="sm" onClick={() => setReloadKey((k) => k + 1)}>
          <RefreshCw size={13} />
        </IconButton>
        <IconButton label="Open in browser" size="sm" onClick={() => window.dispatchEvent(new CustomEvent('quantz:open-external', { detail: { url: previewUrl } }))}>
          <ExternalLink size={13} />
        </IconButton>
        <IconButton label="Close preview" size="sm" onClick={() => setPreviewUrl(null)}>
          <X size={14} />
        </IconButton>
      </div>
      <div className="flex min-h-0 flex-1 justify-center overflow-auto bg-bg p-0">
        <iframe
          key={reloadKey}
          title="Preview"
          src={previewUrl}
          className="h-full border-x border-line bg-white"
          style={{ width: widths[device] ?? '100%' }}
          sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-modals"
          referrerPolicy="no-referrer"
        />
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* EditorArea                                                          */
/* ------------------------------------------------------------------ */

export function EditorArea() {
  const tabs = useAppStore((s) => s.tabs);
  const activeTab = useAppStore((s) => s.activeTab);
  const splitTab = useAppStore((s) => s.splitTab);
  const files = useAppStore((s) => s.files);
  const dragEnabled = Boolean(activeTab && files[activeTab]?.dirty === false);
  const setSplitTab = useAppStore((s) => s.setSplitTab);
  const [review, setReview] = useState<ReviewState | null>(null);
  const panesRef = useRef(new Map<string, PaneApi>());
  const panePathsRef = useRef(new Map<string, string>());
  const [paneVersion, setPaneVersion] = useState(0);
  void paneVersion;

  const register = useCallback((paneId: string, api: PaneApi | null) => {
    if (api) {
      panesRef.current.set(paneId, api);
      panePathsRef.current.set(paneId, api.path);
      // Expose the inline-edit bridge for the most recently registered (focused) pane.
      openInlineEditBridge = (prefill?: string) => {
        const target = [...panesRef.current.values()].find((p) => p.isFocused()) ?? api;
        target.openInlineEdit(prefill);
      };
    } else {
      panesRef.current.delete(paneId);
    }
    setPaneVersion((v) => v + 1);
  }, []);

  // Route editor commands to the focused pane (or the primary pane).
  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent<{ action?: string } & Record<string, unknown>>).detail ?? {};
      const action = detail.action;
      if (!action) return;
      const panes = [...panesRef.current.values()];
      if (!panes.length) return;
      const target = panes.find((p) => p.isFocused()) ?? panes[0];
      target.runAction(action, detail);
    };
    window.addEventListener('quantz:editor', handler);
    return () => window.removeEventListener('quantz:editor', handler);
  }, []);

  // Diagnostics from Monaco markers → Problems.
  useEffect(() => {
    let timer: number | null = null;
    const recompute = () => {
      const problems: Array<{ path: string; line: number; column: number; severity: 'error' | 'warning' | 'info' | 'hint'; message: string; source?: string }> = [];
      for (const [path, model] of models) {
        if (model.isDisposed()) continue;
        for (const marker of monaco.editor.getModelMarkers({ resource: model.uri })) {
          if (!marker.message) continue;
          const severity = marker.severity === monaco.MarkerSeverity.Error ? 'error' : marker.severity === monaco.MarkerSeverity.Warning ? 'warning' : marker.severity === monaco.MarkerSeverity.Info ? 'info' : 'hint';
          problems.push({
            path,
            line: marker.startLineNumber,
            column: marker.startColumn,
            severity,
            message: marker.message.length > 600 ? `${marker.message.slice(0, 600)}…` : marker.message,
            source: marker.source ?? (marker.owner ? String(marker.owner) : undefined),
          });
          if (problems.length >= 400) break;
        }
      }
      useAppStore.getState().setProblems(problems);
    };
    const disposable = monaco.editor.onDidChangeMarkers(() => {
      if (timer) window.clearTimeout(timer);
      timer = window.setTimeout(recompute, 350);
    });
    return () => {
      disposable.dispose();
      if (timer) window.clearTimeout(timer);
    };
  }, []);

  // Dispose models when their tabs are closed, and clear review if its file closes.
  const tabPaths = tabs.map((t) => t.path).join('|');
  useEffect(() => {
    const open = new Set(tabs.map((t) => t.path));
    if (splitTab) open.add(splitTab);
    for (const path of [...models.keys()]) {
      if (!open.has(path)) disposeModel(path);
    }
    if (review && !open.has(review.path)) setReview(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tabPaths, splitTab]);

  if (tabs.length === 0 || !activeTab) {
    return (
      <section className="relative flex min-h-0 min-w-0 flex-1 flex-col bg-editor" aria-label="Editor">
        <EmptyEditor />
      </section>
    );
  }

  const activeFile = files[activeTab];

  return (
    <section className="relative flex min-h-0 min-w-0 flex-1 flex-col bg-editor" aria-label="Editor">
      <TabStrip onSplit={(p) => setSplitTab(p === activeTab ? p : p)} />
      {/* Breadcrumbs + actions */}
      <div className="flex h-[28px] shrink-0 items-center gap-1 border-b border-line-soft bg-editor px-2 text-2xs text-muted">
        <div className="flex min-w-0 flex-1 items-center gap-1 overflow-hidden">
          {activeTab.split('/').map((part, i, arr) => (
            <span key={i} className="flex min-w-0 items-center gap-1">
              <span className={cn('truncate', i === arr.length - 1 ? 'text-ink' : 'text-muted')}>{part}</span>
              {i < arr.length - 1 && <ChevronRight size={11} className="shrink-0 text-faint" />}
            </span>
          ))}
          {activeFile?.dirty && <span className="ml-1 shrink-0 rounded bg-elevated px-1 text-[10px] text-warn">Modified</span>}
        </div>
        <button
          type="button"
          onClick={() => dispatchEditor('inlineEdit')}
          className="flex h-6 items-center gap-1.5 rounded px-1.5 text-2xs text-muted transition-colors hover:bg-hover hover:text-ink"
          title="Inline AI edit of the selection or insert at cursor"
        >
          <PenLine size={12} className="text-accent" />
          <span className="hidden sm:inline">AI Edit</span>
          <Kbd>Ctrl K</Kbd>
        </button>
        <button
          type="button"
          onClick={() => setSplitTab(activeTab === splitTab ? null : activeTab)}
          className={cn('flex h-6 items-center gap-1 rounded px-1.5 text-2xs transition-colors hover:bg-hover hover:text-ink', splitTab ? 'text-ink' : 'text-muted')}
          title="Split editor right"
        >
          <Columns2 size={13} />
        </button>
        {dragEnabled && null}
      </div>

      {/* Panes */}
      <div className="relative flex min-h-0 flex-1">
        <MonacoPane
          paneId="primary"
          primary
          path={activeTab}
          review={review}
          setReview={setReview}
          onRegister={register}
          onCloseReview={() => setReview(null)}
        />
        {splitTab && splitTab !== activeTab && (
          <>
            <div className="w-px shrink-0 bg-line" />
            <MonacoPane
              paneId="split"
              primary={false}
              path={splitTab}
              review={review}
              setReview={setReview}
              onRegister={register}
              onCloseReview={() => {
                setReview(null);
                setSplitTab(null);
              }}
            />
          </>
        )}
        <PreviewOverlay />
      </div>
    </section>
  );
}

export { getModel as getMonacoModel, disposeModel as disposeMonacoModel };
