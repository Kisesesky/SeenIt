import { test, expect } from 'vitest';
import { openStore } from '../src/server/db.js';
import { EventHub, type ServerEvent } from '../src/server/events.js';
import { RunManager, RunBusyError, type RunContext } from '../src/server/orchestrator/runManager.js';

function setup() {
  const store = openStore(':memory:'); store.ensureRoom('main');
  const hub = new EventHub();
  const events: ServerEvent[] = [];
  hub.subscribe('main', (e) => events.push(e));
  return { store, hub, events, runs: new RunManager(store, hub) };
}
function deferred() { let resolve!: () => void; const p = new Promise<void>((r) => (resolve = r)); return { p, resolve }; }

test('second start in same room throws RunBusyError', async () => {
  const { runs } = setup(); const d = deferred();
  const r = runs.start('main', 'broadcast', () => d.p);
  expect(() => runs.start('main', 'broadcast', async () => {})).toThrow(RunBusyError);
  d.resolve(); await runs.wait(r.id);
});

test('normal end → done and run.updated events', async () => {
  const { runs, store, events } = setup();
  const r = runs.start('main', 'broadcast', async () => {});
  await runs.wait(r.id);
  expect(store.getRun(r.id)!.status).toBe('done');
  expect(events.filter((e) => e.type === 'run.updated').map((e) => (e as any).run.status)).toEqual(['running', 'done']);
});

test('cancel aborts the signal and run ends cancelled', async () => {
  const { runs, store } = setup();
  let seen: AbortSignal | undefined;
  const r = runs.start('main', 'broadcast', (ctx) => new Promise<void>((resolve) => { seen = ctx.signal; ctx.signal.addEventListener('abort', () => resolve()); }));
  expect(runs.cancel(r.id)).toBe(true);
  await runs.wait(r.id);
  expect(seen!.aborted).toBe(true);
  expect(store.getRun(r.id)!.status).toBe('cancelled');
  expect(runs.cancel('nope')).toBe(false);
});

test('body throwing ends failed and records an error message', async () => {
  const { runs, store } = setup();
  const r = runs.start('main', 'delegate', async () => { throw new Error('팀장이 업무를 배정하지 못했습니다: x'); });
  await runs.wait(r.id);
  expect(store.getRun(r.id)!.status).toBe('failed');
  const err = store.listMessages('main').find((m) => m.kind === 'error')!;
  expect(err.text).toContain('팀장이 업무를 배정하지 못했습니다');
  expect(err.runId).toBe(r.id);
});

test('workStates reflects setWork while running and clears after end', async () => {
  const { runs, events } = setup(); const d = deferred();
  let ctx!: RunContext;
  const r = runs.start('main', 'broadcast', (c) => { ctx = c; return d.p; });
  ctx.setWork('p1', 'working');
  ctx.setWork('p1', 'failed', '시간 초과');
  expect(runs.workStates('main')).toEqual([{ participantId: 'p1', state: 'failed', detail: '시간 초과' }]);
  expect(events.some((e) => e.type === 'work.state' && e.state === 'working')).toBe(true);
  d.resolve(); await runs.wait(r.id);
  expect(runs.workStates('main')).toEqual([]);
  expect(runs.start('main', 'broadcast', async () => {})).toBeTruthy();
});

test('unsubscribe stops events', () => {
  const hub = new EventHub(); const got: ServerEvent[] = [];
  const off = hub.subscribe('main', (e) => got.push(e));
  hub.publish('main', { type: 'participants.updated' }); off(); hub.publish('main', { type: 'participants.updated' });
  hub.publish('other', { type: 'participants.updated' });
  expect(got).toHaveLength(1);
});

test('finished runs are not kept around when nobody waits', async () => {
  const { runs } = setup();
  for (let i = 0; i < 3; i++) {
    runs.start('main', 'broadcast', async () => {});
    await new Promise((res) => setTimeout(res, 5));
  }
  expect((runs as any).finished.size).toBe(0);
});
