import { test, expect } from 'vitest';
import { openStore } from '../src/server/db.js';
import { EventHub } from '../src/server/events.js';
import { RunManager } from '../src/server/orchestrator/runManager.js';
import { parseAssignments, delegationAvailability, runDelegate } from '../src/server/orchestrator/delegate.js';
import { AdapterError, type GenerateRequest } from '../src/server/adapters/types.js';
import { FakeAdapter, type Script } from './helpers/fakeAdapter.js';

function setup(scripts: Record<string, Script | Script[]>) {
  const store = openStore(':memory:'); store.ensureRoom('main');
  const hub = new EventHub(); const runs = new RunManager(store, hub);
  const fake = new FakeAdapter(scripts);
  const adapters = { anthropic: fake, openai: fake };
  const user = store.listParticipants('main').find((p) => p.kind === 'user')!;
  store.addMessage({ roomId: 'main', authorId: user.id, kind: 'chat', text: '신제품 이름 지어줘' });
  const id = (n: string) => store.listParticipants('main').find((p) => p.name === n)!.id;
  const run = async () => { const r = runs.start('main', 'delegate', (ctx) => runDelegate({ store, hub, adapters }, ctx, 'main')); await runs.wait(r.id); return store.getRun(r.id)!; };
  const runMsgs = () => store.listMessages('main').filter((m) => m.runId);
  return { store, fake, adapters, id, run, runMsgs };
}
const plan = (...a: Array<[string, string]>) => JSON.stringify({ assignments: a.map(([participantId, task]) => ({ participantId, task })) });

test('parseAssignments accepts valid JSON wrapped in prose', () => {
  expect(parseAssignments(`좋아요.\n${plan(['a', '조사'])}\n끝`, new Set(['a', 'b']))).toEqual([{ participantId: 'a', task: '조사' }]);
});

test.each([
  ['not json', 'hello'],
  ['empty', '{"assignments":[]}'],
  ['unknown id', plan(['zzz', 'x'])],
  ['lead itself', plan(['lead', 'x'])],
  ['empty task', plan(['a', '  '])],
  ['duplicate', plan(['a', 'x'], ['a', 'y'])],
  ['wrong shape', '{"foo":1}'],
])('parseAssignments rejects %s', (_name, raw) => {
  expect(typeof parseAssignments(raw, new Set(['a', 'b']))).toBe('string');
});

test('full flow: assignment message, staff answers, final message from lead', async () => {
  let s!: ReturnType<typeof setup>;
  const leadCalls: GenerateRequest[] = [];
  s = setup({
    'claude-opus-5-5': [
      (req) => { leadCalls.push(req); return plan([s.id('GPT'), '후보 10개'], [s.id('코덱스'), '도메인 확인']); },
      (req) => { leadCalls.push(req); req.onDelta('최종: '); req.onDelta('A안'); return '최종: A안'; },
    ],
    'gpt-5.6-sol': { reply: ['후보들'] },
    'gpt-5.5': { reply: ['도메인 OK'] },
  });
  const run = await s.run();
  expect(run.status).toBe('done');
  const kinds = s.runMsgs().map((m) => m.kind);
  expect(kinds[0]).toBe('assignment');
  expect(kinds.at(-1)).toBe('final');
  const assignment = s.runMsgs()[0];
  expect(assignment.authorId).toBe(s.id('클로드'));
  expect(assignment.text).toContain('• GPT: 후보 10개');
  expect(s.runMsgs().at(-1)!.text).toBe('최종: A안');
  const gptCall = s.fake.calls.find((c) => c.modelId === 'gpt-5.6-sol')!;
  expect(gptCall.turns).toEqual([{ role: 'user', content: '원래 요청:\n신제품 이름 지어줘\n\n당신이 맡은 일:\n후보 10개' }]);
  expect(leadCalls[1].turns.at(-1)!.content).toContain('후보들');
  expect(leadCalls[1].turns.at(-1)!.content).toContain('도메인 OK');
});

