# SeenIt 2단계 (업무별 방 + 외부 비서 연결) 구현 계획

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 방을 여러 개(방마다 지시문·직원·초대 주소)로 나누고, Cloudflare 임시 주소로 외부 비서가 비서용 경로에만 들어오게 한다.

**Architecture:** 1단계 코드의 `ROOM='main'` 고정을 없애고 모든 API를 `/api/rooms/:roomId/...` 아래로 옮긴다. 비서용 경로만 등록한 **외부 전용 http 서버**를 127.0.0.1의 다른 포트에 띄우고, `cloudflared` 자식 프로세스가 그 포트만 인터넷에 연다. 외부 비서 메시지에 대한 자동 작업은 별도 스케줄러가 맡는다.

**Tech Stack:** Node 22 + TypeScript(tsx), `node:sqlite`, `node:http`, 바닐라 HTML/JS, vitest, Playwright. 새 의존성 없음.

**Spec:** `docs/superpowers/specs/2026-12-06-seenit-phase2-design.md`

## Global Constraints

- 새 npm 의존성을 추가하지 않는다. 화면은 빌드 없는 바닐라 JS, 텍스트는 `textContent`로만 넣는다.
- 사람이 보는 모든 문구는 한국어.
- 메시지 글자 한도 **100,000자** (사람·비서 모두). 이 경로들의 요청 본문 한도는 **1 MiB** (`MESSAGE_BODY_LIMIT = 1024 * 1024`). 그 밖의 경로는 지금처럼 64 KiB.
- 맥락 한도: 최근 30개 메시지 **그리고** 글자 합계 **60,000자** (`CONTEXT_CHAR_BUDGET = 60000`).
- 자동 답하기: 방마다 **1시간에 10번** (`AUTO_RUN_LIMIT = 10`, `AUTO_RUN_WINDOW_MS = 3_600_000`).
- 외부 전용 서버 요청 제한: IP(`cf-connecting-ip`, 없으면 소켓 주소)마다 **분당 60번**, `join`은 초대 토큰마다 **하루 20번**.
- 터널 주소 찾기 시간 한도 **30초**, 저절로 끊기면 **1번** 다시 시도.
- 파일 넣기: `.txt .md .vtt .srt .csv`, **2MB** 이하, 100,000자 이하.
- 긴 메시지는 화면에서 **1,000자** 넘으면 접는다.
- API 키는 어떤 응답에도, 비서 토큰은 어떤 로그에도 나오지 않는다.
- 1단계 데이터(`main` 방)는 지워지지 않고 이름 "일반"으로 남는다.

## Review Focus

1. **작업 중인 방을 지우기** — 사람은 지우면 그 작업이 멈추고 방이 깨끗이 사라질 거라 기대한다. 테스트: Task 3 `deleting a room cancels its run and removes everything`.
2. **두 방을 오가며 쓰기** — B방을 보는 동안 A방의 답이 B방 화면에 섞이면 안 된다. 테스트: Task 8 e2e `switching rooms shows only that room's messages`.
3. **한글 10만 자 붙여넣기** — 한글은 글자당 3바이트라 300KB가 넘는다. 64KB 본문 한도에 걸리면 안 된다. 테스트: Task 3 `100,000 Korean characters are accepted, 100,001 rejected`.
4. **SeenIt을 끌 때 cloudflared가 남는 것** — 꺼진 뒤에도 인터넷 주소가 살아 있으면 안 된다. 테스트: Task 7 `stop kills the child process` 및 `shutdown stops the tunnel`.
5. **비서가 아무도 일할 수 없는 방에 계속 메시지를 넣을 때** — "일할 직원이 없습니다" 안내가 끝없이 쌓이면 안 된다. 테스트: Task 5 `no staff: notice once per window, not per message`.

---

## 파일 구조

| 파일 | 맡는 일 |
|---|---|
| `src/server/db.ts` (수정) | 스키마 변경·옮기기, 방 CRUD, 설정 값, 비서 다시 들어오기/내보내기 |
| `src/server/rooms.ts` (새) | 방 틀(회의록·일정관리·빈 방)과 `createRoomFromTemplate` |
| `src/server/orchestrator/context.ts` (수정) | 방 지시문, 글자 수 한도 |
| `src/server/orchestrator/startRun.ts` (새) | 방에서 작업 시작하기(사람 요청·자동 답하기 공용) |
| `src/server/orchestrator/autoReply.ts` (새) | 비서 메시지 자동 답하기 스케줄러 |
| `src/server/events.ts` (수정) | 전체 채널(`GLOBAL`)과 방 목록/터널 이벤트 |
| `src/server/http/router.ts` (수정) | 본문 한도 선택, 폼 본문 읽기 |
| `src/server/http/api.ts` (수정) | 방 단위 API |
| `src/server/http/external.ts` (수정) | 토큰 받는 방법, 같은 이름 다시 들어오기, 초대 문구 |
| `src/server/http/publicServer.ts` (새) | 외부 전용 서버, 요청 수 제한 |
| `src/server/tunnel/cloudflared.ts` (새) | cloudflared 찾기·받기·검증 |
| `src/server/tunnel/tunnel.ts` (새) | 터널 프로세스 켜기/끄기/주소 찾기/재시도 |
| `src/server/index.ts` (수정) | 두 서버·터널 시작과 종료 |
| `public/app.js`, `public/rooms.js` (새), `public/index.html`, `public/styles.css` | 방 목록, 방 설정, 파일 넣기, 긴 글 접기, 외부 연결 버튼 |
| `README.md` | 2단계 사용법 |

---

### Task 1: 방 저장소와 1단계 데이터 옮기기

**Files:**
- Modify: `src/server/db.ts`, `src/server/types.ts`
- Test: `tests/db.test.ts`

**Interfaces:**
- Produces (types.ts):
  ```ts
  export type Room = { id: string; name: string; instructions: string; autoReply: boolean; lastMode: RunMode; inviteToken: string; createdAt: number; sortOrder: number };
  // Participant 에 추가: left: boolean   (내보낸 외부 비서)
  ```
