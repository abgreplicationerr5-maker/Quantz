import { createOpenAiCompatAdapter } from '../openai-compat';
import { PROVIDERS } from '../registry';

/** xAI (Grok) exposes an OpenAI-compatible API at api.x.ai. */
export const xaiAdapter = createOpenAiCompatAdapter(PROVIDERS.xai, {
  filterModel(raw) {
    const id = String(raw.id ?? '');
    return Boolean(id) && !/(imagine|image-generation|image-video)/i.test(id);
  },
});
