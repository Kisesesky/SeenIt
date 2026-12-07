import type http from 'node:http';
import type { Adapters } from '../adapters/registry.js';
import { PROVIDERS } from '../adapters/registry.js';
import type { Store } from '../db.js';
import { GLOBAL, publishRoomActivity, type EventHub } from '../events.js';
import { delegationAvailability } from '../orchestrator/delegate.js';
import { RunBusyError, type RunManager } from '../orchestrator/runManager.js';
import { DelegationUnavailableError, startRoomRun } from '../orchestrator/startRun.js';
import { ROOM_TEMPLATES, createRoomFromTemplate, type RoomTemplateId } from '../rooms.js';
import type { Participant, ProviderId, Room } from '../types.js';
import { AutoReplyScheduler } from '../orchestrator/autoReply.js';
import { MAX_TEXT, registerExternal } from './external.js';
import { HttpError, MESSAGE_BODY_LIMIT, Router, type Req } from './router.js';
import { serveStatic } from './static.js';
import type { TunnelControl } from '../tunnel/tunnel.js';

const ROOM_NAME_MAX = 40;
const INSTRUCTIONS_MAX = 4000;

export type AppDeps = { store: Store; hub: EventHub; runs: RunManager; adapters: Adapters; publicDir: string | null; baseUrl: () => string; tunnel: TunnelControl; onAgentMessage?: (roomId: string) => void };

/**
 * 다른 웹사이트가 이 로컬 서버를 조작하지 못하게 막는다.
 * - Host 가 127.0.0.1:포트 / localhost:포트 가 아니면 거절 (DNS rebinding 방지)
 * - 상태를 바꾸는 요청은 JSON 만 받고 (사전 확인 없는 교차 사이트 요청 차단), 다른 Origin 이면 거절
 */
function pathOf(url: string | undefined): string {
  try { return new URL(url ?? '/', 'http://localhost').pathname; } catch { return ''; }
}