- Produces (store):
  - `createRoom(input: { name: string; instructions: string; autoReply: boolean }): Room` — 사용자 "나"만 넣는다(직원은 Task 2가 넣음).
  - `listRooms(): Room[]` (sort_order, created_at 순), `getRoom(id): Room | null`
  - `updateRoom(id, patch: Partial<Pick<Room,'name'|'instructions'|'autoReply'|'lastMode'>>): Room`
  - `deleteRoom(id): void` — 메시지·직원·실행·비서 토큰 모두 삭제. 마지막 방이면 `Error('마지막 방은 지울 수 없습니다')`.
  - `rotateInvite(roomId): string` — 새 초대 토큰
  - `getSetting(key): string | null`, `setSetting(key, value): void` (`settings` 표)
  - `findExternalByName(roomId, name): Participant | null` — `left=false`인 것만
  - `reissueAgentToken(participantId): string` — 기존 토큰 지우고 새로 발급
  - `removeExternalAgent(participantId): void` — 토큰 삭제, `left=1`, `enabled=0`
  - `ensureRoom` 은 남겨 두되 테스트·옮기기 전용(새 코드는 `createRoom` 사용).

- [ ] **Step 1: 실패하는 테스트 작성** (`tests/db.test.ts`)

```ts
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
```

- [ ] **Step 2: 실행해서 실패 확인** — `npx vitest run tests/db.test.ts` → FAIL (`createRoom is not a function` 등)

- [ ] **Step 3: 구현** — `rooms` 표에 `name TEXT NOT NULL DEFAULT '일반'`, `instructions TEXT NOT NULL DEFAULT ''`, `auto_reply INTEGER NOT NULL DEFAULT 0`, `last_mode TEXT NOT NULL DEFAULT 'broadcast'`, `created_at INTEGER NOT NULL DEFAULT 0`, `sort_order INTEGER NOT NULL DEFAULT 0`; `participants` 에 `left_room INTEGER NOT NULL DEFAULT 0`; 새 표 `settings(key TEXT PRIMARY KEY, value TEXT NOT NULL)`. 옮기기는 `PRAGMA user_version` 으로 한 번만: 0이면 `PRAGMA table_info`로 없는 열만 `ALTER TABLE ... ADD COLUMN` 하고 `user_version = 2`. 방 ID는 `newId()`.

- [ ] **Step 4: 통과 확인** — `npx vitest run tests/db.test.ts` → PASS, 그리고 `npx vitest run` 전체 PASS(기존 테스트는 `ensureRoom('main')` 그대로 동작).

- [ ] **Step 5: Commit** — `git commit -m "feat(db): rooms with name, instructions, settings, agent rejoin/remove"`

---

### Task 2: 방 틀과 맥락(지시문, 글자 수 한도)

**Files:**
- Create: `src/server/rooms.ts`
- Modify: `src/server/orchestrator/context.ts`, `broadcast.ts`, `delegate.ts`
- Test: `tests/rooms.test.ts` (새), `tests/context.test.ts`

**Interfaces:**
- Consumes: `store.createRoom`, `store.upsertParticipant`, `DEFAULT_STAFF`
- Produces:
  - `export type RoomTemplateId = 'minutes' | 'schedule' | 'blank'`
  - `export const ROOM_TEMPLATES: Record<RoomTemplateId, { label: string; instructions: string; autoReply: boolean; enabledStaff: 'all' | string[] }>` — 아래 문구 그대로:
    - `minutes`: label `'회의록'`, instructions `'회의 내용을 받으면 결정사항 / 할 일(담당자, 기한) / 남은 문제로 짧게 정리한다. 내용에 없는 것은 지어내지 않는다.'`, autoReply `true`, enabledStaff `['클로드']`
    - `schedule`: label `'일정관리'`, instructions `'일정, 약속, 마감을 정리하고 겹치거나 빠진 것을 알려 준다. 날짜는 YYYY-MM-DD(요일)로 쓴다.'`, autoReply `false`, enabledStaff `['클로드']`
    - `blank`: label `'빈 방'`, instructions `''`, autoReply `false`, enabledStaff `'all'`
  - `createRoomFromTemplate(store: Store, template: RoomTemplateId, name: string): Room` — 기본 직원 7명 모두 복사, `enabledStaff`에 없는 이름은 `enabled=false`, 팀장은 `DEFAULT_STAFF`의 팀장(클로드).
  - `staffSystemPrompt(self, roster, instructions: string): string` — `instructions`가 비어 있지 않으면 **맨 앞**에 `이 방이 하는 일:\n${instructions}` 단락을 넣는다.
  - `export const CONTEXT_CHAR_BUDGET = 60000`; `buildRoomTurns`가 이 한도를 지킨다.

- [ ] **Step 1: 실패하는 테스트 작성**

```ts
// tests/rooms.test.ts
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
test('blank template: all 7 staff enabled, no instructions', () => { /* enabled 7개, instructions '' , autoReply false */ });

// tests/context.test.ts
test('room instructions come first in the system prompt', () => {
  const p = staffSystemPrompt(self, roster, '짧게 정리한다.');
  expect(p.startsWith('이 방이 하는 일:\n짧게 정리한다.')).toBe(true);
  expect(staffSystemPrompt(self, roster, '')).not.toContain('이 방이 하는 일');
});
test('context keeps the newest message whole and fits older ones into 60,000 chars', () => {
  const msgs = [msg('u', 'a'.repeat(50_000), 1), msg('u', 'b'.repeat(30_000), 2), msg('u', 'c'.repeat(70_000), 3)];
  const turns = buildRoomTurns(msgs, 'self', names);
  const all = turns.map((t) => t.content).join('');
  expect(all).toContain('c'.repeat(70_000));          // 가장 최근 것은 한도를 넘어도 통째로
  expect(all).not.toContain('b'.repeat(30_000));       // 예전 것은 잘리거나 빠짐
  expect(all.length).toBeLessThan(70_000 + 2_000);
});
test('an older message that partly fits is cut with a marker', () => {
  const msgs = [msg('u', 'a'.repeat(20_000), 1), msg('u', 'b'.repeat(50_000), 2)];
  const all = buildRoomTurns(msgs, 'self', names).map((t) => t.content).join('');
  expect(all).toContain('(… 이하 생략)');
  expect(all).toContain('b'.repeat(50_000));
});
```
(`msg`, `self`, `roster`, `names` 는 `tests/context.test.ts`에 이미 있는 도우미를 쓰거나 같은 모양으로 만든다.)