test('bad plan twice → run failed, no staff called', async () => {
  const s = setup({ 'claude-opus-5-5': { reply: ['계획 없음'] } });
  const run = await s.run();
  expect(run.status).toBe('failed');
  expect(s.fake.calls.map((c) => c.modelId)).toEqual(['claude-opus-5-5', 'claude-opus-5-5']);
  expect(s.runMsgs().find((m) => m.kind === 'error')!.text).toContain('팀장이 업무를 배정하지 못했습니다');
});

test('bad plan once then good plan → proceeds', async () => {
  let s!: ReturnType<typeof setup>;
  s = setup({
    'claude-opus-5-5': [{ reply: ['몰라'] }, () => plan([s.id('GPT'), '일']), { reply: ['끝'] }],
    'gpt-5.6-sol': { reply: ['함'] },
  });
  const run = await s.run();
  expect(run.status).toBe('done');
  expect(s.fake.calls[1].turns.at(-1)!.content).toContain('형식');
});

test('a failing staff is reported to lead and final still produced', async () => {
  let s!: ReturnType<typeof setup>;
  const leadCalls: GenerateRequest[] = [];
  s = setup({
    'claude-opus-5-5': [() => plan([s.id('GPT'), '일']), (req) => { leadCalls.push(req); return '그래도 정리'; }],
    'gpt-5.6-sol': { fail: new AdapterError('요청 한도 초과', 'rate_limit') },
  });
  const run = await s.run();
  expect(run.status).toBe('done');
  expect(leadCalls[0].turns.at(-1)!.content).toContain('실패: 요청 한도 초과');
  expect(s.runMsgs().at(-1)!.kind).toBe('final');
});

test('lead unavailable → delegationAvailability not ok with reason', () => {
  const s = setup({});
  expect(delegationAvailability(s.store, {}, 'main')).toEqual({ ok: false, reason: '팀장(클로드)을 사용할 수 없습니다' });
  s.store.upsertParticipant({ ...s.store.getParticipant(s.id('클로드'))!, enabled: false });
  expect(delegationAvailability(s.store, s.adapters, 'main').ok).toBe(false);
  const ok = delegationAvailability(s.store, { anthropic: s.fake }, 'main');
  expect(ok).toEqual({ ok: false, reason: '팀장(클로드)을 사용할 수 없습니다' });
});

test('no staff besides lead → not ok', () => {
  const s = setup({});
  expect(delegationAvailability(s.store, { anthropic: s.fake }, 'main')).toEqual({ ok: false, reason: '일을 맡길 직원이 없습니다' });
  expect(delegationAvailability(s.store, s.adapters, 'main').ok).toBe(true);
});

test('cancel during staff work → no final message', async () => {
  let s!: ReturnType<typeof setup>;
  s = setup({ 'claude-opus-5-5': [() => plan([s.id('GPT'), '일'])], 'gpt-5.6-sol': { hang: ['하는 중'] } });
  const r = s.store; void r;
  const runs = new RunManager(s.store, new EventHub());
  const started = runs.start('main', 'delegate', (ctx) => runDelegate({ store: s.store, hub: new EventHub(), adapters: s.adapters }, ctx, 'main'));
  await new Promise((res) => setTimeout(res, 40));
  runs.cancel(started.id);
  await runs.wait(started.id);
  expect(s.store.getRun(started.id)!.status).toBe('cancelled');
  expect(s.runMsgs().some((m) => m.kind === 'final')).toBe(false);
  expect(s.fake.calls.filter((c) => c.modelId === 'claude-opus-5-5')).toHaveLength(1);
});

test('lead API error while planning → run failed with reason, lead marked failed', async () => {
  const s = setup({ 'claude-opus-5-5': { fail: new AdapterError('인증 실패 (API 키 확인)', 'auth') } });
  const run = await s.run();
  expect(run.status).toBe('failed');
  expect(s.runMsgs().find((m) => m.kind === 'error')!.text).toBe('⚠️ 팀장(클로드) 오류: 인증 실패 (API 키 확인)');
});
