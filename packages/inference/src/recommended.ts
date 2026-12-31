/**
 * Curated open-weight coding models with accessible GGUF repositories.
 *
 * Every entry below was checked live against the Hugging Face API on 2026-12-31:
 * the repository exists, is not gated, and the listed preferred GGUF file exists
 * with the recorded approximate size. Downloads are resolved dynamically from
 * Hugging Face at runtime, so file sizes and hashes always come from the source.
 */
import type { GgufFile, MachineResources, RecommendedModel } from './types';
import { parseParameterCount } from './gguf';

export const VERIFIED_ON = '2026-12-31';

export const RECOMMENDED_MODELS: RecommendedModel[] = [
  {
    repoId: 'Qwen/Qwen2.5-Coder-1.5B-Instruct-GGUF',
    label: 'Qwen2.5 Coder 1.5B Instruct',
    family: 'Qwen Coder',
    parametersLabel: '1.5B',
    parametersBillion: 1.5,
    license: 'apache-2.0',
    contextLength: 32768,
    preferredFile: 'qwen2.5-coder-1.5b-instruct-q4_k_m.gguf',
    preferredQuant: 'Q4_K_M',
    preferredSizeMb: 1065,
    notes: 'Smallest useful coding model. Runs on a CPU laptop and starts quickly.',
    verifiedOn: VERIFIED_ON,
  },
  {
    repoId: 'Qwen/Qwen2.5-Coder-3B-Instruct-GGUF',
    label: 'Qwen2.5 Coder 3B Instruct',
    family: 'Qwen Coder',
    parametersLabel: '3B',
    parametersBillion: 3,
    license: 'other',
    contextLength: 32768,
    preferredFile: 'qwen2.5-coder-3b-instruct-q4_k_m.gguf',
    preferredQuant: 'Q4_K_M',
    preferredSizeMb: 2007,
    notes: 'Good balance for machines with about 8 GB of RAM. Check the Qwen license before redistribution.',
    verifiedOn: VERIFIED_ON,
  },
  {
    repoId: 'Qwen/Qwen2.5-Coder-7B-Instruct-GGUF',
    label: 'Qwen2.5 Coder 7B Instruct',
    family: 'Qwen Coder',
    parametersLabel: '7B',
    parametersBillion: 7,
    license: 'apache-2.0',
    contextLength: 131072,
    preferredFile: 'qwen2.5-coder-7b-instruct-q4_k_m.gguf',
    preferredQuant: 'Q4_K_M',
    preferredSizeMb: 4466,
    notes: 'Strong general coding model for machines with 12–16 GB of RAM.',
    verifiedOn: VERIFIED_ON,
  },
  {
    repoId: 'Qwen/Qwen2.5-Coder-14B-Instruct-GGUF',
    label: 'Qwen2.5 Coder 14B Instruct',
    family: 'Qwen Coder',
    parametersLabel: '14B',
    parametersBillion: 14,
    license: 'apache-2.0',
    contextLength: 131072,
    preferredFile: 'qwen2.5-coder-14b-instruct-q4_k_m.gguf',
    preferredQuant: 'Q4_K_M',
    preferredSizeMb: 8571,
    notes: 'High-quality code generation and editing. Needs about 16 GB of RAM or GPU offload.',
    verifiedOn: VERIFIED_ON,
  },
  {
    repoId: 'Qwen/Qwen2.5-Coder-32B-Instruct-GGUF',
    label: 'Qwen2.5 Coder 32B Instruct',
    family: 'Qwen Coder',
    parametersLabel: '32B',
    parametersBillion: 32,
    license: 'apache-2.0',
    contextLength: 131072,
    preferredFile: 'qwen2.5-coder-32b-instruct-q4_k_m.gguf',
    preferredQuant: 'Q4_K_M',
    preferredSizeMb: 18931,
    notes: 'Largest Qwen2.5 Coder model. Best on a GPU or a worker with 32 GB+ of memory.',
    verifiedOn: VERIFIED_ON,
  },
  {
    repoId: 'unsloth/Qwen3-Coder-30B-A3B-Instruct-GGUF',
    label: 'Qwen3 Coder 30B A3B Instruct',
    family: 'Qwen Coder',
    parametersLabel: '30B (3B active)',
    parametersBillion: 30,
    activeBillion: 3,
    license: 'apache-2.0',
    contextLength: 262144,
    preferredFile: 'Qwen3-Coder-30B-A3B-Instruct-Q4_K_M.gguf',
    preferredQuant: 'Q4_K_M',
    preferredSizeMb: 17697,
    notes: 'Mixture-of-experts coding model. About 3B parameters are active per token, so CPU inference is usable for its size.',
    verifiedOn: VERIFIED_ON,
  },
  {
    repoId: 'TheBloke/deepseek-coder-6.7B-instruct-GGUF',
    label: 'DeepSeek Coder 6.7B Instruct',
    family: 'DeepSeek Coder',
    parametersLabel: '6.7B',
    parametersBillion: 6.7,
    license: 'other',
    contextLength: 16384,
    preferredFile: 'deepseek-coder-6.7b-instruct.Q4_K_M.gguf',
    preferredQuant: 'Q4_K_M',
    preferredSizeMb: 3893,
    notes: 'Focused on code completion and fill-in-the-middle. Check the DeepSeek license before redistribution.',
    verifiedOn: VERIFIED_ON,
  },
  {
    repoId: 'bartowski/DeepSeek-Coder-V2-Lite-Instruct-GGUF',
    label: 'DeepSeek Coder V2 Lite Instruct',
    family: 'DeepSeek Coder',
    parametersLabel: '16B (2.4B active)',
    parametersBillion: 16,
    activeBillion: 2.4,
    license: 'other',
    contextLength: 163840,
    preferredFile: 'DeepSeek-Coder-V2-Lite-Instruct-Q4_K_M.gguf',
    preferredQuant: 'Q4_K_M',
    preferredSizeMb: 9884,
    notes: 'MoE coding model with a large context. Check the DeepSeek license before redistribution.',
    verifiedOn: VERIFIED_ON,
  },
  {
    repoId: 'second-state/StarCoder2-3B-GGUF',
    label: 'StarCoder2 3B',
    family: 'StarCoder2',
    parametersLabel: '3B',
    parametersBillion: 3,
    license: 'bigcode-openrail-m',
    contextLength: 16384,
    preferredFile: 'starcoder2-3b-Q4_K_M.gguf',
    preferredQuant: 'Q4_K_M',
    preferredSizeMb: 1763,
    notes: 'Base code completion model. Accepts the BigCode OpenRAIL-M terms.',
    verifiedOn: VERIFIED_ON,
  },
  {
    repoId: 'second-state/StarCoder2-7B-GGUF',
    label: 'StarCoder2 7B',
    family: 'StarCoder2',
    parametersLabel: '7B',
    parametersBillion: 7,
    license: 'bigcode-openrail-m',
    contextLength: 16384,
    preferredFile: 'starcoder2-7b-Q4_K_M.gguf',
    preferredQuant: 'Q4_K_M',
    preferredSizeMb: 4198,
    notes: 'Base code completion model with strong fill-in-the-middle support. Accepts the BigCode OpenRAIL-M terms.',
    verifiedOn: VERIFIED_ON,
  },
  {
    repoId: 'second-state/StarCoder2-15B-GGUF',
    label: 'StarCoder2 15B',
    family: 'StarCoder2',
    parametersLabel: '15B',
    parametersBillion: 15,
    license: 'bigcode-openrail-m',
    contextLength: 16384,
    preferredFile: 'starcoder2-15b-Q4_K_M.gguf',
    preferredQuant: 'Q4_K_M',
    preferredSizeMb: 9403,
    notes: 'Larger StarCoder2 model for completion workloads. Accepts the BigCode OpenRAIL-M terms.',
    verifiedOn: VERIFIED_ON,
  },
  {
    repoId: 'bartowski/codegemma-7b-it-GGUF',
    label: 'CodeGemma 7B Instruct',
    family: 'CodeGemma',
    parametersLabel: '7B',
    parametersBillion: 7,
    license: 'gemma',
    contextLength: 8192,
    preferredFile: 'codegemma-7b-it-Q4_K_M.gguf',
    preferredQuant: 'Q4_K_M',
    preferredSizeMb: 5082,
    notes: 'Google instruction-tuned code model. Use is subject to the Gemma Terms of Use.',
    verifiedOn: VERIFIED_ON,
  },
  {
    repoId: 'ibm-granite/granite-8b-code-instruct-4k-GGUF',
    label: 'Granite 8B Code Instruct',
    family: 'Granite Code',
    parametersLabel: '8B',
    parametersBillion: 8,
    license: 'apache-2.0',
    contextLength: 4096,
    preferredFile: 'granite-8b-code-instruct.Q4_K_M.gguf',
    preferredQuant: 'Q4_K_M',
    preferredSizeMb: 4656,
    notes: 'IBM code instruction model. Context is limited to 4096 tokens.',
    verifiedOn: VERIFIED_ON,
  },
  {
    repoId: 'bartowski/granite-20b-code-instruct-GGUF',
    label: 'Granite 20B Code Instruct',
    family: 'Granite Code',
    parametersLabel: '20B',
    parametersBillion: 20,
    license: 'apache-2.0',
    contextLength: 8192,
    preferredFile: 'granite-20b-code-instruct-Q4_K_M.gguf',
    preferredQuant: 'Q4_K_M',
    preferredSizeMb: 12226,
    notes: 'Larger IBM Granite code model for multi-GPU or high-memory workers.',
    verifiedOn: VERIFIED_ON,
  },
  {
    repoId: 'unsloth/Devstral-Small-2507-GGUF',
    label: 'Devstral Small 2507',
    family: 'Devstral',
    parametersLabel: '24B',
    parametersBillion: 24,
    license: 'apache-2.0',
    contextLength: 131072,
    preferredFile: 'Devstral-Small-2507-Q4_K_M.gguf',
    preferredQuant: 'Q4_K_M',
    preferredSizeMb: 13669,
    notes: 'Agentic coding model from Mistral AI. Needs a worker or GPU with at least 16 GB of memory.',
    verifiedOn: VERIFIED_ON,
  },
  {
    repoId: 'lmstudio-community/Devstral-Small-2-24B-Instruct-2512-GGUF',
    label: 'Devstral Small 2 24B Instruct 2512',
    family: 'Devstral',
    parametersLabel: '24B',
    parametersBillion: 24,
    license: 'apache-2.0',
    contextLength: 393216,
    preferredFile: 'Devstral-Small-2-24B-Instruct-2512-Q4_K_M.gguf',
    preferredQuant: 'Q4_K_M',
    preferredSizeMb: 13670,
    notes: 'Newest Devstral Small release with a long context. Needs a worker or GPU with at least 16 GB of memory.',
    verifiedOn: VERIFIED_ON,
  },
];

