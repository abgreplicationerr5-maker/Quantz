/** Types for the Hugging Face + GGUF inference layer. */

export interface FetchInit {
  method?: string;
  headers?: Record<string, string>;
  signal?: AbortSignal;
  body?: string;
}

/** Minimal fetch signature so tests and desktop shells can inject a transport. */
export type FetchLike = (input: string, init?: FetchInit) => Promise<Response>;

export type GatedState = false | true | 'auto' | 'manual';

/** Normalized model summary from the Hugging Face model search API. */
export interface HfModelSummary {
  id: string;
  author?: string;
  downloads: number;
  likes: number;
  gated: GatedState;
  pipelineTag?: string;
  tags: string[];
  license?: string;
  lastModified?: string;
  createdAt?: string;
  sha?: string;
  /** Number of `.gguf` files in the repository (from full search results). */
  ggufFilesCount: number;
  /** Total parameter count parsed from the repository name, in billions. */
  parametersBillion?: number;
  parametersLabel?: string;
  /** Context length reported by the repository's GGUF metadata, when available. */
  contextLength?: number;
  architecture?: string;
}

/** One GGUF file inside a Hugging Face repository. */
export interface GgufFile {
  filename: string;
  sizeBytes: number;
  sha256?: string;
  quantization?: string;
  /** Split GGUF shards (`-00001-of-00004.gguf`) are not directly loadable as a single file. */
  split: boolean;
  /** Multimodal projector file, not a standalone language model. */
  mmproj: boolean;
  parametersBillion?: number;
  parametersLabel?: string;
  contextLength?: number;
  architecture?: string;
  downloadUrl: string;
}

export interface HfModelDetail extends HfModelSummary {
  licenseName?: string;
  licenseLink?: string;
  baseModel?: string[];
  quantizedBy?: string;
  description?: string;
  tags: string[];
  files: GgufFile[];
  /** True when the repository exposes a chat template in its GGUF metadata. */
  hasChatTemplate?: boolean;
}

export interface SearchModelsParams {
  query?: string;
  limit?: number;
  cursor?: string;
  sort?: 'downloads' | 'likes' | 'lastModified' | 'createdAt' | 'trendingScore';
  /** Only return GGUF repositories. Defaults to true. */
  ggufOnly?: boolean;
  pipelineTag?: string;
  author?: string;
  /** Include gated repositories. Defaults to false (only directly accessible models). */
  includeGated?: boolean;
}

export interface ModelsSearchResult {
  models: HfModelSummary[];
  nextCursor?: string;
  /** Raw request URL, useful for diagnostics. */
  url: string;
}

/** Resources of the machine that will store and run the model. */
export interface MachineResources {
  label?: string;
  totalMemMb?: number;
  freeMemMb?: number;
  vramMb?: number;
  gpu?: string;
  storageFreeMb?: number;
  storageTotalMb?: number;
  cpuThreads?: number;
}

export interface HardwareEstimate {
  contextSize: number;
  weightsMb: number;
  kvCacheMb: number;
  runtimeOverheadMb: number;
  computeBufferMb: number;
  /** Total RAM needed for CPU inference (or partial offload). */
  estimatedRamMb: number;
  /** VRAM needed when all layers are offloaded to the GPU. */
  estimatedVramMb: number;
  /** How the numbers were derived. */
  method: 'heuristic';
}

export type CompatibilityLevel = 'excellent' | 'good' | 'tight' | 'too-large' | 'unknown';

export interface CompatibilityResult {
  level: CompatibilityLevel;
  fitsRam: boolean;
  fitsVram: boolean;
  fitsStorage?: boolean;
  estimatedRamMb?: number;
  estimatedVramMb?: number;
  recommendedContextSize?: number;
  messages: string[];
  warnings: string[];
}

export interface GgufFileWithCompat {
  file: GgufFile;
  compatibility: CompatibilityResult;
  estimate: HardwareEstimate;
}

export type InferenceTarget = 'worker' | 'browser' | 'desktop';

export interface DownloadPlanInput {
  repoId: string;
  filename: string;
  sizeBytes: number;
  sha256?: string;
  target: InferenceTarget;
  /** Destination directory / label. Defaults depend on the target. */
  destination?: string;
  estimatedRamMb?: number;
}

export interface DownloadPlan {
  repoId: string;
  filename: string;
  url: string;
  sizeBytes: number;
  sha256?: string;
  target: InferenceTarget;
  destination: string;
  verify: 'sha256';
  resumable: true;
  estimatedRamMb?: number;
  steps: string[];
  warnings: string[];
}

export type RecommendedFamily =
  | 'Qwen Coder'
  | 'DeepSeek Coder'
  | 'StarCoder2'
  | 'CodeGemma'
  | 'Granite Code'
  | 'Devstral';

/** A curated coding model repository that was verified live against the Hugging Face API. */
export interface RecommendedModel {
  repoId: string;
  label: string;
  family: RecommendedFamily;
  parametersLabel: string;
  parametersBillion: number;
  activeBillion?: number;
  license: string;
  contextLength: number;
  preferredFile: string;
  preferredQuant: string;
  preferredSizeMb: number;
  notes: string;
  verifiedOn: string;
}
