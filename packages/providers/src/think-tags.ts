/** Helpers for normalizing model metadata and local reasoning tags. */

import type { ModelInfo, StreamEvent } from '@quantz/shared';
import { formatContext } from './capabilities';

/** Apply additional inferred flags to a model and recompute badges. */
export function upgradeModel(
  model: ModelInfo,
  flags: { tools?: boolean; vision?: boolean; reasoning?: boolean; contextWindow?: number },
): ModelInfo {
  const caps = { ...model.capabilities };
  let changed = false;
  if (flags.tools && !caps.tools) {
    caps.tools = true;
    changed = true;
  }
  if (flags.vision && !caps.vision) {
    caps.vision = true;
    changed = true;
  }
  if (flags.reasoning && !caps.reasoning) {
    caps.reasoning = true;
    changed = true;
  }
  if (flags.contextWindow && !caps.contextWindow) {
    caps.contextWindow = flags.contextWindow;
    changed = true;
  }
  if (!changed) return model;
  if (caps.source === 'unknown') caps.source = 'inferred';
  const badges: string[] = [];
  const ctx = formatContext(caps.contextWindow);
  if (ctx) badges.push(ctx);
  if (caps.tools) badges.push('Tools');
  if (caps.vision) badges.push('Vision');
  if (caps.reasoning) badges.push('Reasoning');
  return { ...model, capabilities: caps, badges };
}

/** True for model ids that are clearly chat/instruct models which normally support tool calling. */
export function looksToolCapable(id: string): boolean {
  const s = id.toLowerCase();
  if (/(embed|rerank|bge|whisper|tts|guard|moderation|classif|reward|reward-model|clip|sd-|flux|sdxl|dall-e)/.test(s)) return false;
  return /(instruct|chat|coder|code|qwen|llama|mistral|mixtral|deepseek|glm|granite|hermes|phi|gemma[^-]?(2|3)|command|devstral|codestral|minicpm|internlm|yi-|nemotron|olmo|solar)/.test(s);
}

// Built from character codes so the literal tags cannot be altered by tooling.
const LT = String.fromCharCode(60);
const GT = String.fromCharCode(62);
const OPEN_THINK = LT + 'think' + GT;
const CLOSE_THINK = LT + '/think' + GT;

/**
 * Split `...` blocks out of text deltas and emit them as reasoning events.
 * Used for open-weight models served through Hugging Face, Ollama or llama.cpp
 * that reveal their thinking inline instead of using a dedicated field.
 */
export async function* separateThinkTags(source: AsyncGenerator<StreamEvent>): AsyncGenerator<StreamEvent> {
  let mode: 'text' | 'reasoning' = 'text';
  let pending = '';

  const partialSuffixLen = (text: string, tag: string): number => {
    const max = Math.min(tag.length - 1, text.length);
    for (let k = max; k >= 1; k--) {
      if (tag.startsWith(text.slice(-k))) return k;
    }
    return 0;
  };

  for await (const ev of source) {
    if (ev.type !== 'text') {
      if (pending) {
        if (mode === 'reasoning') yield { type: 'reasoning', delta: pending };
        else yield { type: 'text', delta: pending };
        pending = '';
      }
      yield ev;
      continue;
    }
    pending += ev.delta;
    let outText = '';
    let outReason = '';

    for (;;) {
      if (mode === 'text') {
        const i = pending.indexOf(OPEN_THINK);
        if (i === -1) {
          const keep = partialSuffixLen(pending, OPEN_THINK);
          const safeLen = pending.length - keep;
          outText += pending.slice(0, safeLen);
          pending = pending.slice(safeLen);
          break;
        }
        outText += pending.slice(0, i);
        pending = pending.slice(i + OPEN_THINK.length);
        mode = 'reasoning';
      } else {
        const i = pending.indexOf(CLOSE_THINK);
        if (i === -1) {
          // Always hold back enough characters that a closing tag split across chunks is not lost.
          const keep = Math.min(CLOSE_THINK.length - 1, pending.length);
          const safeLen = pending.length - keep;
          outReason += pending.slice(0, safeLen);
          pending = pending.slice(safeLen);
          break;
        }
        outReason += pending.slice(0, i);
        pending = pending.slice(i + CLOSE_THINK.length);
        mode = 'text';
      }
    }
    if (outReason) yield { type: 'reasoning', delta: outReason };
    if (outText) yield { type: 'text', delta: outText };
  }

  if (pending) {
    if (mode === 'reasoning') {
      // Unclosed think block at end of stream: treat as reasoning.
      yield { type: 'reasoning', delta: pending };
    } else {
      yield { type: 'text', delta: pending };
    }
  }
}
