import { PROVIDERS } from '../registry';
import { createOpenAiCompatAdapter } from '../openai-compat';

/**
 * OpenAI Chat Completions.
 * - `max_completion_tokens` is the current field for output limits (accepted by all current OpenAI chat models).
 * - `stream_options.include_usage` yields token usage in the final stream chunk.
 * - `reasoning_effort` is forwarded for reasoning models.
 */
export const openaiAdapter = createOpenAiCompatAdapter(PROVIDERS.openai, {
  maxTokensField: 'max_completion_tokens',
  includeUsageInStream: true,
  supportsReasoningEffort: true,
});
