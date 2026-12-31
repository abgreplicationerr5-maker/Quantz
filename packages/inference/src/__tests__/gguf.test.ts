import { describe, expect, it } from 'vitest';
import {
  detectQuantization,
  estimateRequirements,
  formatQuantLabel,
  isGgufFilename,
  isMmproj,
  isSplitGguf,
  modelDisplayName,
  parseParameterCount,
  quantRank,
  sortGgufFiles,
  suggestContextSize,
} from '../gguf';
import type { GgufFile } from '../types';

function gguf(partial: Partial<GgufFile> & { filename: string }): GgufFile {
  return {
    sizeBytes: 4 * 1024 * 1024 * 1024,
    split: false,
    mmproj: false,
    downloadUrl: `https://huggingface.co/test/repo/resolve/main/${partial.filename}`,
    ...partial,
  };
}

describe('detectQuantization', () => {
  it.each([
    ['qwen2.5-coder-1.5b-instruct-q4_k_m.gguf', 'Q4_K_M'],
    ['qwen2.5-coder-7b-instruct-q8_0.gguf', 'Q8_0'],
    ['qwen2.5-coder-3b-instruct-q2_k.gguf', 'Q2_K'],
    ['qwen2.5-coder-3b-instruct-fp16.gguf', 'F16'],
    ['DeepSeek-Coder-V2-Lite-Instruct-IQ2_M.gguf', 'IQ2_M'],
    ['deepseek-coder-6.7b-instruct.Q4_K_M.gguf', 'Q4_K_M'],
    ['starcoder2-7b-Q4_K_M.gguf', 'Q4_K_M'],
    ['granite-8b-code-instruct.Q4_K_M.gguf', 'Q4_K_M'],
    ['Devstral-Small-2507-BF16.gguf', 'BF16'],
    ['model-Q3_K_L.gguf', 'Q3_K_L'],
    ['model-IQ4_XS.gguf', 'IQ4_XS'],
    ['model-MXFP4_MOE.gguf', 'MXFP4'],
    ['model-f16.gguf', 'F16'],
    ['subdir/model-Q5_K_S.gguf', 'Q5_K_S'],
  ])('%s -> %s', (filename, quant) => {
    expect(detectQuantization(filename)).toBe(quant);
  });

  it('does not read Qwen version numbers as quantizations', () => {
    // "qwen2.5" contains no quantization token; a model with no quant tag returns undefined.
    expect(detectQuantization('qwen2.5-coder-7b-instruct.gguf')).toBeUndefined();
  });

  it('formats labels', () => {
    expect(formatQuantLabel('Q4_K_M')).toBe('Q4 K M');
    expect(formatQuantLabel(undefined)).toBe('Unknown quantization');
  });
});

describe('filename helpers', () => {
  it('detects split shards', () => {
    expect(isSplitGguf('qwen2.5-coder-7b-instruct-q4_k_m-00001-of-00002.gguf')).toBe(true);
    expect(isSplitGguf('qwen2.5-coder-7b-instruct-q4_k_m.gguf')).toBe(false);
  });

  it('detects multimodal projectors', () => {
    expect(isMmproj('mmproj-Devstral-Small-2-24B-Instruct-2512-F16.gguf')).toBe(true);
    expect(isMmproj('sub/mmproj-model.gguf')).toBe(true);
    expect(isMmproj('model-Q4_K_M.gguf')).toBe(false);
  });

  it('detects gguf extensions case-insensitively', () => {
    expect(isGgufFilename('model.GGUF')).toBe(true);
    expect(isGgufFilename('model.safetensors')).toBe(false);
  });
});

describe('parseParameterCount', () => {
  it.each([
    ['Qwen/Qwen2.5-Coder-1.5B-Instruct-GGUF', 1.5, '1.5B'],
    ['Qwen/Qwen2.5-Coder-7B-Instruct-GGUF', 7, '7B'],
    ['TheBloke/deepseek-coder-6.7B-instruct-GGUF', 6.7, '6.7B'],
    ['second-state/StarCoder2-15B-GGUF', 15, '15B'],
    ['ibm-granite/granite-8b-code-instruct-4k-GGUF', 8, '8B'],
    ['granite-20b-code-instruct-Q4_K_M.gguf', 20, '20B'],
  ])('%s -> %sB', (text, billion, label) => {
    const info = parseParameterCount(text);
    expect(info.parametersBillion).toBe(billion);
    expect(info.label).toBe(label);
  });

  it('parses MoE total and active parameters', () => {
    const info = parseParameterCount('unsloth/Qwen3-Coder-30B-A3B-Instruct-GGUF');
    expect(info.parametersBillion).toBe(30);
    expect(info.activeBillion).toBe(3);
    expect(info.label).toBe('30B (3B active)');
  });

  it('returns undefined when no parameter count is present', () => {
    expect(parseParameterCount('some-org/mystery-model-GGUF').parametersBillion).toBeUndefined();
  });
});

