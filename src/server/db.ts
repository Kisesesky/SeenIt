import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { DEFAULT_STAFF } from './defaults.js';
import type { Message, MessageKind, Participant, ProviderId, Run, RunMode, RunStatus } from './types.js';

export type NewMessage = { roomId: string; authorId: string; runId?: string | null; kind: MessageKind; text: string; done?: boolean };
export type ParticipantInput = Omit<Participant, 'id'> & { id?: string };

export type Store = ReturnType<typeof openStore>;

const newId = () => crypto.randomUUID();
const newToken = () => crypto.randomBytes(24).toString('base64url');

type Row = Record<string, unknown>;

function toParticipant(r: Row): Participant {
  return {
    id: String(r.id), roomId: String(r.room_id), kind: r.kind as Participant['kind'], name: String(r.name),
    provider: (r.provider as ProviderId | null) ?? null, modelId: (r.model_id as string | null) ?? null,
    role: String(r.role), enabled: r.enabled === 1, isLead: r.is_lead === 1, sortOrder: Number(r.sort_order),
  };
}
function toMessage(r: Row): Message {
  return {
    id: String(r.id), roomId: String(r.room_id), seq: Number(r.seq), authorId: String(r.author_id),
    runId: (r.run_id as string | null) ?? null, kind: r.kind as MessageKind, text: String(r.text),
    done: r.done === 1, createdAt: Number(r.created_at),
  };
}
function toRun(r: Row): Run {
  return {
    id: String(r.id), roomId: String(r.room_id), mode: r.mode as RunMode, status: r.status as RunStatus,
    startedAt: Number(r.started_at), endedAt: r.ended_at == null ? null : Number(r.ended_at),
  };
}