export function localOnlyGuard(baseUrl: () => string) {
  return (raw: http.IncomingMessage): void => {
    const port = new URL(baseUrl()).port;
    const allowedHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
    if (!allowedHosts.has(String(raw.headers.host ?? '').toLowerCase())) throw new HttpError(403, '허용되지 않은 주소입니다');
    const method = raw.method ?? 'GET';
    if (method === 'GET' || method === 'HEAD') return;
    // 비서 경로는 쿠키 없이 토큰으로 인증하므로 교차 사이트 요청 위조 대상이 아니다 (Host 검사만 유지)
    // 라우터와 같은 방식으로 경로를 정규화해서 판단한다 (/api/agent/../ 우회 방지)
    if (pathOf(raw.url).startsWith('/api/agent/')) return;
    const origin = raw.headers.origin;
    if (origin && !allowedHosts.has(origin.replace(/^https?:\/\//, '').toLowerCase())) throw new HttpError(403, '허용되지 않은 출처입니다');
    const type = String(raw.headers['content-type'] ?? '');
    const hasBody = Number(raw.headers['content-length'] ?? 0) > 0 || raw.headers['transfer-encoding'] !== undefined;
    if (hasBody && !type.toLowerCase().startsWith('application/json')) throw new HttpError(415, 'JSON 요청만 받습니다');
  };
}

const isProvider = (v: unknown): v is ProviderId => typeof v === 'string' && v in PROVIDERS;
const isTemplate = (v: unknown): v is RoomTemplateId => typeof v === 'string' && Object.hasOwn(ROOM_TEMPLATES, v);

/** 초대 토큰은 방 응답에 싣지 않는다 */
const publicRoom = ({ inviteToken: _token, ...room }: Room) => room;

export function createApp(deps: AppDeps): http.RequestListener {
  const { store, hub, runs, adapters, tunnel } = deps;
  const externalUrl = () => tunnel.status().url;
  const router = new Router();
  const autoReply = new AutoReplyScheduler({ store, hub, adapters, runs });
  const publicParticipant = (p: Participant) => ({ ...p, available: p.kind !== 'model' || Boolean(p.provider && adapters[p.provider]) });
  const roomFrom = (req: Req): Room => {
    const room = store.getRoom(req.params.roomId);
    if (!room) throw new HttpError(404, '방을 찾을 수 없습니다');
    return room;
  };
  const delegation = (roomId: string) => {
    const d = delegationAvailability(store, adapters, roomId);
    return d.ok ? { ok: true } : { ok: false, reason: d.reason };
  };
  const inviteUrlOf = (token: string) => {
    const external = externalUrl();
    return external ? `${external}/invite/${token}` : null;
  };
  const mustGet = (roomId: string, id: string) => {
    const p = store.getParticipant(id);
    if (!p || p.roomId !== roomId) throw new HttpError(404, '직원을 찾을 수 없습니다');
    return p;
  };
  const roomName = (v: unknown) => {
    const name = typeof v === 'string' ? v.trim() : '';
    if (!name || name.length > ROOM_NAME_MAX) throw new HttpError(400, `방 이름은 1~${ROOM_NAME_MAX}자여야 합니다`);
    return name;
  };

  // ---------- 방 ----------
  router.on('GET', '/api/rooms', () =>
    store.listRooms().map((r) => ({
      ...publicRoom(r),
      running: store.getActiveRun(r.id) !== null,
      lastSeq: store.listMessages(r.id, { limit: 1 }).at(-1)?.seq ?? 0,
    })));

  router.on('POST', '/api/rooms', async (req) => {
    const { name, template } = await req.body();
    const clean = roomName(name);
    if (!isTemplate(template)) throw new HttpError(400, '방 틀이 올바르지 않습니다');
    const room = createRoomFromTemplate(store, template, clean);
    hub.publish(GLOBAL, { type: 'rooms.updated' });
    return publicRoom(room);
  });

  router.on('PUT', '/api/rooms/:roomId', async (req) => {
    const room = roomFrom(req);
    const b = await req.body();
    const patch: Parameters<Store['updateRoom']>[1] = {};
    if (b.name !== undefined) patch.name = roomName(b.name);
    if (b.instructions !== undefined) {
      const text = typeof b.instructions === 'string' ? b.instructions.trim() : '';
      if (text.length > INSTRUCTIONS_MAX) throw new HttpError(400, `지시문은 ${INSTRUCTIONS_MAX}자까지 쓸 수 있습니다`);
      patch.instructions = text;
    }
    if (b.autoReply !== undefined) patch.autoReply = Boolean(b.autoReply);
    const saved = store.updateRoom(room.id, patch);
    hub.publish(GLOBAL, { type: 'rooms.updated' });
    return publicRoom(saved);
  });

  router.on('DELETE', '/api/rooms/:roomId', async (req) => {
    const room = roomFrom(req);
    if (store.listRooms().length <= 1) throw new HttpError(400, '마지막 방은 지울 수 없습니다');
    const active = store.getActiveRun(room.id);
    if (active) {
      runs.cancel(active.id);
      await runs.wait(active.id);
    }
    store.deleteRoom(room.id);
    hub.publish(GLOBAL, { type: 'rooms.updated' });
  });

  router.on('POST', '/api/rooms/:roomId/invite/rotate', (req) => {
    const room = roomFrom(req);
    const inviteToken = store.rotateInvite(room.id);
    return { inviteToken, inviteUrl: inviteUrlOf(inviteToken) };
  });

  router.on('DELETE', '/api/rooms/:roomId/agents/:participantId', (req) => {
    const room = roomFrom(req);
    const p = store.getParticipant(req.params.participantId);
    if (!p || p.roomId !== room.id || p.kind !== 'external') throw new HttpError(404, '외부 비서를 찾을 수 없습니다');
    store.removeExternalAgent(p.id);
    store.rotateInvite(room.id); // 내보낸 비서가 같은 초대 주소로 다시 들어오지 못하게
    hub.publish(room.id, { type: 'participants.updated' });
  });

  router.on('GET', '/api/rooms/:roomId/state', (req) => {
    const room = roomFrom(req);
    return {
      room: publicRoom(room),
      participants: store.listParticipants(room.id).map(publicParticipant),
      messages: store.listMessages(room.id, { limit: 200 }),
      activeRun: store.getActiveRun(room.id),
      workStates: runs.workStates(room.id),
      inviteUrl: inviteUrlOf(room.inviteToken),
      externalUrl: externalUrl(),
      delegation: delegation(room.id),
    };
  });

  router.on('GET', '/api/providers', () =>
    (Object.entries(PROVIDERS) as [ProviderId, (typeof PROVIDERS)[ProviderId]][]).map(([id, p]) => ({ id, label: p.label, available: Boolean(adapters[id]) })));

  router.on('GET', '/api/events', (req, res) => {
    const roomId = req.query.get('room');
    if (!roomId || !store.getRoom(roomId)) throw new HttpError(404, '방을 찾을 수 없습니다');
    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', connection: 'keep-alive' });
    res.write(': connected\n\n');
    const send = (e: unknown) => res.write(`data: ${JSON.stringify(e)}\n\n`);
    const offRoom = hub.subscribe(roomId, send);
    const offGlobal = hub.subscribe(GLOBAL, send);
    const ping = setInterval(() => res.write(': ping\n\n'), 15_000);
    res.on('close', () => { offRoom(); offGlobal(); clearInterval(ping); });
  });

  // ---------- 메시지·작업 ----------
  router.on('POST', '/api/rooms/:roomId/messages', async (req) => {
    const room = roomFrom(req);
    const { text, mode } = await req.body({ limit: MESSAGE_BODY_LIMIT });
    const clean = typeof text === 'string' ? text.trim() : '';
    if (!clean) throw new HttpError(400, '메시지를 입력하세요');
    if (clean.length > MAX_TEXT) throw new HttpError(400, `메시지는 ${MAX_TEXT}자까지 쓸 수 있습니다`);
    if (mode !== 'broadcast' && mode !== 'delegate') throw new HttpError(400, '모드가 올바르지 않습니다');
    if (store.getActiveRun(room.id)) throw new HttpError(409, '이미 작업 중입니다');
    if (mode === 'delegate') {
      const d = delegationAvailability(store, adapters, room.id);
      if (!d.ok) throw new HttpError(400, d.reason);
    }
    const user = store.listParticipants(room.id).find((p) => p.kind === 'user')!;
    const message = store.addMessage({ roomId: room.id, authorId: user.id, kind: 'chat', text: clean });
    hub.publish(room.id, { type: 'message.created', message });
    publishRoomActivity(store, hub, room.id);
    try {
      return { run: startRoomRun({ store, hub, adapters, runs }, room.id, mode) };
    } catch (err) {
      if (err instanceof RunBusyError) throw new HttpError(409, err.message);
      if (err instanceof DelegationUnavailableError) throw new HttpError(400, err.message);
      throw err;
    }
  });

  router.on('POST', '/api/rooms/:roomId/runs/:id/cancel', (req) => {
    const room = roomFrom(req);
    const run = store.getRun(req.params.id);
    if (!run || run.roomId !== room.id || !runs.cancel(run.id)) throw new HttpError(404, '진행 중인 작업이 없습니다');
  });

  // ---------- 직원 ----------
  router.on('POST', '/api/rooms/:roomId/participants', async (req) => {
    const room = roomFrom(req);
    const b = await req.body();
    const name = typeof b.name === 'string' ? b.name.trim().slice(0, 40) : '';
    if (!name) throw new HttpError(400, '이름이 필요합니다');
    if (!isProvider(b.provider)) throw new HttpError(400, '공급자가 올바르지 않습니다');
    const modelId = typeof b.modelId === 'string' ? b.modelId.trim() : '';
    if (!modelId) throw new HttpError(400, '모델 ID가 필요합니다');
    const maxOrder = Math.max(0, ...store.listParticipants(room.id).map((p) => p.sortOrder));
    const p = store.upsertParticipant({ roomId: room.id, kind: 'model', name, provider: b.provider, modelId, role: typeof b.role === 'string' ? b.role.trim() : '', enabled: b.enabled !== false, isLead: false, sortOrder: maxOrder + 1 });
    hub.publish(room.id, { type: 'participants.updated' });
    return publicParticipant(p);
  });

  router.on('PUT', '/api/rooms/:roomId/participants/:id', async (req) => {
    const room = roomFrom(req);
    const p = mustGet(room.id, req.params.id);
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
    hub.publish(room.id, { type: 'participants.updated' });
    return publicParticipant(saved);
  });

  router.on('DELETE', '/api/rooms/:roomId/participants/:id', (req) => {
    const room = roomFrom(req);
    const p = mustGet(room.id, req.params.id);
    if (p.kind === 'user') throw new HttpError(400, '사용자는 삭제할 수 없습니다');
    store.deleteParticipant(p.id);
    hub.publish(room.id, { type: 'participants.updated' });
  });

  router.on('POST', '/api/rooms/:roomId/participants/:id/lead', (req) => {
    const room = roomFrom(req);
    const p = mustGet(room.id, req.params.id);
    if (p.kind !== 'model') throw new HttpError(400, 'AI 직원만 팀장이 될 수 있습니다');
    store.setLead(room.id, p.id);
    hub.publish(room.id, { type: 'participants.updated' });
  });

  router.on('GET', '/api/tunnel', () => tunnel.status());

  router.on('POST', '/api/tunnel/start', async (req) => {
    const body = await req.body();
    let status;
    try {
      status = await tunnel.start({ install: body?.install === true });
    } catch (err) {
      throw new HttpError(500, (err as Error).message);
    }
    if (status.state === 'on') store.setSetting('tunnel.enabled', '1');
    return status;
  });

  router.on('POST', '/api/tunnel/stop', () => {
    tunnel.stop();
    store.setSetting('tunnel.enabled', '0');
    return tunnel.status();
  });

  router.on('GET', '/api/health', () => ({ app: 'seenit' }));

  // 같은 컴퓨터의 비서·curl 시험용 (요청 수 제한 없음)
  const onAgentMessage = deps.onAgentMessage ?? ((roomId: string) => autoReply.onAgentMessage(roomId));
  registerExternal(router, { store, hub, publicUrl: externalUrl, localUrl: deps.baseUrl, onAgentMessage });
  return router.listener(serveStatic(deps.publicDir), localOnlyGuard(deps.baseUrl));
}
