/**
 * Quantz extension SDK: an independent manifest format (quantz.json) and a small, permissioned
 * extension host registry. Open VSX packages can be registered through the same host.
 */
import { vsCodeThemeToQuantzTheme, type InstalledTheme } from './theme';
import { snippetBodyToText, snippetPrefix, type ParsedVsix, type VsCodeSnippet } from './vsix';

export const QUANTZ_PERMISSIONS = ['filesystem:read', 'filesystem:write', 'terminal', 'network', 'ai', 'git', 'themes', 'snippets'] as const;
export type QuantzPermission = (typeof QUANTZ_PERMISSIONS)[number];

export class ExtensionPermissionError extends Error {
  permission: QuantzPermission;
  extensionId: string;
  constructor(extensionId: string, permission: QuantzPermission) {
    super(`Extension ${extensionId} does not declare the "${permission}" permission`);
    this.name = 'ExtensionPermissionError';
    this.extensionId = extensionId;
    this.permission = permission;
  }
}

export interface QuantzContributes {
  themes?: Array<{ id: string; label: string; path: string; uiTheme?: 'dark' | 'light' | 'hc' }>;
  snippets?: Array<{ language?: string; path: string }>;
  languages?: Array<{ id: string; aliases?: string[]; extensions?: string[] }>;
  commands?: Array<{ command: string; title: string }>;
}

export interface QuantzExtensionManifest {
  id: string;
  name: string;
  displayName?: string;
  version: string;
  publisher: string;
  description?: string;
  engines: { quantz: string };
  permissions: QuantzPermission[];
  contributes?: QuantzContributes;
}

export interface ManifestValidationResult {
  ok: boolean;
  errors: string[];
  manifest?: QuantzExtensionManifest;
}

const SEMVER = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;
const ID_RE = /^[a-z0-9][a-z0-9-]*\.[a-z0-9][a-z0-9-]*$/;

/** Validate an untrusted quantz.json manifest. Unknown permissions and malformed fields are errors. */
export function validateQuantzManifest(raw: unknown): ManifestValidationResult {
  const errors: string[] = [];
  if (!raw || typeof raw !== 'object') return { ok: false, errors: ['Manifest must be a JSON object'] };
  const m = raw as Record<string, unknown>;
  const str = (key: string): string => {
    const v = m[key];
    if (typeof v !== 'string' || v.trim() === '') {
      errors.push(`"${key}" must be a non-empty string`);
      return '';
    }
    return v.trim();
  };
  const id = str('id');
  const name = str('name');
  const publisher = str('publisher');
  const version = str('version');
  if (id && !ID_RE.test(id)) errors.push('"id" must look like "publisher.name" (lowercase letters, digits, hyphens)');
  if (version && !SEMVER.test(version)) errors.push('"version" must be a semantic version (e.g. 1.2.0)');
  const engines = m.engines;
  if (!engines || typeof engines !== 'object' || typeof (engines as { quantz?: unknown }).quantz !== 'string') {
    errors.push('"engines.quantz" must be a version range string');
  }
  const permissionsRaw = m.permissions;
  const permissions: QuantzPermission[] = [];
  if (!Array.isArray(permissionsRaw)) {
    errors.push('"permissions" must be an array');
  } else {
    for (const p of permissionsRaw) {
      if (typeof p !== 'string' || !(QUANTZ_PERMISSIONS as readonly string[]).includes(p)) {
        errors.push(`Unknown permission: ${String(p)}`);
      } else {
        permissions.push(p as QuantzPermission);
      }
    }
  }
  const contributesRaw = m.contributes;
  let contributes: QuantzContributes | undefined;
  if (contributesRaw !== undefined) {
    if (!contributesRaw || typeof contributesRaw !== 'object') {
      errors.push('"contributes" must be an object');
    } else {
      const c = contributesRaw as QuantzContributes;
      contributes = {};
      if (Array.isArray(c.themes)) {
        contributes.themes = c.themes.filter((t) => t && typeof t.id === 'string' && typeof t.path === 'string');
        if ((c.themes?.length ?? 0) > 0 && !permissions.includes('themes')) errors.push('Themes contribution requires the "themes" permission');
      }
      if (Array.isArray(c.snippets)) {
        contributes.snippets = c.snippets.filter((s) => s && typeof s.path === 'string');
        if ((c.snippets?.length ?? 0) > 0 && !permissions.includes('snippets')) errors.push('Snippets contribution requires the "snippets" permission');
      }
      if (Array.isArray(c.languages)) contributes.languages = c.languages.filter((l) => l && typeof l.id === 'string');
      if (Array.isArray(c.commands)) contributes.commands = c.commands.filter((cmd) => cmd && typeof cmd.command === 'string' && typeof cmd.title === 'string');
    }
  }
  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    errors: [],
    manifest: {
      id,
      name,
      displayName: typeof m.displayName === 'string' ? m.displayName : undefined,
      version,
      publisher,
      description: typeof m.description === 'string' ? m.description : undefined,
      engines: engines as { quantz: string },
      permissions,
      contributes,
    },
  };
}

