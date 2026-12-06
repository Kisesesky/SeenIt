import { test, expect, afterEach } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { openStore } from '../src/server/db.js';
import { EventHub } from '../src/server/events.js';
import { RunManager } from '../src/server/orchestrator/runManager.js';
import { createApp } from '../src/server/http/api.js';
import { FakeAdapter, type Script } from './helpers/fakeAdapter.js';

const KEY = 'sk-very-secret-key-123';
const servers: http.Server[] = [];
afterEach(() => { servers.splice(0).forEach((s) => { s.closeAllConnections(); s.close(); }); });

async function boot(scripts: Record<string, Script | Script[]> = {}, adaptersOverride?: object) {
  const store = openStore(':memory:'); store.ensureRoom('main');
  const hub = new EventHub(); const runs = new RunManager(store, hub);
  const fake = new FakeAdapter(scripts);
  const adapters = (adaptersOverride ?? { anthropic: fake, openai: fake }) as any;
  let base = '';
  const server = http.createServer(createApp({ store, hub, runs, adapters, publicDir: null, baseUrl: () => base }));
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const api = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text();
    let json: any; try { json = JSON.parse(text); } catch { json = text; }
    return { status: res.status, json, text };
  };
  const waitIdle = async () => { for (let i = 0; i < 200; i++) { if (!store.getActiveRun('main')) return; await new Promise((r) => setTimeout(r, 10)); } throw new Error('still running'); };
  const id = (n: string) => store.listParticipants('main').find((p) => p.name === n)!.id;
  return { store, runs, api, base, waitIdle, id, fake };
}
const quick = { 'claude-opus-5-5': { reply: ['a'] }, 'gpt-5.6-sol': { reply: ['b'] }, 'gpt-5.5': { reply: ['c'] } };

