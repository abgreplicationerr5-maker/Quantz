/** Download planning for GGUF models. Pure logic; no I/O is performed here. */
import { formatBytes } from '@quantz/shared';
import type { DownloadPlan, DownloadPlanInput, InferenceTarget } from './types';
import { isSplitGguf } from './gguf';

export const DEFAULT_DESTINATIONS: Record<InferenceTarget, string> = {
  worker: 'quantz-worker-data/models',
  browser: 'OPFS: /quantz/models',
  desktop: 'App data: quantz/models',
};

export const TARGET_LABELS: Record<InferenceTarget, string> = {
  worker: 'Connected environment (worker)',
  browser: 'This browser (Origin Private File System)',
  desktop: 'This computer (Quantz desktop app)',
};

/** Hugging Face resolve URL for a file inside a repository. */
export function huggingFaceResolveUrl(repoId: string, filename: string, revision = 'main'): string {
  const safePath = filename.split('/').map(encodeURIComponent).join('/');
  return `https://huggingface.co/${repoId}/resolve/${encodeURIComponent(revision)}/${safePath}?download=true`;
}

/**
 * Create a concrete download plan. The caller shows the target machine, destination, size and
 * verification method to the user before starting any transfer.
 */
export function createDownloadPlan(input: DownloadPlanInput): DownloadPlan {
  const destination = input.destination?.trim() || DEFAULT_DESTINATIONS[input.target];
  const warnings: string[] = [];
  const steps: string[] = [];

  if (!/^[\w.-]+\/[\w.-]+$/.test(input.repoId)) {
    throw new Error(`Invalid Hugging Face repository id: ${input.repoId}`);
  }
  if (!input.filename || input.filename.includes('..')) {
    throw new Error('Invalid model filename.');
  }
  if (isSplitGguf(input.filename)) {
    warnings.push('Split GGUF shards must all be downloaded into the same directory to load.');
  }
  if (input.target !== 'worker' && input.sizeBytes >= 1024 * 1024 * 1024) {
    warnings.push(
      `This model (${formatBytes(input.sizeBytes)}) will be stored on your own computer, not on a Quantz worker. Make sure ${destination} has enough free space.`,
    );
  }
  if (input.target === 'worker' && input.sizeBytes >= 1024 * 1024 * 1024) {
    steps.push('Check free disk space on the connected worker before starting.');
  }

  steps.push(
    `Request ${input.filename} from ${input.repoId} (${formatBytes(input.sizeBytes)}) to ${destination}.`,
    'Resume interrupted transfers with HTTP Range requests.',
    input.sha256
      ? `Verify the SHA-256 checksum (${input.sha256.slice(0, 12)}…) after the transfer completes.`
      : 'Read the SHA-256 checksum from the Hugging Face LFS metadata and verify it after the transfer completes.',
    'Register the model in the local model list only after verification succeeds.',
  );

  return {
    repoId: input.repoId,
    filename: input.filename,
    url: huggingFaceResolveUrl(input.repoId, input.filename),
    sizeBytes: input.sizeBytes,
    sha256: input.sha256,
    target: input.target,
    destination,
    verify: 'sha256',
    resumable: true,
    estimatedRamMb: input.estimatedRamMb,
    steps,
    warnings,
  };
}

/** Human-readable summary line shown in confirmation dialogs. */
export function describeDownloadPlan(plan: DownloadPlan): string {
  const size = formatBytes(plan.sizeBytes);
  return `${plan.filename} (${size}) → ${TARGET_LABELS[plan.target]} · ${plan.destination}`;
}
