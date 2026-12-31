import { createOpenAiCompatAdapter } from '../openai-compat';
import { PROVIDERS } from '../registry';

const NON_CHAT = /(embedding|embed-|rerank|whisper|tts|stable-diffusion|sdxl|flux|playground-v|dall-e)/i;

/**
 * Fireworks AI serves models at api.fireworks.ai/inference/v1. `/models` returns deployable
 * models with `contextLength`; some entries also report `supportsTools`/`supportsImageInput`.
 */
export const fireworksAdapter = createOpenAiCompatAdapter(PROVIDERS.fireworks, {
  filterModel(raw) {
    const id = String(raw.id ?? '');
    if (!id || NON_CHAT.test(id)) return false;
    const kind = String(raw.kind ?? '');
    if (kind && !/(BASE_MODEL|PEFT_ADDON|FINE_TUNE|CHAT|COMPLETION)/i.test(kind)) return false;
    return true;
  },
});
