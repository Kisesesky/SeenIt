import type { AppConfig } from '../config.js';
import type { ProviderId } from '../types.js';
import { createAnthropicAdapter } from './anthropic.js';
import { createOpenAICompatibleAdapter } from './openaiCompatible.js';
import type { AdapterOptions, ModelAdapter } from './types.js';

export const PROVIDERS: Record<ProviderId, { label: string; envKey: string; baseURL?: string }> = {
  anthropic: { label: 'Anthropic (클로드)', envKey: 'ANTHROPIC_API_KEY' },
  openai: { label: 'OpenAI (GPT·코덱스)', envKey: 'OPENAI_API_KEY' },
  google: { label: 'Google (제미나이)', envKey: 'GEMINI_API_KEY', baseURL: 'https://generativelanguage.googleapis.com/v1beta/openai/' },
  xai: { label: 'xAI (그록)', envKey: 'XAI_API_KEY', baseURL: 'https://api.x.ai/v1' },
  deepseek: { label: 'DeepSeek (딥시크)', envKey: 'DEEPSEEK_API_KEY', baseURL: 'https://api.deepseek.com' },
  moonshot: { label: 'Moonshot (키미)', envKey: 'MOONSHOT_API_KEY', baseURL: 'https://api.moonshot.ai/v1' },
};

export type Adapters = Partial<Record<ProviderId, ModelAdapter>>;

export function createAdapters(keys: AppConfig['keys'], opts: { timeoutMs?: number } & AdapterOptions = {}): Adapters {
  const timeoutMs = opts.timeoutMs ?? 180_000;
  const out: Adapters = {};
  for (const [id, key] of Object.entries(keys) as [ProviderId, string][]) {
    if (!key) continue;
    out[id] = id === 'anthropic'
      ? createAnthropicAdapter(key, timeoutMs, opts)
      : createOpenAICompatibleAdapter(key, PROVIDERS[id].baseURL, timeoutMs, opts);
  }
  return out;
}
