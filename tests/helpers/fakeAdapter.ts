import { AdapterError, type GenerateRequest, type ModelAdapter } from '../../src/server/adapters/types.js';

export type Script =
  | { reply: string[] }
  | { fail: AdapterError }
  | { hang: string[] }                       // 델타를 보낸 뒤 중단될 때까지 기다림
  | ((req: GenerateRequest) => Promise<string> | string);

/** modelId 별로 대본을 따른다. 호출 기록을 남긴다. */
export class FakeAdapter implements ModelAdapter {
  calls: GenerateRequest[] = [];
  constructor(private scripts: Record<string, Script | Script[]>) {}
  async generate(req: GenerateRequest): Promise<string> {
    this.calls.push(req);
    let s = this.scripts[req.modelId];
    if (Array.isArray(s)) s = s.length > 1 ? s.shift()! : s[0];
    if (!s) throw new AdapterError(`오류: 대본 없음 ${req.modelId}`, 'other');
    if (typeof s === 'function') { const out = await s(req); return out; }
    if ('fail' in s) throw s.fail;
    const parts = 'reply' in s ? s.reply : s.hang;
    for (const p of parts) { await new Promise((r) => setTimeout(r, 1)); req.onDelta(p); }
    if ('hang' in s) {
      await new Promise<void>((resolve) => req.signal.aborted ? resolve() : req.signal.addEventListener('abort', () => resolve()));
      throw new AdapterError('중단됨', 'cancelled');
    }
    return parts.join('');
  }
}
