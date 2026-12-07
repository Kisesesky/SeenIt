import http from 'node:http';
import type { Store } from '../db.js';
import type { EventHub } from '../events.js';
import { HttpError, Router, type Handler } from './router.js';
import { JOIN_PATH, registerExternal } from './external.js';

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;
const IP_LIMIT_PER_MINUTE = 60;
const JOIN_LIMIT_PER_DAY = 20;
const TOO_MANY = '요청이 너무 많습니다';
const MAX_TRACKED_KEYS = 10_000;
// 초대 토큰 형식 (db.ts newToken: 24바이트 base64url). 이 형식이 아니면 세지 않고 바로 거절한다.
const INVITE_TOKEN_FORMAT = /^[A-Za-z0-9_-]{32}$/;

// 고정 창 방식 횟수 세기. 창이 지난 기록은 센 때마다 지운다.
class WindowCounter {
  private entries = new Map<string, { start: number; count: number }>();
  constructor(private windowMs: number, private limit: number, private maxKeys = MAX_TRACKED_KEYS) {}

  get size(): number { return this.entries.size; }

  // 한도를 넘으면 false. 기록이 가득 차면 만료분을 지우고, 그래도 가득이면 한도 초과로 본다.
  hit(key: string, now: number): boolean {
    for (const [k, e] of this.entries) if (now - e.start >= this.windowMs) this.entries.delete(k);
    const e = this.entries.get(key);
    if (!e) {
      if (this.entries.size >= this.maxKeys) return false;
      this.entries.set(key, { start: now, count: 1 });
      return true;
    }
    e.count += 1;
    return e.count <= this.limit;
  }
}

export { WindowCounter };

export type PublicAppDeps = {
  store: Store;
  hub: EventHub;
  publicUrl: () => string | null;
  onAgentMessage?: (roomId: string) => void;
  now?: () => number;
};

// 터널로 밖에 내보내는 서버: 비서용 경로와 health만 연다. 정적 파일은 없다.
export function createPublicApp(deps: PublicAppDeps): http.RequestListener {
  const now = deps.now ?? Date.now;
  const perIp = new WindowCounter(MINUTE_MS, IP_LIMIT_PER_MINUTE);
  const perInvite = new WindowCounter(DAY_MS, JOIN_LIMIT_PER_DAY);

  const router = new Router();
  router.on('GET', '/api/health', () => ({ ok: true }));

  // join 핸들러 앞에서 초대 토큰별 횟수를 센다 (본문은 한 번만 읽고 재사용된다)
  const limited: Pick<Router, 'on'> = {
    on(method, path, handler: Handler) {
      if (method !== 'POST' || path !== JOIN_PATH) return router.on(method, path, handler);
      return router.on(method, path, async (req, res) => {
        const { inviteToken } = await req.body();
        // 형식이 맞지 않는 값은 저장하지 않는다 (공격자가 고른 긴 문자열이 메모리에 쌓이지 않게)
        if (typeof inviteToken !== 'string' || !INVITE_TOKEN_FORMAT.test(inviteToken)) throw new HttpError(404, '초대 주소가 올바르지 않습니다');
        if (!perInvite.hit(inviteToken, now())) throw new HttpError(429, TOO_MANY);
        return handler(req, res);
      });
    },
  };
  // 외부 주소가 없으면 안내문에 넣을 주소가 없어 빈 문자열이 된다 (터널이 켜져야 의미가 있다)
  registerExternal(limited, { store: deps.store, hub: deps.hub, publicUrl: deps.publicUrl, localUrl: () => '', onAgentMessage: deps.onAgentMessage });

  return router.listener(() => false, (raw) => {
    const forwarded = raw.headers['cf-connecting-ip'];
    const ip = (Array.isArray(forwarded) ? forwarded[0] : forwarded) || raw.socket.remoteAddress || 'unknown';
    if (!perIp.hit(ip, now())) throw new HttpError(429, TOO_MANY);
  });
}