- [ ] **Step 2: 실패 확인** — `npx vitest run tests/rooms.test.ts tests/context.test.ts` → FAIL

- [ ] **Step 3: 구현** — 글자 수 한도 알고리즘(쓸 수 있는 메시지를 고른 뒤, 최근 30개에서):
  ```
  remaining = CONTEXT_CHAR_BUDGET
  뒤에서부터 m 마다:
    맨 마지막 m 이면: 통째로 넣고 remaining -= len (음수 가능)
    아니면 remaining <= 0 이면 멈춤
          len <= remaining 이면 통째로, remaining -= len
          아니면 앞 remaining 글자 + '\n(… 이하 생략)' 넣고 멈춤
  ```
  `broadcast.ts`, `delegate.ts`의 `staffSystemPrompt` 호출에 `store.getRoom(roomId)?.instructions ?? ''`를 넘긴다.

- [ ] **Step 4: 통과 확인** — `npx vitest run` → 모두 PASS

- [ ] **Step 5: Commit** — `git commit -m "feat: room templates, room instructions in prompt, context char budget"`

---

### Task 3: 방 단위 API, 작업 시작 공용화, 긴 메시지

**Files:**
- Create: `src/server/orchestrator/startRun.ts`
- Modify: `src/server/http/api.ts`, `src/server/http/router.ts`, `src/server/events.ts`, `src/server/http/external.ts` (MAX_TEXT만)
- Test: `tests/http.test.ts`

**Interfaces:**
- Consumes: Task 1 store, Task 2 `createRoomFromTemplate`, `ROOM_TEMPLATES`
- Produces:
  - `events.ts`: `export const GLOBAL = '*'`; 새 이벤트 `{ type: 'rooms.updated' }`, `{ type: 'room.activity'; roomId: string; running: boolean; lastSeq: number }`, `{ type: 'tunnel.updated'; tunnel: TunnelStatus }` (TunnelStatus는 Task 7, 여기서는 타입만 `import type`). `RunManager`는 실행 시작·끝에, `api`/`external`은 메시지를 만들 때 `room.activity`를 `GLOBAL`에 함께 낸다.
  - `startRun.ts`: `startRoomRun(deps: { store; hub; adapters; runs }, roomId: string, mode: RunMode, opts?: { fallbackToBroadcast?: boolean }): Run`
    - 팀장 위임을 못 쓰면: `fallbackToBroadcast`면 broadcast로 시작, 아니면 `export class DelegationUnavailableError extends Error`(message = 이유)를 던진다. api는 이것을 400으로 바꾼다.
    - 바쁘면 `RunBusyError` (api는 409).
    - 시작에 성공하면 `store.updateRoom(roomId, { lastMode: 실제로 쓴 mode })`.
  - `router.ts`: `Req.body(opts?: { limit?: number }): Promise<Record<string, unknown>>` — `application/x-www-form-urlencoded`이면 폼으로 읽어 객체로. `export const MESSAGE_BODY_LIMIT = 1024 * 1024`.
  - `external.ts`: `export const MAX_TEXT = 100_000`
  - API (모두 로컬 서버, 1단계 guard 그대로):

    | 메서드·경로 | 내용 |
    |---|---|
    | `GET /api/rooms` | `Room[]` + 각 방 `{ running: boolean, lastSeq: number }` (초대 토큰은 빼고) |
    | `POST /api/rooms` `{ name, template }` | 새 방, 이름 1~40자, `rooms.updated` |
    | `PUT /api/rooms/:roomId` `{ name?, instructions?, autoReply? }` | 지시문 4,000자까지 |
    | `DELETE /api/rooms/:roomId` | 작업 중이면 취소하고 끝날 때까지 기다린 뒤 삭제; 마지막 방이면 400 |
    | `POST /api/rooms/:roomId/invite/rotate` | 새 초대 토큰 |
    | `DELETE /api/rooms/:roomId/agents/:participantId` | 외부 비서 내보내기 + 초대 토큰 바꾸기 |
    | `GET /api/rooms/:roomId/state` | 1단계 `/api/state` 내용 + `room` + `inviteUrl: string \| null` + `externalUrl: string \| null` |
    | `POST /api/rooms/:roomId/messages`, `POST /api/rooms/:roomId/runs/:id/cancel` | 1단계와 같음 (한도 100,000자, 본문 1 MiB) |
    | `POST/PUT/DELETE /api/rooms/:roomId/participants[...]`, `.../lead` | 1단계와 같음 (그 방 기준) |
    | `GET /api/events?room=<id>` | 그 방 이벤트 + `GLOBAL` 이벤트 |
    | `GET /api/providers`, `GET /api/health` | 그대로 |

    로컬 서버에도 `registerExternal`을 그대로 등록해 둔다(같은 컴퓨터의 비서·curl 시험용, 요청 수 제한 없음).

    `inviteUrl`은 Task 7의 외부 주소가 있으면 `${externalUrl}/invite/${token}`, 없으면 `null`. 이 Task에서는 `AppDeps`에 `externalUrl: () => string | null`을 추가하고 테스트는 `() => null` 또는 가짜 주소를 넘긴다.
  - 1단계 `/api/state`, `/api/messages` 등 옛 경로는 지운다(화면도 Task 8에서 바뀜).

- [ ] **Step 1: 실패하는 테스트 작성** (`tests/http.test.ts`의 `boot()`를 방 기준으로 바꾸고, 기존 테스트 경로를 `/api/rooms/main/...`으로 고친 뒤 추가)

