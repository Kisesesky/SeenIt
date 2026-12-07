import type { Adapters } from '../adapters/registry.js';
import type { ChatTurn } from '../adapters/types.js';
import type { Store } from '../db.js';
import type { Participant } from '../types.js';
import { activeStaff, participantNames, postMessage, streamInto, type OrchestratorDeps, type StreamResult } from './broadcast.js';
import { buildRoomTurns, staffSystemPrompt, HISTORY_WINDOW } from './context.js';
import type { RunContext } from './runManager.js';

export type Assignment = { participantId: string; task: string };

export function parseAssignments(raw: string, allowedIds: Set<string>): Assignment[] | string {
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) return 'JSON이 없습니다';
  let parsed: unknown;
  try { parsed = JSON.parse(raw.slice(start, end + 1)); } catch { return 'JSON 형식이 올바르지 않습니다'; }
  const list = (parsed as { assignments?: unknown })?.assignments;
  if (!Array.isArray(list)) return '"assignments" 배열이 없습니다';
  if (list.length === 0) return '배정이 비어 있습니다';
  const seen = new Set<string>();
  const out: Assignment[] = [];
  for (const item of list) {
    const participantId = typeof item?.participantId === 'string' ? item.participantId : '';
    const task = typeof item?.task === 'string' ? item.task.trim() : '';
    if (!allowedIds.has(participantId)) return `배정할 수 없는 직원 ID입니다: ${participantId || '(없음)'}`;
    if (!task) return '업무 내용이 비어 있습니다';
    if (seen.has(participantId)) return `같은 직원에게 두 번 배정했습니다: ${participantId}`;
    seen.add(participantId);
    out.push({ participantId, task });
  }
  return out;
}

export function delegationAvailability(store: Store, adapters: Adapters, roomId: string):
  { ok: true; lead: Participant; staff: Participant[] } | { ok: false; reason: string } {
  const lead = store.listParticipants(roomId).find((p) => p.isLead && p.kind === 'model');
  const usable = activeStaff(store, adapters, roomId);
  if (!lead) return { ok: false, reason: '팀장이 지정되지 않았습니다' };
  if (!usable.some((p) => p.id === lead.id)) return { ok: false, reason: `팀장(${lead.name})을 사용할 수 없습니다` };
  const staff = usable.filter((p) => p.id !== lead.id);
  if (staff.length === 0) return { ok: false, reason: '일을 맡길 직원이 없습니다' };
  return { ok: true, lead, staff };
}

function planInstruction(staff: Participant[]): string {
  const list = staff.map((p) => `- ID: ${p.id} / 이름: ${p.name} / 담당: ${p.role}`).join('\n');
  return [
    '당신은 이번 요청의 팀장입니다. 마지막 요청을 해결하기 위해 아래 직원들에게 일을 나눠 주세요.',
    `직원 목록:\n${list}`,
    '꼭 필요한 직원에게만, 한 사람당 하나의 구체적인 업무를 주세요.',
    '다음 JSON 형식만 출력하세요. 다른 설명은 쓰지 마세요.',
    '{"assignments":[{"participantId":"<직원 ID>","task":"<맡길 일>"}]}',
  ].join('\n\n');
}

function appendUser(turns: ChatTurn[], content: string): ChatTurn[] {
  const copy = turns.map((t) => ({ ...t }));
  const last = copy.at(-1);
  if (last && last.role === 'user') last.content += `\n\n${content}`;
  else copy.push({ role: 'user', content });
  return copy;
}

export async function runDelegate(deps: OrchestratorDeps, ctx: RunContext, roomId: string): Promise<void> {
  const { store, adapters } = deps;
  const availability = delegationAvailability(store, adapters, roomId);
  if (!availability.ok) throw new Error(availability.reason);
  const { lead, staff } = availability;
  const roster = store.listParticipants(roomId);
  const names = participantNames(store, roomId);
  const history = store.listMessages(roomId, { limit: HISTORY_WINDOW });
  const userIds = new Set(roster.filter((p) => p.kind === 'user').map((p) => p.id));
  const request = [...history].reverse().find((m) => m.kind === 'chat' && userIds.has(m.authorId))?.text ?? '';
  const instructions = store.getRoom(roomId)?.instructions ?? '';
  const system = staffSystemPrompt(lead, roster, instructions);
  const baseTurns = buildRoomTurns(history, lead.id, names);
  const leadAdapter = adapters[lead.provider!]!;

  // 1~2. 배정 받기 (형식이 틀리면 1회 재요청)
  ctx.setWork(lead.id, 'working');
  const allowed = new Set(staff.map((p) => p.id));
  let turns = appendUser(baseTurns, planInstruction(staff));
  let assignments: Assignment[] | string = '';
  for (let attempt = 0; attempt < 2; attempt++) {
    let raw: string;
    try {
      raw = await leadAdapter.generate({ modelId: lead.modelId!, system, turns, signal: ctx.signal, onDelta: () => {} });
    } catch (err) {
      if (ctx.signal.aborted) return;
      ctx.setWork(lead.id, 'failed', (err as Error).message);
      throw new Error(`팀장(${lead.name}) 오류: ${(err as Error).message}`);
    }
    if (ctx.signal.aborted) return;
    assignments = parseAssignments(raw, allowed);
    if (typeof assignments !== 'string') break;
    turns = [...turns, { role: 'assistant', content: raw || '(빈 응답)' }, { role: 'user', content: `형식이 맞지 않습니다 (${assignments}). 위의 JSON 형식만 다시 출력하세요.` }];
  }
  if (typeof assignments === 'string') {
    ctx.setWork(lead.id, 'failed', assignments);
    throw new Error(`팀장이 업무를 배정하지 못했습니다: ${assignments}`);
  }

  // 3. 배정 내역 표시
  const byId = new Map(staff.map((p) => [p.id, p]));
  postMessage(deps, ctx, roomId, lead.id, 'assignment', assignments.map((a) => `• ${byId.get(a.participantId)!.name}: ${a.task}`).join('\n'));
  ctx.setWork(lead.id, 'waiting');
  for (const a of assignments) ctx.setWork(a.participantId, 'waiting');

  // 4. 직원 병렬 실행
  const results: Array<{ who: Participant; task: string; result: StreamResult }> = await Promise.all(
    assignments.map(async (a) => {
      const who = byId.get(a.participantId)!;
      const result = await streamInto(deps, ctx, who, {
        system: staffSystemPrompt(who, roster, instructions),
        turns: [{ role: 'user', content: `원래 요청:\n${request}\n\n당신이 맡은 일:\n${a.task}` }],
      });
      return { who, task: a.task, result };
    }),
  );
  if (ctx.signal.aborted) return;

  // 5. 팀장이 취합
  const report = results
    .map(({ who, task, result }) => `## ${who.name} (맡은 일: ${task})\n${result.ok ? result.text : `실패: ${result.error}`}`)
    .join('\n\n');
  await streamInto(deps, ctx, lead, {
    kind: 'final',
    system,
    turns: appendUser(baseTurns, `직원들의 결과입니다.\n\n${report}\n\n이 결과를 바탕으로 원래 요청에 대한 최종 답을 정리하세요. 실패한 부분이 있으면 그 사실도 밝혀 주세요.`),
  });
}
