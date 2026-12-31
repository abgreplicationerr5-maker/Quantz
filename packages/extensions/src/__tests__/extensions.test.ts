import { describe, expect, it } from 'vitest';
import { strToU8, zipSync } from 'fflate';
import {
  ExtensionHost,
  ExtensionPermissionError,
  OpenVsxClient,
  convertTokenColors,
  detectThemeType,
  deriveUiPalette,
  normalizeHexColor,
  parseJsonc,
  parseNamespaceName,
  parseVsix,
  detectVsxTarget,
  scopeToMonacoToken,
  snippetBodyToText,
  snippetPrefix,
  validateQuantzManifest,
  vsCodeThemeToMonaco,
  vsCodeThemeToQuantzTheme,
  type VsCodeTheme,
} from '../index';

/* ------------------------------ Open VSX ------------------------------ */

function mockFetch(responses: Array<{ status?: number; body?: unknown }>): { fetch: (url: string) => Promise<{ ok: boolean; status: number; text: () => Promise<string>; arrayBuffer: () => Promise<ArrayBuffer> }>; urls: string[] } {
  const urls: string[] = [];
  let i = 0;
  const fetch = async (url: string) => {
    urls.push(url);
    const res = responses[Math.min(i, responses.length - 1)];
    i++;
    const status = res.status ?? 200;
    const payload = res.body;
    return {
      ok: status >= 200 && status < 300,
      status,
      text: async () => (typeof payload === 'string' ? payload : JSON.stringify(payload ?? {})),
      arrayBuffer: async () => (payload instanceof Uint8Array ? (payload.buffer.slice(payload.byteOffset, payload.byteOffset + payload.byteLength) as ArrayBuffer) : new ArrayBuffer(0)),
    };
  };
  return { fetch, urls };
}

describe('OpenVsxClient', () => {
  it('parses namespace.name and extension URLs', () => {
    expect(parseNamespaceName('zhuangtongfa.Material-theme')).toEqual({ namespace: 'zhuangtongfa', name: 'Material-theme' });
    expect(parseNamespaceName('https://open-vsx.org/extension/ms-python/python')).toEqual({ namespace: 'ms-python', name: 'python' });
    expect(parseNamespaceName('not valid')).toBeNull();
  });

  it('searches and normalizes results', async () => {
    const { fetch, urls } = mockFetch([{ body: { totalSize: 2, offset: 0, extensions: [{ namespace: 'a', name: 'theme-one', version: '1.0.0', displayName: 'Theme One', downloadCount: 10, files: { download: 'https://open-vsx.org/api/a/theme-one/1.0.0/file/x.vsix' } }, { namespace: 'b', name: 'lang', version: '2.0.0', download: 'https://open-vsx.org/api/b/lang/2.0.0/file/y.vsix' }] } }]);
    const client = new OpenVsxClient({ fetch, clientId: 'quantz' });
    const result = await client.search('theme', { size: 10, sortBy: 'downloads', sortOrder: 'desc' });
    expect(result.extensions).toHaveLength(2);
    expect(result.extensions[0].id).toBe('a.theme-one');
    expect(result.extensions[0].files?.download).toContain('.vsix');
    expect(result.extensions[1].files?.download).toContain('.vsix');
    expect(urls[0]).toBe('https://open-vsx.org/api/-/search?query=theme&size=10&offset=0&sortBy=downloads&sortOrder=desc');
  });

  it('resolves download URLs and throws typed errors', async () => {
    const { fetch } = mockFetch([{ body: { namespace: 'a', name: 'ext', version: '1.2.3' } }, { status: 404, body: {} }]);
    const client = new OpenVsxClient({ fetch });
    expect(await client.getDownloadUrl('a', 'ext')).toBe('https://open-vsx.org/api/a/ext/1.2.3/file/a.ext-1.2.3.vsix');
    await expect(client.getExtension('missing', 'ext')).rejects.toMatchObject({ name: 'OpenVsxError', status: 404 });
  });

  it('detects browser platform targets', () => {
    expect(detectVsxTarget('Mozilla/5.0 (Windows NT 10.0; Win64; x64)')).toBe('win32-x64');
    expect(detectVsxTarget('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit')).toBe('darwin-x64');
    expect(detectVsxTarget('Mozilla/5.0 (Macintosh; ARM Mac OS X 14_0)')).toBe('darwin-arm64');
    expect(detectVsxTarget('Mozilla/5.0 (X11; Linux x86_64)')).toBe('linux-x64');
  });
});

