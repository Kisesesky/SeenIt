import type { Store } from './db.js';
import type { Message, Run, TunnelStatus, WorkState } from './types.js';

/** 모든 구독자가 받는 채널 (방 목록·방별 활동·터널 상태) */
export const GLOBAL = '*';

export type ServerEvent =
  | { type: 'message.created'; message: Message }
  | { type: 'message.delta'; messageId: string; delta: string }
  | { type: 'message.done'; message: Message }
  | { type: 'run.updated'; run: Run }
  | { type: 'work.state'; runId: string; participantId: string; state: WorkState; detail?: string }
  | { type: 'participants.updated' }
  | { type: 'rooms.updated' }
  | { type: 'room.activity'; roomId: string; running: boolean; lastSeq: number }
  | { type: 'tunnel.updated'; tunnel: TunnelStatus };

export class EventHub {
  private listeners = new Map<string, Set<(e: ServerEvent) => void>>();

  publish(roomId: string, e: ServerEvent): void {
    for (const fn of this.listeners.get(roomId) ?? []) {
      try { fn(e); } catch { /* 구독자 하나의 오류가 다른 구독자를 막지 않게 */ }
    }
  }

  subscribe(roomId: string, fn: (e: ServerEvent) => void): () => void {
    let set = this.listeners.get(roomId);
    if (!set) this.listeners.set(roomId, (set = new Set()));
    set.add(fn);
    return () => { set!.delete(fn); };
  }
}

/** 방의 작업 여부와 마지막 메시지 번호를 전체 채널에 알린다. */
export function publishRoomActivity(store: Store, hub: EventHub, roomId: string): void {
  hub.publish(GLOBAL, { type: 'room.activity', roomId, running: store.getActiveRun(roomId) !== null, lastSeq: store.listMessages(roomId, { limit: 1 }).at(-1)?.seq ?? 0 });
}