```ts
test('rooms API: create from template, list, rename, delete', async () => {
  const b = await boot();
  const res = await b.api('POST', '/api/rooms', { name: '주간회의', template: 'minutes' });
  const room = await res.json();
  expect(room).toMatchObject({ name: '주간회의', autoReply: true });
  expect(room.inviteToken).toBeUndefined();
  const list = await (await b.api('GET', '/api/rooms')).json();
  expect(list.map((r: any) => r.name)).toEqual(['일반', '주간회의']);
  expect((await b.api('PUT', `/api/rooms/${room.id}`, { name: '회의' })).status).toBe(200);
  expect((await b.api('DELETE', `/api/rooms/${room.id}`)).status).toBe(204);
  expect((await b.api('DELETE', '/api/rooms/main')).status).toBe(400);
});

test('deleting a room cancels its run and removes everything', async () => {
  const b = await boot({ 'claude-opus-5-5': { hang: ['쓰는 중'] } });
  const room = await (await b.api('POST', '/api/rooms', { name: 'X', template: 'minutes' })).json();
  await b.api('POST', `/api/rooms/${room.id}/messages`, { text: '회의 내용', mode: 'broadcast' });
  expect((await b.api('DELETE', `/api/rooms/${room.id}`)).status).toBe(204);
  expect(b.store.getRoom(room.id)).toBeNull();
  expect(b.store.getActiveRun(room.id)).toBeNull();
});

test('100,000 Korean characters are accepted, 100,001 rejected', async () => {
  const b = await boot({ 'claude-opus-5-5': { reply: ['ok'] }, 'gpt-5.6-sol': { reply: ['ok'] }, 'gpt-5.5': { reply: ['ok'] } });
  expect((await b.api('POST', '/api/rooms/main/messages', { text: '가'.repeat(100_000), mode: 'broadcast' })).status).toBe(200);
  await b.idle('main');
  expect((await b.api('POST', '/api/rooms/main/messages', { text: '가'.repeat(100_001), mode: 'broadcast' })).status).toBe(400);
});

test('events of one room do not reach a stream of another room', async () => {
  const b = await boot({ 'claude-opus-5-5': { reply: ['A답'] }, 'gpt-5.6-sol': { reply: ['A답'] }, 'gpt-5.5': { reply: ['A답'] } });
  const other = await (await b.api('POST', '/api/rooms', { name: 'B', template: 'blank' })).json();
  const events = await b.collectEvents(other.id, async () => {
    await b.api('POST', '/api/rooms/main/messages', { text: '질문', mode: 'broadcast' });
    await b.idle('main');
  });
  expect(events.some((e) => e.type === 'message.created')).toBe(false);
  expect(events.some((e) => e.type === 'room.activity' && e.roomId === 'main')).toBe(true);
});

test('state of unknown room → 404; participant of another room → 404', async () => { /* ... */ });
test('a successful run remembers the room last mode', async () => { /* delegate 후 getRoom(main).lastMode === 'delegate' */ });
```
(`b.idle(roomId)`: `store.getActiveRun(roomId)`가 null이 될 때까지 기다리는 도우미, `b.collectEvents(roomId, fn)`: SSE를 열고 fn을 돌린 뒤 받은 이벤트 목록. 둘 다 `boot()`에 추가.)

- [ ] **Step 2: 실패 확인** — `npx vitest run tests/http.test.ts` → FAIL
- [ ] **Step 3: 구현** — `ROOM` 상수를 없애고 모든 핸들러가 `roomFrom(req)`(`store.getRoom(req.params.roomId)` 없으면 404)를 쓴다. 방 삭제는 `runs.cancel(active.id)` → `await runs.wait(active.id)` → `store.deleteRoom`. 마지막 방 오류는 400.
- [ ] **Step 4: 통과 확인** — `npx vitest run` → PASS, `npx tsc --noEmit` → 오류 없음 (e2e는 Task 8에서 고침)
- [ ] **Step 5: Commit** — `git commit -m "feat(api): room-scoped API, shared run start, 100k-char messages"`

---

### Task 4: 외부 비서 경로 (토큰 받는 법, 다시 들어오기, 초대 문구)

**Files:**
- Modify: `src/server/http/external.ts`
- Test: `tests/http.test.ts` (외부 비서 부분)

**Interfaces:**
- Consumes: Task 1 `findExternalByName`, `reissueAgentToken`; Task 3 `Req.body({limit})`, `MAX_TEXT`
- Produces: `registerExternal(router, deps: { store; hub; publicUrl: () => string | null; onAgentMessage?: (roomId: string) => void })` — 초대 페이지와 `join` 응답의 주소는 `publicUrl() ?? 요청이 들어온 로컬 주소`. `onAgentMessage`는 비서 메시지 저장 직후 호출(Task 5가 씀).
  - 토큰: `Authorization: Bearer <t>` 또는 `?token=<t>`
  - `POST /api/agent/messages`: JSON `{"text"}` 또는 폼 `text=...`
  - `POST /api/agent/join`: 같은 방에 `left=false`인 같은 이름 외부 비서가 있으면 그 비서에게 새 토큰(`reissueAgentToken`), 없으면 새로 추가. 응답 `{ agentToken, participantId, rejoined: boolean }`.
  - 초대 마크다운에 반드시 들어갈 문장(그대로):
    - `이미 agentToken이 있으면 다시 참여 등록하지 마세요. 주소만 이 페이지의 새 주소로 바꾸고 같은 토큰을 계속 쓰세요.`
    - `헤더를 붙일 수 없으면 주소 끝에 ?token=<agentToken> 을 붙여도 됩니다.`
    - `JSON을 보낼 수 없으면 text=<할 말> 형식(폼)으로 보내도 됩니다.`
    - 글자 한도 `100000자`
  - 서버 콘솔 오류 기록에 `token` 값이 들어가지 않게 한다(router의 `console.error(err)`는 그대로지만, 요청 URL을 찍지 않는다 — 지금도 안 찍음; 확인 테스트만 추가).

- [ ] **Step 1: 실패하는 테스트 작성**

