/** Parse VSIX packages (zip) into manifests, themes and snippets using fflate. */
import { strFromU8, unzipSync } from 'fflate';
import { parseJsonc, stripJsonComments, stripTrailingCommas } from './jsonc';
import type { VsCodeTheme } from './theme';

export interface VsCodeSnippet {
  prefix?: string | string[];
  body: string | string[];
  description?: string;
  scope?: string;
  isFileTemplate?: boolean;
}

export interface VsCodeSnippetContribution {
  language?: string;
  path: string;
}

export interface VsCodeThemeContribution {
  id?: string;
  label?: string;
  path: string;
  uiTheme?: string;
}

export interface VsCodeLanguageContribution {
  id: string;
  aliases?: string[];
  extensions?: string[];
  configuration?: string;
}

export interface VsixManifest {
  name: string;
  displayName?: string;
  description?: string;
  version: string;
  publisher?: string;
  engines?: { vscode?: string; [key: string]: string | undefined };
  categories?: string[];
  keywords?: string[];
  icon?: string;
  license?: string;
  repository?: string | { type?: string; url?: string };
  main?: string;
  activationEvents?: string[];
  extensionDependencies?: string[];
  contributes?: {
    themes?: VsCodeThemeContribution[];
    snippets?: VsCodeSnippetContribution[];
    languages?: VsCodeLanguageContribution[];
    commands?: Array<{ command: string; title: string; category?: string }>;
    configuration?: unknown;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

export interface ParsedSnippetFile {
  language?: string;
  path: string;
  snippets: Record<string, VsCodeSnippet>;
}

export interface ParsedVsixTheme {
  id?: string;
  label: string;
  uiTheme?: string;
  path: string;
  theme: VsCodeTheme;
}

export interface ParsedVsix {
  manifest: VsixManifest;
  files: string[];
  themes: ParsedVsixTheme[];
  snippets: ParsedSnippetFile[];
  errors: string[];
}

function readText(bytes: Uint8Array): string {
  return strFromU8(bytes);
}

function stripExtensionPrefix(path: string): string {
  return path.replace(/^[^/]+\//, '');
}

function resolveInPackage(entries: Record<string, Uint8Array>, prefix: string, relPath: string): Uint8Array | null {
  const normalized = relPath.replace(/^\.?\//, '').replace(/\\/g, '/');
  const key = `${prefix}${normalized}`;
  if (entries[key]) return entries[key];
  // Some packages reference paths with different casing or leading `./`.
  const lower = key.toLowerCase();
  for (const [name, data] of Object.entries(entries)) {
    if (name.toLowerCase() === lower) return data;
  }
  return null;
}

/** Parse a VSIX archive. Theme and snippet files that fail to parse are reported in `errors`. */
export function parseVsix(data: Uint8Array): ParsedVsix {
  const entries = unzipSync(data);
  const files = Object.keys(entries).filter((name) => !name.endsWith('/'));
  // VS Code VSIX packages normally nest everything under `extension/`.
  let prefix = '';
  if (!entries['package.json']) {
    const pkgKey = files.find((f) => /^[^/]+\/package\.json$/.test(f));
    if (pkgKey) prefix = pkgKey.slice(0, pkgKey.lastIndexOf('/') + 1);
  }
  const pkgBytes = entries[`${prefix}package.json`];
  if (!pkgBytes) throw new Error('Invalid VSIX: package.json not found');
  const manifest = parseJsonc<VsixManifest>(readText(pkgBytes));
  if (!manifest.name || !manifest.version) throw new Error('Invalid VSIX: package.json is missing name or version');

  const result: ParsedVsix = { manifest, files: files.map(stripExtensionPrefix), themes: [], snippets: [], errors: [] };

  for (const contribution of manifest.contributes?.themes ?? []) {
    try {
      // Only color themes can be converted; icon themes are skipped.
      const bytes = resolveInPackage(entries, prefix, contribution.path);
      if (!bytes) throw new Error(`Theme file not found: ${contribution.path}`);
      const theme = parseJsonc<VsCodeTheme>(readText(bytes));
      if (!theme.colors && !theme.tokenColors) throw new Error('Not a color theme');
      result.themes.push({
        id: contribution.id,
        label: contribution.label ?? theme.name ?? contribution.path,
        uiTheme: contribution.uiTheme,
        path: contribution.path,
        theme,
      });
    } catch (error) {
      result.errors.push(`theme ${contribution.path}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  for (const contribution of manifest.contributes?.snippets ?? []) {
    try {
      const bytes = resolveInPackage(entries, prefix, contribution.path);
      if (!bytes) throw new Error(`Snippet file not found: ${contribution.path}`);
      const raw = parseJsonc<Record<string, VsCodeSnippet>>(readText(bytes));
      const snippets: Record<string, VsCodeSnippet> = {};
      for (const [name, snippet] of Object.entries(raw)) {
        if (!snippet || typeof snippet !== 'object' || snippet.body === undefined) continue;
        snippets[name] = snippet;
      }
      result.snippets.push({ language: contribution.language, path: contribution.path, snippets });
    } catch (error) {
      result.errors.push(`snippets ${contribution.path}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  return result;
}

/** Convert a VS Code snippet body into plain text with tab stops removed (for previews/insertion fallback). */
export function snippetBodyToText(body: string | string[] | undefined): string {
  const text = Array.isArray(body) ? body.join('\n') : (body ?? '');
  return text.replace(/\$\{\d+:([^}]*)\}/g, '$1').replace(/\$\{\d+\|\}?/g, '').replace(/\$\d+/g, '').replace(/\$0/g, '');
}

/** First prefix of a snippet as a plain string. */
export function snippetPrefix(snippet: VsCodeSnippet): string {
  if (Array.isArray(snippet.prefix)) return snippet.prefix[0] ?? '';
  return snippet.prefix ?? '';
}

/** Re-exported so consumers can parse VS Code JSONC files directly. */
export { stripJsonComments, stripTrailingCommas };
