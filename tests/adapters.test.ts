import { test, expect } from 'vitest';
import { redactSecrets } from '../src/server/adapters/redact.js';
import { createAdapters } from '../src/server/adapters/registry.js';
import { createOpenAICompatibleAdapter } from '../src/server/adapters/openaiCompatible.js';
import { createAnthropicAdapter } from '../src/server/adapters/anthropic.js';
import { AdapterError, type GenerateRequest } from '../src/server/adapters/types.js';
import { anthropicStream, openAIChunks } from './helpers/sse.js';

const KEY = 'sk-secret-123456789';
function req(over: Partial<GenerateRequest> = {}): GenerateRequest & { deltas: string[] } {
  const deltas: string[] = [];
  return { modelId: 'm', system: 'sys', turns: [{ role: 'user', content: '안녕' }], signal: new AbortController().signal, onDelta: (d) => deltas.push(d), deltas, ...over };
}

test('redactSecrets hides keys', () => {
  expect(redactSecrets('bad key sk-abcdefgh123 again sk-abcdefgh123', ['sk-abcdefgh123'])).toBe('bad key *** again ***');
  expect(redactSecrets('short ab', ['ab'])).toBe('short ab');
});

test('createAdapters only for providers with keys', () => {
  expect(Object.keys(createAdapters({ anthropic: 'k1234567', xai: 'k7654321' })).sort()).toEqual(['anthropic', 'xai']);
});

test('openai-compatible adapter streams deltas and returns full text', async () => {
  let sentBody: any;
  const fetch = async (_url: any, init: any) => { sentBody = JSON.parse(init.body); return openAIChunks(['안녕', '하세요']); };
  const a = createOpenAICompatibleAdapter(KEY, 'https://example.test/v1', 5000, { fetch: fetch as typeof globalThis.fetch });
  const r = req();
  expect(await a.generate(r)).toBe('안녕하세요');
  expect(r.deltas).toEqual(['안녕', '하세요']);
  expect(sentBody.messages[0]).toEqual({ role: 'system', content: 'sys' });
  expect(sentBody.stream).toBe(true);
});

test('401 becomes AdapterError kind auth with key redacted', async () => {
  const fetch = async () => new Response(JSON.stringify({ error: { message: `Incorrect API key provided: ${KEY}` } }), { status: 401, headers: { 'content-type': 'application/json' } });
  const a = createOpenAICompatibleAdapter(KEY, 'https://example.test/v1', 5000, { fetch: fetch as typeof globalThis.fetch });
  const err = await a.generate(req()).catch((e) => e);
  expect(err).toBeInstanceOf(AdapterError);
  expect(err.kind).toBe('auth');
  expect(err.message).not.toContain(KEY);
});

test('other errors keep a redacted one-line detail', async () => {
  const fetch = async () => new Response(JSON.stringify({ error: { message: `model not found (key ${KEY})` } }), { status: 404, headers: { 'content-type': 'application/json' } });
  const a = createOpenAICompatibleAdapter(KEY, 'https://example.test/v1', 5000, { fetch: fetch as typeof globalThis.fetch });
  const err = await a.generate(req()).catch((e) => e);
  expect(err.kind).toBe('other');
  expect(err.message).toContain('model not found');
  expect(err.message).not.toContain(KEY);
});

test('aborted signal becomes AdapterError kind cancelled', async () => {
  const ac = new AbortController(); ac.abort();
  const fetch = async (_u: any, init: any) => { init?.signal?.throwIfAborted?.(); return openAIChunks(['x']); };
  const a = createOpenAICompatibleAdapter(KEY, 'https://example.test/v1', 5000, { fetch: fetch as typeof globalThis.fetch });
  const err = await a.generate(req({ signal: ac.signal })).catch((e) => e);
  expect(err.kind).toBe('cancelled');
});

test('anthropic adapter streams text and sends adaptive thinking + effort', async () => {
  let sent: any;
  const fetch = async (_u: any, init: any) => { sent = JSON.parse(init.body); return anthropicStream(['클로', '드']); };
  const a = createAnthropicAdapter(KEY, 5000, { fetch: fetch as typeof globalThis.fetch });
  const r = req({ modelId: 'claude-opus-5-5' });
  expect(await a.generate(r)).toBe('클로드');
  expect(r.deltas).toEqual(['클로', '드']);
  expect(sent.thinking).toEqual({ type: 'adaptive' });
  expect(sent.output_config).toEqual({ effort: 'medium' });
  expect(sent.fallbacks).toBe('default');
  expect(sent.system).toBe('sys');
});

test('anthropic adapter: refusal stop_reason becomes AdapterError kind refusal', async () => {
  const fetch = async () => anthropicStream([], 'refusal');
  const a = createAnthropicAdapter(KEY, 5000, { fetch: fetch as typeof globalThis.fetch });
  const err = await a.generate(req({ modelId: 'claude-opus-5-5' })).catch((e) => e);
  expect(err).toBeInstanceOf(AdapterError);
  expect(err.kind).toBe('refusal');
});

test.each([
  ['claude-opus-5-5', 64000], ['claude-opus-4-1', 32000], ['claude-opus-4-0', 32000],
  ['claude-3-5-haiku-latest', 8192], ['claude-3-haiku-20240307', 4096],
])('anthropic adapter caps max_tokens for %s', async (modelId, expected) => {
  let sent: any;
  const fetch = async (_u: any, init: any) => { sent = JSON.parse(init.body); return anthropicStream(['x']); };
  await createAnthropicAdapter(KEY, 5000, { fetch: fetch as typeof globalThis.fetch }).generate(req({ modelId }));
  expect(sent.max_tokens).toBe(expected);
});

test('status code wins over a message that mentions timeout', async () => {
  const fetch = async () => new Response(JSON.stringify({ error: { message: 'Rate limit reached, retry after timeout window' } }), { status: 429, headers: { 'content-type': 'application/json' } });
  const a = createOpenAICompatibleAdapter(KEY, 'https://example.test/v1', 5000, { fetch: fetch as typeof globalThis.fetch });
  const err = await a.generate(req()).catch((e) => e);
  expect(err.kind).toBe('rate_limit');
});
