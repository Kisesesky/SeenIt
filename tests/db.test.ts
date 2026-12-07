import { test, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openStore } from '../src/server/db.js';

function fresh() { const s = openStore(':memory:'); s.ensureRoom('main'); return s; }
const userId = (s: ReturnType<typeof fresh>) => s.listParticipants('main').find((p) => p.kind === 'user')!.id;

test('ensureRoom seeds 7 staff + user once, Claude is lead', () => {
  const s = fresh(); s.ensureRoom('main');
  const ps = s.listParticipants('main');
  expect(ps.filter((p) => p.kind === 'model')).toHaveLength(7);
  expect(ps.filter((p) => p.kind === 'user')).toHaveLength(1);
  expect(ps.filter((p) => p.isLead).map((p) => p.name)).toEqual(['클로드']);
  expect(ps.find((p) => p.name === '클로드')!.modelId).toBe('claude-opus-5-5');
});

test('ensureRoom keeps the same invite token', () => {
  const s = openStore(':memory:');
  const a = s.ensureRoom('main'); const b = s.ensureRoom('main');
  expect(a.inviteToken).toBe(b.inviteToken);
  expect(s.getRoomByInviteToken(a.inviteToken)).toEqual({ roomId: 'main' });
  expect(s.getRoomByInviteToken('nope')).toBeNull();
});

test('seq increases per room and limit returns latest N in order', () => {
  const s = fresh(); const u = userId(s);
  for (let i = 0; i < 5; i++) s.addMessage({ roomId: 'main', authorId: u, kind: 'chat', text: `m${i}` });
  const all = s.listMessages('main');
  expect(all.map((m) => m.seq)).toEqual([1, 2, 3, 4, 5]);
  expect(s.listMessages('main', { limit: 2 }).map((m) => m.text)).toEqual(['m3', 'm4']);
  expect(s.listMessages('main', { afterSeq: 3 }).map((m) => m.text)).toEqual(['m3', 'm4']);
  expect(all[0].done).toBe(true);
});

test('appendMessageText + finishMessage', () => {
  const s = fresh();
  const m = s.addMessage({ roomId: 'main', authorId: userId(s), kind: 'chat', text: '', done: false });
  s.appendMessageText(m.id, '안녕'); s.appendMessageText(m.id, '하세요');
  expect(s.getMessage(m.id)!.text).toBe('안녕하세요');
  expect(s.getMessage(m.id)!.done).toBe(false);
  s.finishMessage(m.id);
  expect(s.getMessage(m.id)!.done).toBe(true);
  s.finishMessage(m.id, '최종');
  expect(s.getMessage(m.id)!.text).toBe('최종');
});

test('setLead keeps exactly one lead', () => {
  const s = fresh();
  const gpt = s.listParticipants('main').find((p) => p.name === 'GPT')!;
  s.setLead('main', gpt.id);
  expect(s.listParticipants('main').filter((p) => p.isLead).map((p) => p.name)).toEqual(['GPT']);
});

test('upsertParticipant creates and updates', () => {
  const s = fresh();
  const p = s.upsertParticipant({ roomId: 'main', kind: 'model', name: '클로드2', provider: 'anthropic', modelId: 'claude-sonnet-5-5', role: '검토', enabled: true, isLead: false, sortOrder: 99 });
  expect(s.getParticipant(p.id)!.name).toBe('클로드2');
  s.upsertParticipant({ ...p, enabled: false });
  expect(s.getParticipant(p.id)!.enabled).toBe(false);
});

test('deleteParticipant refuses the user participant', () => {
  const s = fresh();
  expect(() => s.deleteParticipant(userId(s))).toThrow();
  const grok = s.listParticipants('main').find((p) => p.name === '그록')!;
  s.deleteParticipant(grok.id);
  expect(s.getParticipant(grok.id)).toBeNull();
});

test('getActiveRun / endRun', () => {
  const s = fresh();
  const r = s.createRun('main', 'broadcast');
  expect(s.getActiveRun('main')!.id).toBe(r.id);
  s.endRun(r.id, 'done');
  expect(s.getActiveRun('main')).toBeNull();
  expect(s.getRun(r.id)!.status).toBe('done');
});

test('markInterruptedRuns closes running runs and open messages', () => {
  const s = fresh();
  const r = s.createRun('main', 'broadcast');
  const m = s.addMessage({ roomId: 'main', authorId: userId(s), runId: r.id, kind: 'chat', text: '반쯤', done: false });
  s.markInterruptedRuns();
  expect(s.getRun(r.id)!.status).toBe('failed');
  expect(s.getMessage(m.id)!.done).toBe(true);
  expect(s.getMessage(m.id)!.text).toBe('반쯤\n(서버 재시작으로 중단됨)');
});

test('external agent token resolves to its participant; unknown → null', () => {
  const s = fresh();
  const { participant, token } = s.addExternalAgent('main', '부이2');
  expect(participant.kind).toBe('external');
  expect(s.getAgentByToken(token)!.id).toBe(participant.id);
  expect(s.getAgentByToken('bad')).toBeNull();
});