export function getRecommendedModels(family?: RecommendedModel['family']): RecommendedModel[] {
  return family ? RECOMMENDED_MODELS.filter((m) => m.family === family) : [...RECOMMENDED_MODELS];
}

export function getRecommendedModel(repoId: string): RecommendedModel | undefined {
  return RECOMMENDED_MODELS.find((m) => m.repoId.toLowerCase() === repoId.toLowerCase());
}

/**
 * Resolve a recommendation to a synthetic GgufFile entry using the verified file size.
 * Useful to show recommendations before fetching full repository details.
 */
export function recommendedToFile(model: RecommendedModel): GgufFile {
  const info = parseParameterCount(model.label);
  return {
    filename: model.preferredFile,
    sizeBytes: model.preferredSizeMb * 1024 * 1024,
    quantization: model.preferredQuant,
    split: false,
    mmproj: false,
    parametersBillion: model.parametersBillion,
    parametersLabel: model.parametersLabel ?? info.label,
    contextLength: model.contextLength,
    downloadUrl: `https://huggingface.co/${model.repoId}/resolve/main/${model.preferredFile.split('/').map(encodeURIComponent).join('/')}?download=true`,
  };
}

export interface RecommendedForMachine {
  model: RecommendedModel;
  file: GgufFile;
  fits: boolean;
  verdict: 'easy' | 'fits' | 'tight' | 'too-large' | 'unknown';
}

