/**
 * AI execution mode definitions.
 *
 * Categories and option names are part of the product contract and must appear exactly as written:
 *   Cloud:  API Key Mode, Cloud Environment, Free API
 *   Local:  Local AI Model
 *
 * Inference location and project execution infrastructure are independent: a cloud workspace can
 * use any inference category, including Local AI Model on a connected worker.
 */
import type { AICategory, AISelection, CloudMode, LocalMode } from '@quantz/shared';

export const CLOUD_MODES: CloudMode[] = ['API Key Mode', 'Cloud Environment', 'Free API'];
export const LOCAL_MODES: LocalMode[] = ['Local AI Model'];

export interface AICategoryInfo {
  id: AICategory;
  label: string;
  hint: string;
}

export const AI_CATEGORIES: AICategoryInfo[] = [
  {
    id: 'cloud',
    label: 'Cloud',
    hint: 'Inference runs on a hosted provider or a connected cloud environment.',
  },
  {
    id: 'local',
    label: 'Local',
    hint: 'Inference runs on weights that you downloaded to a worker, this computer, or this browser.',
  },
];

export interface AIModeInfo<M extends string = string> {
  id: M;
  label: M;
  summary: string;
  detail: string;
  requiresKey: boolean;
  isFree: boolean;
}

export const CLOUD_MODE_INFO: Record<CloudMode, AIModeInfo<CloudMode>> = {
  'API Key Mode': {
    id: 'API Key Mode',
    label: 'API Key Mode',
    summary: 'Bring your own provider key',
    detail:
      'Send requests to a provider you configured with your own API key. Keys stay in the encrypted vault on this device and go only to the provider you select.',
    requiresKey: true,
    isFree: false,
  },
  'Cloud Environment': {
    id: 'Cloud Environment',
    label: 'Cloud Environment',
    summary: 'Use a connected worker or cloud workspace',
    detail:
      'Send inference through a connected Quantz worker or cloud environment, using the provider credentials or models available there.',
    requiresKey: false,
    isFree: false,
  },
  'Free API': {
    id: 'Free API',
    label: 'Free API',
    summary: 'Community-hosted inference without a personal key',
    detail:
      'Use AI Horde, compatible public Gradio Spaces, or a custom anonymous endpoint. No personal key is required. Usage limits apply, and requests are handled by community volunteers or third-party hosts.',
    requiresKey: false,
    isFree: true,
  },
};

export const LOCAL_MODE_INFO: Record<LocalMode, AIModeInfo<LocalMode>> = {
  'Local AI Model': {
    id: 'Local AI Model',
    label: 'Local AI Model',
    summary: 'Run GGUF weights you downloaded',
    detail:
      'Run open-weight models with llama.cpp on the execution machine you choose. No API key is used. By default the model runs on a connected worker; downloads to your own computer always need your confirmation.',
    requiresKey: false,
    isFree: true,
  },
};

/** Cloud is the default category. */
export const DEFAULT_AI_SELECTION: AISelection = {
  category: 'cloud',
  cloudMode: 'API Key Mode',
  localMode: 'Local AI Model',
};

/** Fill in missing fields and reject invalid option names. */
export function normalizeSelection(selection: Partial<AISelection> | null | undefined): AISelection {
  const category: AICategory = selection?.category === 'local' ? 'local' : 'cloud';
  const cloudMode = CLOUD_MODES.includes(selection?.cloudMode as CloudMode)
    ? (selection!.cloudMode as CloudMode)
    : DEFAULT_AI_SELECTION.cloudMode;
  const localMode: LocalMode = 'Local AI Model';
  return { category, cloudMode, localMode };
}

export function getOptionsForCategory(category: AICategory): string[] {
  return category === 'local' ? [...LOCAL_MODES] : [...CLOUD_MODES];
}

export function getSelectedMode(selection: AISelection): CloudMode | LocalMode {
  return selection.category === 'local' ? selection.localMode : selection.cloudMode;
}

/** Short label for the composer mode dropdown, e.g. "Agent · Cloud · API Key Mode". */
export function selectionLabel(selection: AISelection): string {
  const category = selection.category === 'local' ? 'Local' : 'Cloud';
  return `${category} · ${getSelectedMode(selection)}`;
}

export function isFreeSelection(selection: AISelection): boolean {
  return selection.category === 'cloud' && selection.cloudMode === 'Free API';
}

export function isLocalSelection(selection: AISelection): boolean {
  return selection.category === 'local';
}

/** True when the selection uses the user's own API key. */
export function usesApiKey(selection: AISelection): boolean {
  return selection.category === 'cloud' && selection.cloudMode === 'API Key Mode';
}

/**
 * The Free API mode may send code to community or third-party infrastructure.
 * The UI must show this notice before the first Free API request in a workspace.
 */
export const FREE_API_PRIVACY_NOTICE =
  'Free API mode sends the content of your request to community-hosted or third-party inference services. Quantz only includes files and context that you reference or that the agent explicitly requests. Entire repositories are never sent automatically.';
