import { describe, expect, it } from 'vitest';
import { checkCompatibility, rankGgufFiles, selectDefaultFile, usableGgufFiles } from '../compat';
import { recommendedForMachine, recommendedToFile, RECOMMENDED_MODELS, getRecommendedModel } from '../recommended';
import { createDownloadPlan, describeDownloadPlan } from '../planner';
import type { GgufFile, MachineResources } from '../types';

function makeFile(name: string, quant: string, sizeMb: number, paramsB = 7): GgufFile {
  return {
    filename: name,
    sizeBytes: sizeMb * 1024 * 1024,
    quantization: quant,
    split: false,
    mmproj: false,
    parametersBillion: paramsB,
    contextLength: 32768,
    downloadUrl: `https://huggingface.co/org/repo/resolve/main/${name}`,
  };
}

const files: GgufFile[] = [
  makeFile('m-q2_k.gguf', 'Q2_K', 2876),
  makeFile('m-q3_k_m.gguf', 'Q3_K_M', 3631),
  makeFile('m-q4_k_m.gguf', 'Q4_K_M', 4466),
  makeFile('m-q5_k_m.gguf', 'Q5_K_M', 5192),
  makeFile('m-q8_0.gguf', 'Q8_0', 7723),
  { ...makeFile('m-q4_k_m-00001-of-00002.gguf', 'Q4_K_M', 3800), split: true },
  { ...makeFile('mmproj-m-f16.gguf', 'F16', 800), mmproj: true },
];

const laptop: MachineResources = { label: 'Laptop', totalMemMb: 16384, freeMemMb: 9000, storageFreeMb: 100000, storageTotalMb: 500000 };
const small: MachineResources = { totalMemMb: 8192, freeMemMb: 4000, storageFreeMb: 50000 };
const gpu: MachineResources = { totalMemMb: 32768, vramMb: 12288, storageFreeMb: 100000 };

describe('checkCompatibility', () => {
  it('rates a 7B Q4_K_M model as excellent on a 16 GB laptop', () => {
    const q4 = files[2];
    const result = checkCompatibility(q4, laptop);
    // estimated = 4466 + 448 + 768 = 5682 MB; ratio 0.347
    expect(result.level).toBe('excellent');
    expect(result.fitsRam).toBe(true);
    expect(result.fitsVram).toBe(false);
    expect(result.estimatedRamMb).toBe(5682);
    expect(result.messages.join(' ')).toContain('CPU');
  });

  it('rates models as tight when they use most of RAM', () => {
    const q8 = files[4]; // 7723 + 448 + 768 = 8939 MB vs 8192 -> too-large
    expect(checkCompatibility(q8, small).level).toBe('too-large');
    const q5 = files[3]; // 5192 + 448 + 768 = 6408 -> ratio 0.78 on 8192 -> good
    expect(checkCompatibility(q5, small).level).toBe('good');
    const tightMachine: MachineResources = { totalMemMb: 7200 };
    expect(checkCompatibility(q5, tightMachine).level).toBe('tight');
  });

  it('reports too-large when neither RAM nor VRAM fits', () => {
    const result = checkCompatibility(files[4], { totalMemMb: 4096, vramMb: 2048 });
    expect(result.level).toBe('too-large');
    expect(result.messages[0]).toContain('Needs about');
  });

  it('reports excellent when VRAM fits fully', () => {
    const result = checkCompatibility(files[2], gpu);
    expect(result.level).toBe('excellent');
    expect(result.fitsVram).toBe(true);
    expect(result.messages.join(' ')).toContain('VRAM');
  });

  it('flags insufficient storage before memory checks', () => {
    const result = checkCompatibility(files[2], { totalMemMb: 65536, storageFreeMb: 2000 });
    expect(result.level).toBe('too-large');
    expect(result.fitsStorage).toBe(false);
    expect(result.messages[0]).toContain('storage');
  });

  it('returns unknown when no memory is reported', () => {
    const result = checkCompatibility(files[2], {});
    expect(result.level).toBe('unknown');
  });

  it('warns about split and mmproj files', () => {
    expect(checkCompatibility(files[5], laptop).warnings.join(' ')).toContain('split');
    expect(checkCompatibility(files[6], laptop).warnings.join(' ')).toContain('projector');
  });
});

