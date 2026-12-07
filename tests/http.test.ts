import { test, expect, afterEach, vi } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { openStore } from '../src/server/db.js';
import { EventHub } from '../src/server/events.js';
import { RunManager } from '../src/server/orchestrator/runManager.js';
import { createApp } from '../src/server/http/api.js';
import { fakeTunnel } from './helpers/fakeTunnel.js';
import { FakeAdapter, type Script } from './helpers/fakeAdapter.js';

const KEY = 'sk-very-secret-key-123';
const servers: http.Server[] = [];
afterEach(() => { servers.splice(0).forEach((s) => { s.closeAllConnections(); s.close(); }); });

async function boot(scripts: Record<string, Script | Script[]> = {}, adaptersOverride?: object, opts: { externalUrl?: () => string | null } = {}) {
  const store = openStore(':memory:'); store.ensureRoom('main');
  const hub = new EventHub(); const runs = new RunManager(store, hub);
  const fake = new FakeAdapter(scripts);
  const adapters = (adaptersOverride ?? { anthropic: fake, openai: fake }) as any;
  let base = '';
  const server = http.createServer(createApp({ store, hub, runs, adapters, publicDir: null, baseUrl: () => base, tunnel: fakeTunnel(opts.externalUrl ?? (() => base)) }));
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const api = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text();
    let json: any; try { json = JSON.parse(text); } catch { json = text; }
    return { status: res.status, json, text };
  };
  const idle = async (roomId: string) => { for (let i = 0; i < 200; i++) { if (!store.getActiveRun(roomId)) return; await new Promise((r) => setTimeout(r, 10)); } throw new Error('still running'); };
  const waitIdle = () => idle('main');
  // 방의 SSE를 열어 fn을 돌리는 동안 받은 이벤트를 모은다
  const collectEvents = async (roomId: string, fn: () => Promise<void>) => {
    const ac = new AbortController();
    const res = await fetch(`${base}/api/events?room=${roomId}`, { signal: ac.signal });
    const reader = res.body!.getReader();
    let buf = '';
    const pump = (async () => { try { for (;;) { const { value, done } = await reader.read(); if (done) return; buf += new TextDecoder().decode(value); } } catch { /* 중단 */ } })();
    await fn();
    await new Promise((r) => setTimeout(r, 50));
    ac.abort();
    await pump;
    return buf.split('\n').filter((l) => l.startsWith('data: ')).map((l) => JSON.parse(l.slice(6)) as { type: string; roomId?: string });
  };
  const id = (n: string) => store.listParticipants('main').find((p) => p.name === n)!.id;
  // 방의 현재 초대 토큰으로 외부 비서로 들어온다
  const join = async (roomId: string, name: string) => (await api('POST', '/api/agent/join', { inviteToken: store.getRoom(roomId)!.inviteToken, name })).json;
  return { store, runs, api, base, join, waitIdle, idle, collectEvents, id, fake };
}
const quick = { 'claude-opus-5-5': { reply: ['a'] }, 'gpt-5.6-sol': { reply: ['b'] }, 'gpt-5.5': { reply: ['c'] } };

