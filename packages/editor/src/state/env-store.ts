import { create } from 'zustand';
import type { SystemInfo } from '@quantz/shared';
import { uid } from '@quantz/shared';
import { lsGet, lsSet } from '../lib/storage';

export type EnvironmentStatus = 'disconnected' | 'connecting' | 'connected' | 'ready' | 'error';

export interface EnvironmentEntry {
  id: string;
  name: string;
  kind: 'direct' | 'relay';
  /** Direct WebSocket address (ws:// or wss://). */
  url?: string;
  /** Direct worker token (workspace-scoped capability). */
  token?: string;
  /** API-paired device id (relay mode). */
  deviceId?: string;
  workspaceId?: string | null;
  local?: boolean;
  status: EnvironmentStatus;
  error?: string;
  info?: SystemInfo;
  addedAt: number;
  lastConnectedAt?: number;
}

export interface TerminalInfo {
  id: string;
  environmentId: string;
  title: string;
  status: 'spawning' | 'open' | 'closed' | 'error';
  shell?: string;
  cwd?: string;
  error?: string;
  createdAt: number;
}

export interface EnvState {
  environments: EnvironmentEntry[];
  activeEnvironmentId: string | null;
  terminals: TerminalInfo[];
  activeTerminalId: string | null;
  timeline: Array<{ id: string; ts: number; kind: 'env' | 'terminal' | 'model' | 'info'; text: string }>;

  addEnvironment(input: Omit<EnvironmentEntry, 'id' | 'status' | 'addedAt'> & { id?: string }): EnvironmentEntry;
  updateEnvironment(id: string, patch: Partial<EnvironmentEntry>): void;
  removeEnvironment(id: string): void;
  setActiveEnvironment(id: string | null): void;

  addTerminal(input: Omit<TerminalInfo, 'id' | 'createdAt'> & { id?: string }): TerminalInfo;
  updateTerminal(id: string, patch: Partial<TerminalInfo>): void;
  removeTerminal(id: string): void;
  setActiveTerminal(id: string | null): void;

  log(kind: 'env' | 'terminal' | 'model' | 'info', text: string): void;
}

const ENV_KEY = 'quantz.environments.v1';

interface StoredEnv {
  environments?: EnvironmentEntry[];
  activeEnvironmentId?: string | null;
}

function loadEnv(): StoredEnv {
  return typeof localStorage !== 'undefined' ? lsGet<StoredEnv>(ENV_KEY, {}) : {};
}

function persistEnvs(state: EnvState) {
  lsSet(ENV_KEY, {
    environments: state.environments.map((e) => ({ ...e, status: e.status === 'ready' || e.status === 'connected' ? 'disconnected' : e.status, info: undefined, error: undefined })),
    activeEnvironmentId: state.activeEnvironmentId,
  } satisfies StoredEnv);
}

export const useEnvStore = create<EnvState>((set, get) => {
  const stored = typeof localStorage !== 'undefined' ? loadEnv() : {};
  return {
    environments: stored.environments ?? [],
    activeEnvironmentId: stored.activeEnvironmentId ?? null,
    terminals: [],
    activeTerminalId: null,
    timeline: [],

    addEnvironment(input) {
      const env: EnvironmentEntry = {
        ...input,
        id: input.id ?? uid('env'),
        status: 'disconnected' as EnvironmentStatus,
        addedAt: Date.now(),
      };
      set((s) => ({ environments: [...s.environments.filter((e) => e.id !== env.id), env] }));
      persistEnvs(get());
      return env;
    },
    updateEnvironment(id, patch) {
      set((s) => ({
        environments: s.environments.map((e) => (e.id === id ? { ...e, ...patch } : e)),
        activeEnvironmentId: patch.status === 'ready' && !s.activeEnvironmentId ? id : s.activeEnvironmentId,
      }));
      persistEnvs(get());
    },
    removeEnvironment(id) {
      set((s) => {
        const environments = s.environments.filter((e) => e.id !== id);
        const activeEnvironmentId = s.activeEnvironmentId === id ? environments[0]?.id ?? null : s.activeEnvironmentId;
        return {
          environments,
          activeEnvironmentId,
          terminals: s.terminals.filter((t) => t.environmentId !== id),
        };
      });
      persistEnvs(get());
    },
    setActiveEnvironment(id) {
      set({ activeEnvironmentId: id });
      persistEnvs(get());
    },

    addTerminal(input) {
      const terminal: TerminalInfo = { ...input, id: input.id ?? uid('term'), createdAt: Date.now() };
      set((s) => ({ terminals: [...s.terminals, terminal], activeTerminalId: terminal.id }));
      return terminal;
    },
    updateTerminal(id, patch) {
      set((s) => ({ terminals: s.terminals.map((t) => (t.id === id ? { ...t, ...patch } : t)) }));
    },
    removeTerminal(id) {
      set((s) => {
        const terminals = s.terminals.filter((t) => t.id !== id);
        const activeTerminalId = s.activeTerminalId === id ? terminals[terminals.length - 1]?.id ?? null : s.activeTerminalId;
        return { terminals, activeTerminalId };
      });
    },
    setActiveTerminal(id) {
      set({ activeTerminalId: id });
    },

    log(kind, text) {
      set((s) => ({ timeline: [...s.timeline.slice(-199), { id: uid('tl'), ts: Date.now(), kind, text }] }));
    },
  };
});

export function activeEnvironment(): EnvironmentEntry | null {
  const s = useEnvStore.getState();
  return s.environments.find((e) => e.id === s.activeEnvironmentId) ?? null;
}