test('GET /api/state never contains API key strings', async () => {
  const b = await boot();
  const r = await b.api('GET', '/api/state');
  expect(r.status).toBe(200);
  expect(r.text).not.toContain(KEY);
  expect(r.json.participants.filter((p: any) => p.kind === 'model')).toHaveLength(7);
  expect(r.json.participants.find((p: any) => p.name === '클로드').available).toBe(true);
  expect(r.json.participants.find((p: any) => p.name === '그록').available).toBe(false);
  expect(r.json.inviteUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/invite\//);
  expect(r.json.delegation).toEqual({ ok: true });
  const p = await b.api('GET', '/api/providers');
  expect(p.text).not.toContain(KEY);
  expect(p.json.find((x: any) => x.id === 'anthropic').available).toBe(true);
});

test('POST /api/messages broadcast → run started, messages appear', async () => {
  const b = await boot(quick);
  const r = await b.api('POST', '/api/messages', { text: '안녕', mode: 'broadcast' });
  expect(r.status).toBe(200);
  expect(r.json.run.mode).toBe('broadcast');
  await b.waitIdle();
  const s = await b.api('GET', '/api/state');
  expect(s.json.messages.map((m: any) => m.text)).toEqual(expect.arrayContaining(['안녕', 'a', 'b', 'c']));
  expect(s.json.activeRun).toBeNull();
});

test('second POST while running → 409', async () => {
  const b = await boot({ 'claude-opus-5-5': { hang: [] }, 'gpt-5.6-sol': { hang: [] }, 'gpt-5.5': { hang: [] } });
  await b.api('POST', '/api/messages', { text: '1', mode: 'broadcast' });
  const r = await b.api('POST', '/api/messages', { text: '2', mode: 'broadcast' });
  expect(r.status).toBe(409);
  expect(r.json.error).toBe('이미 작업 중입니다');
  expect(b.store.listMessages('main').filter((m) => m.text === '2')).toHaveLength(0);
});

test('blank text → 400, too long → 400, bad mode → 400', async () => {
  const b = await boot();
  expect((await b.api('POST', '/api/messages', { text: '   ', mode: 'broadcast' })).status).toBe(400);
  expect((await b.api('POST', '/api/messages', { text: 'x'.repeat(8001), mode: 'broadcast' })).status).toBe(400);
  expect((await b.api('POST', '/api/messages', { text: 'hi', mode: 'nope' })).status).toBe(400);
});

test('delegate when lead unavailable → 400 with reason', async () => {
  const b = await boot({}, { openai: new FakeAdapter({}) });
  const r = await b.api('POST', '/api/messages', { text: 'hi', mode: 'delegate' });
  expect(r.status).toBe(400);
  expect(r.json.error).toBe('팀장(클로드)을 사용할 수 없습니다');
  expect((await b.api('GET', '/api/state')).json.delegation).toEqual({ ok: false, reason: '팀장(클로드)을 사용할 수 없습니다' });
});

test('state after reconnect includes activeRun and workStates', async () => {
  const b = await boot({ 'claude-opus-5-5': { hang: ['쓰는 중'] }, 'gpt-5.6-sol': { hang: [] }, 'gpt-5.5': { hang: [] } });
  const { json } = await b.api('POST', '/api/messages', { text: '오래 걸리는 일', mode: 'broadcast' });
  await new Promise((r) => setTimeout(r, 30));
  const s = await b.api('GET', '/api/state');
  expect(s.json.activeRun.id).toBe(json.run.id);
  expect(s.json.workStates).toEqual(expect.arrayContaining([{ participantId: b.id('클로드'), state: 'working' }]));
  expect(s.json.messages.find((m: any) => m.authorId === b.id('클로드')).text).toBe('쓰는 중');
  await b.api('POST', `/api/runs/${json.run.id}/cancel`);
  await b.waitIdle();
});

test('SSE stream delivers message.created', async () => {
  const b = await boot(quick);
  const ac = new AbortController();
  const res = await fetch(b.base + '/api/events', { signal: ac.signal });
  expect(res.headers.get('content-type')).toContain('text/event-stream');
  const reader = res.body!.getReader();
  await b.api('POST', '/api/messages', { text: '이벤트', mode: 'broadcast' });
  let buf = '';
  while (!buf.includes('"message.created"')) buf += new TextDecoder().decode((await reader.read()).value);
  ac.abort();
  await b.waitIdle();
});

test('cancel endpoint ends run cancelled', async () => {
  const b = await boot({ 'claude-opus-5-5': { hang: [] }, 'gpt-5.6-sol': { hang: [] }, 'gpt-5.5': { hang: [] } });
  const { json } = await b.api('POST', '/api/messages', { text: 'x', mode: 'broadcast' });
  expect((await b.api('POST', `/api/runs/${json.run.id}/cancel`)).status).toBe(204);
  await b.waitIdle();
  expect(b.store.getRun(json.run.id)!.status).toBe('cancelled');
  expect((await b.api('POST', `/api/runs/nope/cancel`)).status).toBe(404);
});

test('participant CRUD and lead switch', async () => {
  const b = await boot();
  const created = await b.api('POST', '/api/participants', { name: '소넷', provider: 'anthropic', modelId: 'claude-sonnet-5-5', role: '검토', enabled: true });
  expect(created.status).toBe(200);
  expect(created.json.kind).toBe('model');
  const upd = await b.api('PUT', `/api/participants/${created.json.id}`, { role: '최종 검토', enabled: false });
  expect(upd.json.role).toBe('최종 검토');
  expect(upd.json.enabled).toBe(false);
  expect(upd.json.name).toBe('소넷');
  expect((await b.api('POST', `/api/participants/${b.id('GPT')}/lead`)).status).toBe(204);
  expect(b.store.getParticipant(b.id('GPT'))!.isLead).toBe(true);
  expect((await b.api('DELETE', `/api/participants/${created.json.id}`)).status).toBe(204);
  const userId = b.store.listParticipants('main').find((p) => p.kind === 'user')!.id;
  expect((await b.api('DELETE', `/api/participants/${userId}`)).status).toBe(400);
  expect((await b.api('POST', '/api/participants', { name: '', provider: 'anthropic', modelId: 'x' })).status).toBe(400);
  expect((await b.api('POST', '/api/participants', { name: 'a', provider: 'nope', modelId: 'x' })).status).toBe(400);
});

test('invite page renders for valid token, 404 otherwise', async () => {
  const b = await boot();
  const { json } = await b.api('GET', '/api/state');
  const page = await fetch(json.inviteUrl);
  expect(page.status).toBe(200);
  const text = await page.text();
  expect(text).toContain('/api/agent/join');
  expect(text).toContain('60');
  expect((await fetch(b.base + '/invite/wrong')).status).toBe(404);
});

test('external agent join → post → appears in state, no run started', async () => {
  const b = await boot();
  const invite = (await b.api('GET', '/api/state')).json.inviteUrl.split('/').pop();
  const join = await b.api('POST', '/api/agent/join', { inviteToken: invite, name: '부이2' });
  expect(join.status).toBe(200);
  const auth = { authorization: `Bearer ${join.json.agentToken}` };
  const post = await b.api('POST', '/api/agent/messages', { text: '외부에서 인사' }, auth);
  expect(post.status).toBe(200);
  const read = await b.api('GET', '/api/agent/messages?after=0', undefined, auth);
  expect(read.json.messages.map((m: any) => m.text)).toContain('외부에서 인사');
  expect(read.json.lastSeq).toBeGreaterThan(0);
  expect(b.store.getActiveRun('main')).toBeNull();
  const st = await b.api('GET', '/api/state');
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
  expect((await b.api('POST', '/api/messages', { text: 'x'.repeat(70_000), mode: 'broadcast' })).status).toBe(413);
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
  expect(await rawRequest(b.base, { method: 'GET', path: '/api/state', headers: { host: 'evil.example' } })).toBe(403);
  expect(await rawRequest(b.base, { method: 'GET', path: '/api/state', headers: { host: new URL(b.base).host } })).toBe(200);
  expect(await rawRequest(b.base, { method: 'GET', path: '/api/state', headers: { host: `localhost:${new URL(b.base).port}` } })).toBe(200);
});

test('state-changing request without JSON content-type is rejected (CSRF)', async () => {
  const b = await boot(quick);
  const status = await rawRequest(b.base, { method: 'POST', path: '/api/messages', headers: { host: new URL(b.base).host, 'content-type': 'text/plain' }, body: JSON.stringify({ text: 'x', mode: 'broadcast' }) });
  expect(status).toBe(415);
  expect(b.store.getActiveRun('main')).toBeNull();
  const cross = await rawRequest(b.base, { method: 'POST', path: '/api/messages', headers: { host: new URL(b.base).host, 'content-type': 'application/json', origin: 'https://evil.example' }, body: JSON.stringify({ text: 'x', mode: 'broadcast' }) });
  expect(cross).toBe(403);
});

test('GET /api/health identifies the app', async () => {
  const b = await boot();
  expect((await b.api('GET', '/api/health')).json).toEqual({ app: 'seenit' });
});

test('JSON null or array body → 400, not 500', async () => {
  const b = await boot();
  expect((await b.api('POST', '/api/messages', null)).status).toBe(400);
  expect((await b.api('POST', '/api/participants', [1])).status).toBe(400);
});