test('GET /api/state never contains API key strings', async () => {
  const b = await boot();
  const r = await b.api('GET', '/api/rooms/main/state');
  expect(r.status).toBe(200);
  expect(r.text).not.toContain(KEY);
  expect(r.json.participants.filter((p: any) => p.kind === 'model')).toHaveLength(7);
  expect(r.json.participants.find((p: any) => p.name === '클로드').available).toBe(true);
  expect(r.json.participants.find((p: any) => p.name === '그록').available).toBe(false);
  expect(r.json.inviteUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/invite\//);
  expect(r.json.externalUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
  expect(r.json.room).toMatchObject({ id: 'main', name: '일반' });
  expect(r.json.room.inviteToken).toBeUndefined();
  expect(r.json.delegation).toEqual({ ok: true });
  const p = await b.api('GET', '/api/providers');
  expect(p.text).not.toContain(KEY);
  expect(p.json.find((x: any) => x.id === 'anthropic').available).toBe(true);
});

test('POST /api/messages broadcast → run started, messages appear', async () => {
  const b = await boot(quick);
  const r = await b.api('POST', '/api/rooms/main/messages', { text: '안녕', mode: 'broadcast' });
  expect(r.status).toBe(200);
  expect(r.json.run.mode).toBe('broadcast');
  await b.waitIdle();
  const s = await b.api('GET', '/api/rooms/main/state');
  expect(s.json.messages.map((m: any) => m.text)).toEqual(expect.arrayContaining(['안녕', 'a', 'b', 'c']));
  expect(s.json.activeRun).toBeNull();
});

test('second POST while running → 409', async () => {
  const b = await boot({ 'claude-opus-5-5': { hang: [] }, 'gpt-5.6-sol': { hang: [] }, 'gpt-5.5': { hang: [] } });
  await b.api('POST', '/api/rooms/main/messages', { text: '1', mode: 'broadcast' });
  const r = await b.api('POST', '/api/rooms/main/messages', { text: '2', mode: 'broadcast' });
  expect(r.status).toBe(409);
  expect(r.json.error).toBe('이미 작업 중입니다');
  expect(b.store.listMessages('main').filter((m) => m.text === '2')).toHaveLength(0);
});

test('blank text → 400, too long → 400, bad mode → 400', async () => {
  const b = await boot();
  expect((await b.api('POST', '/api/rooms/main/messages', { text: '   ', mode: 'broadcast' })).status).toBe(400);
  expect((await b.api('POST', '/api/rooms/main/messages', { text: 'x'.repeat(100_001), mode: 'broadcast' })).status).toBe(400);
  expect((await b.api('POST', '/api/rooms/main/messages', { text: 'hi', mode: 'nope' })).status).toBe(400);
});

test('delegate when lead unavailable → 400 with reason', async () => {
  const b = await boot({}, { openai: new FakeAdapter({}) });
  const r = await b.api('POST', '/api/rooms/main/messages', { text: 'hi', mode: 'delegate' });
  expect(r.status).toBe(400);
  expect(r.json.error).toBe('팀장(클로드)을 사용할 수 없습니다');
  expect((await b.api('GET', '/api/rooms/main/state')).json.delegation).toEqual({ ok: false, reason: '팀장(클로드)을 사용할 수 없습니다' });
});

test('state after reconnect includes activeRun and workStates', async () => {
  const b = await boot({ 'claude-opus-5-5': { hang: ['쓰는 중'] }, 'gpt-5.6-sol': { hang: [] }, 'gpt-5.5': { hang: [] } });
  const { json } = await b.api('POST', '/api/rooms/main/messages', { text: '오래 걸리는 일', mode: 'broadcast' });
  await new Promise((r) => setTimeout(r, 30));
  const s = await b.api('GET', '/api/rooms/main/state');
  expect(s.json.activeRun.id).toBe(json.run.id);
  expect(s.json.workStates).toEqual(expect.arrayContaining([{ participantId: b.id('클로드'), state: 'working' }]));
  expect(s.json.messages.find((m: any) => m.authorId === b.id('클로드')).text).toBe('쓰는 중');
  await b.api('POST', `/api/rooms/main/runs/${json.run.id}/cancel`);
  await b.waitIdle();
});

test('SSE stream delivers message.created', async () => {
  const b = await boot(quick);
  const ac = new AbortController();
  const res = await fetch(b.base + '/api/events?room=main', { signal: ac.signal });
  expect(res.headers.get('content-type')).toContain('text/event-stream');
  const reader = res.body!.getReader();
  await b.api('POST', '/api/rooms/main/messages', { text: '이벤트', mode: 'broadcast' });
  let buf = '';
  while (!buf.includes('"message.created"')) buf += new TextDecoder().decode((await reader.read()).value);
  ac.abort();
  await b.waitIdle();
});

test('cancel endpoint ends run cancelled', async () => {
  const b = await boot({ 'claude-opus-5-5': { hang: [] }, 'gpt-5.6-sol': { hang: [] }, 'gpt-5.5': { hang: [] } });
  const { json } = await b.api('POST', '/api/rooms/main/messages', { text: 'x', mode: 'broadcast' });
  expect((await b.api('POST', `/api/rooms/main/runs/${json.run.id}/cancel`)).status).toBe(204);
  await b.waitIdle();
  expect(b.store.getRun(json.run.id)!.status).toBe('cancelled');
  expect((await b.api('POST', `/api/rooms/main/runs/nope/cancel`)).status).toBe(404);
});

test('participant CRUD and lead switch', async () => {
  const b = await boot();
  const created = await b.api('POST', '/api/rooms/main/participants', { name: '소넷', provider: 'anthropic', modelId: 'claude-sonnet-5-5', role: '검토', enabled: true });
  expect(created.status).toBe(200);
  expect(created.json.kind).toBe('model');
  const upd = await b.api('PUT', `/api/rooms/main/participants/${created.json.id}`, { role: '최종 검토', enabled: false });
  expect(upd.json.role).toBe('최종 검토');
  expect(upd.json.enabled).toBe(false);
  expect(upd.json.name).toBe('소넷');
  expect((await b.api('POST', `/api/rooms/main/participants/${b.id('GPT')}/lead`)).status).toBe(204);
  expect(b.store.getParticipant(b.id('GPT'))!.isLead).toBe(true);
  expect((await b.api('DELETE', `/api/rooms/main/participants/${created.json.id}`)).status).toBe(204);
  const userId = b.store.listParticipants('main').find((p) => p.kind === 'user')!.id;
  expect((await b.api('DELETE', `/api/rooms/main/participants/${userId}`)).status).toBe(400);
  expect((await b.api('POST', '/api/rooms/main/participants', { name: '', provider: 'anthropic', modelId: 'x' })).status).toBe(400);
  expect((await b.api('POST', '/api/rooms/main/participants', { name: 'a', provider: 'nope', modelId: 'x' })).status).toBe(400);
});

test('invite page renders for valid token, 404 otherwise', async () => {
  const b = await boot();
  const { json } = await b.api('GET', '/api/rooms/main/state');
  expect(json.inviteUrl).toMatch(/\/invite\//);
  const page = await fetch(json.inviteUrl);
  expect(page.status).toBe(200);
  const text = await page.text();
  expect(text).toContain('/api/agent/join');
  expect(text).toContain('60');
  expect((await fetch(b.base + '/invite/wrong')).status).toBe(404);
});

test('external agent join → post → appears in state, no run started', async () => {
  const b = await boot();
  const invite = (await b.api('GET', '/api/rooms/main/state')).json.inviteUrl.split('/').pop();
  const join = await b.api('POST', '/api/agent/join', { inviteToken: invite, name: '부이2' });
  expect(join.status).toBe(200);
  const auth = { authorization: `Bearer ${join.json.agentToken}` };
  const post = await b.api('POST', '/api/agent/messages', { text: '외부에서 인사' }, auth);
  expect(post.status).toBe(200);
  const read = await b.api('GET', '/api/agent/messages?after=0', undefined, auth);
  expect(read.json.messages.map((m: any) => m.text)).toContain('외부에서 인사');
  expect(read.json.lastSeq).toBeGreaterThan(0);
  expect(b.store.getActiveRun('main')).toBeNull();
  const st = await b.api('GET', '/api/rooms/main/state');
  expect(st.json.participants.find((p: any) => p.name === '부이2').kind).toBe('external');
  expect((await b.api('POST', '/api/agent/join', { inviteToken: 'bad', name: 'x' })).status).toBe(404);
});

test('agent endpoints reject bad token with 401', async () => {
  const b = await boot();
  expect((await b.api('GET', '/api/agent/messages?after=0', undefined, { authorization: 'Bearer bad' })).status).toBe(401);
  expect((await b.api('POST', '/api/agent/messages', { text: 'x' })).status).toBe(401);
});

test('unknown route → 404, oversize body → 413', async () => {
  const b = await boot();
  expect((await b.api('GET', '/api/nope')).status).toBe(404);
  expect((await b.api('POST', '/api/rooms', { name: 'x'.repeat(70_000), template: 'blank' })).status).toBe(413);
  expect((await b.api('POST', '/api/rooms/main/messages', { text: 'x'.repeat(1_100_000), mode: 'broadcast' })).status).toBe(413);
});

function rawRequest(base: string, opts: { method: string; path: string; headers: Record<string, string>; body?: string }) {
  const u = new URL(base);
  return new Promise<number>((resolve, reject) => {
    const req = http.request({ host: u.hostname, port: u.port, method: opts.method, path: opts.path, headers: opts.headers }, (res) => { res.resume(); resolve(res.statusCode!); });
    req.on('error', reject); req.end(opts.body);
  });
}

test('foreign Host header is rejected (DNS rebinding)', async () => {
  const b = await boot(quick);
  expect(await rawRequest(b.base, { method: 'GET', path: '/api/rooms/main/state', headers: { host: 'evil.example' } })).toBe(403);
  expect(await rawRequest(b.base, { method: 'GET', path: '/api/rooms/main/state', headers: { host: new URL(b.base).host } })).toBe(200);
  expect(await rawRequest(b.base, { method: 'GET', path: '/api/rooms/main/state', headers: { host: `localhost:${new URL(b.base).port}` } })).toBe(200);
});

test('state-changing request without JSON content-type is rejected (CSRF)', async () => {
  const b = await boot(quick);
  const status = await rawRequest(b.base, { method: 'POST', path: '/api/rooms/main/messages', headers: { host: new URL(b.base).host, 'content-type': 'text/plain' }, body: JSON.stringify({ text: 'x', mode: 'broadcast' }) });
  expect(status).toBe(415);
  expect(b.store.getActiveRun('main')).toBeNull();
  const cross = await rawRequest(b.base, { method: 'POST', path: '/api/rooms/main/messages', headers: { host: new URL(b.base).host, 'content-type': 'application/json', origin: 'https://evil.example' }, body: JSON.stringify({ text: 'x', mode: 'broadcast' }) });
  expect(cross).toBe(403);
});

test('GET /api/health identifies the app', async () => {
  const b = await boot();
  expect((await b.api('GET', '/api/health')).json).toEqual({ app: 'seenit' });
});

test('JSON null or array body → 400, not 500', async () => {
  const b = await boot();
  expect((await b.api('POST', '/api/rooms/main/messages', null)).status).toBe(400);
  expect((await b.api('POST', '/api/rooms/main/participants', [1])).status).toBe(400);
});

test('rooms API: create from template, list, rename, delete', async () => {
  const b = await boot();
  const res = await b.api('POST', '/api/rooms', { name: '주간회의', template: 'minutes' });
  const room = res.json;
  expect(room).toMatchObject({ name: '주간회의', autoReply: true });
  expect(room.inviteToken).toBeUndefined();
  const list = (await b.api('GET', '/api/rooms')).json;
  expect(list.map((r: any) => r.name)).toEqual(['일반', '주간회의']);
  expect(list.every((r: any) => r.inviteToken === undefined && r.running === false && r.lastSeq === 0)).toBe(true);
  expect((await b.api('PUT', `/api/rooms/${room.id}`, { name: '회의' })).status).toBe(200);
  expect((await b.api('DELETE', `/api/rooms/${room.id}`)).status).toBe(204);
  expect((await b.api('DELETE', '/api/rooms/main')).status).toBe(400);
});

test('room create/update validation', async () => {
  const b = await boot();
  expect((await b.api('POST', '/api/rooms', { name: '', template: 'blank' })).status).toBe(400);
  expect((await b.api('POST', '/api/rooms', { name: 'x'.repeat(41), template: 'blank' })).status).toBe(400);
  expect((await b.api('POST', '/api/rooms', { name: 'ok', template: 'nope' })).status).toBe(400);
  expect((await b.api('PUT', '/api/rooms/main', { instructions: 'x'.repeat(4001) })).status).toBe(400);
  const ok = await b.api('PUT', '/api/rooms/main', { instructions: '짧게', autoReply: true });
  expect(ok.json).toMatchObject({ instructions: '짧게', autoReply: true });
  expect(ok.json.inviteToken).toBeUndefined();
  expect((await b.api('PUT', '/api/rooms/nope', { name: 'x' })).status).toBe(404);
});

test('deleting a room cancels its run and removes everything', async () => {
  const b = await boot({ 'claude-opus-5-5': { hang: ['쓰는 중'] } });
  const room = (await b.api('POST', '/api/rooms', { name: 'X', template: 'minutes' })).json;
  await b.api('POST', `/api/rooms/${room.id}/messages`, { text: '회의 내용', mode: 'broadcast' });
  expect(b.store.getActiveRun(room.id)).not.toBeNull();
  expect((await b.api('DELETE', `/api/rooms/${room.id}`)).status).toBe(204);
  expect(b.store.getRoom(room.id)).toBeNull();
  expect(b.store.getActiveRun(room.id)).toBeNull();
});

test('100,000 Korean characters are accepted, 100,001 rejected', async () => {
  const b = await boot({ 'claude-opus-5-5': { reply: ['ok'] }, 'gpt-5.6-sol': { reply: ['ok'] }, 'gpt-5.5': { reply: ['ok'] } });
  expect((await b.api('POST', '/api/rooms/main/messages', { text: '가'.repeat(100_000), mode: 'broadcast' })).status).toBe(200);
  await b.idle('main');
  expect((await b.api('POST', '/api/rooms/main/messages', { text: '가'.repeat(100_001), mode: 'broadcast' })).status).toBe(400);
});

test('events of one room do not reach a stream of another room', async () => {
  const b = await boot({ 'claude-opus-5-5': { reply: ['A답'] }, 'gpt-5.6-sol': { reply: ['A답'] }, 'gpt-5.5': { reply: ['A답'] } });
  const other = (await b.api('POST', '/api/rooms', { name: 'B', template: 'blank' })).json;
  const events = await b.collectEvents(other.id, async () => {
    await b.api('POST', '/api/rooms/main/messages', { text: '질문', mode: 'broadcast' });
    await b.idle('main');
  });
  expect(events.some((e) => e.type === 'message.created')).toBe(false);
  expect(events.some((e) => e.type === 'room.activity' && e.roomId === 'main')).toBe(true);
});

test('state of unknown room → 404; participant of another room → 404', async () => {
  const b = await boot();
  expect((await b.api('GET', '/api/rooms/nope/state')).status).toBe(404);
  expect((await b.api('POST', '/api/rooms/nope/messages', { text: 'x', mode: 'broadcast' })).status).toBe(404);
  const other = (await b.api('POST', '/api/rooms', { name: 'B', template: 'blank' })).json;
  expect((await b.api('PUT', `/api/rooms/${other.id}/participants/${b.id('클로드')}`, { role: 'x' })).status).toBe(404);
  expect((await b.api('DELETE', `/api/rooms/${other.id}/participants/${b.id('클로드')}`)).status).toBe(404);
  expect((await b.api('POST', `/api/rooms/${other.id}/participants/${b.id('클로드')}/lead`)).status).toBe(404);
  expect((await b.api('DELETE', `/api/rooms/${other.id}/agents/${b.id('클로드')}`)).status).toBe(404);
});

test('a successful run remembers the room last mode', async () => {
  const b = await boot(quick);
  expect(b.store.getRoom('main')!.lastMode).toBe('broadcast');
  const r = await b.api('POST', '/api/rooms/main/messages', { text: '맡겨', mode: 'delegate' });
  expect(r.status).toBe(200);
  expect(b.store.getRoom('main')!.lastMode).toBe('delegate');
  await b.waitIdle();
});

test('inviteUrl and externalUrl are null without an external address', async () => {
  const b = await boot({}, undefined, { externalUrl: () => null });
  const s = (await b.api('GET', '/api/rooms/main/state')).json;
  expect(s.inviteUrl).toBeNull();
  expect(s.externalUrl).toBeNull();
});

test('rotate invite changes the token; agent removal needs an external member of that room', async () => {
  const b = await boot();
  const before = b.store.getRoom('main')!.inviteToken;
  const rot = await b.api('POST', '/api/rooms/main/invite/rotate');
  expect(rot.status).toBe(200);
  expect(rot.json.inviteToken).not.toBe(before);
  expect(rot.json.inviteUrl).toContain(rot.json.inviteToken);

  const join = (await b.api('POST', '/api/agent/join', { inviteToken: rot.json.inviteToken, name: '부이' })).json;
  const auth = { authorization: `Bearer ${join.agentToken}` };
  // 모델 직원은 내보낼 수 없다
  expect((await b.api('DELETE', `/api/rooms/main/agents/${b.id('클로드')}`)).status).toBe(404);
  const tokenBefore = b.store.getRoom('main')!.inviteToken;
  expect((await b.api('DELETE', `/api/rooms/main/agents/${join.participantId}`)).status).toBe(204);
  expect(b.store.getRoom('main')!.inviteToken).not.toBe(tokenBefore);
  expect((await b.api('GET', '/api/agent/messages?after=0', undefined, auth)).status).toBe(401);
});

test('agent can use ?token= and form body', async () => {
  const b = await boot();
  const { agentToken } = await b.join('main', '부이');
  const post = await fetch(`${b.base}/api/agent/messages?token=${agentToken}`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'text=' + encodeURIComponent('안녕') });
  expect(post.status).toBe(200);
  const read = await (await fetch(`${b.base}/api/agent/messages?after=0&token=${agentToken}`)).json();
  expect(read.messages.at(-1)).toMatchObject({ author: '부이', text: '안녕' });
});
test('joining again with the same name keeps one participant and revokes the old token', async () => {
  const b = await boot();
  const first = await b.join('main', '하크');
  const second = await b.join('main', '하크');
  expect(second).toMatchObject({ participantId: first.participantId, rejoined: true });
  expect(first.rejoined).toBe(false);
  expect(b.store.listParticipants('main').filter((p) => p.name === '하크')).toHaveLength(1);
  expect((await fetch(`${b.base}/api/agent/messages?token=${first.agentToken}`)).status).toBe(401);
  expect((await fetch(`${b.base}/api/agent/messages?token=${second.agentToken}`)).status).toBe(200);
});
test('removed agent: token dead, invite rotated, same name joins as a new participant with the new invite', async () => {
  const b = await boot();
  const a = await b.join('main', '하크');
  const oldInvite = b.store.getRoom('main')!.inviteToken;
  expect((await b.api('DELETE', `/api/rooms/main/agents/${a.participantId}`)).status).toBe(204);
  expect((await fetch(`${b.base}/api/agent/messages?token=${a.agentToken}`)).status).toBe(401);
  expect((await fetch(`${b.base}/invite/${oldInvite}`)).status).toBe(404);
  const again = await b.join('main', '하크');
  expect(again.participantId).not.toBe(a.participantId);
});
test('invite page tells agents to reuse their token and offers ?token= and form', async () => {
  const b = await boot();
  const md = await (await fetch(`${b.base}/invite/${b.store.getRoom('main')!.inviteToken}`)).text();
  expect(md).toContain('이미 agentToken이 있으면 다시 참여 등록하지 마세요. 주소만 이 페이지의 새 주소로 바꾸고 같은 토큰을 계속 쓰세요.');
  expect(md).toContain('헤더를 붙일 수 없으면 주소 끝에 ?token=<agentToken> 을 붙여도 됩니다.');
  expect(md).toContain('JSON을 보낼 수 없으면 text=<할 말> 형식(폼)으로 보내도 됩니다.');
  expect(md).toContain('100000자');
});
test('invite and join use the public url when set, else the local one', async () => {
  const pub = await boot({}, undefined, { externalUrl: () => 'https://abc.example' });
  expect(await (await fetch(`${pub.base}/invite/${pub.store.getRoom('main')!.inviteToken}`)).text()).toContain('https://abc.example/api/agent/join');
  const local = await boot({}, undefined, { externalUrl: () => null });
  expect(await (await fetch(`${local.base}/invite/${local.store.getRoom('main')!.inviteToken}`)).text()).toContain(`${local.base}/api/agent/join`);
});
test('urlencoded POST to non-agent local routes still gets 415', async () => {
  const b = await boot();
  const status = await rawRequest(b.base, { method: 'POST', path: '/api/rooms/main/messages', headers: { host: new URL(b.base).host, 'content-type': 'application/x-www-form-urlencoded' }, body: 'text=x&mode=broadcast' });
  expect(status).toBe(415);
  // 비서 경로는 토큰 인증이라 폼 본문과 다른 Origin 을 허용하지만 Host 검사는 유지한다
  for (const path of ['/api/agent/../rooms/main/messages', '/api/agent/%2e%2e/rooms/main/messages']) {
    expect(await rawRequest(b.base, { method: 'POST', path, headers: { host: new URL(b.base).host, 'content-type': 'application/x-www-form-urlencoded', origin: 'https://x.example' }, body: 'text=x&mode=broadcast' })).toBe(403);
  }
  const agentForm = await rawRequest(b.base, { method: 'POST', path: '/api/agent/messages', headers: { host: new URL(b.base).host, 'content-type': 'application/x-www-form-urlencoded', origin: 'https://x.example' }, body: 'text=x' });
  expect(agentForm).toBe(401);
  const badHost = await rawRequest(b.base, { method: 'POST', path: '/api/agent/messages', headers: { host: 'evil.example', 'content-type': 'application/x-www-form-urlencoded' }, body: 'text=x' });
  expect(badHost).toBe(403);
});
test('token is not logged on request errors', async () => {
  const b = await boot();
  const a = await b.join('main', '부이');
  const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
  // 저장소 오류로 500 경로(console.error)를 실제로 타게 한다
  vi.spyOn(b.store, 'addMessage').mockImplementation(() => { throw new Error('boom'); });
  const res = await fetch(`${b.base}/api/agent/messages?token=${a.agentToken}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"text":"x"}' });
  expect(res.status).toBe(500);
  expect(spy).toHaveBeenCalled();
  expect(JSON.stringify(spy.mock.calls)).not.toContain(a.agentToken);
  spy.mockRestore();
});
