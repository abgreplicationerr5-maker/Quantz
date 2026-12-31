import { cn } from './primitives';
import openai from '../assets/providers/openai.png';
import anthropic from '../assets/providers/anthropic.png';
import google from '../assets/providers/google.png';
import openrouter from '../assets/providers/openrouter.png';
import deepseek from '../assets/providers/deepseek.png';
import groq from '../assets/providers/groq.png';
import mistral from '../assets/providers/mistral.png';
import xai from '../assets/providers/xai.png';
import together from '../assets/providers/together.png';
import fireworks from '../assets/providers/fireworks.png';
import cerebras from '../assets/providers/cerebras.png';
import cohere from '../assets/providers/cohere.png';
import huggingface from '../assets/providers/huggingface.png';
import azure from '../assets/providers/azure-openai.png';
import bedrock from '../assets/providers/amazon-bedrock.png';
import cloudflare from '../assets/providers/cloudflare.png';
import ollama from '../assets/providers/ollama.png';
import gradio from '../assets/providers/gradio.png';
import qwen from '../assets/providers/qwen.png';

/**
 * Provider marks come from @lobehub/icons-static-png (Apache-2.0), pinned at 2.13.0.
 * The PNG files are vendored in src/assets/providers so builds are deterministic and work offline.
 */
const LOGOS: Record<string, string> = {
  openai,
  anthropic,
  google,
  openrouter,
  deepseek,
  groq,
  mistral,
  xai,
  together,
  fireworks,
  cerebras,
  cohere,
  huggingface,
  'azure-openai': azure,
  'amazon-bedrock': bedrock,
  'cloudflare-workers-ai': cloudflare,
  ollama,
  gradio,
  qwen,
};

export type ProviderLogoId = keyof typeof LOGOS | 'llamacpp' | 'custom-openai' | 'aihorde' | 'custom-free' | 'puter' | 'quantz' | 'local' | string;

function FallbackGlyph({ id, className }: { id: string; className?: string }) {
  if (id === 'quantz') {
    return (
      <svg viewBox="0 0 24 24" className={className} fill="none">
        <path d="M15.06 16.2A6.6 6.6 0 1 1 17.54 11.92" stroke="currentColor" strokeWidth="2.5" />
        <path d="M15.95 16.25L21.1 21.4" stroke="currentColor" strokeWidth="2.5" strokeLinecap="square" />
      </svg>
    );
  }
  if (id === 'llamacpp' || id === 'local') {
    // Minimal animal-free "GGUF" glyph: two stacked weights.
    return (
      <svg viewBox="0 0 24 24" className={className} fill="none">
        <rect x="3.5" y="4" width="17" height="7" rx="2" stroke="currentColor" strokeWidth="1.8" />
        <rect x="3.5" y="13" width="17" height="7" rx="2" stroke="currentColor" strokeWidth="1.8" />
        <circle cx="7.5" cy="7.5" r="1.2" fill="currentColor" />
        <circle cx="7.5" cy="16.5" r="1.2" fill="currentColor" />
      </svg>
    );
  }
  if (id === 'aihorde') {
    return (
      <svg viewBox="0 0 24 24" className={className} fill="none">
        <path d="M4 7.5L12 3l8 4.5v9L12 21l-8-4.5v-9z" stroke="currentColor" strokeWidth="1.8" />
        <path d="M12 8.2v7.6M8.4 10.2l7.2 3.6M15.6 10.2l-7.2 3.6" stroke="currentColor" strokeWidth="1.6" />
      </svg>
    );
  }
  // Generic server / endpoint mark for custom endpoints and Puter.
  return (
    <svg viewBox="0 0 24 24" className={className} fill="none">
      <rect x="3.5" y="4.5" width="17" height="6" rx="1.6" stroke="currentColor" strokeWidth="1.8" />
      <rect x="3.5" y="13.5" width="17" height="6" rx="1.6" stroke="currentColor" strokeWidth="1.8" />
      <circle cx="7.2" cy="7.5" r="1" fill="currentColor" />
      <circle cx="7.2" cy="16.5" r="1" fill="currentColor" />
    </svg>
  );
}

export function ProviderLogo({
  provider,
  size = 16,
  className,
}: {
  provider: ProviderLogoId;
  size?: number;
  className?: string;
}) {
  const key = provider === 'local' ? 'qwen' : provider;
  const src = LOGOS[key];
  if (src) {
    return (
      <img
        src={src}
        width={size}
        height={size}
        alt=""
        aria-hidden="true"
        draggable={false}
        className={cn('shrink-0 select-none object-contain', key === 'openai' || key === 'xai' || key === 'ollama' ? 'opacity-95' : '', className)}
        style={{ width: size, height: size }}
      />
    );
  }
  return (
    <span className={cn('inline-flex shrink-0 items-center justify-center', className)} style={{ width: size, height: size }}>
      <FallbackGlyph id={provider} className="h-full w-full text-muted" />
    </span>
  );
}
