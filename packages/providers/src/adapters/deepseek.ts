import { createOpenAiCompatAdapter } from '../openai-compat';
import { PROVIDERS } from '../registry';

/**
 * DeepSeek uses an OpenAI-compatible API. `deepseek-reasoner` streams its chain of thought in
 * `delta.reasoning_content`, which the shared engine maps to reasoning events.
 */
export const deepseekAdapter = createOpenAiCompatAdapter(PROVIDERS.deepseek, {
  includeUsageInStream: true,
});
