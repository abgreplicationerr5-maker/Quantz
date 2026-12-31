import { createOpenAiCompatAdapter } from '../openai-compat';
import { PROVIDERS } from '../registry';

/** Cerebras Inference exposes an OpenAI-compatible chat endpoint. */
export const cerebrasAdapter = createOpenAiCompatAdapter(PROVIDERS.cerebras, {
  filterModel(raw) {
    const id = String(raw.id ?? '');
    return Boolean(id) && !/(embed|whisper|tts|rerank)/i.test(id);
  },
});
