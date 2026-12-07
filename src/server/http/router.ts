import type http from 'node:http';

export class HttpError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

export type Req = { method: string; path: string; params: Record<string, string>; query: URLSearchParams; headers: http.IncomingHttpHeaders; body: (opts?: { limit?: number }) => Promise<Record<string, unknown>> };
export type Handler = (req: Req, res: http.ServerResponse) => unknown | Promise<unknown>;

const MAX_BODY = 64 * 1024;
/** 메시지를 보내는 경로의 본문 한도 */
export const MESSAGE_BODY_LIMIT = 1024 * 1024;

/** JSON 본문을 읽는다. application/x-www-form-urlencoded 이면 폼으로 읽어 객체로 바꾼다. */
export function readJson(raw: http.IncomingMessage, limit = MAX_BODY): Promise<Record<string, unknown>> {
  const isForm = String(raw.headers['content-type'] ?? '').toLowerCase().startsWith('application/x-www-form-urlencoded');
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    raw.on('data', (c: Buffer) => {
      size += c.length;
      if (size > limit) { reject(new HttpError(413, '요청이 너무 큽니다')); raw.resume(); return; }
      chunks.push(c);
    });
    raw.on('end', () => {
      if (size > limit) return;
      const text = Buffer.concat(chunks).toString('utf8');
      if (!text) return resolve({});
      if (isForm) return resolve(Object.fromEntries(new URLSearchParams(text)));
      let parsed: unknown;
      try { parsed = JSON.parse(text); } catch { return reject(new HttpError(400, 'JSON 형식이 올바르지 않습니다')); }
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return reject(new HttpError(400, 'JSON 객체가 필요합니다'));
      resolve(parsed as Record<string, unknown>);
    });
    raw.on('error', reject);
  });
}

export function sendJson(res: http.ServerResponse, status: number, data: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(data));
}

export class Router {
  private routes: Array<{ method: string; pattern: RegExp; keys: string[]; handler: Handler }> = [];

  on(method: string, path: string, handler: Handler): this {
    const keys: string[] = [];
    const pattern = new RegExp('^' + path.replace(/:([a-zA-Z]+)/g, (_m, k) => { keys.push(k); return '([^/]+)'; }) + '$');
    this.routes.push({ method, pattern, keys, handler });
    return this;
  }

  listener(fallback: (raw: http.IncomingMessage, res: http.ServerResponse) => boolean, guard?: (raw: http.IncomingMessage) => void): http.RequestListener {
    return async (raw, res) => {
      const method = raw.method ?? 'GET';
      try {
        guard?.(raw);
        let url: URL;
        try { url = new URL(raw.url ?? '/', 'http://localhost'); decodeURIComponent(url.pathname); } catch { throw new HttpError(400, '주소가 올바르지 않습니다'); }
        for (const r of this.routes) {
          const m = r.method === method ? r.pattern.exec(url.pathname) : null;
          if (!m) continue;
          const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
          let bodyPromise: Promise<Record<string, unknown>> | undefined;
          const result = await r.handler({ method, path: url.pathname, params, query: url.searchParams, headers: raw.headers, body: (opts) => (bodyPromise ??= readJson(raw, opts?.limit)) }, res);
          if (!res.headersSent) {
            if (result === undefined) { res.writeHead(204); res.end(); } else sendJson(res, 200, result);
          }
          return;
        }
        if (!fallback(raw, res)) sendJson(res, 404, { error: '찾을 수 없습니다' });
      } catch (err) {
        if (res.headersSent) { res.end(); return; }
        if (err instanceof HttpError) sendJson(res, err.status, { error: err.message });
        else { console.error(err); sendJson(res, 500, { error: '서버 오류' }); }
      }
    };
  }
}
