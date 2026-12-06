import type { ChatTurn } from '../adapters/types.js';
import type { Message, Participant } from '../types.js';

export const CONTEXT_LIMIT = 30;
/** 맥락을 만들 때 저장소에서 읽는 최근 메시지 수 (오류·배정 메시지를 걸러내도 30개가 남을 만큼). */
export const HISTORY_WINDOW = 200;

export function buildRoomTurns(messages: Message[], selfId: string, names: Map<string, string>): ChatTurn[] {
  const usable = messages.filter((m) => (m.kind === 'chat' || m.kind === 'final') && m.done && m.text.trim() !== '').slice(-CONTEXT_LIMIT);
  const turns: ChatTurn[] = [];
  for (const m of usable) {
    const mine = m.authorId === selfId;
    const role: ChatTurn['role'] = mine ? 'assistant' : 'user';
    const content = mine ? m.text : `[${names.get(m.authorId) ?? '알 수 없음'}] ${m.text}`;
    const last = turns.at(-1);
    if (last && last.role === role) last.content += `\n\n${content}`;
    else turns.push({ role, content });
  }
  if (turns[0]?.role !== 'user') turns.unshift({ role: 'user', content: '(대화 시작)' });
  if (turns.at(-1)!.role === 'assistant') turns.push({ role: 'user', content: '(당신 차례입니다)' });
  return turns;
}

export function staffSystemPrompt(self: Participant, companyRoster: Participant[]): string {
  const colleagues = companyRoster
    .filter((p) => p.id !== self.id && p.kind !== 'user')
    .map((p) => `- ${p.name}: ${p.role}`)
    .join('\n');
  return [
    '당신은 여러 AI가 한 회사처럼 함께 일하는 "SeenIt"의 직원입니다.',
    `당신은 ${self.name}이고, 담당은 "${self.role}"입니다.`,
    colleagues ? `동료:\n${colleagues}` : '',
    '대화에서 다른 사람의 말은 [이름]으로 표시됩니다. 당신의 답에는 이름표를 붙이지 마세요.',
    '항상 한국어로, 담당 업무의 관점에서 답하세요.',
  ].filter(Boolean).join('\n\n');
}