```ts
test('agent can use ?token= and form body', async () => {
  const b = await boot();
  const { agentToken } = await b.join('main', '부이');
  const post = await fetch(`${b.base}/api/agent/messages?token=${agentToken}`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'text=' + encodeURIComponent('안녕') });
  expect(post.status).toBe(200);
  const read = await (await fetch(`${b.base}/api/agent/messages?after=0&token=${agentToken}`)).json();
  expect(read.messages.at(-1)).toMatchObject({ author: '부이', text: '안녕' });
});
test('joining again with the same name keeps one participant and revokes the old token', async () => {
  const b = await boot();
  const first = await b.join('main', '하크');
  const second = await b.join('main', '하크');
  expect(second).toMatchObject({ participantId: first.participantId, rejoined: true });
  expect(b.store.listParticipants('main').filter((p) => p.name === '하크')).toHaveLength(1);
  expect((await fetch(`${b.base}/api/agent/messages?token=${first.agentToken}`)).status).toBe(401);
});
test('removed agent: token dead, invite rotated, same name joins as a new participant with the new invite', async () => {
  const b = await boot();
  const a = await b.join('main', '하크');
  const oldInvite = b.store.getRoom('main')!.inviteToken;
  expect((await b.api('DELETE', `/api/rooms/main/agents/${a.participantId}`)).status).toBe(204);
  expect((await fetch(`${b.base}/api/agent/messages?token=${a.agentToken}`)).status).toBe(401);
  expect((await fetch(`${b.base}/invite/${oldInvite}`)).status).toBe(404);
  const again = await b.join('main', '하크'); // join 도우미는 현재 초대 토큰을 쓴다
  expect(again.participantId).not.toBe(a.participantId);
});
test('invite page tells agents to reuse their token and offers ?token= and form', async () => {
  const b = await boot();
  const md = await (await fetch(`${b.base}/invite/${b.store.getRoom('main')!.inviteToken}`)).text();
  expect(md).toContain('이미 agentToken이 있으면 다시 참여 등록하지 마세요');
  expect(md).toContain('?token=<agentToken>');
  expect(md).toContain('text=<할 말>');
  expect(md).toContain('100000자');
});
```

- [ ] **Step 2: 실패 확인** — `npx vitest run tests/http.test.ts` → FAIL
- [ ] **Step 3: 구현**
- [ ] **Step 4: 통과 확인** — `npx vitest run` → PASS
- [ ] **Step 5: Commit** — `git commit -m "feat(agents): token in query, form bodies, rejoin by name, invite text"`

---

### Task 5: 비서 메시지에 자동으로 답하기

**Files:**
- Create: `src/server/orchestrator/autoReply.ts`
- Modify: `src/server/http/api.ts` (`registerExternal`에 `onAgentMessage` 연결), `src/server/orchestrator/runManager.ts`
- Test: `tests/autoReply.test.ts` (새)

**Interfaces:**
- Consumes: Task 3 `startRoomRun(deps, roomId, mode, { fallbackToBroadcast: true })`, Task 4 `onAgentMessage`
- Produces:
  - `runManager.ts`: `onIdle(roomId: string, fn: () => void): void` — 그 방 실행이 끝나면 한 번 호출(이미 한가하면 다음 틱에 호출).
  - `export class AutoReplyScheduler { constructor(deps: { store; hub; adapters; runs }, now?: () => number); onAgentMessage(roomId: string): void }`
  - `export const AUTO_RUN_LIMIT = 10; export const AUTO_RUN_WINDOW_MS = 3_600_000`
  - 동작: 방 `autoReply`가 꺼져 있으면 아무것도 안 함. 한가하면 `room.lastMode`로 바로 시작. 작업 중이면 "대기 1개" 표시만 하고 `onIdle`에서 한 번 시작. 1시간에 10번을 넘으면 방에 `system` 메시지 `자동 답하기를 잠시 멈췄습니다. 1시간 안에 자동 작업이 10번을 넘었습니다.`를 **그 시간 창에서 한 번만** 남기고 시작하지 않는다.

- [ ] **Step 1: 실패하는 테스트 작성** (가짜 시계 `now`, FakeAdapter 사용)

```ts
test('agent message starts a run with the room last mode when auto reply is on', async () => { /* lastMode 'broadcast', 실행 1개 시작 */ });
test('auto reply off: agent message is only stored', async () => { /* 실행 0개 */ });
test('messages that arrive during a run start exactly one follow-up run', async () => {
  // hang 대본으로 첫 실행을 붙잡고 onAgentMessage 3번 → 첫 실행 취소 후 끝나면 실행 총 2개
});
test('model replies never trigger auto reply', async () => { /* broadcast 실행이 끝나도 추가 실행 없음 */ });
test('11th auto run within an hour is refused with one notice', async () => {
  // 10번 시작·완료 후 11, 12번째 onAgentMessage → 실행 10개, system 안내 1개
  // now 를 1시간 넘기면 다시 시작됨
});
test('no staff: notice once per window, not per message', async () => {
  // 직원을 모두 끈 방, autoReply 켬, onAgentMessage 15번 → NO_STAFF_TEXT 안내는 많아야 10개, 멈춤 안내 1개
});
test('delegate last mode falls back to broadcast when the lead is unavailable', async () => { /* ... */ });
```

- [ ] **Step 2: 실패 확인** — `npx vitest run tests/autoReply.test.ts` → FAIL
- [ ] **Step 3: 구현** — 방마다 `{ starts: number[]; pending: boolean; noticed: boolean }`; 시작할 때 창 밖 기록은 버린다.
- [ ] **Step 4: 통과 확인** — `npx vitest run` → PASS
- [ ] **Step 5: Commit** — `git commit -m "feat: auto reply to assistant messages with loop and rate guards"`

---

### Task 6: 외부 전용 서버와 요청 수 제한

**Files:**
- Create: `src/server/http/publicServer.ts`
- Test: `tests/publicServer.test.ts` (새)

**Interfaces:**
- Consumes: Task 4 `registerExternal`
- Produces: `createPublicApp(deps: { store; hub; publicUrl: () => string | null; onAgentMessage; now?: () => number }): http.RequestListener` — 라우트는 `registerExternal` + `GET /api/health`만. 정적 파일 없음(`fallback`은 항상 false). guard: IP별 분당 60번 넘으면 429 `요청이 너무 많습니다`; `POST /api/agent/join`은 초대 토큰별 하루 20번 넘으면 429. 로컬 guard(Host 검사)는 **걸지 않는다**(터널 주소로 들어오므로).

- [ ] **Step 1: 실패하는 테스트 작성**

