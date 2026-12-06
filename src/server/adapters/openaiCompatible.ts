import OpenAI from 'openai';
import { toAdapterError } from './errors.js';
import type { AdapterOptions, GenerateRequest, ModelAdapter } from './types.js';

export function createOpenAICompatibleAdapter(apiKey: string, baseURL: string | undefined, timeoutMs: number, opts: AdapterOptions = {}): ModelAdapter {
  const client = new OpenAI({ apiKey, baseURL, timeout: timeoutMs, maxRetries: 1, ...(opts.fetch ? { fetch: opts.fetch } : {}) });
  return {
    async generate(req: GenerateRequest): Promise<string> {
      let text = '';
      try {
        const stream = await client.chat.completions.create(
          {
            model: req.modelId,
            stream: true,
            messages: [{ role: 'system', content: req.system }, ...req.turns.map((t) => ({ role: t.role, content: t.content }))],
          },
          { signal: req.signal },
        );
        for await (const chunk of stream) {
          const delta = chunk.choices[0]?.delta?.content;
          if (delta) {
            text += delta;
            req.onDelta(delta);
          }
        }
        return text;
      } catch (err) {
        throw toAdapterError(err, req.signal, [apiKey]);
      }
    },
  };
}
