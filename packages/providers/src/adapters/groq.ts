import { createOpenAiCompatAdapter } from '../openai-compat';
import { PROVIDERS } from '../registry';

const NON_CHAT = /(whisper|tts|embedding|guard|playai-tts|distil-whisper)/i;

/**
 * Groq exposes an OpenAI-compatible endpoint. `/models` reports `context_window` and
 * `max_completion_tokens`, which the shared mapper records as provider facts.
 */
export const groqAdapter = createOpenAiCompatAdapter(PROVIDERS.groq, {
  includeUsageInStream: true,
  filterModel(raw) {
    const id = String(raw.id ?? '');
    return Boolean(id) && !NON_CHAT.test(id);
  },
});
