import { useEffect, useState, type ReactNode } from 'react';
import { Badge, Button, Field, Input, SectionTitle, Select, Switch, Textarea } from '@quantz/ui';
import { DESTRUCTIVE_TOOLS, TOOL_DEFINITIONS } from '@quantz/agent';
import type { EditorSettings, ProjectSettings, ToolPermission } from '@quantz/shared';
import { BUILT_IN_CODE_FONTS, BUILT_IN_FONTS, BUILT_IN_THEMES, hexToRgbTriplet } from '../lib/settings';
import { getVaultExtra, setVaultExtra } from '../lib/credentials';
import { setApiBaseUrl, signOutApi, signOutSupabase } from '../lib/auth';
import { toast } from '../lib/toast-bridge';
import { useAppStore } from '../state/app-store';
import { useChatStore } from '../state/chat-store';
import { useMcpStore } from '../state/mcp-store';
import { McpSettings } from './McpSettings';

/* ------------------------------------------------------------------ */
/* Layout helpers                                                      */
/* ------------------------------------------------------------------ */

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="border-b border-line-soft pb-3 pt-1">
      <SectionTitle>{title}</SectionTitle>
      <div className="space-y-2.5 px-3">{children}</div>
    </section>
  );
}

function SettingRow({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-3 py-0.5">
      <div className="min-w-0 flex-1">
        <div className="text-[12.5px] leading-[18px] text-ink">{label}</div>
        {hint && <div className="mt-0.5 text-[11px] leading-4 text-faint">{hint}</div>}
      </div>
      <div className="flex shrink-0 items-center gap-1.5 pt-0.5">{children}</div>
    </div>
  );
}

