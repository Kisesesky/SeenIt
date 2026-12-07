import { test, expect, vi } from 'vitest';
import { openStore } from '../src/server/db.js';
import { EventHub } from '../src/server/events.js';
import { RunManager } from '../src/server/orchestrator/runManager.js';
import { AutoReplyScheduler, AUTO_RUN_LIMIT, AUTO_RUN_WINDOW_MS } from '../src/server/orchestrator/autoReply.js';
import { NO_STAFF_TEXT } from '../src/server/orchestrator/broadcast.js';
import { FakeAdapter, type Script } from './helpers/fakeAdapter.js';

const PAUSE_TEXT = '자동 답하기를 잠시 멈췄습니다. 1시간 안에 자동 작업이 10번을 넘었습니다.';
const MODELS = ['claude-opus-5-5', 'gpt-5.6-sol', 'gpt-5.5'];

function setup(scripts: Record<string, Script | Script[]>, opts: { autoReply?: boolean; noAdapters?: boolean } = {}) {
  const store = openStore(':memory:'); store.ensureRoom('main');
  store.updateRoom('main', { autoReply: opts.autoReply ?? true });
  const hub = new EventHub(); const runs = new RunManager(store, hub);
  const fake = new FakeAdapter(scripts);
  const adapters = opts.noAdapters ? {} : { anthropic: fake, openai: fake };
  let clock = 1_000_000;
  const scheduler = new AutoReplyScheduler({ store, hub, adapters, runs }, () => clock);
  const started: string[] = [];
  const realStart = runs.start.bind(runs);
  vi.spyOn(runs, 'start').mockImplementation((roomId, mode, body) => { const r = realStart(roomId, mode, body); started.push(r.id); return r; });
  const idle = async () => { for (const id of [...started]) await runs.wait(id); await new Promise((r) => setTimeout(r, 5)); for (const id of [...started]) await runs.wait(id); };
  const pauseNotices = () => store.listMessages('main').filter((m) => m.text === PAUSE_TEXT);
  return { store, runs, fake, scheduler, started, idle, pauseNotices, advance: (ms: number) => { clock += ms; } };
}
const replyAll = (): Record<string, Script> => Object.fromEntries(MODELS.map((m) => [m, { reply: ['네'] }]));

test('agent message starts a run with the room last mode when auto reply is on', async () => {
  const s = setup(replyAll());
  s.store.updateRoom('main', { lastMode: 'broadcast' });
  s.scheduler.onAgentMessage('main');
  expect(s.started).toHaveLength(1);
  await s.idle();
  expect(s.store.getRun(s.started[0])!.mode).toBe('broadcast');
  expect(s.store.getRun(s.started[0])!.status).toBe('done');
});

test('auto reply off: agent message is only stored', async () => {
  const s = setup(replyAll(), { autoReply: false });
  s.scheduler.onAgentMessage('main');
  await s.idle();
  expect(s.started).toHaveLength(0);
  expect(s.fake.calls).toHaveLength(0);
});

test('messages that arrive during a run start exactly one follow-up run', async () => {
  const s = setup(Object.fromEntries(MODELS.map((m) => [m, [{ hang: ['…'] }, { reply: ['네'] }]])));
  s.scheduler.onAgentMessage('main');
  expect(s.started).toHaveLength(1);
  s.scheduler.onAgentMessage('main');
  s.scheduler.onAgentMessage('main');
  s.scheduler.onAgentMessage('main');
  expect(s.started).toHaveLength(1);
  s.runs.cancel(s.started[0]);
  await s.idle();
  expect(s.started).toHaveLength(2);
  expect(s.store.getRun(s.started[1])!.status).toBe('done');
});

test('model replies never trigger auto reply', async () => {
  const s = setup(replyAll());
  s.scheduler.onAgentMessage('main');
  await s.idle();
  await new Promise((r) => setTimeout(r, 20));
  expect(s.started).toHaveLength(1);
  expect(s.store.listMessages('main').some((m) => m.kind === 'chat' && m.runId)).toBe(true);
});

test('11th auto run within an hour is refused with one notice', async () => {
  const s = setup(replyAll());
  for (let i = 0; i < AUTO_RUN_LIMIT; i++) { s.scheduler.onAgentMessage('main'); await s.idle(); }
  expect(s.started).toHaveLength(AUTO_RUN_LIMIT);
  s.scheduler.onAgentMessage('main'); s.scheduler.onAgentMessage('main');
  await s.idle();
  expect(s.started).toHaveLength(AUTO_RUN_LIMIT);
  expect(s.pauseNotices()).toHaveLength(1);
  s.advance(AUTO_RUN_WINDOW_MS + 1);
  s.scheduler.onAgentMessage('main');
  await s.idle();
  expect(s.started).toHaveLength(AUTO_RUN_LIMIT + 1);
});

test('no staff: notice once per window, not per message', async () => {
  const s = setup({}, { noAdapters: true });
  for (let i = 0; i < 15; i++) { s.scheduler.onAgentMessage('main'); await s.idle(); }
  const noStaff = s.store.listMessages('main').filter((m) => m.text === NO_STAFF_TEXT);
  expect(noStaff).toHaveLength(AUTO_RUN_LIMIT);
  expect(s.pauseNotices()).toHaveLength(1);
});

test('delegate last mode falls back to broadcast when the lead is unavailable', async () => {
  const s = setup(replyAll());
  s.store.updateRoom('main', { lastMode: 'delegate' });
  for (const p of s.store.listParticipants('main')) if (p.isLead) s.store.upsertParticipant({ ...p, enabled: false });
  s.scheduler.onAgentMessage('main');
  await s.idle();
  expect(s.started).toHaveLength(1);
  expect(s.store.getRun(s.started[0])!.mode).toBe('broadcast');
  expect(s.store.getRoom('main')!.lastMode).toBe('broadcast');
});

test('unexpected start errors are logged without throwing', () => {
  const s = setup(replyAll());
  const err = vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(s.store, 'getRoom').mockImplementation(() => { throw new Error('boom'); });
  expect(() => s.scheduler.onAgentMessage('main')).not.toThrow();
  expect(err).toHaveBeenCalled();
  err.mockRestore();
});
