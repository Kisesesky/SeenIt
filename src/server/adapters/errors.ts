import { AdapterError } from './types.js';
import { redactSecrets } from './redact.js';

/** SDK 오류를 키가 가려진 한국어 AdapterError로 바꾼다. */
export function toAdapterError(err: unknown, signal: AbortSignal, secrets: string[]): AdapterError {
  if (err instanceof AdapterError) return err;
  const e = err as { status?: number; name?: string; message?: string; constructor?: { name?: string } };
  const name = e?.constructor?.name ?? e?.name ?? '';
  if (signal.aborted || name === 'APIUserAbortError' || e?.name === 'AbortError') return new AdapterError('중단됨', 'cancelled');
  if (e?.status === 401 || e?.status === 403) return new AdapterError('인증 실패 (API 키 확인)', 'auth');
  if (e?.status === 429) return new AdapterError('요청 한도 초과', 'rate_limit');
  if (name === 'APIConnectionTimeoutError' || (e?.status === undefined && /timed? ?out/i.test(e?.message ?? ''))) return new AdapterError('시간 초과', 'timeout');
  const firstLine = redactSecrets(String(e?.message ?? err), secrets).split('\n')[0].slice(0, 300);
  return new AdapterError(`오류: ${firstLine}`, 'other');
}
