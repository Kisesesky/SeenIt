import { test, expect, afterEach } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { openStore } from '../src/server/db.js';
import { EventHub } from '../src/server/events.js';
import { createPublicApp, WindowCounter } from '../src/server/http/publicServer.js';

const KEY = 'sk-very-secret-key-123';
const servers: http.Server[] = [];
afterEach(() => { servers.splice(0).forEach((s) => { s.closeAllConnections(); s.close(); }); delete process.env.ANTHROPIC_API_KEY; });

async function bootPublic(publicUrl: string | null = 'https://abc.trycloudflare.com') {
  process.env.ANTHROPIC_API_KEY = KEY;
  const store = openStore(':memory:'); store.ensureRoom('main');
  const hub = new EventHub();
  let clock = 1_000_000;
  const notified: string[] = [];
  const server = http.createServer(createPublicApp({ store, hub, publicUrl: () => publicUrl, onAgentMessage: (r) => notified.push(r), now: () => clock }));
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const inviteToken = store.getRoom('main')!.inviteToken;
  return { store, base, inviteToken, notified, advance: (ms: number) => { clock += ms; } };
}

const LOCAL_ONLY = ['/', '/index.html', '/app.js', '/rooms.js', '/api/rooms', '/api/rooms/main/state', '/api/providers', '/api/events?room=main'];
test.each(LOCAL_ONLY)('public server does not serve %s', async (p) => {
  const b = await bootPublic();
  expect((await fetch(b.base + p)).status).toBe(404);
});

test('public server refuses state-changing local routes', async () => {
  const b = await bootPublic();
  for (const [m, p] of [['POST', '/api/rooms'], ['DELETE', '/api/rooms/main'], ['POST', '/api/rooms/main/messages'], ['POST', '/api/rooms/main/participants']])
    expect((await fetch(b.base + p, { method: m, headers: { 'content-type': 'application/json' }, body: '{}' })).status).toBe(404);
});

test('public server serves health, invite, join, messages', async () => {
  const b = await bootPublic();
  const h = await fetch(b.base + '/api/health');
  expect(h.status).toBe(200);
  const inv = await fetch(`${b.base}/invite/${b.inviteToken}`, { headers: { host: 'abc.trycloudflare.com' } });
  expect(inv.status).toBe(200);
  expect(await inv.text()).toContain('https://abc.trycloudflare.com/api/agent/join');
  const join = await fetch(b.base + '/api/agent/join', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ inviteToken: b.inviteToken, name: '제미나이' }) });
  expect(join.status).toBe(200);
  const { agentToken } = await join.json() as { agentToken: string };
  const auth = { authorization: `Bearer ${agentToken}` };
  const post = await fetch(b.base + '/api/agent/messages', { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify({ text: '안녕하세요' }) });
  expect(post.status).toBe(200);
  expect(b.notified).toEqual(['main']);
  const got = await fetch(b.base + '/api/agent/messages?after=0', { headers: auth });
  expect(got.status).toBe(200);
  const j = await got.json() as { messages: Array<{ text: string }> };
  expect(j.messages.map((m) => m.text)).toContain('안녕하세요');
});

test('no API key string appears in any public response', async () => {
  const b = await bootPublic();
  const bodies: string[] = [];
  const grab = async (r: Response) => { bodies.push(await r.text()); return r; };
  await grab(await fetch(b.base + '/api/health'));
  await grab(await fetch(`${b.base}/invite/${b.inviteToken}`));
  const join = await grab(await fetch(b.base + '/api/agent/join', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ inviteToken: b.inviteToken, name: '비서' }) }));
  const { agentToken } = JSON.parse(bodies[2]) as { agentToken: string };
  expect(join.status).toBe(200);
  const auth = { authorization: `Bearer ${agentToken}` };
  await grab(await fetch(b.base + '/api/agent/messages', { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify({ text: 'hi' }) }));
  await grab(await fetch(b.base + '/api/agent/messages?after=0', { headers: auth }));
  await grab(await fetch(b.base + '/api/rooms/main/state'));
  expect(bodies).toHaveLength(6);
  for (const body of bodies) expect(body).not.toContain(KEY);
});

test('61st request in a minute from one IP → 429, other IP fine, next minute fine', async () => {
  const b = await bootPublic();
  const hit = (ip: string) => fetch(b.base + '/api/health', { headers: { 'cf-connecting-ip': ip } });
  for (let i = 0; i < 60; i++) expect((await hit('1.1.1.1')).status).toBe(200);
  const blocked = await hit('1.1.1.1');
  expect(blocked.status).toBe(429);
  expect(await blocked.json()).toEqual({ error: '요청이 너무 많습니다' });
  expect((await hit('2.2.2.2')).status).toBe(200);
  b.advance(61_000);
  expect((await hit('1.1.1.1')).status).toBe(200);
});

test('21st join with one invite token in a day → 429, other token and next day fine', async () => {
  const b = await bootPublic();
  const join = (token: string, i: number, ip: string) => fetch(b.base + '/api/agent/join', { method: 'POST', headers: { 'content-type': 'application/json', 'cf-connecting-ip': ip }, body: JSON.stringify({ inviteToken: token, name: `비서${i}` }) });
  // IP를 바꿔 가며 IP 제한을 피하고 토큰 제한만 확인한다
  for (let i = 0; i < 20; i++) expect((await join(b.inviteToken, i, `10.0.0.${i}`)).status).toBe(200);
  const blocked = await join(b.inviteToken, 21, '10.0.1.1');
  expect(blocked.status).toBe(429);
  expect(await blocked.json()).toEqual({ error: '요청이 너무 많습니다' });
  // 잘못된 토큰도 값마다 따로 센다 (404이지만 429는 아님)
  expect((await join('x'.repeat(32), 1, '10.0.2.1')).status).toBe(404);
  b.advance(24 * 3_600_000 + 1000);
  expect((await join(b.inviteToken, 22, '10.0.3.1')).status).toBe(200);
});

test('malformed or oversized invite token → 404 and nothing is counted', async () => {
  const b = await bootPublic();
  const join = (token: unknown) => fetch(b.base + '/api/agent/join', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ inviteToken: token, name: '비서' }) });
  for (const t of ['짧음', 'a'.repeat(60_000), 'a'.repeat(31), 'a'.repeat(33), 'a'.repeat(31) + '!', 42, null]) {
    const r = await join(t);
    expect(r.status).toBe(404);
    expect(await r.json()).toEqual({ error: '초대 주소가 올바르지 않습니다' });
  }
  // 형식 위반이 한도를 소모하지 않는다: 진짜 토큰은 여전히 20번 들어간다
  for (let i = 0; i < 20; i++) expect((await fetch(b.base + '/api/agent/join', { method: 'POST', headers: { 'content-type': 'application/json', 'cf-connecting-ip': `9.9.9.${i}` }, body: JSON.stringify({ inviteToken: b.inviteToken, name: `n${i}` }) })).status).toBe(200);
});

test('WindowCounter caps tracked keys: full map of live keys limits new keys, expired ones are pruned', () => {
  const c = new WindowCounter(1000, 5, 3);
  expect(c.hit('a', 0)).toBe(true);
  expect(c.hit('b', 0)).toBe(true);
  expect(c.hit('c', 0)).toBe(true);
  expect(c.hit('d', 10)).toBe(false);
  expect(c.size).toBe(3);
  expect(c.hit('a', 10)).toBe(true);
  expect(c.hit('d', 1500)).toBe(true);
  expect(c.size).toBe(1);
});