```ts
const LOCAL_ONLY = ['/', '/index.html', '/app.js', '/api/rooms', '/api/rooms/main/state', '/api/providers', '/api/events?room=main'];
test.each(LOCAL_ONLY)('public server does not serve %s', async (p) => {
  const b = await bootPublic();
  expect((await fetch(b.base + p)).status).toBe(404);
});
test('public server refuses state-changing local routes', async () => {
  const b = await bootPublic();
  for (const [m, p] of [['POST', '/api/rooms'], ['DELETE', '/api/rooms/main'], ['POST', '/api/rooms/main/messages'], ['POST', '/api/rooms/main/participants']])
    expect((await fetch(b.base + p, { method: m, headers: { 'content-type': 'application/json' }, body: '{}' })).status).toBe(404);
});
test('public server serves invite, join, messages', async () => { /* 200, 비서 흐름 한 바퀴 */ });
test('no API key string appears in any public response', async () => { /* 1단계 키 검사와 같은 방식으로 invite/join/messages 응답 검사 */ });
test('61st request in a minute from one IP → 429, other IP fine, next minute fine', async () => { /* cf-connecting-ip 헤더 + 가짜 now */ });
test('21st join with one invite token in a day → 429', async () => { /* ... */ });
```

- [ ] **Step 2: 실패 확인** — `npx vitest run tests/publicServer.test.ts` → FAIL
- [ ] **Step 3: 구현** — 제한 기록은 메모리 `Map`, 1분/1일 창이 지난 기록은 요청 때 지운다.
- [ ] **Step 4: 통과 확인** — `npx vitest run` → PASS
- [ ] **Step 5: Commit** — `git commit -m "feat: public server exposing only assistant routes, with rate limits"`

---

### Task 7: 터널 (cloudflared 찾기·받기·켜기·끄기)과 시작 연결

**Files:**
- Create: `src/server/tunnel/cloudflared.ts`, `src/server/tunnel/tunnel.ts`
- Modify: `src/server/http/api.ts` (터널 API), `src/server/index.ts`
- Test: `tests/tunnel.test.ts` (새), `tests/fixtures/fake-cloudflared.mjs` (새)

**Interfaces:**
- Produces (`cloudflared.ts`):
  - `export const CLOUDFLARED_VERSION = '<구현 시 최신 릴리스>'` 와 `CLOUDFLARED_ASSETS: Record<'darwin-arm64'|'darwin-x64'|'win32-x64'|'linux-x64', { file: string; sha256: string }>` — Cloudflare 공식 `github.com/cloudflare/cloudflared/releases/download/<버전>/<file>`. 구현 단계에서 각 파일을 받아 `sha256sum`으로 값을 적는다. 맥 파일은 `.tgz`이므로 시스템 `tar -xzf`로 푼다.
  - `findCloudflared(dataDir: string, env = process.env): string | null` — `dataDir/tools/cloudflared[.exe]` 먼저, 없으면 PATH.
  - `installCloudflared(dataDir: string, opts?: { fetch?: typeof fetch; platformKey?: string }): Promise<string>` — 받기 → SHA-256 비교(다르면 파일 지우고 `Error('받은 파일이 올바르지 않습니다')`) → 실행 권한 → 경로 반환. 지원하지 않는 플랫폼이면 `Error('이 컴퓨터에서는 자동 설치를 지원하지 않습니다. cloudflared 를 직접 설치하세요.')`.
- Produces (`tunnel.ts`):
  - `export type TunnelStatus = { state: 'off' | 'starting' | 'on' | 'error'; url: string | null; error: string | null; needsInstall: boolean }`
  - `export class TunnelManager { constructor(opts: { command: () => string | null; targetPort: number; onChange: (s: TunnelStatus) => void; spawn?: typeof child_process.spawn; urlTimeoutMs?: number }); status(): TunnelStatus; start(): Promise<TunnelStatus>; stop(): void }`
  - 실행 인자: `['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${targetPort}`]`. stdout·stderr에서 `/https:\/\/[a-z0-9-]+\.trycloudflare\.com/` 첫 매치가 주소. `urlTimeoutMs`(기본 30,000) 안에 못 찾으면 프로세스 종료, `state:'error'`, error `'외부 주소를 받지 못했습니다 (30초)'`. `on` 상태에서 프로세스가 저절로 끝나면 한 번 다시 `start`, 그것도 실패하면 `error`. `stop()`은 프로세스를 끝내고 `off`(다시 시도하지 않음). `command()`가 null이면 `{ state:'off', needsInstall: true }`.
- `tunnel.ts`에 함께: `export type TunnelControl = { status(): TunnelStatus; start(opts: { install?: boolean }): Promise<TunnelStatus>; stop(): void }` 와 `createTunnelControl(dataDir: string, manager: TunnelManager, install = installCloudflared): TunnelControl` (설치가 필요하고 `install`이 참이면 받은 뒤 시작, 거짓이면 `needsInstall:true` 상태를 그대로 반환).
- `AppDeps`에 `tunnel: TunnelControl` 추가. `externalUrl`은 `() => tunnel.status().url`로 만든다. 테스트는 가짜 `TunnelControl`을 넘긴다(Task 10 e2e도 같은 방식).
- API (로컬 서버):
  - `GET /api/tunnel` → `TunnelStatus`
  - `POST /api/tunnel/start` `{ install?: boolean }` — 필요하면(`install:true`일 때만) `installCloudflared` 후 `start`; 성공하면 `setSetting('tunnel.enabled','1')`
  - `POST /api/tunnel/stop` — `stop`, `setSetting('tunnel.enabled','0')`
  - 상태가 바뀔 때마다 `GLOBAL`로 `{ type:'tunnel.updated', tunnel }`
- `index.ts`: 로컬 서버 다음에 `findFreePort(port + 1)`로 외부 전용 서버를 127.0.0.1에 띄운다. `TunnelManager`의 `targetPort`는 그 포트. `getSetting('tunnel.enabled') === '1'`이면 시작 시 자동 `start()`. `AppDeps.externalUrl`과 `publicUrl`은 `() => tunnel.status().url`. `shutdown`에서 `tunnel.stop()`을 서버 닫기 전에 호출, `process.on('exit')`에서도 `stop()`.

- [ ] **Step 1: 가짜 cloudflared 만들기** — `tests/fixtures/fake-cloudflared.mjs`: 환경변수 `FAKE_MODE`에 따라 `url`(2줄 잡음 뒤 stderr에 `https://abc-def.trycloudflare.com` 출력 후 대기), `silent`(출력 없이 대기), `die-after-url`(주소 출력 후 100ms 뒤 종료) 동작. `TunnelManager`의 `command`는 `process.execPath`, 인자 앞에 이 파일 경로를 붙이는 테스트용 `spawn` 래퍼를 쓴다.