export function openStore(file: string) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS rooms (room_id TEXT PRIMARY KEY, invite_token TEXT NOT NULL UNIQUE);
    CREATE TABLE IF NOT EXISTS participants (
      id TEXT PRIMARY KEY, room_id TEXT NOT NULL, kind TEXT NOT NULL, name TEXT NOT NULL,
      provider TEXT, model_id TEXT, role TEXT NOT NULL DEFAULT '', enabled INTEGER NOT NULL DEFAULT 1,
      is_lead INTEGER NOT NULL DEFAULT 0, sort_order INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY, room_id TEXT NOT NULL, seq INTEGER NOT NULL, author_id TEXT NOT NULL, run_id TEXT,
      kind TEXT NOT NULL, text TEXT NOT NULL, done INTEGER NOT NULL, created_at INTEGER NOT NULL,
      UNIQUE(room_id, seq));
    CREATE TABLE IF NOT EXISTS runs (
      id TEXT PRIMARY KEY, room_id TEXT NOT NULL, mode TEXT NOT NULL, status TEXT NOT NULL,
      started_at INTEGER NOT NULL, ended_at INTEGER);
    CREATE TABLE IF NOT EXISTS agent_tokens (token TEXT PRIMARY KEY, participant_id TEXT NOT NULL);
  `);

  const get = (sql: string, ...args: (string | number | null)[]) => db.prepare(sql).get(...args) as Row | undefined;
  const all = (sql: string, ...args: (string | number | null)[]) => db.prepare(sql).all(...args) as Row[];
  const run = (sql: string, ...args: (string | number | null)[]) => db.prepare(sql).run(...args);

  const store = {
    close: () => db.close(),

    ensureRoom(roomId: string): { roomId: string; inviteToken: string } {
      const existing = get('SELECT invite_token FROM rooms WHERE room_id = ?', roomId);
      if (existing) return { roomId, inviteToken: String(existing.invite_token) };
      const inviteToken = newToken();
      run('INSERT INTO rooms (room_id, invite_token) VALUES (?, ?)', roomId, inviteToken);
      store.upsertParticipant({ roomId, kind: 'user', name: '나', provider: null, modelId: null, role: '사용자', enabled: true, isLead: false, sortOrder: 0 });
      DEFAULT_STAFF.forEach((s, i) => store.upsertParticipant({ roomId, kind: 'model', ...s, enabled: true, sortOrder: i + 1 }));
      return { roomId, inviteToken };
    },

    getRoomByInviteToken(token: string): { roomId: string } | null {
      const r = get('SELECT room_id FROM rooms WHERE invite_token = ?', token);
      return r ? { roomId: String(r.room_id) } : null;
    },

    listParticipants: (roomId: string): Participant[] =>
      all('SELECT * FROM participants WHERE room_id = ? ORDER BY sort_order, rowid', roomId).map(toParticipant),

    getParticipant(id: string): Participant | null {
      const r = get('SELECT * FROM participants WHERE id = ?', id);
      return r ? toParticipant(r) : null;
    },

    upsertParticipant(p: ParticipantInput): Participant {
      const id = p.id ?? newId();
      run(`INSERT INTO participants (id, room_id, kind, name, provider, model_id, role, enabled, is_lead, sort_order)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET name = excluded.name, provider = excluded.provider, model_id = excluded.model_id,
             role = excluded.role, enabled = excluded.enabled, is_lead = excluded.is_lead, sort_order = excluded.sort_order`,
        id, p.roomId, p.kind, p.name, p.provider, p.modelId, p.role, p.enabled ? 1 : 0, p.isLead ? 1 : 0, p.sortOrder);
      return store.getParticipant(id)!;
    },

    deleteParticipant(id: string): void {
      const p = store.getParticipant(id);
      if (!p) return;
      if (p.kind === 'user') throw new Error('사용자는 삭제할 수 없습니다');
      run('DELETE FROM participants WHERE id = ?', id);
      run('DELETE FROM agent_tokens WHERE participant_id = ?', id);
    },

    setLead(roomId: string, participantId: string): void {
      run('UPDATE participants SET is_lead = CASE WHEN id = ? THEN 1 ELSE 0 END WHERE room_id = ?', participantId, roomId);
    },

    addMessage(m: NewMessage): Message {
      const id = newId();
      const seqRow = get('SELECT COALESCE(MAX(seq), 0) + 1 AS next FROM messages WHERE room_id = ?', m.roomId)!;
      run('INSERT INTO messages (id, room_id, seq, author_id, run_id, kind, text, done, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        id, m.roomId, Number(seqRow.next), m.authorId, m.runId ?? null, m.kind, m.text, m.done === false ? 0 : 1, Date.now());
      return store.getMessage(id)!;
    },

    getMessage(id: string): Message | null {
      const r = get('SELECT * FROM messages WHERE id = ?', id);
      return r ? toMessage(r) : null;
    },

    appendMessageText(id: string, delta: string): void {
      run('UPDATE messages SET text = text || ? WHERE id = ?', delta, id);
    },

    finishMessage(id: string, finalText?: string, kind?: MessageKind): void {
      if (finalText === undefined) run('UPDATE messages SET done = 1 WHERE id = ?', id);
      else run('UPDATE messages SET done = 1, text = ? WHERE id = ?', finalText, id);
      if (kind) run('UPDATE messages SET kind = ? WHERE id = ?', kind, id);
    },

    listMessages(roomId: string, opts: { afterSeq?: number; limit?: number } = {}): Message[] {
      const after = opts.afterSeq ?? 0;
      if (opts.limit !== undefined) {
        return all('SELECT * FROM (SELECT * FROM messages WHERE room_id = ? AND seq > ? ORDER BY seq DESC LIMIT ?) ORDER BY seq',
          roomId, after, opts.limit).map(toMessage);
      }
      return all('SELECT * FROM messages WHERE room_id = ? AND seq > ? ORDER BY seq', roomId, after).map(toMessage);
    },

    createRun(roomId: string, mode: RunMode): Run {
      const id = newId();
      run("INSERT INTO runs (id, room_id, mode, status, started_at) VALUES (?, ?, ?, 'running', ?)", id, roomId, mode, Date.now());
      return store.getRun(id)!;
    },

    getRun(id: string): Run | null {
      const r = get('SELECT * FROM runs WHERE id = ?', id);
      return r ? toRun(r) : null;
    },

    endRun(id: string, status: Exclude<RunStatus, 'running'>): void {
      run('UPDATE runs SET status = ?, ended_at = ? WHERE id = ?', status, Date.now(), id);
    },

    getActiveRun(roomId: string): Run | null {
      const r = get("SELECT * FROM runs WHERE room_id = ? AND status = 'running' ORDER BY started_at DESC LIMIT 1", roomId);
      return r ? toRun(r) : null;
    },

    markInterruptedRuns(): void {
      run("UPDATE runs SET status = 'failed', ended_at = ? WHERE status = 'running'", Date.now());
      run("UPDATE messages SET done = 1, text = text || ? WHERE done = 0", '\n(서버 재시작으로 중단됨)');
    },

    addExternalAgent(roomId: string, name: string): { participant: Participant; token: string } {
      const maxOrder = get('SELECT COALESCE(MAX(sort_order), 0) AS m FROM participants WHERE room_id = ?', roomId)!;
      const participant = store.upsertParticipant({ roomId, kind: 'external', name, provider: null, modelId: null, role: '외부 비서', enabled: true, isLead: false, sortOrder: Number(maxOrder.m) + 1 });
      const token = newToken();
      run('INSERT INTO agent_tokens (token, participant_id) VALUES (?, ?)', token, participant.id);
      return { participant, token };
    },

    getAgentByToken(token: string): Participant | null {
      const r = get('SELECT participant_id FROM agent_tokens WHERE token = ?', token);
      return r ? store.getParticipant(String(r.participant_id)) : null;
    },
  };
  return store;
}
