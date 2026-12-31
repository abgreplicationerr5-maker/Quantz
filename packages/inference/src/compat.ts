/** Hardware compatibility checks and file ranking for GGUF models. */
import { estimateRequirements, quantRank, type EstimateOptions } from './gguf';
import type {
  CompatibilityLevel,
  CompatibilityResult,
  GgufFile,
  GgufFileWithCompat,
  MachineResources,
} from './types';

export const DEFAULT_CONTEXT_SIZE = 8192;

function est(file: GgufFile, opts: EstimateOptions) {
  return estimateRequirements(file, { contextSize: opts.contextSize ?? DEFAULT_CONTEXT_SIZE, ...opts });
}

/**
 * Compare a GGUF file against machine resources.
 *
 * Levels:
 *  - excellent: fits in system RAM with at least ~45% headroom (or fully on GPU).
 *  - good: fits with headroom.
 *  - tight: fits only by using most of the machine's memory (or partial GPU offload).
 *  - too-large: exceeds both RAM and VRAM, or does not fit in free storage.
 *  - unknown: machine resources were not supplied.
 */
export function checkCompatibility(
  file: GgufFile,
  machine: MachineResources,
  opts: EstimateOptions = {},
): CompatibilityResult {
  const e = est(file, opts);
  const messages: string[] = [];
  const warnings: string[] = [];
  const base = {
    estimatedRamMb: e.estimatedRamMb,
    estimatedVramMb: e.estimatedVramMb,
    recommendedContextSize: e.contextSize,
  };

  const totalMemMb = machine.totalMemMb && machine.totalMemMb > 0 ? machine.totalMemMb : undefined;
  const vramMb = machine.vramMb && machine.vramMb > 0 ? machine.vramMb : undefined;
  const storageFreeMb = machine.storageFreeMb && machine.storageFreeMb >= 0 ? machine.storageFreeMb : undefined;
  const storageTotalMb = machine.storageTotalMb && machine.storageTotalMb > 0 ? machine.storageTotalMb : undefined;

  let fitsStorage: boolean | undefined;
  const modelMb = file.sizeBytes / (1024 * 1024);
  if (storageFreeMb !== undefined) {
    fitsStorage = storageFreeMb >= modelMb * 1.05;
    if (!fitsStorage) {
      messages.push(
        `Needs about ${Math.ceil(modelMb)} MB free storage; ${Math.floor(storageFreeMb)} MB is available.`,
      );
      return {
        ...base,
        level: 'too-large',
        fitsRam: false,
        fitsVram: false,
        fitsStorage: false,
        messages,
        warnings,
      };
    }
  } else if (storageTotalMb !== undefined) {
    fitsStorage = storageTotalMb >= modelMb * 1.05;
    if (!fitsStorage) {
      messages.push(`Model (${Math.ceil(modelMb)} MB) is larger than the total disk (${Math.floor(storageTotalMb)} MB).`);
      return { ...base, level: 'too-large', fitsRam: false, fitsVram: false, fitsStorage: false, messages, warnings };
    }
  }

  if (totalMemMb === undefined && vramMb === undefined) {
    messages.push('Machine memory was not reported, so compatibility cannot be checked.');
    return { ...base, level: 'unknown', fitsRam: false, fitsVram: false, fitsStorage, messages, warnings };
  }

  const gpuFits = vramMb !== undefined && vramMb >= e.estimatedVramMb;
  const ramFits = totalMemMb !== undefined && totalMemMb >= e.estimatedRamMb;

  if (!gpuFits && !ramFits) {
    const available = Math.max(totalMemMb ?? 0, vramMb ?? 0);
    messages.push(
      `Needs about ${e.estimatedRamMb} MB RAM or ${e.estimatedVramMb} MB VRAM at ${e.contextSize} tokens of context; the machine has ${available} MB. Try a smaller quantization or lower context.`,
    );
    return { ...base, level: 'too-large', fitsRam: false, fitsVram: false, fitsStorage, messages, warnings };
  }

  let level: CompatibilityLevel;
  if (gpuFits && vramMb !== undefined) {
    const gpuRatio = e.estimatedVramMb / vramMb;
    level = gpuRatio <= 0.7 ? 'excellent' : gpuRatio <= 0.9 ? 'good' : 'tight';
    messages.push(
      `Fits in ${Math.round(vramMb)} MB VRAM at ${e.contextSize} tokens of context (about ${e.estimatedVramMb} MB estimated).`,
    );
    if (totalMemMb === undefined || !ramFits) {
      warnings.push('Fully offloaded to the GPU; keep other GPU workloads closed.');
    }
  } else if (totalMemMb !== undefined) {
    const ratio = e.estimatedRamMb / totalMemMb;
    level = ratio <= 0.55 ? 'excellent' : ratio <= 0.8 ? 'good' : 'tight';
    messages.push(
      `Runs on CPU in ${Math.round(totalMemMb)} MB RAM at ${e.contextSize} tokens of context (about ${e.estimatedRamMb} MB estimated).`,
    );
    if (vramMb !== undefined) {
      messages.push('Not enough VRAM for full GPU offload. llama.cpp can offload part of the layers.');
    } else {
      messages.push('No GPU was reported. Inference runs on the CPU and is slower.');
    }
    if (level === 'tight') {
      warnings.push('Uses most of the machine memory. Close other applications or reduce the context size.');
    }
    if (machine.freeMemMb !== undefined && machine.freeMemMb < e.estimatedRamMb) {
      warnings.push(
        `Only ${Math.floor(machine.freeMemMb)} MB of RAM is free right now. About ${e.estimatedRamMb} MB is needed.`,
      );
    }
  } else {
    // Only VRAM was reported and it fits.
    level = 'good';
    messages.push(`Fits in ${Math.round(vramMb ?? 0)} MB VRAM at ${e.contextSize} tokens of context.`);
  }

  if (e.usedFallbackParams) {
    warnings.push('Parameter count was not found in the model name; the memory estimate assumes a 7B-class model.');
  }
  if (file.split) {
    warnings.push('This is a split GGUF shard. Download all shards of the split instead of this file alone.');
  }
  if (file.mmproj) {
    warnings.push('This is a multimodal projector file, not a standalone language model.');
  }

  return { ...base, level, fitsRam: ramFits, fitsVram: gpuFits, fitsStorage, messages, warnings };
}