- [ ] **Step 2: 실패하는 테스트 작성**

```ts
test('start finds the trycloudflare url', async () => {
  const t = tunnelWith('url');
  expect(await t.start()).toMatchObject({ state: 'on', url: 'https://abc-def.trycloudflare.com' });
  t.stop();
});
test('no url within the timeout → error and the process is killed', async () => {
  const t = tunnelWith('silent', { urlTimeoutMs: 200 });
  expect(await t.start()).toMatchObject({ state: 'error', error: '외부 주소를 받지 못했습니다 (30초)' });
  expect(t.childAlive()).toBe(false);
});
test('unexpected exit is retried once, then error', async () => { /* die-after-url: onChange 순서 starting,on,starting,on,error */ });
test('stop kills the child process', async () => { /* start → stop → childAlive false, state off, 재시도 없음 */ });
test('missing command → needsInstall', async () => { /* command: () => null */ });
test('install verifies sha256 and rejects a bad download', async () => { /* 가짜 fetch 로 다른 바이트 → 오류, 파일 없음 */ });
test('shutdown stops the tunnel', async () => {
  // index.ts의 시작/종료를 함수로 빼서(startApp(config) → { stop }) 테스트: stop() 후 터널 자식이 없다
});
```

- [ ] **Step 3: 실패 확인** — `npx vitest run tests/tunnel.test.ts` → FAIL
- [ ] **Step 4: 구현** — `index.ts`는 테스트할 수 있게 `export async function startApp(config, opts): Promise<{ localUrl: string; stop: () => Promise<void> }>`로 빼고 `main()`이 그것을 부른다.
- [ ] **Step 5: 통과 확인** — `npx vitest run` → PASS, `npx tsc --noEmit` → 오류 없음
- [ ] **Step 6: 실제로 한 번** — 네트워크가 되면 `NO_BROWSER=1 npm start` 후 `curl -X POST -H 'content-type: application/json' -d '{"install":true}' http://127.0.0.1:4317/api/tunnel/start` → `state:'on'`과 주소; 그 주소의 `/api/health`가 `{app:'seenit'}`, `/api/rooms`는 404인지 확인. 안 되면 이유를 기록하고 넘어간다(테스트는 가짜로 이미 검증됨).
- [ ] **Step 7: Commit** — `git commit -m "feat: cloudflare quick tunnel to the public server"`

---

### Task 8: 화면 — 방 목록과 방 바꾸기

**Files:**
- Create: `public/rooms.js`
- Modify: `public/app.js`, `public/index.html`, `public/styles.css`
- Test: `tests/ui.e2e.test.ts`

**Interfaces:**
- Consumes: Task 3 API, 이벤트 `rooms.updated`, `room.activity`
- Produces: `app.js`의 전역 `state.roomId`; 모든 API 호출은 `/api/rooms/${state.roomId}/...`. 방을 바꾸면 SSE를 닫고 `?room=`으로 다시 연 뒤 상태를 다시 읽는다. 고른 방은 `localStorage['seenit.room']`, 없거나 지워졌으면 첫 방.
  - 왼쪽 방 목록(`<nav id="rooms">`): 각 항목 `data-room-id`, 작업 중 표시(`.running`), 안 읽은 표시(`.unread` — `room.activity.lastSeq`가 그 방에서 마지막으로 본 seq보다 크면). "+ 새 방" 버튼은 틀(회의록/일정관리/빈 방)과 이름을 묻는 `<dialog id="new-room">`.
  - 가운데 위 방 머리: 방 이름, 하는 일 한 줄(`text-overflow: ellipsis`), "방 설정" 버튼(Task 9).
  - 760px 이하: 방 목록이 위쪽 가로 목록.
- 1단계 e2e 테스트는 새 경로/구조에 맞게 고친다.

- [ ] **Step 1: 실패하는 e2e 테스트 작성**

```ts
test('create a minutes room from the sidebar and it becomes the current room', async () => {
  // + 새 방 → 회의록 고르기 → 이름 '주간회의' → 만들기
  // 방 머리에 '주간회의'와 '결정사항' 포함 문구, 팀 현황에 클로드만 켜짐
});
test("switching rooms shows only that room's messages", async () => {
  // 일반 방에서 질문 → 답 표시 → 주간회의로 바꾸기 → 그 메시지들 없음 → 다시 일반 → 있음
});
test('a run in another room marks it running and unread in the sidebar', async () => {
  // 주간회의를 보는 동안 API로 일반 방에 질문 → 일반 항목에 .running 뒤 .unread
});
test('the chosen room is remembered after reload', async () => { /* ... */ });
```

- [ ] **Step 2: 실패 확인** — `npm run test:e2e` → FAIL
- [ ] **Step 3: 구현**
- [ ] **Step 4: 통과 확인** — `npm run test:e2e` → PASS
- [ ] **Step 5: Commit** — `git commit -m "feat(ui): room sidebar, room switching, new room dialog"`

---

### Task 9: 화면 — 방 설정

**Files:**
- Modify: `public/rooms.js`, `public/app.js`, `public/index.html`, `public/styles.css`
- Test: `tests/ui.e2e.test.ts`

**Interfaces:**
- Consumes: `PUT /api/rooms/:id`, `DELETE /api/rooms/:id`, `POST .../invite/rotate`, `DELETE .../agents/:pid`, 1단계 직원 설정 함수(`staffRow`, `renderSettings`)를 방 기준으로
- Produces: `<dialog id="room-settings">` 한 곳에 다음 구역:
  1. 이름, 하는 일(여러 줄, 4,000자), "비서 메시지에 자동으로 답하기" 체크 — 저장 버튼
  2. 직원 (1단계 직원 설정을 옮겨 옴; 위쪽 "설정" 버튼은 없앤다)
  3. 초대 주소: `inviteUrl`이 있으면 주소 + 복사 + "새 주소로 바꾸기"(확인 후 rotate), `null`이면 `외부 연결을 켜야 비서를 초대할 수 있습니다`
  4. 외부 비서 목록: 이름 + "내보내기"(확인 후 삭제 → 안내 `초대 주소가 바뀌었습니다. 남은 비서에게는 다시 보낼 필요가 없습니다`). 나간 비서는 "나감"으로 흐리게.
  5. 방 지우기(확인 `「이름」 방과 모든 대화를 지울까요?`). 마지막 방이면 버튼 비활성 + 이유.

