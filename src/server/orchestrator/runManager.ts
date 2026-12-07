import type { Store } from '../db.js';
import { publishRoomActivity, type EventHub } from '../events.js';
import type { Run, RunMode, WorkState } from '../types.js';

/** 시스템 안내·오류 메시지의 작성자 ID (참여자 표에 없음) */
export const SYSTEM_AUTHOR = 'system';

export type RunContext = { run: Run; signal: AbortSignal; setWork(participantId: string, state: WorkState, detail?: string): void };
export type WorkEntry = { participantId: string; state: WorkState; detail?: string };
export class RunBusyError extends Error {
  constructor() { super('이미 작업 중입니다'); this.name = 'RunBusyError'; }
}

type Active = { run: Run; controller: AbortController; work: Map<string, WorkEntry>; done: Promise<void> };

export class RunManager {
  private active = new Map<string, Active>(); // roomId → 실행
  private finished = new Map<string, Promise<void>>(); // runId → 완료 (wait 용)
  private idleWaiters = new Map<string, Array<() => void>>(); // roomId → 한가해지면 부를 함수

  constructor(private store: Store, private hub: EventHub) {}

  start(roomId: string, mode: RunMode, body: (ctx: RunContext) => Promise<void>): Run {
    if (this.active.has(roomId) || this.store.getActiveRun(roomId)) throw new RunBusyError();
    const run = this.store.createRun(roomId, mode);
    const controller = new AbortController();
    const work = new Map<string, WorkEntry>();
    const ctx: RunContext = {
      run,
      signal: controller.signal,
      setWork: (participantId, state, detail) => {
        work.set(participantId, detail === undefined ? { participantId, state } : { participantId, state, detail });
        this.hub.publish(roomId, { type: 'work.state', runId: run.id, participantId, state, ...(detail === undefined ? {} : { detail }) });
      },
    };
    this.hub.publish(roomId, { type: 'run.updated', run });
    publishRoomActivity(this.store, this.hub, roomId);

    const done = (async () => {
      let status: 'done' | 'failed' | 'cancelled' = 'done';
      try {
        await body(ctx);
        if (controller.signal.aborted) status = 'cancelled';
      } catch (err) {
        if (controller.signal.aborted) status = 'cancelled';
        else {
          status = 'failed';
          const message = this.store.addMessage({ roomId, authorId: SYSTEM_AUTHOR, runId: run.id, kind: 'error', text: `⚠️ ${(err as Error).message}` });
          this.hub.publish(roomId, { type: 'message.created', message });
        }
      } finally {
        this.store.endRun(run.id, status);
        this.active.delete(roomId);
        this.hub.publish(roomId, { type: 'run.updated', run: this.store.getRun(run.id)! });
        publishRoomActivity(this.store, this.hub, roomId);
        this.flushIdle(roomId);
      }
    })();
    this.active.set(roomId, { run, controller, work, done });
    this.finished.set(run.id, done);
    void done.then(() => this.finished.delete(run.id)); // 끝난 실행은 지운다 (기다리는 쪽이 없어도 쌓이지 않게)
    return run;
  }

  /** 그 방 실행이 끝나면 한 번 호출한다. 이미 한가하면 다음 틱에 호출한다. */
  onIdle(roomId: string, fn: () => void): void {
    if (!this.active.has(roomId)) { setTimeout(fn, 0); return; }
    this.idleWaiters.set(roomId, [...(this.idleWaiters.get(roomId) ?? []), fn]);
  }

  private flushIdle(roomId: string): void {
    const fns = this.idleWaiters.get(roomId) ?? [];
    this.idleWaiters.delete(roomId);
    for (const fn of fns) {
      try { fn(); } catch (err) { console.error(`대기 작업 오류: ${(err as Error).message}`); }
    }
  }

  cancel(runId: string): boolean {
    for (const a of this.active.values()) {
      if (a.run.id === runId) { a.controller.abort(); return true; }
    }
    return false;
  }

  workStates(roomId: string): WorkEntry[] {
    return [...(this.active.get(roomId)?.work.values() ?? [])];
  }

  /** 테스트·종료 처리용: 실행이 끝날 때까지 기다린다. */
  async wait(runId: string): Promise<void> {
    await this.finished.get(runId);
    this.finished.delete(runId);
  }
}
