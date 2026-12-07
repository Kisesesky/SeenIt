import { startRoomRun, type StartRunDeps } from './startRun.js';
import { RunBusyError, SYSTEM_AUTHOR } from './runManager.js';

export const AUTO_RUN_LIMIT = 10;
export const AUTO_RUN_WINDOW_MS = 3_600_000;
export const AUTO_PAUSE_TEXT = `자동 답하기를 잠시 멈췄습니다. 1시간 안에 자동 작업이 ${AUTO_RUN_LIMIT}번을 넘었습니다.`;

type RoomState = { starts: number[]; pending: boolean; noticed: boolean };

/** 외부 비서의 메시지에 자동으로 답한다. 방마다 한도(1시간에 10번)를 두고, 작업 중이면 대기 1개만 둔다. */
export class AutoReplyScheduler {
  private rooms = new Map<string, RoomState>();

  constructor(private deps: StartRunDeps, private now: () => number = Date.now) {}

  onAgentMessage(roomId: string): void {
    try {
      this.attempt(roomId);
    } catch (err) {
      // 메시지는 이미 저장됐으므로 호출한 쪽으로 오류를 넘기지 않는다
      console.error(`자동 답하기 오류: ${(err as Error).message}`);
    }
  }

  private state(roomId: string): RoomState {
    let s = this.rooms.get(roomId);
    if (!s) { s = { starts: [], pending: false, noticed: false }; this.rooms.set(roomId, s); }
    return s;
  }

  private attempt(roomId: string): void {
    const { store, hub, runs } = this.deps;
    const room = store.getRoom(roomId);
    if (!room || !room.autoReply) return;
    const s = this.state(roomId);
    if (s.pending) return; // 이미 대기 1개가 있다

    const now = this.now();
    s.starts = s.starts.filter((t) => now - t < AUTO_RUN_WINDOW_MS);
    if (s.starts.length < AUTO_RUN_LIMIT) s.noticed = false;
    else {
      if (!s.noticed) {
        s.noticed = true;
        const message = store.addMessage({ roomId, authorId: SYSTEM_AUTHOR, runId: null, kind: 'system', text: AUTO_PAUSE_TEXT });
        hub.publish(roomId, { type: 'message.created', message });
      }
      return;
    }

    try {
      startRoomRun(this.deps, roomId, room.lastMode, { fallbackToBroadcast: true });
      s.starts.push(now);
    } catch (err) {
      if (!(err instanceof RunBusyError)) throw err;
      s.pending = true;
      runs.onIdle(roomId, () => { s.pending = false; this.onAgentMessage(roomId); });
    }
  }
}