- [ ] **Step 1: 실패하는 e2e 테스트 작성**

```ts
test('edit room name and instructions', async () => { /* 저장 후 방 머리와 사이드바 이름이 바뀜 */ });
test('invite section says to turn on external connection when tunnel is off', async () => { /* 문구 확인 */ });
test('remove an external agent from room settings', async () => {
  // API로 비서 join → 방 설정에 이름 보임 → 내보내기 → '나감' 표시 + 안내 문구
});
test('delete a room from settings returns to another room', async () => { /* ... */ });
test('the last room cannot be deleted', async () => { /* 버튼 disabled */ });
```

- [ ] **Step 2: 실패 확인** — `npm run test:e2e` → FAIL
- [ ] **Step 3: 구현**
- [ ] **Step 4: 통과 확인** — `npm run test:e2e` → PASS
- [ ] **Step 5: Commit** — `git commit -m "feat(ui): room settings with staff, invite, assistants, delete"`

---

### Task 10: 화면 — 파일 넣기, 긴 글 접기, 외부 연결 버튼

**Files:**
- Modify: `public/app.js`, `public/index.html`, `public/styles.css`
- Test: `tests/ui.e2e.test.ts`

**Interfaces:**
- Consumes: `GET/POST /api/tunnel...`, `tunnel.updated` 이벤트
- Produces:
  - 입력창 `maxlength="100000"`. 📎 버튼 → `<input type="file" accept=".txt,.md,.vtt,.srt,.csv">`; `file.size > 2*1024*1024` 또는 글자 수 > 100,000이면 `form-error`에 `파일이 너무 큽니다 (2MB, 10만 자까지)`; 아니면 `file.text()`를 입력창에 넣는다(기존 내용이 있으면 뒤에 줄바꿈 두 개로 이어 붙임).
  - 1,000자 넘는 메시지 말풍선: 처음 1,000자 + `… (전체 N자)` + "펼치기" 버튼; 펼치면 "접기". 스트리밍 중인 말풍선은 접지 않는다.
  - 위쪽 외부 연결 버튼(`#tunnel`): `off` → `외부 연결: 꺼짐 · 켜기`; `starting` → `연결하는 중…`; `on` → `외부 연결: 켜짐` + 주소(복사 가능) + `끄기`; `error` → 이유 + `다시 시도`. `needsInstall`이면 켜기 전에 `confirm('Cloudflare 연결 프로그램(약 40MB)을 받을까요?')` 후 `{install:true}`.
  - 터널이 다시 켜져 주소가 바뀌면(이전 `url`과 다르고 둘 다 있음, 또는 페이지를 처음 열었는데 `on`이고 저장된 지난 주소와 다름) 상단에 `주소가 바뀌었습니다. 비서에게 새 초대 주소를 보내세요` 띄우기. 지난 주소는 `localStorage['seenit.tunnelUrl']`.

- [ ] **Step 1: 실패하는 e2e 테스트 작성**

```ts
test('attach a .txt file puts its text into the input', async () => { /* setInputFiles 로 '회의 내용' 파일 → 입력창 값 */ });
test('a file over 2MB is refused with a message', async () => { /* 문구 확인, 입력창 비어 있음 */ });
test('a long message is collapsed and can be expanded', async () => {
  // 1,500자 메시지 → '… (전체 1500자)' 와 '펼치기' → 누르면 전체
});
test('tunnel button shows status from the server', async () => {
  // 테스트 서버에 가짜 TunnelManager(start 시 on + 'https://x.trycloudflare.com')를 주입
  // 켜기 → '외부 연결: 켜짐' 과 주소 → 방 설정 초대 주소가 그 주소로 시작
});
```

- [ ] **Step 2: 실패 확인** — `npm run test:e2e` → FAIL
- [ ] **Step 3: 구현** — e2e 서버에는 Task 7의 `TunnelControl` 모양을 따르는 가짜를 넘긴다.
- [ ] **Step 4: 통과 확인** — `npm run test:e2e` → PASS
- [ ] **Step 5: Commit** — `git commit -m "feat(ui): file attach, long message folding, external connection toggle"`

---

### Task 11: 마무리 — 문서, 윈도우 빌드, 전체 확인

**Files:**
- Modify: `README.md`, `scripts/build-win.mjs` (필요 시), `docs/screenshot.png`

- [ ] **Step 1: README** — "방 만들기와 방 설정", "회의록 방 쓰는 법(붙여넣기/파일)", "외부 비서 연결하기(외부 연결 켜기 → 방 설정의 초대 주소 → 비서에게 보내기, 주소가 바뀌면 다시 보내기, 컴퓨터가 켜져 있어야 함)", "비서 내보내기" 절을 추가. 1단계의 "초대 주소 (2단계 준비)" 절은 지운다.
- [ ] **Step 2: 윈도우·리눅스 실행 파일 빌드** — `npm run build:win` 과 `node scripts/build-win.mjs --target linux-x64` → 성공. 리눅스 실행 파일을 `NO_BROWSER=1 SEENIT_DATA_DIR=$(mktemp -d)`로 켜서 `/api/rooms`가 `[{"name":"일반",...}]`, 외부 전용 포트의 `/api/rooms`가 404인지 확인.
- [ ] **Step 3: 전체 검사** — `npm test` → 모두 PASS, `npm run test:e2e` → 모두 PASS, `npx tsc --noEmit` → 오류 없음
- [ ] **Step 4: 스크린샷 갱신** — 방 두 개(일반, 회의록)와 회의록 결과가 보이는 화면으로 `docs/screenshot.png` 교체 (deviceScaleFactor 2)
- [ ] **Step 5: Commit** — `git commit -m "docs: phase 2 guide; build check"`
