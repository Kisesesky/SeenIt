import { test, expect } from 'vitest';
import { buildRoomTurns, staffSystemPrompt, CONTEXT_LIMIT, CONTEXT_CHAR_BUDGET } from '../src/server/orchestrator/context.js';
import { msg, person } from './helpers/factory.js';

const names = new Map([['u', '나'], ['me', '클로드'], ['g', 'GPT'], ['x', '부이2']]);

test('own messages become assistant, others user with name prefix', () => {
  const turns = buildRoomTurns([msg({ authorId: 'u', text: '안녕' }), msg({ authorId: 'me', text: '반가워' }), msg({ authorId: 'g', text: '나도' })], 'me', names);
  expect(turns).toEqual([
    { role: 'user', content: '[나] 안녕' },
    { role: 'assistant', content: '반가워' },
    { role: 'user', content: '[GPT] 나도' },
  ]);
});

test('consecutive same-role turns are merged', () => {
  const turns = buildRoomTurns([msg({ authorId: 'u', text: 'a' }), msg({ authorId: 'g', text: 'b' })], 'me', names);
  expect(turns).toEqual([{ role: 'user', content: '[나] a\n\n[GPT] b' }]);
});

test('starts with user and ends with user', () => {
  const turns = buildRoomTurns([msg({ authorId: 'me', text: '내가 먼저' })], 'me', names);
  expect(turns[0]).toEqual({ role: 'user', content: '(대화 시작)' });
  expect(turns.at(-1)).toEqual({ role: 'user', content: '(당신 차례입니다)' });
  expect(buildRoomTurns([], 'me', names)).toEqual([{ role: 'user', content: '(대화 시작)' }]);
});

test('only done chat/final messages, latest 30', () => {
  const ms = Array.from({ length: 35 }, (_, i) => msg({ authorId: 'u', text: `n${i}` }));
  ms.push(msg({ authorId: 'g', kind: 'assignment', text: 'ASSIGN' }), msg({ authorId: 'g', kind: 'error', text: 'ERR' }), msg({ authorId: 'g', done: false, text: 'OPEN' }), msg({ authorId: 'g', kind: 'final', text: 'FIN' }));
  const content = buildRoomTurns(ms, 'me', names).map((t) => t.content).join('\n');
  expect(content).not.toContain('n4\n');
  expect(content).not.toMatch(/\[나\] n5\b/);
  expect(content).toContain('[나] n6');
  expect(content).toContain('[GPT] FIN');
  expect(content).not.toContain('ASSIGN');
  expect(content).not.toContain('ERR');
  expect(content).not.toContain('OPEN');
  expect(CONTEXT_LIMIT).toBe(30);
});

test('external participant messages are included as user turns', () => {
  const turns = buildRoomTurns([msg({ authorId: 'x', text: '외부에서 왔어요' })], 'me', names);
  expect(turns).toEqual([{ role: 'user', content: '[부이2] 외부에서 왔어요' }]);
});

test('staffSystemPrompt names self, role and colleagues', () => {
  const me = person({ id: 'me', name: '클로드', role: '팀장' });
  const p = staffSystemPrompt(me, [me, person({ id: 'g', name: 'GPT', role: '기획' })], '');
  expect(p).toContain('당신은 클로드');
  expect(p).toContain('팀장');
  expect(p).toContain('GPT: 기획');
  expect(p).toContain('한국어');
});

test('empty messages are skipped', () => {
  const turns = buildRoomTurns([msg({ authorId: 'u', text: '질문' }), msg({ authorId: 'me', text: '' }), msg({ authorId: 'g', text: '답' })], 'me', names);
  expect(turns).toEqual([{ role: 'user', content: '[나] 질문\n\n[GPT] 답' }]);
});

test('room instructions come first in the system prompt', () => {
  const me = person({ id: 'me', name: '클로드', role: '팀장' });
  const roster = [me, person({ id: 'g', name: 'GPT', role: '기획' })];
  expect(staffSystemPrompt(me, roster, '짧게 정리한다.').startsWith('이 방이 하는 일:\n짧게 정리한다.')).toBe(true);
  expect(staffSystemPrompt(me, roster, '')).not.toContain('이 방이 하는 일');
});

test('context keeps the newest message whole and fits older ones into the char budget', () => {
  expect(CONTEXT_CHAR_BUDGET).toBe(60000);
  const msgs = [msg({ authorId: 'u', text: 'a'.repeat(50_000) }), msg({ authorId: 'u', text: 'b'.repeat(30_000) }), msg({ authorId: 'u', text: 'c'.repeat(70_000) })];
  const all = buildRoomTurns(msgs, 'me', names).map((t) => t.content).join('');
  expect(all).toContain('c'.repeat(70_000));
  expect(all).not.toContain('b'.repeat(30_000));
  expect(all.length).toBeLessThan(70_000 + 2_000);
});

test('an older message that partly fits is cut with a marker', () => {
  const msgs = [msg({ authorId: 'u', text: 'a'.repeat(20_000) }), msg({ authorId: 'u', text: 'b'.repeat(50_000) })];
  const all = buildRoomTurns(msgs, 'me', names).map((t) => t.content).join('');
  expect(all).toContain('(… 이하 생략)');
  expect(all).toContain('b'.repeat(50_000));
  expect(all).not.toContain('a'.repeat(20_000));
});