/* ------------------------------ JSONC / VSIX ------------------------------ */

describe('parseJsonc', () => {
  it('strips comments and trailing commas without touching strings', () => {
    const parsed = parseJsonc<{ a: string; b: number[] }>(`{
      // line comment
      "a": "https://example.com//not-a-comment", /* block */
      "b": [1, 2, 3,],
    }`);
    expect(parsed).toEqual({ a: 'https://example.com//not-a-comment', b: [1, 2, 3] });
  });
});

const THEME_JSONC = `{
  // A test theme
  "name": "Quantz Test Dark",
  "type": "dark",
  "colors": {
    "editor.background": "#101112",
    "editor.foreground": "#E8E9EB",
    "editorLineNumber.foreground": "#5a5d63",
    "editor.selectionBackground": "#2a3a1a",
    "button.background": "#B9F36B",
    "button.foreground": "#101112",
    "panel.border": "#292B2E",
    "sideBar.background": "#141516",
    "editorWidget.background": "#1B1C1E",
    "invalid.color": "not-a-color",
  },
  "tokenColors": [
    { "name": "Comments", "scope": ["comment", "punctuation.definition.comment"], "settings": { "foreground": "#6b7280", "fontStyle": "italic" } },
    { "scope": "string", "settings": { "foreground": "#A5D6FF" } },
    { "scope": ["keyword", "storage.type"], "settings": { "foreground": "#FF7B72" } },
    { "scope": "entity.name.function", "settings": { "foreground": "#D2A8FF" } },
    { "scope": "constant.numeric", "settings": { "foreground": "#79C0FF" } },
    { "scope": "entity.name.type", "settings": { "foreground": "#FFA657" } },
    { "scope": "unknown.scope.that.maps.nowhere.xyz", "settings": { "foreground": "#FFFFFF" } }
  ]
}`;

function buildVsix(): Uint8Array {
  return zipSync({
    '[Content_Types].xml': strToU8('<Types/>'),
    'extension.vsixmanifest': strToU8('<PackageManifest/>'),
    'extension/package.json': strToU8(JSON.stringify({
      name: 'quantz-test-theme',
      displayName: 'Quantz Test Theme',
      version: '1.0.0',
      publisher: 'quantz',
      engines: { vscode: '^1.80.0' },
      contributes: {
        themes: [{ label: 'Quantz Test Dark', uiTheme: './themes/dark.json', path: './themes/dark.json' }, { label: 'Missing', uiTheme: './themes/missing.json', path: './themes/missing.json' }],
        snippets: [{ language: 'typescript', path: './snippets/ts.json' }],
      },
    })),
    'extension/themes/dark.json': strToU8(THEME_JSONC),
    'extension/snippets/ts.json': strToU8(`{
      // snippets
      "Log": { "prefix": ["clg", "log"], "body": ["console.log($1);", "$0"], "description": "Log to console" },
    }`),
    'extension/README.md': strToU8('# readme'),
  });
}

describe('VSIX parsing', () => {
  it('extracts manifest, themes and snippets', () => {
    const parsed = parseVsix(buildVsix());
    expect(parsed.manifest.name).toBe('quantz-test-theme');
    expect(parsed.manifest.publisher).toBe('quantz');
    expect(parsed.themes).toHaveLength(1);
    expect(parsed.themes[0].label).toBe('Quantz Test Dark');
    expect(parsed.themes[0].theme.colors?.['editor.background']).toBe('#101112');
    expect(parsed.snippets).toHaveLength(1);
    expect(parsed.snippets[0].language).toBe('typescript');
    expect(Object.keys(parsed.snippets[0].snippets)).toEqual(['Log']);
    expect(parsed.errors).toEqual(['theme ./themes/missing.json: Theme file not found: ./themes/missing.json']);
    expect(parsed.files).toContain('README.md');
    expect(parsed.files).not.toContain('extension/README.md');
  });

  it('rejects non-VSIX archives', () => {
    expect(() => parseVsix(zipSync({ 'hello.txt': strToU8('x') }))).toThrow(/package\.json/);
  });

  it('converts snippet bodies and prefixes', () => {
    expect(snippetBodyToText(['console.log(${1:value});', '$0'])).toBe('console.log(value);\n');
    expect(snippetPrefix({ prefix: ['clg', 'log'], body: '' })).toBe('clg');
  });
});

