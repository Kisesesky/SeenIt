import { DEFAULT_STAFF } from './defaults.js';
import type { Store } from './db.js';
import type { Room } from './types.js';

export type RoomTemplateId = 'minutes' | 'schedule' | 'blank';

export const ROOM_TEMPLATES: Record<RoomTemplateId, { label: string; instructions: string; autoReply: boolean; enabledStaff: 'all' | string[] }> = {
  minutes: {
    label: '회의록',
    instructions: '회의 내용을 받으면 결정사항 / 할 일(담당자, 기한) / 남은 문제로 짧게 정리한다. 내용에 없는 것은 지어내지 않는다.',
    autoReply: true,
    enabledStaff: ['클로드'],
  },
  schedule: {
    label: '일정관리',
    instructions: '일정, 약속, 마감을 정리하고 겹치거나 빠진 것을 알려 준다. 날짜는 YYYY-MM-DD(요일)로 쓴다.',
    autoReply: false,
    enabledStaff: ['클로드'],
  },
  blank: { label: '빈 방', instructions: '', autoReply: false, enabledStaff: 'all' },
};

/** 틀대로 방을 만든다. 기본 직원 7명은 모두 복사하고, 틀에 없는 직원은 꺼 둔다. */
export function createRoomFromTemplate(store: Store, template: RoomTemplateId, name: string): Room {
  const t = ROOM_TEMPLATES[template];
  const room = store.createRoom({ name, instructions: t.instructions, autoReply: t.autoReply });
  DEFAULT_STAFF.forEach((s, i) => {
    store.upsertParticipant({ roomId: room.id, kind: 'model', ...s, enabled: t.enabledStaff === 'all' || t.enabledStaff.includes(s.name), sortOrder: i + 1 });
  });
  return room;
}