/** Group verified recommendations by whether a machine can run them at the default 8192-token context. */
export function recommendedForMachine(machine: MachineResources): RecommendedForMachine[] {
  return RECOMMENDED_MODELS.map((model) => {
    const file = recommendedToFile(model);
    // Inline import avoided here to keep this module free of cycles.
    return { model, file, ...quickVerdict(file, machine) };
  }).sort((a, b) => {
    const order = { easy: 0, fits: 1, tight: 2, unknown: 3, 'too-large': 4 } as const;
    return order[a.verdict] - order[b.verdict] || a.file.sizeBytes - b.file.sizeBytes;
  });
}

function quickVerdict(file: GgufFile, machine: MachineResources): Pick<RecommendedForMachine, 'fits' | 'verdict'> {
  const total = machine.totalMemMb ?? 0;
  const vram = machine.vramMb ?? 0;
  if (!total && !vram) return { fits: false, verdict: 'unknown' };
  // Quick estimate at 8192 tokens: weights + KV (~8 KB per token per B params) + 768 MB.
  const weightsMb = file.sizeBytes / (1024 * 1024);
  const kvMb = ((file.parametersBillion ?? 7) * 8192 * 8192) / (1024 * 1024);
  const needed = weightsMb + kvMb + 768;
  if (vram >= needed) return { fits: true, verdict: needed / vram <= 0.7 ? 'easy' : 'fits' };
  if (total >= needed) {
    const ratio = needed / total;
    return { fits: true, verdict: ratio <= 0.55 ? 'easy' : ratio <= 0.8 ? 'fits' : 'tight' };
  }
  return { fits: false, verdict: 'too-large' };
}