describe('theme conversion', () => {
  const theme = parseJsonc<VsCodeTheme>(THEME_JSONC);

  it('normalizes colors and rejects invalid values', () => {
    expect(normalizeHexColor('#abc')).toBe('#AABBCC');
    expect(normalizeHexColor('#aabbcc')).toBe('#AABBCC');
    expect(normalizeHexColor('#aabbccdd')).toBe('#AABBCC');
    expect(normalizeHexColor('red')).toBeUndefined();
    expect(normalizeHexColor(undefined)).toBeUndefined();
  });

  it('maps scopes to Monaco token types', () => {
    expect(scopeToMonacoToken('comment.line.double-slash')).toBe('comment');
    expect(scopeToMonacoToken('string.quoted.double')).toBe('string');
    expect(scopeToMonacoToken('keyword.control')).toBe('keyword');
    expect(scopeToMonacoToken('storage.type')).toBe('keyword');
    expect(scopeToMonacoToken('constant.numeric')).toBe('number');
    expect(scopeToMonacoToken('entity.name.function')).toBe('function');
    expect(scopeToMonacoToken('entity.name.type.class')).toBe('type');
    expect(scopeToMonacoToken('variable.other.readwrite')).toBe('variable');
    expect(scopeToMonacoToken('punctuation.section')).toBe('delimiter');
    expect(scopeToMonacoToken('some.unknown.scope')).toBeNull();
  });

  it('produces a Monaco theme with colors and token rules', () => {
    const monaco = vsCodeThemeToMonaco(theme);
    expect(monaco.base).toBe('vs-dark');
    expect(monaco.inherit).toBe(true);
    expect(monaco.colors['editor.background']).toBe('#101112');
    expect(monaco.colors['editorLineNumber.foreground']).toBe('#5A5D63');
    expect(monaco.colors['editorWidget.background']).toBe('#1B1C1E');
    expect(monaco.colors['editorSuggestWidget.background']).toBeUndefined();
    const rules = Object.fromEntries(monaco.rules.map((r) => [r.token, r]));
    expect(rules.comment).toEqual({ token: 'comment', foreground: '6B7280', fontStyle: 'italic' });
    expect(rules.string).toEqual({ token: 'string', foreground: 'A5D6FF', fontStyle: undefined });
    expect(rules.keyword.foreground).toBe('FF7B72');
    expect(rules.function.foreground).toBe('D2A8FF');
    expect(rules.type.foreground).toBe('FFA657');
    expect(monaco.rules.some((r) => r.foreground === 'FFFFFF')).toBe(false);
  });

  it('derives a Quantz UI palette and detects light themes', () => {
    const ui = deriveUiPalette(theme);
    expect(ui).toMatchObject({ editor: '#101112', sidebar: '#141516', elevated: '#1B1C1E', border: '#292B2E', accent: '#B9F36B', accentText: '#101112' });
    const light = detectThemeType({ type: 'light', colors: {} });
    expect(light).toEqual({ type: 'light', monacoBase: 'vs' });
    const inferred = detectThemeType({ colors: { 'editor.background': '#ffffff' } });
    expect(inferred.type).toBe('light');
    const hc = detectThemeType({ type: 'hc' });
    expect(hc.monacoBase).toBe('hc-black');
    const installed = vsCodeThemeToQuantzTheme(theme, 'ext.theme', 'Installed');
    expect(installed).toMatchObject({ id: 'ext.theme', label: 'Installed', type: 'dark' });
    expect(installed.ui.editor).toBe('#101112');
    expect(installed.monaco.rules.length).toBeGreaterThan(3);
  });

  it('handles empty tokenColors', () => {
    expect(convertTokenColors(undefined)).toEqual([]);
    expect(convertTokenColors([{ settings: { foreground: '#fff' } }])).toEqual([]);
  });
});

