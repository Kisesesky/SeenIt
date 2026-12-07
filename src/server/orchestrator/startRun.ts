import type { Adapters } from '../adapters/registry.js';
import type { Store } from '../db.js';
import type { EventHub } from '../events.js';
import type { Run, RunMode } from '../types.js';
import { runBroadcast } from './broadcast.js';
import { delegationAvailability, runDelegate } from './delegate.js';
import type { RunManager } from './runManager.js';

export type StartRunDeps = { store: Store; hub: EventHub; adapters: Adapters; runs: RunManager };

/** 팀장 위임을 쓸 수 없을 때 (message = 이유) */
export class DelegationUnavailableError extends Error {
  constructor(reason: string) { super(reason); this.name = 'DelegationUnavailableError'; }
}

/**
 * 방의 작업을 시작한다 (사람이 보낸 메시지와 자동 답하기가 함께 쓴다).
 * 위임을 못 쓰면 fallbackToBroadcast 일 때 모두에게 묻기로 시작하고, 아니면 DelegationUnavailableError 를 던진다.
 * 이미 작업 중이면 RunBusyError. 시작에 성공하면 쓴 모드를 방에 기억해 둔다.
 */
export function startRoomRun(deps: StartRunDeps, roomId: string, mode: RunMode, opts: { fallbackToBroadcast?: boolean } = {}): Run {
  const { store, hub, adapters, runs } = deps;
  let actual = mode;
  if (mode === 'delegate') {
    const d = delegationAvailability(store, adapters, roomId);
    if (!d.ok) {
      if (!opts.fallbackToBroadcast) throw new DelegationUnavailableError(d.reason);
      actual = 'broadcast';
    }
  }
  const orchestrator = { store, hub, adapters };
  const run = runs.start(roomId, actual, (ctx) => (actual === 'broadcast' ? runBroadcast(orchestrator, ctx, roomId) : runDelegate(orchestrator, ctx, roomId)));
  store.updateRoom(roomId, { lastMode: actual });
  return run;
}
