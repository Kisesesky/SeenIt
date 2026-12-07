import { test, expect } from 'vitest';
import { openStore } from '../src/server/db.js';
import { createRoomFromTemplate } from '../src/server/rooms.js';

test('minutes template: only 클로드 enabled and lead, auto reply on, instructions set', () => {
  const store = openStore(':memory:');
  const room = createRoomFromTemplate(store, 'minutes', '주간회의');
  expect(room).toMatchObject({ name: '주간회의', autoReply: true });
  expect(room.instructions).toContain('결정사항');
  const staff = store.listParticipants(room.id).filter((p) => p.kind === 'model');
  expect(staff).toHaveLength(7);
  expect(staff.filter((p) => p.enabled).map((p) => p.name)).toEqual(['클로드']);
  expect(staff.find((p) => p.isLead)!.name).toBe('클로드');
});

test('schedule template: only 클로드 enabled, auto reply off', () => {
  const store = openStore(':memory:');
  const room = createRoomFromTemplate(store, 'schedule', '일정');
  expect(room.autoReply).toBe(false);
  expect(room.instructions).toContain('YYYY-MM-DD');
  const staff = store.listParticipants(room.id).filter((p) => p.kind === 'model');
  expect(staff.filter((p) => p.enabled).map((p) => p.name)).toEqual(['클로드']);
});

test('blank template: all 7 staff enabled, no instructions', () => {
  const store = openStore(':memory:');
  const room = createRoomFromTemplate(store, 'blank', '빈 방');
  expect(room).toMatchObject({ instructions: '', autoReply: false });
  const staff = store.listParticipants(room.id).filter((p) => p.kind === 'model');
  expect(staff).toHaveLength(7);
  expect(staff.every((p) => p.enabled)).toBe(true);
});
