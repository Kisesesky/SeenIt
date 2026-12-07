import type { ChatTurn } from '../adapters/types.js';
import type { Message, Participant } from '../types.js';

export const CONTEXT_LIMIT = 30;
/** 맥락을 만들 때 저장소에서 읽는 최근 메시지 수 (오류·배정 메시지를 걸러내도 30개가 남을 만큼). */
export const HISTORY_WINDOW = 200;

/** 맥락 글자 수 합계 한도. 가장 최근 메시지는 이 한도를 넘어도 통째로 넣는다. */
export const CONTEXT_CHAR_BUDGET = 60000;
const CUT_MARKER = '\n(… 이하 생략)';

export function buildRoomTurns(messages: Message[], selfId: string, names: Map<string, string>): ChatTurn[] {
  const usable = messages.filter((m) => (m.kind === 'chat' || m.kind === 'final') && m.done && m.text.trim() !== '').slice(-CONTEXT_LIMIT);
  // 최근 것부터 글자 한도 안에서 고른다 (가장 최근 것은 항상 통째로, 예전 것은 남는 만큼만).
  const picked: Array<{ mine: boolean; content: string }> = [];
  let remaining = CONTEXT_CHAR_BUDGET;
  for (let i = usable.length - 1; i >= 0; i--) {
    const m = usable[i]!;
    const mine = m.authorId === selfId;
    const content = mine ? m.text : `[${names.get(m.authorId) ?? '알 수 없음'}] ${m.text}`;
    if (i === usable.length - 1 || content.length <= remaining) {
      picked.push({ mine, content });
      remaining -= content.length;
      continue;
    }
    if (remaining > 0) picked.push({ mine, content: content.slice(0, remaining) + CUT_MARKER });
    break;
  }
  const turns: ChatTurn[] = [];
  for (const { mine, content } of picked.reverse()) {
    const role: ChatTurn['role'] = mine ? 'assistant' : 'user';
    const last = turns.at(-1);
    if (last && last.role === role) last.content += `\n\n${content}`;
    else turns.push({ role, content });
  }
  if (turns[0]?.role !== 'user') turns.unshift({ role: 'user', content: '(대화 시작)' });
  if (turns.at(-1)!.role === 'assistant') turns.push({ role: 'user', content: '(당신 차례입니다)' });
  return turns;
}

export function staffSystemPrompt(self: Participant, companyRoster: Participant[], instructions: string): string {
  const colleagues = companyRoster
    .filter((p) => p.id !== self.id && p.kind !== 'user')
    .map((p) => `- ${p.name}: ${p.role}`)
    .join('\n');
  return [
    instructions ? `이 방이 하는 일:\n${instructions}` : '',
    '당신은 여러 AI가 한 회사처럼 함께 일하는 "SeenIt"의 직원입니다.',
    `당신은 ${self.name}이고, 담당은 "${self.role}"입니다.`,
    colleagues ? `동료:\n${colleagues}` : '',
    '대화에서 다른 사람의 말은 [이름]으로 표시됩니다. 당신의 답에는 이름표를 붙이지 마세요.',
    '항상 한국어로, 담당 업무의 관점에서 답하세요.',
  ].filter(Boolean).join('\n\n');
}