describe('ranking and selection', () => {
  it('filters out split shards and projector files', () => {
    expect(usableGgufFiles(files).map((f) => f.filename)).not.toContain('m-q4_k_m-00001-of-00002.gguf');
    expect(usableGgufFiles(files).map((f) => f.filename)).not.toContain('mmproj-m-f16.gguf');
  });

  it('ranks better-fitting models first for a given machine', () => {
    const ranked = rankGgufFiles(files, small);
    expect(ranked[0].file.quantization).not.toBe('Q8_0');
    expect(ranked.every((r) => !r.file.split && !r.file.mmproj)).toBe(true);
    const idxGood = ranked.findIndex((r) => r.compatibility.level === 'good');
    const idxTooLarge = ranked.findIndex((r) => r.compatibility.level === 'too-large');
    expect(idxGood).toBeLessThan(idxTooLarge);
  });

  it('selects Q4_K_M for the 16 GB laptop', () => {
    expect(selectDefaultFile(files, laptop)?.file.quantization).toBe('Q4_K_M');
  });

  it('selects the best-quality quantization that fits comfortably on an 8 GB machine', () => {
    const selected = selectDefaultFile(files, small);
    expect(selected).not.toBeNull();
    // Q8_0 is too-large; Q5_K_M is tight; Q4_K_M fits well (ratio ~0.69) and is the most preferred quant.
    expect(selected!.file.quantization).toBe('Q4_K_M');
    expect(selected!.compatibility.level).toBe('good');
  });

  it('steps down quantization when the preferred one would be tight', () => {
    // 6.3 GB machine: Q3_K_M fits comfortably (ratio ~0.77); Q4_K_M would be tight (ratio ~0.90).
    const selected = selectDefaultFile(files, { totalMemMb: 6300 });
    expect(selected?.file.quantization).toBe('Q3_K_M');
    expect(selected?.compatibility.level).toBe('good');
    // 5.5 GB machine: Q2_K fits comfortably, Q3_K_M is tight, Q4_K_M is too-large.
    const low = selectDefaultFile(files, { totalMemMb: 5500 });
    expect(low?.file.quantization).toBe('Q2_K');
    expect(low?.compatibility.level).toBe('good');
  });

  it('returns null when nothing fits', () => {
    expect(selectDefaultFile(files, { totalMemMb: 512 })).toBeNull();
  });

  it('falls back to preferred quantization when machine data is unknown', () => {
    expect(selectDefaultFile(files, {})?.file.quantization).toBe('Q4_K_M');
  });
});

describe('verified recommendations', () => {
  it('covers the required model families', () => {
    const families = new Set(RECOMMENDED_MODELS.map((m) => m.family));
    for (const family of ['Qwen Coder', 'DeepSeek Coder', 'StarCoder2', 'CodeGemma', 'Granite Code', 'Devstral']) {
      expect(families.has(family as never)).toBe(true);
    }
  });

  it('only contains well-formed repo ids and gguf files', () => {
    for (const model of RECOMMENDED_MODELS) {
      expect(model.repoId).toMatch(/^[\w.-]+\/[\w.-]+$/);
      expect(model.preferredFile.endsWith('.gguf')).toBe(true);
      expect(model.preferredSizeMb).toBeGreaterThan(0);
      expect(model.verifiedOn).toBe('2026-12-31');
    }
  });

  it('includes the known public example from the project brief', () => {
    expect(getRecommendedModel('Qwen/Qwen2.5-Coder-1.5B-Instruct-GGUF')).toBeDefined();
  });

  it('sorts recommendations a small machine can run first', () => {
    const list = recommendedForMachine({ totalMemMb: 8192, storageFreeMb: 50000 });
    expect(list[0].verdict).toBe('easy');
    expect(list[0].file.sizeBytes).toBeLessThan(3 * 1024 * 1024 * 1024);
    expect(list[list.length - 1].verdict).toBe('too-large');
  });

  it('converts a recommendation into a downloadable file entry', () => {
    const file = recommendedToFile(RECOMMENDED_MODELS[2]);
    expect(file.filename).toBe('qwen2.5-coder-7b-instruct-q4_k_m.gguf');
    expect(file.downloadUrl).toBe(
      'https://huggingface.co/Qwen/Qwen2.5-Coder-7B-Instruct-GGUF/resolve/main/qwen2.5-coder-7b-instruct-q4_k_m.gguf?download=true',
    );
  });
});

describe('createDownloadPlan', () => {
  const base = {
    repoId: 'Qwen/Qwen2.5-Coder-1.5B-Instruct-GGUF',
    filename: 'qwen2.5-coder-1.5b-instruct-q4_k_m.gguf',
    sizeBytes: 1065 * 1024 * 1024,
    sha256: 'a'.repeat(64),
  };

  it('builds a worker download plan without personal-computer warnings', () => {
    const plan = createDownloadPlan({ ...base, target: 'worker', destination: '/srv/quantz/models' });
    expect(plan.url).toContain('/resolve/main/qwen2.5-coder-1.5b-instruct-q4_k_m.gguf?download=true');
    expect(plan.destination).toBe('/srv/quantz/models');
    expect(plan.warnings).toEqual([]);
    expect(plan.steps.join(' ')).toContain('SHA-256');
    expect(describeDownloadPlan(plan)).toContain('worker');
  });

  it('warns when a multi-gigabyte model is downloaded to the personal computer or browser', () => {
    const browserPlan = createDownloadPlan({ ...base, target: 'browser' });
    expect(browserPlan.destination).toBe('OPFS: /quantz/models');
    expect(browserPlan.warnings.join(' ')).toContain('your own computer');
    const desktopPlan = createDownloadPlan({ ...base, target: 'desktop' });
    expect(desktopPlan.destination).toBe('App data: quantz/models');
    expect(desktopPlan.warnings.length).toBe(1);
  });

  it('rejects invalid repository ids and path traversal', () => {
    expect(() => createDownloadPlan({ ...base, repoId: 'not a repo', target: 'worker' })).toThrow(/Invalid Hugging Face/);
    expect(() => createDownloadPlan({ ...base, filename: '../evil.gguf', target: 'worker' })).toThrow(/Invalid model filename/);
  });

  it('warns about split shards', () => {
    const plan = createDownloadPlan({ ...base, filename: 'model-00001-of-00002.gguf', target: 'worker' });
    expect(plan.warnings.join(' ')).toContain('Split GGUF');
  });
});
