/**
 * Capability registry helpers.
 *
 * Rules:
 *  - Facts reported by a provider /models endpoint are tagged source: 'provider'.
 *  - Facts inferred from a model family name are tagged source: 'inferred'.
 *  - Pricing is only ever taken from provider payloads. Nothing is invented.
 */

import type { ModelCapabilities, ModelInfo, ProviderId } from '@quantz/shared';

export function prettyModelName(id: string): string {
  const parts = id.split('/').filter(Boolean);
  return parts.length ? parts[parts.length - 1] : id;
}

export function formatContext(tokens: number | undefined): string | undefined {
  if (!tokens || tokens <= 0) return undefined;
  if (tokens >= 1_000_000) {
    const m = tokens / 1_000_000;
    return `${m >= 10 ? Math.round(m) : Number(m.toFixed(1))}M`;
  }
  // Round decimal values use 1000 (128000 -> 128K); powers of two use 1024 (131072 -> 128K).
  const k = tokens % 1000 === 0 ? tokens / 1000 : tokens / 1024;
  return `${k >= 100 ? Math.round(k) : Number(k.toFixed(1))}K`;
}

export interface InferredCapabilities {
  tools: boolean;
  vision: boolean;
  reasoning: boolean;
  contextWindow?: number;
}

/**
 * Conservative family-level inference. Only well-known families get a context window.
 * Everything here is reported with source: 'inferred' so the UI can label it honestly.
 */
export function inferFamilyCapabilities(id: string): InferredCapabilities {
  const s = id.toLowerCase();
  const cap: InferredCapabilities = { tools: false, vision: false, reasoning: false };

  const nonChat = /(embed|embedding|whisper|tts|dall-e|moderation|rerank|guard|speech|transcribe|stable-diffusion|flux|sdxl|clip\b|bge-|e5-|sentence-transformers|text-embedding)/.test(s);
  if (nonChat) return cap;

  const has = (re: RegExp) => re.test(s);

  // OpenAI families
  if (has(/(^|\/)(o1|o3|o4)(-|\b|$)/)) {
    cap.tools = true;
    cap.reasoning = true;
    cap.vision = has(/(^|\/)(o3|o4)(-|\b|$)/);
    cap.contextWindow = 200000;
  }
  if (has(/gpt-4o|chatgpt-4o/)) {
    cap.tools = true;
    cap.vision = true;
    cap.contextWindow = 128000;
  }
  if (has(/gpt-4\.1/)) {
    cap.tools = true;
    cap.vision = true;
    cap.contextWindow = 1047576;
  }
  if (has(/gpt-4\.5/)) {
    cap.tools = true;
    cap.vision = true;
    cap.contextWindow = 128000;
  }
  if (has(/gpt-5/)) {
    cap.tools = true;
    cap.vision = true;
    cap.reasoning = true;
    cap.contextWindow = 400000;
  }
  if (has(/gpt-4-turbo/)) {
    cap.tools = true;
    cap.vision = true;
    cap.contextWindow = 128000;
  }
  if (has(/gpt-3\.5-turbo/)) {
    cap.tools = true;
    cap.contextWindow = 16385;
  }
  if (has(/^gpt-4(-|$)/) || /\/gpt-4(-|$)/.test(s)) {
    if (!cap.tools) cap.tools = true;
    if (!cap.contextWindow) cap.contextWindow = 8192;
  }

  // Anthropic
  if (has(/claude/)) {
    cap.tools = true;
    cap.vision = true;
    if (!cap.contextWindow) cap.contextWindow = 200000;
    if (has(/claude-3[-.]?7|claude-(sonnet|opus|haiku)-4|claude-4/)) cap.reasoning = true;
  }

  // Google Gemini
  if (has(/gemini/)) {
    cap.tools = true;
    cap.vision = true;
    if (has(/gemini-1\.5-pro/)) cap.contextWindow = 2000000;
    else if (has(/gemini-1\.5-flash/)) cap.contextWindow = 1000000;
    else if (has(/gemini-(2|3)/)) cap.contextWindow = 1048576;
    if (has(/gemini-2\.5|gemini-3|thinking/)) cap.reasoning = true;
  }

  // DeepSeek
  if (has(/deepseek-r1|deepseek-reasoner/)) {
    cap.reasoning = true;
    cap.contextWindow = 131072;
  } else if (has(/deepseek-(v3|chat|coder)/)) {
    cap.tools = true;
    cap.contextWindow = 131072;
  }

  // Qwen
  if (has(/qwen/)) {
    if (has(/instruct|coder|qwen3|qwen2\.5|qwen2/)) cap.tools = true;
    if (has(/vl|omni/)) cap.vision = true;
    if (has(/qwq|thinking|qwen3/)) cap.reasoning = true;
    if (has(/qwen2\.5-coder/)) cap.contextWindow = 32768;
    else if (has(/qwen3/)) cap.contextWindow = 131072;
  }

  // Meta Llama
  if (has(/llama-?3\.[123]|llama-4|llama3\.1|llama3\.2/)) {
    cap.tools = true;
    cap.contextWindow = 131072;
    if (has(/llama-4|llama-3\.2.*vision|vision/)) cap.vision = true;
  }

  // Mistral
  if (has(/mistral|mixtral|magistral|devstral|codestral|pixtral/)) {
    cap.tools = true;
    if (has(/pixtral/)) cap.vision = true;
    if (has(/magistral/)) cap.reasoning = true;
    if (has(/mistral-large|mistral-medium|devstral|magistral/)) cap.contextWindow = 131072;
  }

  // xAI Grok
  if (has(/grok/)) {
    cap.tools = true;
    if (has(/grok-(2-vision|3|4)/)) cap.vision = true;
    if (has(/grok-(3-mini|4)/)) cap.reasoning = true;
  }

  // Cohere Command
  if (has(/command/)) {
    cap.tools = true;
    if (has(/vision|aya/)) cap.vision = true;
    if (has(/reasoning|thinking/)) cap.reasoning = true;
  }

  // Gemma 3 is multimodal; Granite models support tool calling.
  if (has(/gemma-?3/)) {
    cap.vision = true;
  }
  if (has(/granite/)) {
    cap.tools = true;
  }

  return cap;
}

