import { test, expect } from 'vitest';
import { openStore } from '../src/server/db.js';
import { EventHub } from '../src/server/events.js';
import { RunManager } from '../src/server/orchestrator/runManager.js';
import { runBroadcast, activeStaff } from '../src/server/orchestrator/broadcast.js';
import { AdapterError } from '../src/server/adapters/types.js';
import { FakeAdapter, type Script } from './helpers/fakeAdapter.js';

// 기본 직원 7명 중 anthropic(클로드) + openai(GPT, 코덱스)만 어댑터를 준다.
function setup(scripts: Record<string, Script | Script[]>) {
  const store = openStore(':memory:'); store.ensureRoom('main');
  const hub = new EventHub(); const runs = new RunManager(store, hub);
  const fake = new FakeAdapter(scripts);
  const adapters = { anthropic: fake, openai: fake };
  const user = store.listParticipants('main').find((p) => p.kind === 'user')!;
  store.addMessage({ roomId: 'main', authorId: user.id, kind: 'chat', text: '이름 지어줘' });
  const byName = (n: string) => store.listParticipants('main').find((p) => p.name === n)!;
  const answers = () => store.listMessages('main').filter((m) => m.runId);
  return { store, hub, runs, fake, adapters, byName, answers };
}

test('every active staff answers in its own message', async () => {
  const s = setup({ 'claude-opus-5-5': { reply: ['클', '로드'] }, 'gpt-5.6-sol': { reply: ['GPT답'] }, 'gpt-5.5': { reply: ['코덱스답'] } });
  const r = s.runs.start('main', 'broadcast', (ctx) => runBroadcast(s, ctx, 'main'));
  await s.runs.wait(r.id);
  const byAuthor = Object.fromEntries(s.answers().map((m) => [s.store.getParticipant(m.authorId)!.name, m]));
  expect(byAuthor['클로드'].text).toBe('클로드');
  expect(byAuthor['GPT'].text).toBe('GPT답');
  expect(byAuthor['코덱스'].text).toBe('코덱스답');
  expect(Object.values(byAuthor).every((m) => m.done && m.kind === 'chat')).toBe(true);
  expect(s.store.getRun(r.id)!.status).toBe('done');
  expect(s.fake.calls[0].turns).toEqual([{ role: 'user', content: '[나] 이름 지어줘' }]);
});

test('one failing adapter does not stop others', async () => {
  const s = setup({ 'claude-opus-5-5': { reply: ['ok'] }, 'gpt-5.6-sol': { fail: new AdapterError('인증 실패 (API 키 확인)', 'auth') }, 'gpt-5.5': { reply: ['ok2'] } });
  const states: string[] = [];
  s.hub.subscribe('main', (e) => { if (e.type === 'work.state' && e.participantId === s.byName('GPT').id) states.push(e.state); });
  const r = s.runs.start('main', 'broadcast', (ctx) => runBroadcast(s, ctx, 'main'));
  await s.runs.wait(r.id);
  const gpt = s.answers().find((m) => m.authorId === s.byName('GPT').id)!;
  expect(gpt.text).toBe('⚠️ 인증 실패 (API 키 확인)');
  expect(gpt.kind).toBe('error');   // 다음 질문의 맥락에 들어가지 않도록
  expect(gpt.done).toBe(true);
  expect(states).toEqual(['working', 'failed']);
  expect(s.answers().filter((m) => m.text.startsWith('ok'))).toHaveLength(2);
  expect(s.store.getRun(r.id)!.status).toBe('done');
});

test('cancel keeps partial text with (중단됨)', async () => {
  const s = setup({ 'claude-opus-5-5': { hang: ['반쯤 '] }, 'gpt-5.6-sol': { hang: ['쓰다가'] }, 'gpt-5.5': { hang: [] } });
  const r = s.runs.start('main', 'broadcast', (ctx) => runBroadcast(s, ctx, 'main'));
  await new Promise((res) => setTimeout(res, 30));
  s.runs.cancel(r.id);
  await s.runs.wait(r.id);
  const claude = s.answers().find((m) => m.authorId === s.byName('클로드').id)!;
  expect(claude.text).toBe('반쯤 \n(중단됨)');
  expect(s.answers().every((m) => m.done)).toBe(true);
  expect(s.store.getRun(r.id)!.status).toBe('cancelled');
});

test('staff without adapter or disabled is skipped', () => {
  const s = setup({});
  s.store.upsertParticipant({ ...s.byName('코덱스'), enabled: false });
  expect(activeStaff(s.store, s.adapters, 'main').map((p) => p.name)).toEqual(['클로드', 'GPT']);
});

test('no active staff → system message', async () => {
  const s = setup({});
  const r = s.runs.start('main', 'broadcast', (ctx) => runBroadcast({ ...s, adapters: {} }, ctx, 'main'));
  await s.runs.wait(r.id);
  const sys = s.answers().find((m) => m.kind === 'system')!;
  expect(sys.text).toBe('사용할 수 있는 AI가 없습니다. .env에 API 키를 넣어주세요.');
});

test('an answer that finished just before cancel is kept as a full answer', async () => {
  let runId = '';
  const s = setup({
    'claude-opus-5-5': async (req) => { req.onDelta('다 했음'); await new Promise((r) => setTimeout(r, 5)); s.runs.cancel(runId); return '다 했음'; },
    'gpt-5.6-sol': { hang: ['반'] }, 'gpt-5.5': { hang: ['반'] },
  });
  const r = s.runs.start('main', 'broadcast', (ctx) => runBroadcast(s, ctx, 'main'));
  runId = r.id;
  await s.runs.wait(r.id);
  const claude = s.answers().find((m) => m.authorId === s.byName('클로드').id)!;
  expect(claude.text).toBe('다 했음');
});

test('only recent history is read from the store', async () => {
  const s = setup({ 'claude-opus-5-5': { reply: ['a'] }, 'gpt-5.6-sol': { reply: ['b'] }, 'gpt-5.5': { reply: ['c'] } });
  const user = s.store.listParticipants('main').find((p) => p.kind === 'user')!;
  for (let i = 0; i < 300; i++) s.store.addMessage({ roomId: 'main', authorId: user.id, kind: 'chat', text: `옛말 ${i}` });
  const seen: Array<number | undefined> = [];
  const orig = s.store.listMessages.bind(s.store);
  s.store.listMessages = (roomId, opts = {}) => { seen.push(opts.limit); return orig(roomId, opts); };
  const r = s.runs.start('main', 'broadcast', (ctx) => runBroadcast(s, ctx, 'main'));
  await s.runs.wait(r.id);
  expect(seen.length).toBeGreaterThan(0);
  expect(seen.every((l) => l !== undefined && l <= 200)).toBe(true);
});
