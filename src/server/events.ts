import type { Message, Run, WorkState } from './types.js';

export type ServerEvent =
  | { type: 'message.created'; message: Message }
  | { type: 'message.delta'; messageId: string; delta: string }
  | { type: 'message.done'; message: Message }
  | { type: 'run.updated'; run: Run }
  | { type: 'work.state'; runId: string; participantId: string; state: WorkState; detail?: string }
  | { type: 'participants.updated' };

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