test('data survives reopening the same file', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'aic-db-')), 'c.db');
  const a = openStore(file); a.ensureRoom('main');
  a.addMessage({ roomId: 'main', authorId: a.listParticipants('main')[0].id, kind: 'chat', text: '남아라' });
  a.close();
  const b = openStore(file);
  expect(b.listMessages('main').map((m) => m.text)).toEqual(['남아라']);
  b.close();
});

test('phase-1 database is migrated: main room becomes 일반 and keeps its messages', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'seenit-mig-')), 'seenit.db');
  // 1단계 스키마 그대로 만든다
  const old = new DatabaseSync(file);
  old.exec(`CREATE TABLE rooms (room_id TEXT PRIMARY KEY, invite_token TEXT NOT NULL UNIQUE);
    CREATE TABLE participants (id TEXT PRIMARY KEY, room_id TEXT NOT NULL, kind TEXT NOT NULL, name TEXT NOT NULL, provider TEXT, model_id TEXT, role TEXT NOT NULL DEFAULT '', enabled INTEGER NOT NULL DEFAULT 1, is_lead INTEGER NOT NULL DEFAULT 0, sort_order INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE messages (id TEXT PRIMARY KEY, room_id TEXT NOT NULL, seq INTEGER NOT NULL, author_id TEXT NOT NULL, run_id TEXT, kind TEXT NOT NULL, text TEXT NOT NULL, done INTEGER NOT NULL, created_at INTEGER NOT NULL, UNIQUE(room_id, seq));
    INSERT INTO rooms VALUES ('main', 'tok1');
    INSERT INTO participants VALUES ('u1','main','user','나',NULL,NULL,'사용자',1,0,0);
    INSERT INTO messages VALUES ('m1','main',1,'u1',NULL,'chat','옛 대화',1,1);`);
  old.close();
  const store = openStore(file);
  const room = store.getRoom('main')!;
  expect(room).toMatchObject({ name: '일반', instructions: '', autoReply: false, lastMode: 'broadcast', inviteToken: 'tok1' });
  expect(store.listMessages('main').map((m) => m.text)).toEqual(['옛 대화']);
  expect(store.listParticipants('main')[0].left).toBe(false);
  store.close();
  expect(() => openStore(file).close()).not.toThrow(); // 두 번 열어도 옮기기가 다시 깨지지 않는다
});

test('rooms: create, list, update, rotate invite', () => {
  const store = openStore(':memory:');
  const a = store.createRoom({ name: '회의록', instructions: '짧게', autoReply: true });
  expect(store.listRooms().map((r) => r.name)).toEqual(['회의록']);
  expect(store.listParticipants(a.id).map((p) => p.kind)).toEqual(['user']);
  expect(store.updateRoom(a.id, { name: '회의', lastMode: 'delegate' })).toMatchObject({ name: '회의', lastMode: 'delegate', instructions: '짧게' });
  const old = a.inviteToken; const fresh = store.rotateInvite(a.id);
  expect(fresh).not.toBe(old);
  expect(store.getRoomByInviteToken(old)).toBeNull();
  expect(store.getRoomByInviteToken(fresh)).toEqual({ roomId: a.id });
});

test('deleteRoom removes everything of that room and refuses the last room', () => {
  const store = openStore(':memory:');
  const a = store.createRoom({ name: 'A', instructions: '', autoReply: false });
  const b = store.createRoom({ name: 'B', instructions: '', autoReply: false });
  const { token } = store.addExternalAgent(a.id, '하크');
  store.addMessage({ roomId: a.id, authorId: 'x', kind: 'chat', text: 'hi' });
  store.createRun(a.id, 'broadcast');
  store.deleteRoom(a.id);
  expect(store.getRoom(a.id)).toBeNull();
  expect(store.listMessages(a.id)).toEqual([]);
  expect(store.listParticipants(a.id)).toEqual([]);
  expect(store.getAgentByToken(token)).toBeNull();
  expect(() => store.deleteRoom(b.id)).toThrow('마지막 방은 지울 수 없습니다');
});

test('external agent: rejoin by name reissues token, removed agent is not found', () => {
  const store = openStore(':memory:');
  const r = store.createRoom({ name: 'A', instructions: '', autoReply: false });
  const { participant, token } = store.addExternalAgent(r.id, '하크');
  expect(store.findExternalByName(r.id, '하크')!.id).toBe(participant.id);
  const t2 = store.reissueAgentToken(participant.id);
  expect(store.getAgentByToken(token)).toBeNull();
  expect(store.getAgentByToken(t2)!.id).toBe(participant.id);
  store.removeExternalAgent(participant.id);
  expect(store.getAgentByToken(t2)).toBeNull();
  expect(store.findExternalByName(r.id, '하크')).toBeNull();
  expect(store.getParticipant(participant.id)).toMatchObject({ left: true, enabled: false });
});

test('settings round-trip', () => {
  const store = openStore(':memory:');
  expect(store.getSetting('tunnel.enabled')).toBeNull();
  store.setSetting('tunnel.enabled', '1');
  expect(store.getSetting('tunnel.enabled')).toBe('1');
});
