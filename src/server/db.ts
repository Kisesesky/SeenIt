import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { DEFAULT_STAFF } from './defaults.js';
import type { Message, MessageKind, Participant, ProviderId, Room, Run, RunMode, RunStatus } from './types.js';

export type NewMessage = { roomId: string; authorId: string; runId?: string | null; kind: MessageKind; text: string; done?: boolean };
export type ParticipantInput = Omit<Participant, 'id' | 'left'> & { id?: string; left?: boolean };

export type Store = ReturnType<typeof openStore>;

const newId = () => crypto.randomUUID();
const newToken = () => crypto.randomBytes(24).toString('base64url');

type Row = Record<string, unknown>;

function toParticipant(r: Row): Participant {
  return {
    id: String(r.id), roomId: String(r.room_id), kind: r.kind as Participant['kind'], name: String(r.name),
    provider: (r.provider as ProviderId | null) ?? null, modelId: (r.model_id as string | null) ?? null,
    role: String(r.role), enabled: r.enabled === 1, isLead: r.is_lead === 1, sortOrder: Number(r.sort_order),
    left: r.left_room === 1,
  };
}
function toRoom(r: Row): Room {
  return {
    id: String(r.room_id), name: String(r.name), instructions: String(r.instructions), autoReply: r.auto_reply === 1,
    lastMode: r.last_mode as RunMode, inviteToken: String(r.invite_token), createdAt: Number(r.created_at), sortOrder: Number(r.sort_order),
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
    CREATE TABLE IF NOT EXISTS rooms (
      room_id TEXT PRIMARY KEY, invite_token TEXT NOT NULL UNIQUE, name TEXT NOT NULL DEFAULT '일반',
      instructions TEXT NOT NULL DEFAULT '', auto_reply INTEGER NOT NULL DEFAULT 0,
      last_mode TEXT NOT NULL DEFAULT 'broadcast', created_at INTEGER NOT NULL DEFAULT 0, sort_order INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS participants (
      id TEXT PRIMARY KEY, room_id TEXT NOT NULL, kind TEXT NOT NULL, name TEXT NOT NULL,
      provider TEXT, model_id TEXT, role TEXT NOT NULL DEFAULT '', enabled INTEGER NOT NULL DEFAULT 1,
      is_lead INTEGER NOT NULL DEFAULT 0, sort_order INTEGER NOT NULL DEFAULT 0, left_room INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY, room_id TEXT NOT NULL, seq INTEGER NOT NULL, author_id TEXT NOT NULL, run_id TEXT,
      kind TEXT NOT NULL, text TEXT NOT NULL, done INTEGER NOT NULL, created_at INTEGER NOT NULL,
      UNIQUE(room_id, seq));
    CREATE TABLE IF NOT EXISTS runs (
      id TEXT PRIMARY KEY, room_id TEXT NOT NULL, mode TEXT NOT NULL, status TEXT NOT NULL,
      started_at INTEGER NOT NULL, ended_at INTEGER);
    CREATE TABLE IF NOT EXISTS agent_tokens (token TEXT PRIMARY KEY, participant_id TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `);

  // 1단계 데이터베이스를 한 번만 2단계 모양으로 옮긴다 (없는 열만 추가)
  const version = Number((db.prepare('PRAGMA user_version').get() as Row).user_version);
  if (version < 2) {
    const addMissing = (table: string, columns: Record<string, string>) => {
      const have = new Set((db.prepare(`PRAGMA table_info(${table})`).all() as Row[]).map((c) => String(c.name)));
      for (const [col, def] of Object.entries(columns)) if (!have.has(col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
    };
    addMissing('rooms', {
      name: "TEXT NOT NULL DEFAULT '일반'", instructions: "TEXT NOT NULL DEFAULT ''", auto_reply: 'INTEGER NOT NULL DEFAULT 0',
      last_mode: "TEXT NOT NULL DEFAULT 'broadcast'", created_at: 'INTEGER NOT NULL DEFAULT 0', sort_order: 'INTEGER NOT NULL DEFAULT 0',
    });
    addMissing('participants', { left_room: 'INTEGER NOT NULL DEFAULT 0' });
    db.exec('PRAGMA user_version = 2');
  }

  const get = (sql: string, ...args: (string | number | null)[]) => db.prepare(sql).get(...args) as Row | undefined;
  const all = (sql: string, ...args: (string | number | null)[]) => db.prepare(sql).all(...args) as Row[];
  const run = (sql: string, ...args: (string | number | null)[]) => db.prepare(sql).run(...args);

  const store = {
    close: () => db.close(),

    ensureRoom(roomId: string): { roomId: string; inviteToken: string } {
      const existing = get('SELECT invite_token FROM rooms WHERE room_id = ?', roomId);
      if (existing) return { roomId, inviteToken: String(existing.invite_token) };
      const inviteToken = newToken();
      run('INSERT INTO rooms (room_id, invite_token, created_at) VALUES (?, ?, ?)', roomId, inviteToken, Date.now());
      store.upsertParticipant({ roomId, kind: 'user', name: '나', provider: null, modelId: null, role: '사용자', enabled: true, isLead: false, sortOrder: 0 });
      DEFAULT_STAFF.forEach((s, i) => store.upsertParticipant({ roomId, kind: 'model', ...s, enabled: true, sortOrder: i + 1 }));
      return { roomId, inviteToken };
    },

    createRoom(input: { name: string; instructions: string; autoReply: boolean }): Room {
      const id = newId();
      const maxOrder = get('SELECT COALESCE(MAX(sort_order), 0) AS m FROM rooms')!;
      run('INSERT INTO rooms (room_id, invite_token, name, instructions, auto_reply, created_at, sort_order) VALUES (?, ?, ?, ?, ?, ?, ?)',
        id, newToken(), input.name, input.instructions, input.autoReply ? 1 : 0, Date.now(), Number(maxOrder.m) + 1);
      store.upsertParticipant({ roomId: id, kind: 'user', name: '나', provider: null, modelId: null, role: '사용자', enabled: true, isLead: false, sortOrder: 0 });
      return store.getRoom(id)!;
    },

    listRooms: (): Room[] => all('SELECT * FROM rooms ORDER BY sort_order, created_at, rowid').map(toRoom),

    getRoom(id: string): Room | null {
      const r = get('SELECT * FROM rooms WHERE room_id = ?', id);
      return r ? toRoom(r) : null;
    },

    updateRoom(id: string, patch: Partial<Pick<Room, 'name' | 'instructions' | 'autoReply' | 'lastMode'>>): Room {
      if (patch.name !== undefined) run('UPDATE rooms SET name = ? WHERE room_id = ?', patch.name, id);
      if (patch.instructions !== undefined) run('UPDATE rooms SET instructions = ? WHERE room_id = ?', patch.instructions, id);
      if (patch.autoReply !== undefined) run('UPDATE rooms SET auto_reply = ? WHERE room_id = ?', patch.autoReply ? 1 : 0, id);
      if (patch.lastMode !== undefined) run('UPDATE rooms SET last_mode = ? WHERE room_id = ?', patch.lastMode, id);
      const room = store.getRoom(id);
      if (!room) throw new Error('방을 찾을 수 없습니다');
      return room;
    },

    deleteRoom(id: string): void {
      if (!store.getRoom(id)) return;
      if (Number(get('SELECT COUNT(*) AS c FROM rooms')!.c) <= 1) throw new Error('마지막 방은 지울 수 없습니다');
      db.exec('BEGIN');
      try {
        run('DELETE FROM agent_tokens WHERE participant_id IN (SELECT id FROM participants WHERE room_id = ?)', id);
        run('DELETE FROM participants WHERE room_id = ?', id);
        run('DELETE FROM messages WHERE room_id = ?', id);
        run('DELETE FROM runs WHERE room_id = ?', id);
        run('DELETE FROM rooms WHERE room_id = ?', id);
        db.exec('COMMIT');
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
    },

    rotateInvite(roomId: string): string {
      const token = newToken();
      run('UPDATE rooms SET invite_token = ? WHERE room_id = ?', token, roomId);
      return token;
    },

    getSetting(key: string): string | null {
      const r = get('SELECT value FROM settings WHERE key = ?', key);
      return r ? String(r.value) : null;
    },

    setSetting(key: string, value: string): void {
      run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, value);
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
      run(`INSERT INTO participants (id, room_id, kind, name, provider, model_id, role, enabled, is_lead, sort_order, left_room)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET name = excluded.name, provider = excluded.provider, model_id = excluded.model_id,
             role = excluded.role, enabled = excluded.enabled, is_lead = excluded.is_lead, sort_order = excluded.sort_order, left_room = excluded.left_room`,
        id, p.roomId, p.kind, p.name, p.provider, p.modelId, p.role, p.enabled ? 1 : 0, p.isLead ? 1 : 0, p.sortOrder, p.left ? 1 : 0);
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

    findExternalByName(roomId: string, name: string): Participant | null {
      const r = get("SELECT * FROM participants WHERE room_id = ? AND kind = 'external' AND name = ? AND left_room = 0", roomId, name);
      return r ? toParticipant(r) : null;
    },

    reissueAgentToken(participantId: string): string {
      run('DELETE FROM agent_tokens WHERE participant_id = ?', participantId);
      const token = newToken();
      run('INSERT INTO agent_tokens (token, participant_id) VALUES (?, ?)', token, participantId);
      return token;
    },

    removeExternalAgent(participantId: string): void {
      run('DELETE FROM agent_tokens WHERE participant_id = ?', participantId);
      run('UPDATE participants SET left_room = 1, enabled = 0 WHERE id = ?', participantId);
    },

    getAgentByToken(token: string): Participant | null {
      const r = get('SELECT participant_id FROM agent_tokens WHERE token = ?', token);
      return r ? store.getParticipant(String(r.participant_id)) : null;
    },
  };
  return store;
}
