import type { Adapters } from '../adapters/registry.js';
import { AdapterError, type ChatTurn } from '../adapters/types.js';
import type { Store } from '../db.js';
import type { EventHub } from '../events.js';
import type { MessageKind, Participant } from '../types.js';
import { buildRoomTurns, staffSystemPrompt, HISTORY_WINDOW } from './context.js';
import { SYSTEM_AUTHOR, type RunContext } from './runManager.js';

export type OrchestratorDeps = { store: Store; hub: EventHub; adapters: Adapters };
export type StreamResult = { ok: boolean; text: string; error?: string };

export const NO_STAFF_TEXT = '사용할 수 있는 AI가 없습니다. .env에 API 키를 넣어주세요.';

export function activeStaff(store: Store, adapters: Adapters, roomId: string): Participant[] {
  return store.listParticipants(roomId).filter((p) => p.kind === 'model' && p.enabled && p.provider && adapters[p.provider] && p.modelId);
}

export function postMessage(deps: OrchestratorDeps, ctx: RunContext, roomId: string, authorId: string, kind: MessageKind, text: string) {
  const message = deps.store.addMessage({ roomId, authorId, runId: ctx.run.id, kind, text });
  deps.hub.publish(roomId, { type: 'message.created', message });
  return message;
}

export function participantNames(store: Store, roomId: string): Map<string, string> {
  return new Map(store.listParticipants(roomId).map((p) => [p.id, p.name]));
}

/** 참여자 한 명의 답을 새 메시지로 스트리밍한다. 실패·중단도 메시지에 남긴다. 절대 throw 하지 않는다. */
export async function streamInto(
  deps: OrchestratorDeps, ctx: RunContext, participant: Participant,
  req: { system: string; turns: ChatTurn[]; kind?: MessageKind },
): Promise<StreamResult> {
  const { store, hub } = deps;
  const roomId = participant.roomId;
  const created = store.addMessage({ roomId, authorId: participant.id, runId: ctx.run.id, kind: req.kind ?? 'chat', text: '', done: false });
  hub.publish(roomId, { type: 'message.created', message: created });
  const finish = (text: string, kind?: MessageKind) => {
    store.finishMessage(created.id, text, kind);
    hub.publish(roomId, { type: 'message.done', message: store.getMessage(created.id)! });
  };

  let partial = '';
  ctx.setWork(participant.id, 'working');
  try {
    const adapter = participant.provider ? deps.adapters[participant.provider] : undefined;
    if (!adapter || !participant.modelId) throw new AdapterError('API 키가 없습니다', 'auth');
    const text = await adapter.generate({
      modelId: participant.modelId, system: req.system, turns: req.turns, signal: ctx.signal,
      onDelta: (delta) => {
        partial += delta;
        store.appendMessageText(created.id, delta);
        hub.publish(roomId, { type: 'message.delta', messageId: created.id, delta });
      },
    });
    // 답을 다 받은 뒤에 중단이 눌렸으면 받은 답은 그대로 둔다.
    finish(text);
    ctx.setWork(participant.id, 'done');
    return { ok: true, text };
  } catch (err) {
    const cancelled = ctx.signal.aborted || (err instanceof AdapterError && err.kind === 'cancelled');
    if (cancelled) {
      finish(`${partial}\n(중단됨)`);
      ctx.setWork(participant.id, 'cancelled');
      return { ok: false, text: partial, error: '중단됨' };
    }
    const reason = err instanceof AdapterError ? err.message : `오류: ${(err as Error).message}`;
    finish(`⚠️ ${reason}`, 'error'); // 오류는 다음 질문의 맥락에 넣지 않는다
    ctx.setWork(participant.id, 'failed', reason);
    return { ok: false, text: partial, error: reason };
  }
}

export async function runBroadcast(deps: OrchestratorDeps, ctx: RunContext, roomId: string): Promise<void> {
  const staff = activeStaff(deps.store, deps.adapters, roomId);
  if (staff.length === 0) {
    postMessage(deps, ctx, roomId, SYSTEM_AUTHOR, 'system', NO_STAFF_TEXT);
    return;
  }
  const history = deps.store.listMessages(roomId, { limit: HISTORY_WINDOW });
  const names = participantNames(deps.store, roomId);
  const roster = deps.store.listParticipants(roomId);
  const instructions = deps.store.getRoom(roomId)?.instructions ?? '';
  await Promise.allSettled(
    staff.map((p) => streamInto(deps, ctx, p, { system: staffSystemPrompt(p, roster, instructions), turns: buildRoomTurns(history, p.id, names) })),
  );
}
