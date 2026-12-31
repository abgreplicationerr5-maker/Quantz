/** Pure GGUF filename parsing, sizing and hardware estimates. No network access. */
import type { GgufFile, HardwareEstimate } from './types';

const MIB = 1024 * 1024;

/**
 * Quantization labels ordered from most common default to least preferred.
 * Order matters: more specific patterns must come first.
 */
const QUANT_PATTERNS: Array<[RegExp, string]> = [
  [/iq1_s/, 'IQ1_S'],
  [/iq1_m/, 'IQ1_M'],
  [/iq2_xxs/, 'IQ2_XXS'],
  [/iq2_xs/, 'IQ2_XS'],
  [/iq2_s/, 'IQ2_S'],
  [/iq2_m/, 'IQ2_M'],
  [/iq3_xxs/, 'IQ3_XXS'],
  [/iq3_xs/, 'IQ3_XS'],
  [/iq3_s/, 'IQ3_S'],
  [/iq3_m/, 'IQ3_M'],
  [/iq4_xs/, 'IQ4_XS'],
  [/iq4_nl/, 'IQ4_NL'],
  [/mxfp4/, 'MXFP4'],
  [/q2_k_s/, 'Q2_K_S'],
  [/q2_k_l/, 'Q2_K_L'],
  [/q2_k/, 'Q2_K'],
  [/q3_k_s/, 'Q3_K_S'],
  [/q3_k_m/, 'Q3_K_M'],
  [/q3_k_l/, 'Q3_K_L'],
  [/q3_k((?![a-z0-9])|$)/, 'Q3_K'],
  [/q4_k_s/, 'Q4_K_S'],
  [/q4_k_m/, 'Q4_K_M'],
  [/q4_k_l/, 'Q4_K_L'],
  [/q4_k((?![a-z0-9])|$)/, 'Q4_K'],
  [/q4_0/, 'Q4_0'],
  [/q4_1/, 'Q4_1'],
  [/q5_k_s/, 'Q5_K_S'],
  [/q5_k_m/, 'Q5_K_M'],
  [/q5_k((?![a-z0-9])|$)/, 'Q5_K'],
  [/q5_0/, 'Q5_0'],
  [/q5_1/, 'Q5_1'],
  [/q6_k/, 'Q6_K'],
  [/q8_0/, 'Q8_0'],
  [/bf16/, 'BF16'],
  [/fp16/, 'F16'],
  [/fp32/, 'F32'],
  [/f16/, 'F16'],
  [/f32/, 'F32'],
];

/** Preference order used when picking a default file. */
export const QUANT_PREFERENCE: string[] = [
  'Q4_K_M',
  'Q5_K_M',
  'Q4_K_S',
  'Q4_0',
  'Q4_1',
  'Q3_K_M',
  'Q5_0',
  'Q5_K_S',
  'Q6_K',
  'Q8_0',
  'Q3_K_L',
  'Q3_K_S',
  'IQ4_XS',
  'IQ4_NL',
  'Q2_K',
  'IQ3_M',
  'IQ3_S',
  'IQ3_XS',
  'IQ2_M',
  'IQ2_S',
  'IQ2_XS',
  'IQ2_XXS',
  'IQ1_M',
  'IQ1_S',
  'BF16',
  'F16',
  'F32',
  'Q4_K',
  'Q5_K',
  'Q3_K',
  'MXFP4',
];

/** Detect the quantization label from a GGUF filename, or undefined when none is present. */
export function detectQuantization(filename: string): string | undefined {
  const base = filename.toLowerCase().split('/').pop() ?? filename.toLowerCase();
  // Strip the extension so ".gguf" contents cannot interfere.
  const stem = base.replace(/\.gguf$/i, '');
  for (const [re, label] of QUANT_PATTERNS) {
    if (re.test(stem)) return label;
  }
  return undefined;
}

/** Split GGUF shards look like `name-00001-of-00004.gguf`. */
export function isSplitGguf(filename: string): boolean {
  return /-\d{5}-of-\d{5}\.gguf$/i.test(filename.trim());
}

/** Multimodal projector files (`mmproj-*.gguf`) are not standalone language models. */
export function isMmproj(filename: string): boolean {
  const base = filename.split('/').pop() ?? filename;
  return /^mmproj/i.test(base);
}

export function isGgufFilename(filename: string): boolean {
  return /\.gguf$/i.test(filename.trim());
}

export interface ParameterInfo {
  parametersBillion?: number;
  activeBillion?: number;
  label?: string;
}

/**
 * Parse a parameter count from a repo id or filename.
 * Handles `7B`, `1.5B`, `30B-A3B` (MoE total + active), `granite-8b-code`, etc.
 * Avoids matching `A3B` active counts as the total.
 */
export function parseParameterCount(text: string): ParameterInfo {
  const cleaned = (text.split('/').pop() ?? text).toLowerCase();
  const re = /(?<![a-z0-9.])(\d+(?:\.\d+)?)\s*b(?:[-_ ]?a\s*(\d+(?:\.\d+)?)\s*b)?(?![a-z0-9])/gi;
  let fallback: ParameterInfo = {};
  let match: RegExpExecArray | null;
  while ((match = re.exec(cleaned)) !== null) {
    // Skip `A3B` style tokens explicitly (lookbehind already prevents most).
    const before = cleaned.slice(Math.max(0, match.index - 2), match.index);
    if (/a\s*$/i.test(before)) continue;
    const total = Number(match[1]);
    if (!Number.isFinite(total) || total <= 0) continue;
    // Ignore implausible values produced by unrelated tokens (e.g. "q8_0" has no B).
    if (total > 2000) continue;
    const active = match[2] ? Number(match[2]) : undefined;
    const info: ParameterInfo = {
      parametersBillion: total,
      ...(active && Number.isFinite(active) ? { activeBillion: active } : {}),
      label: active && Number.isFinite(active) ? `${total}B (${active}B active)` : `${total}B`,
    };
    // Prefer a match carrying an explicit active count; otherwise remember the first.
    if (info.activeBillion) return info;
    if (!fallback.parametersBillion) fallback = info;
  }
  return fallback;
}