/* ------------------------------ SDK ------------------------------ */

describe('Quantz extension SDK', () => {
  const manifest = {
    id: 'quantz.themes',
    name: 'themes',
    displayName: 'Quantz Themes',
    version: '0.1.0',
    publisher: 'quantz',
    engines: { quantz: '^0.1.0' },
    permissions: ['themes', 'snippets'],
    contributes: { themes: [{ id: 'midnight', label: 'Midnight', path: 'themes/midnight.json' }], snippets: [{ language: 'go', path: 'snippets/go.json' }] },
  };

  it('validates manifests and rejects bad input', () => {
    const ok = validateQuantzManifest(manifest);
    expect(ok.ok).toBe(true);
    expect(ok.manifest?.permissions).toEqual(['themes', 'snippets']);
    expect(validateQuantzManifest(null).errors).toContain('Manifest must be a JSON object');
    const bad = validateQuantzManifest({ id: 'Bad Id', name: '', version: '1.0', publisher: 'p', engines: {}, permissions: ['root', 'themes'] });
    expect(bad.ok).toBe(false);
    expect(bad.errors.join(' | ')).toMatch(/id/);
    expect(bad.errors.join(' | ')).toMatch(/version/);
    expect(bad.errors.join(' | ')).toMatch(/Unknown permission: root/);
    expect(bad.errors.join(' | ')).toMatch(/engines\.quantz/);
    const noPerm = validateQuantzManifest({ ...manifest, permissions: [] });
    expect(noPerm.ok).toBe(false);
    expect(noPerm.errors.join(' ')).toMatch(/Themes contribution requires the "themes" permission/);
  });

  it('registers, enables, disables, removes and checks permissions', () => {
    const host = new ExtensionHost({ now: () => 1000 });
    const entry = host.register(manifest, 'quantz');
    expect(entry.enabled).toBe(true);
    expect(host.list()).toHaveLength(1);
    expect(host.hasPermission('quantz.themes', 'themes')).toBe(true);
    expect(host.hasPermission('quantz.themes', 'terminal')).toBe(false);
    expect(() => host.assertPermission('quantz.themes', 'terminal')).toThrow(ExtensionPermissionError);
    host.disable('quantz.themes');
    expect(host.get('quantz.themes')?.enabled).toBe(false);
    host.enable('quantz.themes');
    expect(host.get('quantz.themes')?.enabled).toBe(true);
    expect(host.remove('quantz.themes')).toBe(true);
    expect(host.remove('quantz.themes')).toBe(false);
    expect(() => host.enable('missing.ext')).toThrow(/not installed/);
  });

  it('registers Open VSX VSIX packages with converted themes and enforces permissions', () => {
    const parsed = parseVsix(buildVsix());
    const host = new ExtensionHost();
    const ext = host.registerFromVsix(parsed);
    expect(ext.manifest.id).toBe('quantz.quantz-test-theme');
    expect(ext.themes?.[0].monaco.colors['editor.background']).toBe('#101112');
    expect(host.activeThemes()).toHaveLength(1);
    // Installed Open VSX packages get only the permissions for the contributions they ship.
    expect(ext.manifest.permissions).toEqual(['themes', 'snippets']);
    expect(host.activeSnippets()).toHaveLength(1);
    expect(host.activeSnippets()[0]).toMatchObject({ extensionId: 'quantz.quantz-test-theme', language: 'typescript', name: 'Log', prefix: 'clg' });
    expect(() => host.register({ ...manifest, id: 'quantz.x', permissions: [] }, 'quantz', { themes: [{ id: 't', label: 'T', type: 'dark', monaco: { base: 'vs-dark', inherit: true, rules: [], colors: {} }, ui: {}, source: '' }] })).toThrow(ExtensionPermissionError);
    const restored = new ExtensionHost();
    restored.load(JSON.parse(JSON.stringify(host.toJSON())));
    expect(restored.list()).toHaveLength(1);
  });
});
