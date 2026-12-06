import Anthropic from '@anthropic-ai/sdk';
import { toAdapterError } from './errors.js';
import { AdapterError, type AdapterOptions, type GenerateRequest, type ModelAdapter } from './types.js';

// server-side fallback을 받는 모델 (claude-api 스킬 기준)
const FALLBACK_MODELS = new Set(['claude-fable-5-2', 'claude-fable-5-1', 'claude-opus-5-5', 'claude-opus-5', 'claude-sonnet-5-5']);
// adaptive thinking / effort 를 받지 않는 예전 모델
const LEGACY_MODELS = /^claude-(haiku-4-5|3|sonnet-4-5|opus-4-5|opus-4-1|opus-4-0|sonnet-4-0)/;

/** 모델마다 받을 수 있는 출력 토큰 상한이 다르다. 넘기면 400 오류가 난다. */
export function maxTokensFor(modelId: string): number {
  if (/^claude-3-haiku|^claude-3-opus|^claude-3-sonnet/.test(modelId)) return 4096;
  if (/^claude-3-5/.test(modelId)) return 8192;
  if (/^claude-3-7/.test(modelId)) return 64000;
  if (/^claude-opus-4-(0|1)/.test(modelId) || /^claude-opus-4-2025/.test(modelId)) return 32000;
  return 64000;
}

export function createAnthropicAdapter(apiKey: string, timeoutMs: number, opts: AdapterOptions = {}): ModelAdapter {
  const client = new Anthropic({ apiKey, timeout: timeoutMs, maxRetries: 1, ...(opts.fetch ? { fetch: opts.fetch } : {}) });
  return {
    async generate(req: GenerateRequest): Promise<string> {
      let text = '';
      try {
        const legacy = LEGACY_MODELS.test(req.modelId);
        const params: Record<string, unknown> = {
          model: req.modelId,
          max_tokens: maxTokensFor(req.modelId),
          system: req.system,
          messages: req.turns,
          ...(legacy ? {} : { thinking: { type: 'adaptive' }, output_config: { effort: 'medium' } }),
          ...(FALLBACK_MODELS.has(req.modelId) ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' } : {}),
        };
        const stream = client.beta.messages.stream(params as unknown as Parameters<typeof client.beta.messages.stream>[0], { signal: req.signal });
        for await (const event of stream) {
          if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
            text += event.delta.text;
            req.onDelta(event.delta.text);
          }
        }
        const final = await stream.finalMessage();
        if (final.stop_reason === 'refusal') throw new AdapterError('응답 거절됨', 'refusal');
        return text;
      } catch (err) {
        throw toAdapterError(err, req.signal, [apiKey]);
      }
    },
  };
}