describe('model display names', () => {
  it('builds a readable name with quantization', () => {
    expect(modelDisplayName('Qwen/Qwen2.5-Coder-7B-Instruct-GGUF', 'qwen2.5-coder-7b-instruct-q4_k_m.gguf')).toBe(
      'Qwen2.5 Coder 7B Instruct · Q4_K_M',
    );
  });

  it('adds parameter labels for quantizer repos', () => {
    const name = modelDisplayName('bartowski/Qwen2.5-Coder-7B-Instruct-GGUF', 'Qwen2.5-Coder-7B-Instruct-Q4_K_M.gguf');
    expect(name).toContain('Q4_K_M');
    expect(name).toContain('7B');
  });
});

describe('sortGgufFiles', () => {
  it('puts single-file models in quantization preference order and mmproj/split last', () => {
    const sorted = sortGgufFiles([
      gguf({ filename: 'a-Q8_0.gguf', quantization: 'Q8_0' }),
      gguf({ filename: 'a-mmproj-F16.gguf', quantization: 'F16', mmproj: true }),
      gguf({ filename: 'a-Q4_K_M-00001-of-00002.gguf', quantization: 'Q4_K_M', split: true }),
      gguf({ filename: 'a-Q4_K_M.gguf', quantization: 'Q4_K_M' }),
      gguf({ filename: 'a-Q2_K.gguf', quantization: 'Q2_K' }),
    ]);
    expect(sorted.map((f) => f.filename)).toEqual([
      'a-Q4_K_M.gguf',
      'a-Q8_0.gguf',
      'a-Q2_K.gguf',
      'a-Q4_K_M-00001-of-00002.gguf',
      'a-mmproj-F16.gguf',
    ]);
  });

  it('ranks Q4_K_M ahead of Q8_0 and unknown last', () => {
    expect(quantRank('Q4_K_M')).toBeLessThan(quantRank('Q8_0'));
    expect(quantRank(undefined)).toBeGreaterThan(quantRank('F32'));
  });
});

describe('estimateRequirements', () => {
  it('estimates memory from weights, KV cache and overhead', () => {
    const est = estimateRequirements({ sizeBytes: 4466 * 1024 * 1024, parametersBillion: 7 }, { contextSize: 8192 });
    // 7B * 8192 bytes/token = 57344 bytes/token * 8192 tokens = 448 MB
    expect(est.kvCacheMb).toBe(448);
    expect(est.weightsMb).toBe(4466);
    expect(est.estimatedRamMb).toBe(4466 + 448 + 256 + 512);
    expect(est.estimatedVramMb).toBe(4466 + 448 + 512);
    expect(est.usedFallbackParams).toBe(false);
  });

  it('scales KV cache with parameters and context', () => {
    const small = estimateRequirements({ sizeBytes: 1024 ** 3, parametersBillion: 1.5 }, { contextSize: 32768 });
    const large = estimateRequirements({ sizeBytes: 1024 ** 3, parametersBillion: 14 }, { contextSize: 32768 });
    expect(large.kvCacheMb).toBeGreaterThan(small.kvCacheMb * 8);
  });

  it('uses a fallback footprint when parameters are unknown', () => {
    const est = estimateRequirements({ sizeBytes: 1024 ** 3 });
    expect(est.usedFallbackParams).toBe(true);
    expect(est.kvBytesPerToken).toBe(7 * 8192);
  });

  it('suggests the largest standard context that fits a budget', () => {
    const file = { sizeBytes: 4466 * 1024 * 1024, parametersBillion: 7, contextLength: 131072 };
    // 16 GB budget: weights 4466 + overhead 768 = 5234; at 32k ctx KV = 1792 -> 7026 fits; 64k -> 8818 fits; 131072 -> 12722 fits
    expect(suggestContextSize(file, 16 * 1024)).toBe(131072);
    // 6 GB budget: 5234 + KV(8192)=448 -> 5682 fits; 16384 -> 6130 fits? no (6 GB=6144 -> fits barely)
    expect(suggestContextSize(file, 6000)).toBe(8192);
    expect(suggestContextSize(file, 5500)).toBe(4096);
  });
});