export type ExtensionSource = 'quantz' | 'openvsx';

export interface RegisteredExtension {
  manifest: QuantzExtensionManifest;
  source: ExtensionSource;
  enabled: boolean;
  installedAt: number;
  /** Themes extracted from the VSIX/package (already converted for Monaco). */
  themes?: InstalledTheme[];
  /** Snippets extracted from the VSIX/package. */
  snippets?: Array<{ language?: string; name: string; prefix: string; body: string; description?: string; source?: string }>;
}

export interface ExtensionHostOptions {
  now?: () => number;
  onChange?: (extensions: RegisteredExtension[]) => void;
}

/**
 * In-memory extension registry used by the editor. Persistence is handled by the caller.
 * The host enforces declared permissions before theme/snippet contributions are activated.
 */
export class ExtensionHost {
  private entries = new Map<string, RegisteredExtension>();
  private now: () => number;
  private onChange?: (extensions: RegisteredExtension[]) => void;

  constructor(options: ExtensionHostOptions = {}) {
    this.now = options.now ?? (() => Date.now());
    this.onChange = options.onChange;
  }

  register(manifest: unknown, source: ExtensionSource = 'quantz', contributions: Pick<RegisteredExtension, 'themes' | 'snippets'> = {}): RegisteredExtension {
    const validation = validateQuantzManifest(manifest);
    if (!validation.ok || !validation.manifest) {
      const rawId = manifest && typeof manifest === 'object' && typeof (manifest as { id?: unknown }).id === 'string' ? (manifest as { id: string }).id : 'unknown';
      if (validation.errors.some((e) => e.includes('requires the "themes" permission'))) throw new ExtensionPermissionError(rawId, 'themes');
      if (validation.errors.some((e) => e.includes('requires the "snippets" permission'))) throw new ExtensionPermissionError(rawId, 'snippets');
      throw new Error(`Invalid extension manifest: ${validation.errors.join('; ')}`);
    }
    const m = validation.manifest;
    if (contributions.themes?.length && !m.permissions.includes('themes')) {
      throw new ExtensionPermissionError(m.id, 'themes');
    }
    if (contributions.snippets?.length && !m.permissions.includes('snippets')) {
      throw new ExtensionPermissionError(m.id, 'snippets');
    }
    const existing = this.entries.get(m.id);
    const entry: RegisteredExtension = {
      manifest: m,
      source,
      enabled: existing?.enabled ?? true,
      installedAt: existing?.installedAt ?? this.now(),
      themes: contributions.themes ?? existing?.themes,
      snippets: contributions.snippets ?? existing?.snippets,
    };
    this.entries.set(m.id, entry);
    this.emit();
    return entry;
  }