function normalizeHex(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const withHash = trimmed.startsWith('#') ? trimmed : `#${trimmed}`;
  if (!hexToRgbTriplet(withHash)) return null;
  let hex = withHash.slice(1);
  if (hex.length === 3) {
    hex = hex
      .split('')
      .map((c) => c + c)
      .join('');
  }
  return `#${hex.toUpperCase()}`;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const RANGE_CLASS = 'w-[120px] accent-[rgb(var(--qz-accent))]';

/* ------------------------------------------------------------------ */
/* Panel                                                               */
/* ------------------------------------------------------------------ */

export function SettingsPanel() {
  const settings = useAppStore((s) => s.settings);
  const projectSettings = useAppStore((s) => s.projectSettings);
  const auth = useAppStore((s) => s.auth);
  const vaultLocked = useChatStore((s) => s.vaultLocked);
  const mcpStatuses = useMcpStore((s) => s.statuses);
  const mcpTools = Object.values(mcpStatuses).flatMap((status) => status.tools);

  const update = (patch: Partial<EditorSettings>) => useAppStore.getState().updateSettings(patch);
  const updateProject = (patch: Partial<ProjectSettings>) => useAppStore.getState().updateProjectSettings(patch);

  /* accent */
  const [accentDraft, setAccentDraft] = useState(settings.accent);
  useEffect(() => {
    setAccentDraft(settings.accent);
  }, [settings.accent]);

  const accentNormalized = normalizeHex(accentDraft);
  const accentInvalid = accentDraft.trim().length > 0 && !accentNormalized;

  const applyAccent = () => {
    if (!accentDraft.trim()) {
      setAccentDraft(settings.accent);
      return;
    }
    if (!accentNormalized) {
      toast({ title: 'Invalid accent color', description: 'Enter a hex color such as #B9F36B.', tone: 'warn' });
      return;
    }
    if (accentNormalized !== settings.accent) update({ accent: accentNormalized });
    setAccentDraft(accentNormalized);
  };

  /* exa key */
  const [exaKey, setExaKey] = useState(() => getVaultExtra('exaApiKey') ?? '');
  const [exaSaved, setExaSaved] = useState(() => Boolean(getVaultExtra('exaApiKey')));
  const [exaBusy, setExaBusy] = useState(false);

  useEffect(() => {
    // Re-read after the vault is unlocked or locked.
    const stored = getVaultExtra('exaApiKey') ?? '';
    setExaKey(stored);
    setExaSaved(Boolean(stored));
  }, [vaultLocked]);

  const saveExaKey = async () => {
    setExaBusy(true);
    try {
      const value = exaKey.trim();
      await setVaultExtra('exaApiKey', value || null);
      setExaSaved(Boolean(value));
      toast({ title: value ? 'Exa API key saved' : 'Exa API key removed', tone: 'success' });
    } catch (error) {
      toast({ title: 'Could not save the Exa key', description: errorText(error), tone: 'error' });
    } finally {
      setExaBusy(false);
    }
  };

  /* self-hosted server URL */
  const [apiUrlDraft, setApiUrlDraft] = useState(auth.apiBaseUrl ?? '');
  useEffect(() => {
    setApiUrlDraft(auth.apiBaseUrl ?? '');
  }, [auth.apiBaseUrl]);

  /* reset confirmation */
  const [confirmReset, setConfirmReset] = useState(false);

  /* tool permissions */
  const permissions = settings.toolPermissions ?? {};
  const setPermission = (tool: string, value: string) => {
    const next: Record<string, ToolPermission> = { ...permissions };
    if (value === '') delete next[tool];
    else next[tool] = value as ToolPermission;
    update({ toolPermissions: next });
  };

  const uiFonts = BUILT_IN_FONTS.some((f) => f.value === settings.fontUi) ? BUILT_IN_FONTS : [...BUILT_IN_FONTS, { label: 'Custom', value: settings.fontUi }];
  const codeFonts = BUILT_IN_CODE_FONTS.some((f) => f.value === settings.fontCode) ? BUILT_IN_CODE_FONTS : [...BUILT_IN_CODE_FONTS, { label: 'Custom', value: settings.fontCode }];
  const monoFonts = BUILT_IN_CODE_FONTS.some((f) => f.value === settings.fontMono) ? BUILT_IN_CODE_FONTS : [...BUILT_IN_CODE_FONTS, { label: 'Custom', value: settings.fontMono }];
  const themeOptions = [
    ...BUILT_IN_THEMES.map((t) => ({ id: t.id as string, name: t.name })),
    ...settings.customThemes.filter((t) => !BUILT_IN_THEMES.some((b) => b.id === t.id)).map((t) => ({ id: t.id, name: t.name })),
  ];
  const pickerAccent = /^#[0-9a-fA-F]{6}$/.test(settings.accent) ? settings.accent : '#B9F36B';

  return (
    <div className="flex h-full min-h-0 flex-col bg-sidebar text-sm">
      <div className="flex h-[35px] shrink-0 items-center justify-between border-b border-line-soft pl-3 pr-1.5">
        <span className="truncate text-[11px] font-semibold uppercase tracking-[0.07em] text-muted">Settings</span>
        <span className="text-[10.5px] text-faint">Saved automatically</span>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto pb-2">
        {/* ---------------- Appearance ---------------- */}
        <Section title="Appearance">
          <Field label="Color theme">
            <Select value={settings.theme} onChange={(e) => update({ theme: e.target.value as EditorSettings['theme'] })} aria-label="Color theme" className="w-full">
              {themeOptions.map((theme) => (
                <option key={theme.id} value={theme.id}>
                  {theme.name}
                </option>
              ))}
            </Select>
          </Field>

          <Field label="Accent color" hint="Used for highlights, focus rings and primary buttons.">
            <div className="flex items-center gap-1.5">
              <input
                type="color"
                aria-label="Pick accent color"
                value={pickerAccent}
                onChange={(e) => update({ accent: e.target.value.toUpperCase() })}
                className="h-7 w-9 shrink-0 cursor-pointer rounded border border-line bg-bg p-0.5"
              />
              <Input
                value={accentDraft}
                onChange={(e) => setAccentDraft(e.target.value)}
                onBlur={applyAccent}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    applyAccent();
                  } else if (e.key === 'Escape') {
                    e.preventDefault();
                    setAccentDraft(settings.accent);
                  }
                }}
                placeholder="#B9F36B"
                aria-label="Accent color hex value"
                spellCheck={false}
                autoComplete="off"
                className="min-w-0 flex-1 font-code text-[12px]"
              />
            </div>
            {accentInvalid && <span className="mt-1 block text-[11px] text-danger">Enter a hex color such as #B9F36B.</span>}
          </Field>

          <SettingRow label="Density" hint="Compact reduces row heights across the editor.">
            <Select value={settings.density} onChange={(e) => update({ density: e.target.value as EditorSettings['density'] })} aria-label="Interface density" className="w-[130px]">
              <option value="comfortable">Comfortable</option>
              <option value="compact">Compact</option>
            </Select>
          </SettingRow>

          <SettingRow label="Opacity" hint="Shell opacity value, 50% to 100%.">
            <input
              type="range"
              min={0.5}
              max={1}
              step={0.05}
              value={Math.min(1, Math.max(0.5, settings.transparency))}
              onChange={(e) => update({ transparency: Number(e.target.value) })}
              aria-label="Shell opacity"
              className={RANGE_CLASS}
            />
            <span className="w-9 text-right font-code text-[11px] text-muted">{Math.round(settings.transparency * 100)}%</span>
          </SettingRow>
        </Section>

        {/* ---------------- Fonts ---------------- */}
        <Section title="Fonts">
          <SettingRow label="Interface font">
            <Select value={settings.fontUi} onChange={(e) => update({ fontUi: e.target.value })} aria-label="Interface font" className="w-[150px]">
              {uiFonts.map((font, i) => (
                <option key={`${font.label}:${i}`} value={font.value}>
                  {font.label}
                </option>
              ))}
            </Select>
          </SettingRow>
          <SettingRow label="Code font">
            <Select value={settings.fontCode} onChange={(e) => update({ fontCode: e.target.value })} aria-label="Code font" className="w-[150px]">
              {codeFonts.map((font, i) => (
                <option key={`${font.label}:${i}`} value={font.value}>
                  {font.label}
                </option>
              ))}
            </Select>
          </SettingRow>
          <SettingRow label="Technical font" hint="Used for badges, hashes and monospace labels in panels.">
            <Select value={settings.fontMono} onChange={(e) => update({ fontMono: e.target.value })} aria-label="Technical font" className="w-[150px]">
              {monoFonts.map((font, i) => (
                <option key={`${font.label}:${i}`} value={font.value}>
                  {font.label}
                </option>
              ))}
            </Select>
          </SettingRow>
          <SettingRow label="Code font size" hint="9 to 28 px. Ctrl+= / Ctrl+- also change it.">
            <Input
              type="number"
              min={9}
              max={28}
              value={settings.codeFontSize}
              onChange={(e) => {
                const n = Number(e.target.value);
                if (Number.isFinite(n) && n > 0) update({ codeFontSize: Math.min(28, Math.max(9, Math.round(n))) });
              }}
              aria-label="Code font size"
              className="w-[72px] text-right font-code"
            />
          </SettingRow>
          <SettingRow label="Ligatures" hint="Use programming ligatures when the code font provides them.">
            <Switch checked={settings.ligatures} onChange={(v) => update({ ligatures: v })} label="Ligatures" />
          </SettingRow>
        </Section>

        {/* ---------------- Editor ---------------- */}
        <Section title="Editor">
          <SettingRow label="Minimap" hint="Show a code overview beside the editor.">
            <Switch checked={settings.minimap} onChange={(v) => update({ minimap: v })} label="Minimap" />
          </SettingRow>
          <SettingRow label="Word wrap">
            <Switch checked={settings.wordWrap} onChange={(v) => update({ wordWrap: v })} label="Word wrap" />
          </SettingRow>
          <SettingRow label="Tab size">
            <Select value={String(settings.tabSize)} onChange={(e) => update({ tabSize: Number(e.target.value) })} aria-label="Tab size" className="w-[80px]">
              {[2, 4, 8].includes(settings.tabSize) ? null : <option value={String(settings.tabSize)}>{settings.tabSize}</option>}
              <option value="2">2</option>
              <option value="4">4</option>
              <option value="8">8</option>
            </Select>
          </SettingRow>
          <SettingRow label="Sticky scroll" hint="Keep the enclosing function or class header visible while scrolling.">
            <Switch checked={settings.stickyScroll} onChange={(v) => update({ stickyScroll: v })} label="Sticky scroll" />
          </SettingRow>
          <SettingRow label="Bracket pair colorization">
            <Switch checked={settings.bracketPairColorization} onChange={(v) => update({ bracketPairColorization: v })} label="Bracket pair colorization" />
          </SettingRow>
          <SettingRow label="Auto import suggestions" hint="Offer imports for symbols from the workspace while typing.">
            <Switch checked={settings.autoImport} onChange={(v) => update({ autoImport: v })} label="Auto import suggestions" />
          </SettingRow>
          <SettingRow label="Inline completions" hint="Show ghost-text suggestions from the active API Key Mode or Free API model as you type.">
            <Switch checked={settings.inlineCompletions} onChange={(v) => update({ inlineCompletions: v })} label="Inline completions" />
          </SettingRow>
          <SettingRow label="Next edit suggestions" hint="After accepting a change, offer the next related edit.">
            <Switch checked={settings.nextEditSuggestions} onChange={(v) => update({ nextEditSuggestions: v })} label="Next edit suggestions" />
          </SettingRow>
          <SettingRow label="Confirm before exit" hint="Ask before closing the window when files have unsaved changes.">
            <Switch checked={settings.confirmBeforeExit} onChange={(v) => update({ confirmBeforeExit: v })} label="Confirm before exit" />
          </SettingRow>
          <SettingRow label="Auto save">
            <Select value={settings.autoSave} onChange={(e) => update({ autoSave: e.target.value as EditorSettings['autoSave'] })} aria-label="Auto save" className="w-[150px]">
              <option value="off">Off</option>
              <option value="afterDelay">After a delay</option>
              <option value="onFocusChange">When focus leaves</option>
            </Select>
          </SettingRow>
          <SettingRow label="Auto-save delay (ms)" hint="200 to 30000 ms. Used when auto save is After a delay.">
            <Input
              type="number"
              min={200}
              max={30000}
              step={100}
              disabled={settings.autoSave !== 'afterDelay'}
              value={settings.autoSaveDelayMs}
              onChange={(e) => {
                const n = Number(e.target.value);
                if (Number.isFinite(n)) update({ autoSaveDelayMs: Math.min(30000, Math.max(200, Math.round(n))) });
              }}
              aria-label="Auto-save delay in milliseconds"
              className="w-[88px] text-right font-code disabled:opacity-40"
            />
          </SettingRow>
        </Section>

        {/* ---------------- AI ---------------- */}
        <Section title="AI & models">
          <SettingRow label="Temperature" hint="Lower values give more focused, deterministic code.">
            <input
              type="range"
              min={0}
              max={2}
              step={0.1}
              value={settings.temperature}
              onChange={(e) => update({ temperature: Number(e.target.value) })}
              aria-label="Sampling temperature"
              className={RANGE_CLASS}
            />
            <span className="w-8 text-right font-code text-[11px] text-muted">{settings.temperature.toFixed(1)}</span>
          </SettingRow>
          <SettingRow label="Max output tokens" hint="Upper bound per model reply.">
            <Input
              type="number"
              min={64}
              step={256}
              value={settings.maxTokens}
              onChange={(e) => {
                const n = Number(e.target.value);
                if (Number.isFinite(n) && n > 0) update({ maxTokens: Math.max(64, Math.round(n)) });
              }}
              aria-label="Max output tokens"
              className="w-[92px] text-right font-code"
            />
          </SettingRow>
          <SettingRow label="Context window limit" hint="Tokens the agent may use for history and context.">
            <Input
              type="number"
              min={4000}
              step={1000}
              value={settings.contextWindowLimit}
              onChange={(e) => {
                const n = Number(e.target.value);
                if (Number.isFinite(n) && n > 0) update({ contextWindowLimit: Math.max(4000, Math.round(n)) });
              }}
              aria-label="Context window limit"
              className="w-[100px] text-right font-code"
            />
          </SettingRow>
          <SettingRow label="Reasoning effort" hint="Sent to models that support reasoning controls.">
            <Select
              value={settings.reasoningEffort}
              onChange={(e) => update({ reasoningEffort: e.target.value as EditorSettings['reasoningEffort'] })}
              aria-label="Reasoning effort"
              className="w-[120px]"
            >
              <option value="none">None</option>
              <option value="minimal">Minimal</option>
              <option value="low">Low</option>
              <option value="medium">Medium</option>
              <option value="high">High</option>
            </Select>
          </SettingRow>
          <SettingRow label="Streaming responses" hint="Show tokens as the model produces them.">
            <Switch checked={settings.streaming} onChange={(v) => update({ streaming: v })} label="Streaming responses" />
          </SettingRow>
          <SettingRow label="Tool calling" hint="Let agent modes call workspace tools.">
            <Switch checked={settings.toolCalling} onChange={(v) => update({ toolCalling: v })} label="Tool calling" />
          </SettingRow>
          <SettingRow label="Spending limit (USD)" hint="Pause requests once recorded API cost reaches this amount. Leave empty for no limit.">
            <Input
              type="number"
              min={0}
              step={1}
              placeholder="No limit"
              value={settings.spendingLimitUsd ?? ''}
              onChange={(e) => {
                const raw = e.target.value;
                if (raw === '') {
                  update({ spendingLimitUsd: undefined });
                  return;
                }
                const n = Number(raw);
                if (Number.isFinite(n) && n >= 0) update({ spendingLimitUsd: n });
              }}
              aria-label="Spending limit in US dollars"
              className="w-[92px] text-right font-code placeholder:text-[10.5px]"
            />
          </SettingRow>

          <Field label="Agent autonomy" hint="Ask before changes requires approval for every edit and command. Auto-edit changes files freely and asks before commands. Full auto never asks.">
            <Select
              value={settings.autonomy}
              onChange={(e) => update({ autonomy: e.target.value as EditorSettings['autonomy'] })}
              aria-label="Agent autonomy"
              className="w-full"
            >
              <option value="ask">Ask before changes</option>
              <option value="auto-edit">Auto-edit files</option>
              <option value="full-auto">Full auto</option>
            </Select>
          </Field>

          <Field label="Custom instructions" hint="Added to the system prompt for every chat and agent turn.">
            <Textarea
              value={settings.customInstructions}
              onChange={(e) => update({ customInstructions: e.target.value })}
              rows={4}
              placeholder="For example: Prefer small functions. Always add tests for new behavior. Use the existing error types."
              spellCheck={false}
              className="min-h-[76px] font-code text-[12px] leading-[18px]"
            />
          </Field>

          <Field
            label="Exa API key (web search)"
            hint={
              vaultLocked
                ? 'Unlock your vault in Models & keys to save this key. Until then it lasts for this session.'
                : 'Used by @web and @docs context and the fetch_docs tool. Stored in your encrypted vault; create a key at exa.ai.'
            }
          >
            <div className="flex items-center gap-1.5">
              <Input
                type="password"
                value={exaKey}
                onChange={(e) => {
                  setExaKey(e.target.value);
                  setExaSaved(false);
                }}
                placeholder="Exa API key"
                aria-label="Exa API key"
                spellCheck={false}
                autoComplete="off"
                className="min-w-0 flex-1 font-code text-[12px]"
              />
              <Button size="sm" variant="secondary" loading={exaBusy} onClick={() => void saveExaKey()}>
                {exaSaved ? 'Update key' : 'Save key'}
              </Button>
            </div>
          </Field>
        </Section>

        {/* ---------------- Tool permissions ---------------- */}
        <Section title="Tool permissions">
          <div className="space-y-1">
            <div className="grid grid-cols-[1fr_92px] items-center gap-2 pb-0.5">
              <span className="text-[12px] text-muted">Default for all tools</span>
              <Select value={permissions['*'] ?? ''} onChange={(e) => setPermission('*', e.target.value)} aria-label="Default tool permission" className="w-full">
                <option value="">Not set</option>
                <option value="allow">Allow</option>
                <option value="ask">Ask</option>
                <option value="deny">Deny</option>
              </Select>
            </div>
            <div className="rounded border border-line-soft">
              {TOOL_DEFINITIONS.map((tool) => (
                <div key={tool.name} className="grid grid-cols-[1fr_92px] items-center gap-2 border-b border-line-soft/60 px-2 py-1 last:border-b-0">
                  <span className="flex min-w-0 items-center gap-1.5">
                    <span className="truncate font-code text-[11.5px] text-ink" title={tool.name}>
                      {tool.name}
                    </span>
                    {DESTRUCTIVE_TOOLS.has(tool.name) && <Badge tone="warn">writes</Badge>}
                  </span>
                  <Select
                    value={permissions[tool.name] ?? ''}
                    onChange={(e) => setPermission(tool.name, e.target.value)}
                    aria-label={`${tool.name} permission`}
                    className="w-full"
                  >
                    <option value="">Default</option>
                    <option value="allow">Allow</option>
                    <option value="ask">Ask</option>
                    <option value="deny">Deny</option>
                  </Select>
                </div>
              ))}
              {mcpTools.map((tool) => (
                <div key={tool.qualifiedName} className="grid grid-cols-[1fr_92px] items-center gap-2 border-b border-line-soft/60 px-2 py-1 last:border-b-0">
                  <span className="flex min-w-0 items-center gap-1.5">
                    <span className="truncate font-code text-[11.5px] text-ink" title={`${tool.serverName}: ${tool.title || tool.name}`}>
                      {tool.qualifiedName}
                    </span>
                    <Badge tone={tool.destructive ? 'warn' : 'accent'}>{tool.destructive ? 'MCP' : 'MCP read'}</Badge>
                  </span>
                  <Select
                    value={permissions[tool.qualifiedName] ?? ''}
                    onChange={(e) => setPermission(tool.qualifiedName, e.target.value)}
                    aria-label={`${tool.qualifiedName} permission`}
                    className="w-full"
                  >
                    <option value="">Default</option>
                    <option value="allow">Allow</option>
                    <option value="ask">Ask</option>
                    <option value="deny">Deny</option>
                  </Select>
                </div>
              ))}
            </div>
            <p className="text-[11px] leading-4 text-faint">
              "Default" follows the default permission above. Tools marked <span className="text-warn">writes</span> can change files or run commands; MCP tools marked <span className="text-warn">MCP</span> can act outside Quantz. Set them to Ask or Deny to keep manual control.
            </p>
          </div>
        </Section>

        {/* ---------------- MCP servers ---------------- */}
        <McpSettings />

        {/* ---------------- Project ---------------- */}
        <Section title="Project">
          <Field label="Model override" hint="Model id the agent prefers in this workspace. Leave empty to use the selected model.">
            <Input
              value={projectSettings.model ?? ''}
              onChange={(e) => updateProject({ model: e.target.value || undefined })}
              placeholder="Provider default"
              spellCheck={false}
              autoComplete="off"
              className="font-code text-[12px]"
            />
          </Field>
          <Field label="Instructions file" hint="Path inside the workspace the agent should read for project conventions, for example AGENTS.md.">
            <Input
              value={projectSettings.instructionsFile ?? ''}
              onChange={(e) => updateProject({ instructionsFile: e.target.value || undefined })}
              placeholder="AGENTS.md"
              spellCheck={false}
              autoComplete="off"
              className="font-code text-[12px]"
            />
          </Field>
          <Field label="Project rules" hint="Extra rules appended to the agent system prompt in this workspace.">
            <Textarea
              value={projectSettings.rules ?? ''}
              onChange={(e) => updateProject({ rules: e.target.value || undefined })}
              rows={3}
              placeholder="Project-specific rules for the agent"
              spellCheck={false}
              className="min-h-[62px] font-code text-[12px] leading-[18px]"
            />
          </Field>
        </Section>

        {/* ---------------- Account ---------------- */}
        <Section title="Account & sync">
          <div className="space-y-2">
            {auth.user && (
              <div className="flex items-center gap-2 rounded border border-line-soft px-2.5 py-2">
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[12.5px] text-ink">{auth.user.email || 'Signed in'}</div>
                  <div className="text-[11px] leading-4 text-faint">Quantz Cloud · syncs conversations, settings and your encrypted vault</div>
                </div>
                <Badge tone="accent">Cloud</Badge>
                <Button size="xs" variant="ghost" onClick={() => void signOutSupabase()}>
                  Sign out
                </Button>
              </div>
            )}
            {auth.apiUser && (
              <div className="flex items-center gap-2 rounded border border-line-soft px-2.5 py-2">
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[12.5px] text-ink">{auth.apiUser.email}</div>
                  <div className="text-[11px] leading-4 text-faint">Self-hosted Quantz server · worker pairing and relay</div>
                </div>
                <Badge tone="outline">Self-hosted</Badge>
                <Button size="xs" variant="ghost" onClick={() => void signOutApi()}>
                  Sign out
                </Button>
              </div>
            )}
            {!auth.user && !auth.apiUser && (
              <p className="text-[11.5px] leading-4 text-muted">
                Not signed in. Sign in to sync conversations, settings and your encrypted vault across devices. The editor works without an account.
              </p>
            )}
            <Button size="sm" variant="secondary" onClick={() => useAppStore.getState().setAuthDialogOpen(true)}>
              {auth.user || auth.apiUser ? 'Manage accounts…' : 'Sign in or create account'}
            </Button>
            <Field label="Self-hosted Quantz server URL" hint="Base URL of a deployed apps/api instance, used for worker pairing codes and relay connections.">
              <div className="flex items-center gap-1.5">
                <Input
                  value={apiUrlDraft}
                  onChange={(e) => setApiUrlDraft(e.target.value)}
                  placeholder="https://api.example.com"
                  aria-label="Self-hosted Quantz server URL"
                  spellCheck={false}
                  autoComplete="off"
                  className="min-w-0 flex-1 font-code text-[12px]"
                />
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={apiUrlDraft.trim().replace(/\/+$/, '') === (auth.apiBaseUrl ?? '')}
                  onClick={() => {
                    setApiBaseUrl(apiUrlDraft);
                    const clean = apiUrlDraft.trim().replace(/\/+$/, '');
                    toast({ title: 'Server URL saved', description: clean || 'Self-hosted server disabled.', tone: 'success' });
                  }}
                >
                  Save
                </Button>
              </div>
            </Field>
          </div>
        </Section>

        {/* ---------------- Footer ---------------- */}
        <div className="px-3 py-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Button size="sm" variant="secondary" onClick={() => useAppStore.getState().setShortcutsDialogOpen(true)}>
              Keyboard shortcuts
            </Button>
            {confirmReset ? (
              <span className="flex items-center gap-1.5">
                <span className="text-[11px] text-warn">Reset all settings?</span>
                <Button size="xs" variant="ghost" onClick={() => setConfirmReset(false)}>
                  Cancel
                </Button>
                <Button
                  size="xs"
                  variant="danger"
                  onClick={() => {
                    useAppStore.getState().resetSettings();
                    setConfirmReset(false);
                    toast({ title: 'Settings reset to defaults', tone: 'success' });
                  }}
                >
                  Reset
                </Button>
              </span>
            ) : (
              <Button size="sm" variant="ghost" onClick={() => setConfirmReset(true)}>
                Reset all settings
              </Button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