export interface ModelDraft {
  id: string;
  name?: string;
  description?: string;
  deprecated?: boolean;
  /** Facts reported by the provider. Keep undefined when the provider does not report them. */
  provider?: {
    contextWindow?: number;
    maxOutputTokens?: number;
    tools?: boolean;
    vision?: boolean;
    reasoning?: boolean;
    jsonMode?: boolean;
    inputCostPerMTok?: number;
    outputCostPerMTok?: number;
  };
  raw?: unknown;
}

export function buildModel(provider: ProviderId, draft: ModelDraft): ModelInfo {
  const p = draft.provider ?? {};
  const factKeys: Array<keyof NonNullable<ModelDraft['provider']>> = [
    'contextWindow', 'maxOutputTokens', 'tools', 'vision', 'reasoning', 'jsonMode', 'inputCostPerMTok', 'outputCostPerMTok',
  ];
  const hasProviderFact = factKeys.some((key) => p[key] !== undefined);
  const inferred = inferFamilyCapabilities(draft.id);
  // Combine the family name with the display name for slightly better inference on obscure ids.
  const inferredFromName = draft.name && draft.name !== prettyModelName(draft.id) ? inferFamilyCapabilities(draft.name) : null;

  const pick = <K extends keyof InferredCapabilities>(key: K): InferredCapabilities[K] =>
    (inferred[key] as InferredCapabilities[K]) || (inferredFromName ? (inferredFromName[key] as InferredCapabilities[K]) : (false as InferredCapabilities[K]));

  const contextWindow = p.contextWindow ?? inferred.contextWindow ?? inferredFromName?.contextWindow;
  const tools = p.tools ?? pick('tools');
  const vision = p.vision ?? pick('vision');
  const reasoning = p.reasoning ?? pick('reasoning');

  const capabilities: ModelCapabilities = {
    contextWindow,
    maxOutputTokens: p.maxOutputTokens,
    tools,
    vision,
    streaming: true,
    reasoning,
    jsonMode: p.jsonMode,
    inputCostPerMTok: p.inputCostPerMTok,
    outputCostPerMTok: p.outputCostPerMTok,
    source: hasProviderFact ? 'provider' : (tools || vision || reasoning || contextWindow ? 'inferred' : 'unknown'),
  };

  const badges: string[] = [];
  const ctx = formatContext(contextWindow);
  if (ctx) badges.push(ctx);
  if (tools) badges.push('Tools');
  if (vision) badges.push('Vision');
  if (reasoning) badges.push('Reasoning');

  return {
    id: draft.id,
    provider,
    name: draft.name || prettyModelName(draft.id),
    description: draft.description,
    capabilities,
    badges,
    deprecated: draft.deprecated,
    raw: draft.raw,
  };
}

/** USD per token → USD per million tokens, ignoring zero/negative/sentinel values. */
export function perTokenToPerMTok(value: unknown): number | undefined {
  const n = typeof value === 'string' ? Number(value) : typeof value === 'number' ? value : NaN;
  if (!Number.isFinite(n) || n <= 0) return undefined;
  return n * 1_000_000;
}

/** USD per million tokens (already scaled), ignoring zero/negative values. */
export function perMTok(value: unknown): number | undefined {
  const n = typeof value === 'string' ? Number(value) : typeof value === 'number' ? value : NaN;
  if (!Number.isFinite(n) || n <= 0) return undefined;
  return n;
}