  /** Register an Open VSX extension from parsed VSIX data. */
  registerFromVsix(parsed: ParsedVsix, source: ExtensionSource = 'openvsx'): RegisteredExtension {
    const m = parsed.manifest;
    const id = `${(m.publisher ?? 'openvsx').toLowerCase()}.${m.name.toLowerCase()}`;
    // Open VSX packages use the VS Code manifest (no Quantz permissions). Installing one is an
    // explicit trust decision, so the host grants only the contributions the package actually ships.
    const permissions: QuantzPermission[] = [];
    if (parsed.themes.length > 0) permissions.push('themes');
    if (parsed.snippets.length > 0) permissions.push('snippets');
    const manifest: QuantzExtensionManifest = {
      id: /^[a-z0-9][a-z0-9-]*\.[a-z0-9][a-z0-9-]*$/.test(id) ? id : `openvsx.${m.name.toLowerCase().replace(/[^a-z0-9-]/g, '-')}`,
      name: m.name,
      displayName: m.displayName,
      description: m.description,
      version: m.version,
      publisher: m.publisher ?? 'openvsx',
      engines: { quantz: '^0.1.0' },
      permissions,
    };
    const themes: InstalledTheme[] = parsed.themes.map((t) => {
      const themeId = `${manifest.id}.${t.id ?? t.label.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
      return vsCodeThemeToQuantzTheme(t.theme, themeId, t.label);
    });
    const snippets = parsed.snippets.flatMap((file) =>
      Object.entries(file.snippets).map(([name, snippet]) => ({
        language: file.language,
        name,
        prefix: snippetPrefix(snippet),
        body: snippetBodyToText(snippet.body),
        description: snippet.description,
        source: file.path,
      })),
    );
    return this.register(manifest, source, { themes: themes.length ? themes : undefined, snippets: snippets.length ? snippets : undefined });
  }

  enable(id: string): RegisteredExtension {
    return this.setEnabled(id, true);
  }

  disable(id: string): RegisteredExtension {
    return this.setEnabled(id, false);
  }

  private setEnabled(id: string, enabled: boolean): RegisteredExtension {
    const entry = this.entries.get(id);
    if (!entry) throw new Error(`Extension not installed: ${id}`);
    entry.enabled = enabled;
    this.emit();
    return entry;
  }

  remove(id: string): boolean {
    const removed = this.entries.delete(id);
    if (removed) this.emit();
    return removed;
  }

  get(id: string): RegisteredExtension | undefined {
    return this.entries.get(id);
  }

  list(): RegisteredExtension[] {
    return Array.from(this.entries.values()).sort((a, b) => a.manifest.id.localeCompare(b.manifest.id));
  }

  hasPermission(id: string, permission: QuantzPermission): boolean {
    return this.entries.get(id)?.manifest.permissions.includes(permission) ?? false;
  }

  assertPermission(id: string, permission: QuantzPermission): void {
    if (!this.hasPermission(id, permission)) throw new ExtensionPermissionError(id, permission);
  }

  /** Enabled themes with converted Monaco data, ready to register in the editor. */
  activeThemes(): Array<{ extensionId: string; theme: InstalledTheme }> {
    const out: Array<{ extensionId: string; theme: InstalledTheme }> = [];
    for (const entry of this.entries.values()) {
      if (!entry.enabled || !entry.manifest.permissions.includes('themes')) continue;
      for (const theme of entry.themes ?? []) out.push({ extensionId: entry.manifest.id, theme });
    }
    return out;
  }

  /** Enabled snippets grouped by extension. */
  activeSnippets(): Array<{ extensionId: string; language?: string; name: string; prefix: string; body: string; description?: string; source: string }> {
    const out: Array<{ extensionId: string; language?: string; name: string; prefix: string; body: string; description?: string; source: string }> = [];
    for (const entry of this.entries.values()) {
      if (!entry.enabled || !entry.manifest.permissions.includes('snippets')) continue;
      for (const s of entry.snippets ?? []) {
        out.push({ extensionId: entry.manifest.id, language: s.language, name: s.name, prefix: s.prefix, body: s.body, description: s.description, source: entry.manifest.id });
      }
    }
    return out;
  }

  /** Serialize the registry for persistence. */
  toJSON(): RegisteredExtension[] {
    return this.list();
  }

  /** Restore persisted entries (validated again on load). */
  load(entries: RegisteredExtension[]): void {
    for (const entry of entries) {
      const validation = validateQuantzManifest(entry.manifest);
      if (!validation.ok || !validation.manifest) continue;
      this.entries.set(validation.manifest.id, { ...entry, manifest: validation.manifest });
    }
    this.emit();
  }

  private emit(): void {
    this.onChange?.(this.list());
  }
}

export type { VsCodeSnippet };
