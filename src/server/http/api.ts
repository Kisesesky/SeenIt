import type http from 'node:http';
import type { Adapters } from '../adapters/registry.js';
import { PROVIDERS } from '../adapters/registry.js';
import type { Store } from '../db.js';
import type { EventHub } from '../events.js';
import { runBroadcast } from '../orchestrator/broadcast.js';
import { delegationAvailability, runDelegate } from '../orchestrator/delegate.js';
import { RunBusyError, type RunManager } from '../orchestrator/runManager.js';
import type { Participant, ProviderId } from '../types.js';
import { MAX_TEXT, registerExternal } from './external.js';
import { HttpError, Router } from './router.js';
import { serveStatic } from './static.js';

export const ROOM = 'main';

export type AppDeps = { store: Store; hub: EventHub; runs: RunManager; adapters: Adapters; publicDir: string | null; baseUrl: () => string };

/**
 * 다른 웹사이트가 이 로컬 서버를 조작하지 못하게 막는다.
 * - Host 가 127.0.0.1:포트 / localhost:포트 가 아니면 거절 (DNS rebinding 방지)
 * - 상태를 바꾸는 요청은 JSON 만 받고 (사전 확인 없는 교차 사이트 요청 차단), 다른 Origin 이면 거절
 */
export function localOnlyGuard(baseUrl: () => string) {
  return (raw: http.IncomingMessage): void => {
    const port = new URL(baseUrl()).port;
    const allowedHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
    if (!allowedHosts.has(String(raw.headers.host ?? '').toLowerCase())) throw new HttpError(403, '허용되지 않은 주소입니다');
    const method = raw.method ?? 'GET';
    if (method === 'GET' || method === 'HEAD') return;
    const origin = raw.headers.origin;
    if (origin && !allowedHosts.has(origin.replace(/^https?:\/\//, '').toLowerCase())) throw new HttpError(403, '허용되지 않은 출처입니다');
    const type = String(raw.headers['content-type'] ?? '');
    const hasBody = Number(raw.headers['content-length'] ?? 0) > 0 || raw.headers['transfer-encoding'] !== undefined;
    if (hasBody && !type.toLowerCase().startsWith('application/json')) throw new HttpError(415, 'JSON 요청만 받습니다');
  };
}

const isProvider = (v: unknown): v is ProviderId => typeof v === 'string' && v in PROVIDERS;

export function createApp(deps: AppDeps): http.RequestListener {
  const { store, hub, runs, adapters } = deps;
  const router = new Router();
  const publicParticipant = (p: Participant) => ({ ...p, available: p.kind !== 'model' || Boolean(p.provider && adapters[p.provider]) });
  const delegation = () => {
    const d = delegationAvailability(store, adapters, ROOM);
    return d.ok ? { ok: true } : { ok: false, reason: d.reason };
  };
  const changed = () => hub.publish(ROOM, { type: 'participants.updated' });
  const mustGet = (id: string) => {
    const p = store.getParticipant(id);
    if (!p || p.roomId !== ROOM) throw new HttpError(404, '직원을 찾을 수 없습니다');
    return p;
  };

  router.on('GET', '/api/state', () => ({
    participants: store.listParticipants(ROOM).map(publicParticipant),
    messages: store.listMessages(ROOM, { limit: 200 }),
    activeRun: store.getActiveRun(ROOM),
    workStates: runs.workStates(ROOM),
    inviteUrl: `${deps.baseUrl()}/invite/${store.ensureRoom(ROOM).inviteToken}`,
    delegation: delegation(),
  }));

  router.on('GET', '/api/providers', () =>
    (Object.entries(PROVIDERS) as [ProviderId, (typeof PROVIDERS)[ProviderId]][]).map(([id, p]) => ({ id, label: p.label, available: Boolean(adapters[id]) })));

  router.on('GET', '/api/events', (_req, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', connection: 'keep-alive' });
    res.write(': connected\n\n');
    const off = hub.subscribe(ROOM, (e) => res.write(`data: ${JSON.stringify(e)}\n\n`));
    const ping = setInterval(() => res.write(': ping\n\n'), 15_000);
    res.on('close', () => { off(); clearInterval(ping); });
  });

  router.on('POST', '/api/messages', async (req) => {
    const { text, mode } = await req.body();
    const clean = typeof text === 'string' ? text.trim() : '';
    if (!clean) throw new HttpError(400, '메시지를 입력하세요');
    if (clean.length > MAX_TEXT) throw new HttpError(400, `메시지는 ${MAX_TEXT}자까지 쓸 수 있습니다`);
    if (mode !== 'broadcast' && mode !== 'delegate') throw new HttpError(400, '모드가 올바르지 않습니다');
    if (store.getActiveRun(ROOM)) throw new HttpError(409, '이미 작업 중입니다');
    if (mode === 'delegate') {
      const d = delegationAvailability(store, adapters, ROOM);
      if (!d.ok) throw new HttpError(400, d.reason);
    }
    const user = store.listParticipants(ROOM).find((p) => p.kind === 'user')!;
    const message = store.addMessage({ roomId: ROOM, authorId: user.id, kind: 'chat', text: clean });
    hub.publish(ROOM, { type: 'message.created', message });
    try {
      const orchestrator = { store, hub, adapters };
      const run = runs.start(ROOM, mode, (ctx) => (mode === 'broadcast' ? runBroadcast(orchestrator, ctx, ROOM) : runDelegate(orchestrator, ctx, ROOM)));
      return { run };
    } catch (err) {
      if (err instanceof RunBusyError) throw new HttpError(409, err.message);
      throw err;
    }
  });

  router.on('POST', '/api/runs/:id/cancel', (req) => {
    if (!runs.cancel(req.params.id)) throw new HttpError(404, '진행 중인 작업이 없습니다');
  });

  router.on('POST', '/api/participants', async (req) => {
    const b = await req.body();
    const name = typeof b.name === 'string' ? b.name.trim().slice(0, 40) : '';
    if (!name) throw new HttpError(400, '이름이 필요합니다');
    if (!isProvider(b.provider)) throw new HttpError(400, '공급자가 올바르지 않습니다');
    const modelId = typeof b.modelId === 'string' ? b.modelId.trim() : '';
    if (!modelId) throw new HttpError(400, '모델 ID가 필요합니다');
    const maxOrder = Math.max(0, ...store.listParticipants(ROOM).map((p) => p.sortOrder));
    const p = store.upsertParticipant({ roomId: ROOM, kind: 'model', name, provider: b.provider, modelId, role: typeof b.role === 'string' ? b.role.trim() : '', enabled: b.enabled !== false, isLead: false, sortOrder: maxOrder + 1 });
    changed();
    return publicParticipant(p);
  });

  router.on('PUT', '/api/participants/:id', async (req) => {
    const p = mustGet(req.params.id);
    const b = await req.body();
    const next = { ...p };
    if (b.name !== undefined) { const n = String(b.name).trim().slice(0, 40); if (!n) throw new HttpError(400, '이름이 필요합니다'); next.name = n; }
    if (b.role !== undefined) next.role = String(b.role).trim();
    if (b.enabled !== undefined) next.enabled = Boolean(b.enabled);
    if (p.kind === 'model') {
      if (b.provider !== undefined) { if (!isProvider(b.provider)) throw new HttpError(400, '공급자가 올바르지 않습니다'); next.provider = b.provider; }
      if (b.modelId !== undefined) { const m = String(b.modelId).trim(); if (!m) throw new HttpError(400, '모델 ID가 필요합니다'); next.modelId = m; }
    }
    const saved = store.upsertParticipant(next);
    changed();
    return publicParticipant(saved);
  });

  router.on('DELETE', '/api/participants/:id', (req) => {
    const p = mustGet(req.params.id);
    if (p.kind === 'user') throw new HttpError(400, '사용자는 삭제할 수 없습니다');
    store.deleteParticipant(p.id);
    changed();
  });

  router.on('POST', '/api/participants/:id/lead', (req) => {
    const p = mustGet(req.params.id);
    if (p.kind !== 'model') throw new HttpError(400, 'AI 직원만 팀장이 될 수 있습니다');
    store.setLead(ROOM, p.id);
    changed();
  });

  router.on('GET', '/api/health', () => ({ app: 'ai-company' }));

  registerExternal(router, { store, hub, baseUrl: deps.baseUrl });
  return router.listener(serveStatic(deps.publicDir), localOnlyGuard(deps.baseUrl));
}