/** Rank GGUF files for a machine: usable files first, then compatibility, preferred quantization, and size. */
export function rankGgufFiles(
  files: GgufFile[],
  machine: MachineResources,
  opts: EstimateOptions = {},
): GgufFileWithCompat[] {
  const levelScore: Record<CompatibilityLevel, number> = {
    excellent: 0,
    good: 1,
    tight: 2,
    unknown: 3,
    'too-large': 4,
  };
  return files
    .filter((f) => !f.split && !f.mmproj)
    .map((file) => {
      const estimate = est(file, opts);
      const compatibility = checkCompatibility(file, machine, opts);
      return { file, compatibility, estimate };
    })
    .sort((a, b) => {
      const l = levelScore[a.compatibility.level] - levelScore[b.compatibility.level];
      if (l !== 0) return l;
      const q = quantRank(a.file.quantization) - quantRank(b.file.quantization);
      if (q !== 0) return q;
      return a.file.sizeBytes - b.file.sizeBytes;
    });
}

/**
 * Pick the best single-file GGUF for a machine. Prefers the highest-quality quantization that fits
 * comfortably (excellent/good). Only falls back to "tight" models when nothing fits comfortably.
 * Returns null when nothing fits.
 */
export function selectDefaultFile(
  files: GgufFile[],
  machine: MachineResources,
  opts: EstimateOptions = {},
): GgufFileWithCompat | null {
  const ranked = rankGgufFiles(files, machine, opts);
  if (ranked.length === 0) return null;
  // Without machine data, fall back to the preferred quantization.
  if (ranked.every((r) => r.compatibility.level === 'unknown')) return ranked[0];
  const byQuality = (a: GgufFileWithCompat, b: GgufFileWithCompat) =>
    quantRank(a.file.quantization) - quantRank(b.file.quantization) || a.file.sizeBytes - b.file.sizeBytes;
  const comfortable = ranked.filter((r) => r.compatibility.level === 'excellent' || r.compatibility.level === 'good');
  if (comfortable.length > 0) return comfortable.sort(byQuality)[0];
  const tight = ranked.filter((r) => r.compatibility.level === 'tight');
  if (tight.length > 0) return tight.sort(byQuality)[0];
  return null;
}

/** Total download size of a single-file model. Split shards return the sum of all shards if provided. */
export function usableGgufFiles(files: GgufFile[]): GgufFile[] {
  return files.filter((f) => !f.split && !f.mmproj);
}