/** Human-friendly model name from a repo id and GGUF filename. */
export function modelDisplayName(repoId: string, filename?: string): string {
  const repoName = repoId.split('/').pop() ?? repoId;
  if (!filename) return repoName.replace(/[-_]+/g, ' ').replace(/\bgguf\b/i, '').trim();
  const quant = detectQuantization(filename);
  const info = parseParameterCount(filename);
  let label = repoName.replace(/-GGUF$/i, '').replace(/[-_]+/g, ' ').trim();
  const lower = label.toLowerCase();
  // Add the parameter label when the repo name does not mention it (quantizer repos).
  if (info.label && !new RegExp(`\\b${info.parametersBillion}b\\b`, 'i').test(label)) {
    label = `${label} ${info.label}`;
  }
  if (quant && !lower.includes(quant.toLowerCase())) label = `${label} · ${quant}`;
  return label;
}

/** Normalized quantization rank (lower is more preferred). Unknown labels sort last. */
export function quantRank(quant?: string): number {
  if (!quant) return 999;
  const idx = QUANT_PREFERENCE.indexOf(quant);
  return idx === -1 ? 900 : idx;
}

/** Sort GGUF files: usable single-file models in quantization preference order, then size. */
export function sortGgufFiles(files: GgufFile[]): GgufFile[] {
  return [...files].sort((a, b) => {
    if (a.mmproj !== b.mmproj) return a.mmproj ? 1 : -1;
    if (a.split !== b.split) return a.split ? 1 : -1;
    const q = quantRank(a.quantization) - quantRank(b.quantization);
    if (q !== 0) return q;
    return a.sizeBytes - b.sizeBytes;
  });
}

export interface EstimateOptions {
  /** Context size to reserve KV cache for. Defaults to 8192. */
  contextSize?: number;
  /** Override KV cache bytes per token (useful when GGUF metadata supplies real values). */
  kvBytesPerToken?: number;
  /** Bytes per token multiplier guess relative to parameters. Defaults to 8192 bytes per billion params. */
  kvBytesPerBillionParams?: number;
}

export interface EstimateBreakdown extends HardwareEstimate {
  kvBytesPerToken: number;
  usedFallbackParams: boolean;
}

const RUNTIME_OVERHEAD_MB = 256;
const COMPUTE_BUFFER_MB = 512;

/**
 * Heuristic memory estimate for a GGUF file.
 *
 * - Weights = file size.
 * - KV cache per token is estimated at ~8 KB per billion parameters for f16 KV (GQA-class models).
 * - Compute buffer 512 MB + runtime overhead 256 MB are added on top.
 *
 * These are planning estimates, not measurements. Real usage depends on architecture, KV cache
 * quantization, batch size and how many layers are offloaded.
 */
export function estimateRequirements(
  file: Pick<GgufFile, 'sizeBytes' | 'parametersBillion' | 'parametersLabel'>,
  opts: EstimateOptions = {},
): EstimateBreakdown {
  const contextSize = Math.max(512, Math.floor(opts.contextSize ?? 8192));
  const paramsB = file.parametersBillion && file.parametersBillion > 0 ? file.parametersBillion : undefined;
  const usedFallbackParams = paramsB === undefined;
  // ~8 KB per token per billion parameters; unknown models assume a 7B-class footprint.
  const kvBytesPerToken = Math.max(
    1024,
    Math.round(opts.kvBytesPerToken ?? (paramsB ? paramsB * (opts.kvBytesPerBillionParams ?? 8192) : 7 * 8192)),
  );
  const weightsMb = file.sizeBytes / MIB;
  const kvCacheMb = (kvBytesPerToken * contextSize) / MIB;
  const estimatedRamMb = Math.ceil(weightsMb + kvCacheMb + RUNTIME_OVERHEAD_MB + COMPUTE_BUFFER_MB);
  const estimatedVramMb = Math.ceil(weightsMb + kvCacheMb + COMPUTE_BUFFER_MB);
  return {
    contextSize,
    weightsMb: Math.ceil(weightsMb),
    kvCacheMb: Math.ceil(kvCacheMb),
    runtimeOverheadMb: RUNTIME_OVERHEAD_MB,
    computeBufferMb: COMPUTE_BUFFER_MB,
    estimatedRamMb,
    estimatedVramMb,
    method: 'heuristic',
    kvBytesPerToken,
    usedFallbackParams,
  };
}

/** Pick a context size that fits a budget. Returns the standard size (8k, 16k, 32k ...) closest under budget. */
export function suggestContextSize(
  file: Pick<GgufFile, 'sizeBytes' | 'parametersBillion' | 'contextLength'>,
  budgetMb: number,
): number {
  const maxModelCtx = file.contextLength ?? 32768;
  const candidates = [131072, 65536, 32768, 16384, 8192, 4096, 2048].filter((c) => c <= maxModelCtx);
  for (const ctx of candidates) {
    const est = estimateRequirements(file, { contextSize: ctx });
    if (est.estimatedRamMb <= budgetMb) return ctx;
  }
  return 2048;
}

export function formatQuantLabel(quant?: string): string {
  if (!quant) return 'Unknown quantization';
  return quant.replace(/_/g, ' ');
}
