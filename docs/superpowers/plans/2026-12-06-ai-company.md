# AI 회사 (1단계) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 사용자 PC에서 실행되는 웹 채팅방. 여러 AI 모델이 "다 같이 답하기" 또는 "팀장 위임" 방식으로 함께 일하고, 외부 비서가 들어올 문(초대 주소 + 참여 API)의 골격을 갖춘다.

**Architecture:** Node.js 서버 하나가 정적 프론트엔드(빌드 없는 HTML/JS)를 서빙하고, REST + SSE로 브라우저와 통신한다. 오케스트레이터가 모드별로 모델 어댑터(Anthropic 1개, OpenAI 호환 1개)를 병렬 호출하고, 모든 메시지·실행 상태는 내장 `node:sqlite`에 저장한다. Windows용으로는 Node SEA(single executable application)로 `.exe`를 만든다.

**Tech Stack:** Node.js 22 (TypeScript, `node:http`, `node:sqlite`), `@anthropic-ai/sdk`, `openai` (OpenAI·xAI·DeepSeek·Moonshot·Gemini의 OpenAI 호환 엔드포인트용), `dotenv`, `esbuild`, `postject`, `vitest`, `tsx`. 프론트엔드는 프레임워크 없는 HTML/CSS/JS.

**Spec:** `docs/superpowers/specs/2026-12-06-ai-company-design.md`

## Global Constraints

- 서버는 `127.0.0.1`에만 바인딩한다. 기본 포트 `4317`, 사용 중이면 `4318`…`4327`까지 순서대로 시도.
- API 키는 `.env`에서만 읽는다. 키 값은 HTTP 응답, SSE 이벤트, DB, 로그, 프론트엔드 어디에도 나가지 않는다.
- 런타임 의존성은 순수 JS만 (네이티브 모듈 금지 — Windows SEA 빌드 때문). 저장소는 `node:sqlite`.
- `node:sqlite`를 불러올 수 없으면 한국어로 "Node.js 22 최신 버전으로 업데이트하세요"를 출력하고 종료.
- 모델 ID는 `src/server/defaults.ts`의 기본값 + 설정 화면에서 변경 가능. **기본값 중 Anthropic 외 모델 ID는 구현 시점에 각 회사 공식 문서로 확인해서 넣는다.** Claude 기본값: 팀장 `claude-opus-5-5`.
- Claude 호출은 공식 SDK(`@anthropic-ai/sdk`)로, 구현 전 `claude-api` 스킬의 `typescript/claude-api/README.md`와 `streaming.md`를 읽는다. 스트리밍, `thinking: {type: "adaptive"}`, `output_config.effort` 명시(`medium`), `stop_reason === "refusal"` 확인, server-side fallback(`betas: ["server-side-fallback-2026-07-01"]`, `fallbacks: "default"`) 기본 적용.
- UI 문구는 한국어.
- 1단계 방은 하나 (`roomId = "main"`), 데이터 구조는 방 ID를 가진다.
- 직원 기본값 7명: 클로드(팀장), GPT(기획/정리), 코덱스(코드), 제미나이(조사), 그록(아이디어/반론), 딥시크(분석/계산), 키미(긴 문서 읽기).
- 외부 참여자 메시지는 저장·표시·맥락 포함되지만 AI 실행을 시작하지 않는다.

## Review Focus

1. **공급자 오류 메시지에 키나 요청 내용이 섞여 나옴** → 화면·DB에 저장되는 오류 문구에서 키 값이 `***`로 가려져야 한다. (Task 3 테스트)
2. **작업 도중 브라우저를 새로고침하거나 닫았다 다시 엶** → 서버 쪽 실행은 계속되고, 다시 열면 기록과 진행 중 상태(누가 작업 중인지)가 복원된다. (Task 8 테스트)
3. **"중단"을 눌렀을 때 스트리밍 중이던 답** → 받은 부분까지 남고 끝에 "(중단됨)" 표시, 실행 상태 `cancelled`. (Task 6 테스트)
4. **팀장이 이상한 배정을 줌** (없는 직원, 꺼진 직원, 자기 자신, 빈 목록, JSON 아님) → 1회 재요청 후 실패하면 오류 메시지, 직원 호출 없음. (Task 7 테스트)
5. **이미 다른 창에서 프로그램이 켜져 있어 포트가 사용 중** → 다음 포트로 실행되고 실제 주소를 출력·브라우저로 연다. (Task 1 테스트)

---

## File Structure

```
ai-company/
  package.json, tsconfig.json, vitest.config.ts, .env.example, .gitignore
  README.md                         # 한국어 설치·실행 안내 (Task 10)
  start.command                     # Mac 더블클릭 실행 (Task 10)
  public/index.html, app.js, styles.css   # 프론트엔드 (Task 9)
  scripts/build-win.mjs             # Windows .exe 빌드 (Task 10)
  scripts/smoke.ts                  # 실제 API 키로 각 모델 1회 호출 (Task 3)
  src/server/
    types.ts            # 공용 타입 (Task 1)
    config.ts           # .env, 데이터 폴더, 포트 찾기 (Task 1)
    defaults.ts         # 기본 직원 명단 (Task 2)
    db.ts               # 저장소 (Task 2)
    adapters/types.ts   # 어댑터 인터페이스 (Task 3)
    adapters/anthropic.ts
    adapters/openaiCompatible.ts
    adapters/registry.ts
    adapters/redact.ts
    orchestrator/context.ts     # 맥락 만들기 (Task 4)
    events.ts                   # SSE 허브 (Task 5)
    orchestrator/runManager.ts  # 방당 실행 1개, 중단 (Task 5)
    orchestrator/broadcast.ts   # 다 같이 답하기 (Task 6)
    orchestrator/delegate.ts    # 팀장 위임 (Task 7)
    http/router.ts, http/api.ts, http/external.ts, http/static.ts  (Task 8)
    index.ts            # 진입점 (Task 8)
  tests/...             # 파일별 대응 테스트
```

---

### Task 1: 프로젝트 골격, 공용 타입, 설정

**Files:**
- Create: `package.json`, `tsconfig.json`, `vitest.config.ts`, `.gitignore`, `.env.example`, `src/server/types.ts`, `src/server/config.ts`
- Test: `tests/config.test.ts`

**Interfaces:**
- Produces (`types.ts`):
```ts
export type ProviderId = 'anthropic' | 'openai' | 'google' | 'xai' | 'deepseek' | 'moonshot';
export type ParticipantKind = 'user' | 'model' | 'external';
export type Participant = {
  id: string; roomId: string; kind: ParticipantKind; name: string;
  provider: ProviderId | null; modelId: string | null;
  role: string; enabled: boolean; isLead: boolean; sortOrder: number;
};
export type MessageKind = 'chat' | 'assignment' | 'final' | 'error' | 'system';
export type Message = {
  id: string; roomId: string; seq: number; authorId: string; runId: string | null;
  kind: MessageKind; text: string; done: boolean; createdAt: number;
};
export type RunMode = 'broadcast' | 'delegate';
export type RunStatus = 'running' | 'done' | 'failed' | 'cancelled';
export type Run = { id: string; roomId: string; mode: RunMode; status: RunStatus; startedAt: number; endedAt: number | null };
export type WorkState = 'waiting' | 'working' | 'done' | 'failed' | 'cancelled';
```
- Produces (`config.ts`):
  - `loadConfig(opts?: { baseDir?: string; env?: NodeJS.ProcessEnv }): AppConfig` where `AppConfig = { baseDir: string; dataDir: string; keys: Partial<Record<ProviderId, string>>; port: number }`
  - 키 환경변수 이름: `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`, `XAI_API_KEY`, `DEEPSEEK_API_KEY`, `MOONSHOT_API_KEY`. 빈 문자열은 없음으로 취급.
  - `baseDir`: SEA로 실행 중이면 `path.dirname(process.execPath)`, 아니면 `process.cwd()`. `.env`는 `baseDir/.env`, `dataDir` = `baseDir/data` (`AI_COMPANY_DATA_DIR`로 덮어쓰기 가능). `port` = `PORT` 또는 `4317`.
  - `findFreePort(start: number, attempts = 11): Promise<number>` — 모두 사용 중이면 throw `Error('사용할 수 있는 포트가 없습니다')`.

- [ ] **Step 1: 골격 만들기** — `npm init`, `type: "module"`, 스크립트: `dev` (`tsx watch src/server/index.ts`), `start` (`tsx src/server/index.ts`), `test` (`vitest run`), `typecheck` (`tsc --noEmit`), `build:win` (`node scripts/build-win.mjs`). 의존성 설치: `@anthropic-ai/sdk openai dotenv`, 개발: `typescript tsx vitest esbuild postject @types/node`. `tsconfig`: `strict`, `module`/`moduleResolution` `NodeNext`, `target ES2022`. `.gitignore`: `node_modules`, `data/`, `.env`, `dist/`. `.env.example`: 키 6개 이름만.

- [ ] **Step 2: 실패하는 테스트 작성**
```ts
test('keys come from env and empty values are ignored', () => {
  const c = loadConfig({ baseDir: tmp, env: { ANTHROPIC_API_KEY: 'sk-a', OPENAI_API_KEY: '' } });
  expect(c.keys).toEqual({ anthropic: 'sk-a' });
  expect(c.dataDir).toBe(path.join(tmp, 'data'));
  expect(c.port).toBe(4317);
});
test('reads .env file in baseDir', () => { /* write tmp/.env with XAI_API_KEY=x → keys.xai === 'x' */ });
test('findFreePort skips a busy port', async () => {
  const busy = net.createServer().listen(0, '127.0.0.1'); const p = (busy.address() as AddressInfo).port;
  expect(await findFreePort(p)).toBe(p + 1);   // Review Focus 5
});
test('findFreePort throws when all attempts busy', ...)  // attempts=1 on busy port → rejects '사용할 수 있는 포트가 없습니다'
```
- [ ] **Step 3: 실패 확인** — `npx vitest run tests/config.test.ts` → FAIL (모듈 없음)
- [ ] **Step 4: `types.ts`, `config.ts` 구현** — `.env`는 `dotenv.parse`로 읽어 `env` 인자 위에 병합 (`env`가 우선). `isSea`는 `node:sea`의 `isSea()`를 try/catch로.
- [ ] **Step 5: 통과 확인** — 같은 명령 → PASS, `npm run typecheck` 오류 없음
- [ ] **Step 6: Commit** — `git add -A && git commit -m "chore: scaffold project, types, config"`

---

### Task 2: 저장소 (node:sqlite) 와 기본 직원

**Files:**
- Create: `src/server/db.ts`, `src/server/defaults.ts`
- Test: `tests/db.test.ts`

**Interfaces:**
- Consumes: `types.ts`
- Produces:
```ts
export function openStore(file: string /* ':memory:' 허용 */): Store;
export type Store = {
  ensureRoom(roomId: string): { roomId: string; inviteToken: string };  // 최초 1회 기본 직원 + 사용자 참여자('user') 생성
  getRoomByInviteToken(token: string): { roomId: string } | null;
  listParticipants(roomId: string): Participant[];            // sortOrder 순
  getParticipant(id: string): Participant | null;
  upsertParticipant(p: Omit<Participant,'id'> & { id?: string }): Participant;
  deleteParticipant(id: string): void;                       // kind 'user' 는 삭제 불가 → throw
  setLead(roomId: string, participantId: string): void;      // 방에서 isLead 하나만 true
  addMessage(m: { roomId; authorId; runId?: string|null; kind: MessageKind; text: string; done?: boolean }): Message; // seq = 방별 증가
  appendMessageText(id: string, delta: string): void;
  finishMessage(id: string, finalText?: string): void;       // done=true
  listMessages(roomId: string, opts?: { afterSeq?: number; limit?: number }): Message[];  // seq 오름차순, limit은 최신 N개
  createRun(roomId: string, mode: RunMode): Run;
  endRun(id: string, status: Exclude<RunStatus,'running'>): void;
  getActiveRun(roomId: string): Run | null;
  markInterruptedRuns(): void;  // 시작 시 남아있는 running → failed, done=false 메시지 → done=true + 끝에 "\n(서버 재시작으로 중단됨)"
  addExternalAgent(roomId: string, name: string): { participant: Participant; token: string };
  getAgentByToken(token: string): Participant | null;
};
```
- `defaults.ts`: `DEFAULT_STAFF: Array<{ name; provider: ProviderId; modelId: string; role: string; isLead: boolean }>` — 전역 제약의 7명. ID는 `crypto.randomUUID()`, 토큰은 `crypto.randomBytes(24).toString('base64url')`.

- [ ] **Step 1: 실패하는 테스트**
```ts
test('ensureRoom seeds 7 staff + user once, Claude is lead', () => {
  const s = openStore(':memory:'); s.ensureRoom('main'); s.ensureRoom('main');
  const ps = s.listParticipants('main');
  expect(ps.filter(p => p.kind === 'model')).toHaveLength(7);
  expect(ps.filter(p => p.kind === 'user')).toHaveLength(1);
  expect(ps.find(p => p.isLead)?.name).toBe('클로드');
});
test('seq increases per room and listMessages limit returns latest N in order', ...)
test('appendMessageText + finishMessage', ...)
test('setLead keeps exactly one lead', ...)
test('deleteParticipant refuses the user participant', ...)
test('getActiveRun / endRun', ...)
test('markInterruptedRuns closes running runs and open messages', ...)
test('external agent token resolves to its participant; unknown token → null', ...)
test('data survives reopening the same file', ...)  // tmp 파일로 열기→쓰기→닫기→다시 열기
```
- [ ] **Step 2: 실패 확인** — `npx vitest run tests/db.test.ts` → FAIL
- [ ] **Step 3: 구현** — 테이블: `rooms(room_id, invite_token)`, `participants`, `messages`, `runs`, `agent_tokens(token, participant_id)`. `CREATE TABLE IF NOT EXISTS`. 불리언은 0/1.
- [ ] **Step 4: 통과 확인** → PASS
- [ ] **Step 5: Commit** — `feat: sqlite store with default staff`

---

### Task 3: 모델 어댑터

**Files:**
- Create: `src/server/adapters/{types,redact,anthropic,openaiCompatible,registry}.ts`, `scripts/smoke.ts`
- Test: `tests/adapters.test.ts`

**Interfaces:**
- Produces (`adapters/types.ts`):
```ts
export type ChatTurn = { role: 'user' | 'assistant'; content: string };
export type GenerateRequest = {
  modelId: string; system: string; turns: ChatTurn[];   // turns는 user로 시작, 역할 교대
  signal: AbortSignal; onDelta: (text: string) => void;
};
export interface ModelAdapter { generate(req: GenerateRequest): Promise<string> }  // 최종 전체 텍스트 반환
export class AdapterError extends Error { constructor(message: string, readonly kind: 'auth'|'rate_limit'|'refusal'|'timeout'|'cancelled'|'other') }
```
- `redact.ts`: `redactSecrets(text: string, secrets: string[]): string` — 각 키(길이 ≥ 8)를 `***`로.
- `registry.ts`:
  - `PROVIDERS: Record<ProviderId, { label: string; envKey: string; baseURL?: string }>` — `openai`(기본 URL), `google` `https://generativelanguage.googleapis.com/v1beta/openai/`, `xai` `https://api.x.ai/v1`, `deepseek` `https://api.deepseek.com`, `moonshot` `https://api.moonshot.ai/v1`. **구현 시 각 회사 문서로 URL 확인.**
  - `createAdapters(keys: AppConfig['keys'], opts?: { timeoutMs?: number /* 기본 180000 */ }): Partial<Record<ProviderId, ModelAdapter>>` — 키 있는 공급자만.
  - 어댑터가 던지는 모든 오류는 `AdapterError`로 바꾸고 메시지는 `redactSecrets` 거친 한국어 요약 (예: `인증 실패 (API 키 확인)`, `요청 한도 초과`, `응답 거절됨`, `시간 초과`, `중단됨`, 그 외 `오류: <redacted 원문 1줄>`).
- `anthropic.ts`: `createAnthropicAdapter(apiKey: string, timeoutMs: number): ModelAdapter` — 전역 제약의 Claude 호출 규칙. 텍스트 델타만 `onDelta`로 전달.
- `openaiCompatible.ts`: `createOpenAICompatibleAdapter(apiKey: string, baseURL: string | undefined, timeoutMs: number): ModelAdapter` — chat completions 스트리밍, system은 첫 메시지 `role: 'system'`.
- 둘 다 SDK 생성자에 `fetch` 주입 옵션을 받게 해서 테스트 가능하게: 두 번째 인자 객체 `{ fetch?: typeof fetch }`.

- [ ] **Step 1: 실패하는 테스트**
```ts
test('redactSecrets hides keys', () => expect(redactSecrets('bad key sk-abcdefgh123', ['sk-abcdefgh123'])).toBe('bad key ***'));  // Review Focus 1
test('createAdapters only for providers with keys', () => expect(Object.keys(createAdapters({ anthropic: 'k1234567', xai: 'k7654321' })).sort()).toEqual(['anthropic','xai']));
test('openai-compatible adapter streams deltas and returns full text', async () => {
  // fake fetch가 SSE 형식 chat.completion.chunk 2개("안녕", "하세요") + [DONE] 반환
  // deltas == ['안녕','하세요'], result == '안녕하세요'
});
test('401 becomes AdapterError kind auth with key redacted', async () => {
  // fake fetch → 401, body에 키 문자열 포함 → err.kind==='auth' && !err.message.includes(key)
});
test('aborted signal becomes AdapterError kind cancelled', ...)
test('anthropic adapter: refusal stop_reason becomes AdapterError kind refusal', ...)  // fake fetch로 SSE message_stop with stop_reason refusal
```
- [ ] **Step 2: 실패 확인** — `npx vitest run tests/adapters.test.ts` → FAIL
- [ ] **Step 3: 구현** (위 인터페이스대로)
- [ ] **Step 4: 통과 확인** → PASS
- [ ] **Step 5: `scripts/smoke.ts`** — `.env`의 키가 있는 공급자마다 `defaults.ts`의 모델로 "한 단어로 인사해 줘"를 보내 결과/오류를 한 줄씩 출력. `npm run smoke` 스크립트 추가. (키가 없는 환경에선 "키 없음: …"만 출력하고 성공 종료)
- [ ] **Step 6: Commit** — `feat: model adapters for anthropic and openai-compatible providers`

---

### Task 4: 맥락 만들기

**Files:**
- Create: `src/server/orchestrator/context.ts`
- Test: `tests/context.test.ts`

**Interfaces:**
- Produces:
```ts
export const CONTEXT_LIMIT = 30;
export function buildRoomTurns(messages: Message[], selfId: string, names: Map<string,string>): ChatTurn[];
export function staffSystemPrompt(self: Participant, companyRoster: Participant[]): string;
```
- 규칙 (`buildRoomTurns`): `kind`가 `chat`/`final`이고 `done`인 메시지만, 최신 `CONTEXT_LIMIT`개. 내 메시지는 `assistant`, 나머지는 `user`이며 내용 앞에 `[이름] `. 연속된 같은 역할은 `\n\n`으로 합친다. 결과가 `assistant`로 시작하면 맨 앞에 `{role:'user', content:'(대화 시작)'}` 추가. 마지막이 `assistant`면 `{role:'user', content:'(당신 차례입니다)'}` 추가.
- `staffSystemPrompt`: 회사 소개 1줄, "당신은 {name}, 담당: {role}", 동료 명단(이름+담당), "다른 사람의 말은 [이름]으로 표시됨, 당신의 답에는 이름을 붙이지 말 것", 한국어로 답할 것.

- [ ] **Step 1: 실패하는 테스트**
```ts
test('own messages become assistant, others user with name prefix', ...)
test('consecutive same-role turns are merged', ...)
test('starts with user and ends with user', ...)
test('only done chat/final messages, latest 30', ...)   // 35개 넣고 31번째부터, assignment/error 제외, done=false 제외
test('external participant messages are included as user turns', ...)
```
- [ ] **Step 2: 실패 확인** → FAIL
- [ ] **Step 3: 구현**
- [ ] **Step 4: 통과 확인** → PASS
- [ ] **Step 5: Commit** — `feat: conversation context builder`

---

### Task 5: 이벤트 허브와 실행 관리자

**Files:**
- Create: `src/server/events.ts`, `src/server/orchestrator/runManager.ts`
- Test: `tests/runManager.test.ts`

**Interfaces:**
- Produces (`events.ts`):
```ts
export type ServerEvent =
  | { type: 'message.created'; message: Message }
  | { type: 'message.delta'; messageId: string; delta: string }
  | { type: 'message.done'; message: Message }
  | { type: 'run.updated'; run: Run }
  | { type: 'work.state'; runId: string; participantId: string; state: WorkState; detail?: string }
  | { type: 'participants.updated' };
export class EventHub { publish(roomId: string, e: ServerEvent): void; subscribe(roomId: string, fn: (e: ServerEvent) => void): () => void }
```
- Produces (`runManager.ts`):
```ts
export type RunContext = { run: Run; signal: AbortSignal; setWork(participantId: string, state: WorkState, detail?: string): void };
export class RunManager {
  constructor(store: Store, hub: EventHub);
  start(roomId: string, mode: RunMode, body: (ctx: RunContext) => Promise<void>): Run; // 이미 실행 중이면 throw RunBusyError
  cancel(runId: string): boolean;          // AbortController.abort()
  workStates(roomId: string): Array<{ participantId: string; state: WorkState; detail?: string }>; // 진행 중 실행의 현재 상태 (새로고침 복원용)
}
export class RunBusyError extends Error {}
```
- `body`가 정상 종료 → `done`, throw → `failed` (+ `error` 메시지 하나 기록), 중단된 뒤 종료 → `cancelled`. 상태 바뀔 때마다 `run.updated` 발행.

- [ ] **Step 1: 실패하는 테스트**
```ts
test('second start in same room throws RunBusyError', ...)
test('cancel aborts the signal and run ends cancelled', ...)
test('body throwing ends failed and records an error message', ...)
test('workStates reflects setWork while running and clears after end', ...)
test('subscribers receive run.updated events', ...)
```
- [ ] **Step 2: 실패 확인** → FAIL
- [ ] **Step 3: 구현**
- [ ] **Step 4: 통과 확인** → PASS
- [ ] **Step 5: Commit** — `feat: event hub and single-run manager`

---

### Task 6: 다 같이 답하기

**Files:**
- Create: `src/server/orchestrator/broadcast.ts`
- Test: `tests/broadcast.test.ts`

**Interfaces:**
- Consumes: `Store`, `EventHub`, `RunContext`, `ModelAdapter`, `buildRoomTurns`, `staffSystemPrompt`
- Produces:
```ts
export type OrchestratorDeps = { store: Store; hub: EventHub; adapters: Partial<Record<ProviderId, ModelAdapter>> };
export function runBroadcast(deps: OrchestratorDeps, ctx: RunContext, roomId: string): Promise<void>;
export function activeStaff(store: Store, adapters: OrchestratorDeps['adapters'], roomId: string): Participant[]; // kind model, enabled, 어댑터 있음 (팀장 포함)
```
- 동작: 대상 직원마다 `done=false` 빈 `chat` 메시지 생성(`message.created`) → `working` → 병렬 `generate`, 델타는 `appendMessageText` + `message.delta`. 성공 → `finishMessage`, `done`. 실패 → 메시지를 `kind`는 유지하되 텍스트를 `⚠️ {오류 요약}`로 끝내고 `failed`. 중단 → 받은 텍스트 + `\n(중단됨)`, `cancelled`. 모두 끝날 때까지 기다림(`Promise.allSettled`). 맥락은 실행 시작 시점의 메시지로 한 번 계산(서로의 이번 답은 보지 않음). 대상이 0명이면 `system` 메시지 "사용할 수 있는 AI가 없습니다. .env에 API 키를 넣어주세요." 후 종료.

- [ ] **Step 1: 실패하는 테스트** (FakeAdapter: 지정 델타를 순서대로 `onDelta` 후 반환 / 지정 오류 throw / signal 대기)
```ts
test('every active staff answers in its own message', ...)
test('one failing adapter does not stop others', ...)   // 실패 칸은 '⚠️' 로 시작하는 텍스트, 나머지는 정상
test('cancel keeps partial text with (중단됨)', ...)    // Review Focus 3
test('staff without adapter or disabled is skipped', ...)
test('no active staff → system message', ...)
```
- [ ] **Step 2: 실패 확인** → FAIL
- [ ] **Step 3: 구현**
- [ ] **Step 4: 통과 확인** → PASS
- [ ] **Step 5: Commit** — `feat: broadcast mode`

---

### Task 7: 팀장 위임

**Files:**
- Create: `src/server/orchestrator/delegate.ts`
- Test: `tests/delegate.test.ts`

**Interfaces:**
- Consumes: Task 6의 `OrchestratorDeps`, `activeStaff`
- Produces:
```ts
export type Assignment = { participantId: string; task: string };
export function parseAssignments(raw: string, allowedIds: Set<string>): Assignment[] | string; // 성공 시 배열, 실패 시 한국어 이유
export function delegationAvailability(store: Store, adapters: OrchestratorDeps['adapters'], roomId: string): { ok: true; lead: Participant; staff: Participant[] } | { ok: false; reason: string };
export function runDelegate(deps: OrchestratorDeps, ctx: RunContext, roomId: string): Promise<void>;
```
- `delegationAvailability` 실패 이유: 팀장 없음/꺼짐/키 없음 → `팀장({이름})을 사용할 수 없습니다`, 직원 0명 → `일을 맡길 직원이 없습니다`.
- `parseAssignments`: 응답에서 첫 `{`부터 마지막 `}`까지 JSON 파싱, 형태 `{ "assignments": [{ "participantId", "task" }] }`. 거절 조건: JSON 아님, 빈 배열, 허용 목록(팀장 제외 활성 직원)에 없는 ID, 빈 task, 같은 직원 중복.
- 흐름:
  1. 팀장 `working` → 팀장에게 `staffSystemPrompt` + 배정 지시(직원 ID·이름·담당 목록, JSON 형식만 출력) + 방 맥락으로 `generate` (델타 표시 없음, `onDelta` 무시).
  2. 파싱 실패 → 이유를 붙여 1회 재요청. 또 실패 → throw `Error('팀장이 업무를 배정하지 못했습니다: ' + 이유)` (RunManager가 failed + error 메시지 처리). 직원 호출 없음.
  3. 성공 → 팀장 이름으로 `assignment` 메시지 (`• {직원}: {task}` 줄 목록), 배정된 직원 `waiting`.
  4. 배정된 직원 병렬 실행: turns = `[{ role:'user', content: '원래 요청:\n{마지막 사용자 메시지}\n\n당신이 맡은 일:\n{task}' }]`, 답은 각자 `chat` 메시지로 스트리밍 (Task 6과 같은 성공/실패/중단 처리 — 공용 헬퍼 `streamInto(deps, ctx, participant, req)`를 broadcast.ts에서 export해서 재사용).
  5. 중단됐으면 여기서 종료. 아니면 팀장에게 결과 취합 요청(각 직원 결과 또는 실패 사실 포함) → `final` 메시지로 스트리밍.

- [ ] **Step 1: 실패하는 테스트**
```ts
test('parseAssignments accepts valid JSON wrapped in prose', ...)
test.each([
  ['not json', 'hello'], ['empty', '{"assignments":[]}'], ['unknown id', ...], ['lead itself', ...],
  ['disabled staff', ...], ['empty task', ...], ['duplicate', ...],
])('parseAssignments rejects %s', ...)   // Review Focus 4
test('full flow: assignment message, staff answers, final message from lead', ...)
test('bad plan twice → run failed, no staff called', ...)
test('bad plan once then good plan → proceeds', ...)
test('a failing staff is reported to lead and final still produced', ...)
test('lead unavailable → delegationAvailability not ok with reason', ...)
test('cancel during staff work → no final message', ...)
```
- [ ] **Step 2: 실패 확인** → FAIL
- [ ] **Step 3: 구현**
- [ ] **Step 4: 통과 확인** → PASS
- [ ] **Step 5: Commit** — `feat: lead delegation mode`

---

### Task 8: HTTP 서버 (API, SSE, 외부 참여자 문, 진입점)

**Files:**
- Create: `src/server/http/{router,api,external,static}.ts`, `src/server/index.ts`
- Test: `tests/http.test.ts`

**Interfaces:**
- Produces: `createApp(deps: { store: Store; hub: EventHub; runs: RunManager; adapters: OrchestratorDeps['adapters']; publicDir: string | null; baseUrl: () => string }): http.RequestListener`
- 라우트 (모두 JSON, `roomId`는 1단계에서 `main` 고정):

| 메서드 경로 | 동작 |
|---|---|
| `GET /api/state` | `{ participants: PublicParticipant[], messages: 최신 200개, activeRun: Run\|null, workStates, inviteUrl, delegation: {ok, reason?} }` |
| `GET /api/events` | SSE. `ServerEvent`를 `data: JSON\n\n`으로, 15초마다 `: ping` |
| `POST /api/messages` `{text, mode}` | 공백만/8000자 초과 → 400. 사용자 `chat` 메시지 저장 후 해당 모드 실행 시작. 실행 중 → 409 `{error:'이미 작업 중입니다'}`. delegate 불가 → 400 + 이유. 응답 `{ run }` |
| `POST /api/runs/:id/cancel` | 204 / 없으면 404 |
| `GET /api/participants`, `POST /api/participants`, `PUT /api/participants/:id`, `DELETE /api/participants/:id`, `POST /api/participants/:id/lead` | 설정 화면용. 변경 후 `participants.updated` 발행 |
| `GET /api/providers` | `[{ id, label, available }]` (키 값 없음) |
| `GET /invite/:token` | `text/markdown` 안내문: 참여 등록 → 메시지 읽기(`after`) → 쓰기, 확인 주기 권장 60초, 예시 `curl` 포함. 모르는 토큰 → 404 |
| `POST /api/agent/join` `{inviteToken, name}` | `{ agentToken, participantId }` |
| `GET /api/agent/messages?after=N` (Bearer) | `{ messages, lastSeq }` (최대 100개) |
| `POST /api/agent/messages` `{text}` (Bearer) | `chat` 메시지 저장 + `message.created`, 실행은 시작하지 않음. 잘못된 토큰 → 401 |

- `PublicParticipant` = `Participant` + `available: boolean` (공급자 키 있음). 요청 본문 최대 64KB.
- `index.ts`: `node:sqlite` 불러오기 확인(전역 제약 문구) → `loadConfig` → `openStore(dataDir/company.db)` → `markInterruptedRuns` → `ensureRoom('main')` → `findFreePort` → `127.0.0.1` 바인딩 → 콘솔에 `AI 회사가 열렸습니다: http://127.0.0.1:{port}` → 브라우저 열기 (`open`/`start ""`/`xdg-open`, 실패해도 무시; `NO_BROWSER=1`이면 생략). 정적 파일: SEA면 `node:sea` `getAsset`, 아니면 `public/`.

- [ ] **Step 1: 실패하는 테스트** (`http.createServer(createApp(...)).listen(0)`, FakeAdapter 사용)
```ts
test('GET /api/state never contains API key strings', ...)   // keys로 넣은 값이 JSON 문자열에 없음
test('POST /api/messages broadcast → run started, messages appear', ...)
test('second POST while running → 409', ...)
test('blank text → 400, too long → 400', ...)
test('delegate when lead unavailable → 400 with reason', ...)
test('state after reconnect includes activeRun and workStates', ...)   // Review Focus 2: 느린 FakeAdapter로 실행 중 /api/state 재요청
test('SSE stream delivers message.created', ...)
test('cancel endpoint ends run cancelled', ...)
test('participant CRUD and lead switch', ...)
test('invite page renders for valid token, 404 otherwise', ...)
test('external agent join → post → appears in state, no run started', ...)
test('agent endpoints reject bad token with 401', ...)
```
- [ ] **Step 2: 실패 확인** → FAIL
- [ ] **Step 3: 구현**
- [ ] **Step 4: 통과 확인** → `npx vitest run` 전체 PASS, `npm run typecheck` 통과
- [ ] **Step 5: 수동 확인** — `NO_BROWSER=1 npm start` → `curl -s 127.0.0.1:4317/api/state` 에 7명 직원 출력
- [ ] **Step 6: Commit** — `feat: http api, sse, external participant door`

---

### Task 9: 프론트엔드 (채팅 + 설정)

**Files:**
- Create: `public/index.html`, `public/app.js`, `public/styles.css`
- Test: `tests/ui.e2e.test.ts` (Playwright, 서버를 FakeAdapter로 띄움)

**Interfaces:**
- Consumes: Task 8의 API와 `ServerEvent`

화면:
```
┌──────────────────────────────────────────────┬────────────────┐
│ AI 회사                         [설정] [초대]│ 팀 현황        │
│──────────────────────────────────────────────│ 👑 클로드  작업중│
│ 나: 신제품 이름 지어줘                       │ GPT      대기   │
│ 클로드(팀장): • GPT: 후보 10개 …             │ 그록     완료   │
│ GPT: …(스트리밍)                             │ 딥시크   ⚠️실패 │
│ ⭐ 클로드 최종: …                             │ 키미  (키 없음) │
│──────────────────────────────────────────────│                │
│ (●다 같이 답하기 ○팀장 위임) [입력창] [보내기/중단]           │
└──────────────────────────────────────────────┴────────────────┘
```
- 말풍선: 작성자 이름 + 모델 라벨, `assignment`/`final`/`error`/`system`은 구분되는 스타일. 외부 참여자는 "외부" 배지.
- 실행 중: 입력창·보내기 잠금, "중단" 버튼. 팀장 위임 불가 시 라디오 비활성 + 이유 툴팁.
- 설정(모달): 직원 목록 편집(이름, 공급자 선택—`available=false`는 "(키 없음)" 표시, 모델 ID, 담당, 켜기/끄기, 팀장 지정, 삭제), "직원 추가".
- 초대 버튼: 초대 주소 복사 + "2단계에서 외부 비서 연결용" 설명.
- 로드 시 `/api/state`로 그리고 `/api/events` 구독, 끊기면 3초 후 재연결하며 `/api/state` 재조회. 메시지 텍스트는 `textContent`로만 넣는다 (HTML 주입 금지).

- [ ] **Step 1: 실패하는 e2e 테스트**
```ts
test('send in broadcast mode shows one bubble per staff and unlocks after', ...)
test('stop button cancels and shows (중단됨)', ...)
test('settings: disable a staff member → it no longer answers', ...)
test('message text with <script> renders as text', ...)
```
- [ ] **Step 2: 실패 확인** → FAIL
- [ ] **Step 3: 구현**
- [ ] **Step 4: 통과 확인** → PASS. 스크린샷(`deviceScaleFactor: 2`)을 `docs/screenshot.png`로 저장
- [ ] **Step 5: Commit** — `feat: chat and settings ui`

---

### Task 10: 실행 파일, Mac 실행, 안내서

**Files:**
- Create: `scripts/build-win.mjs`, `start.command`, `README.md`
- Modify: `package.json` (bin 스크립트)

**Interfaces:**
- `scripts/build-win.mjs [--target win-x64|linux-x64]` (기본 `win-x64`; `linux-x64`는 이 환경에서 같은 빌드 경로를 실제 실행해 검증하기 위한 것):
  1. esbuild로 `src/server/index.ts` → `dist/server.cjs` (`platform: node`, `format: cjs`, `target: node22`, bundle).
  2. `dist/sea-config.json`: `main`, `output: dist/sea-prep.blob`, `disableExperimentalSEAWarning: true`, `useCodeCache: false`, `useSnapshot: false` (교차 빌드), `execArgv: ["--no-warnings"]`, `assets`: `public/` 파일 3개.
  3. `node --experimental-sea-config dist/sea-config.json`.
  4. 빌드에 쓰는 Node와 **같은 버전**(`process.version`)의 `node-{ver}-win-x64.zip`을 `https://nodejs.org/dist/{ver}/`에서 받아 `node.exe` 추출 (`NODE_WIN_EXE` 환경변수로 로컬 파일 지정 가능 — 네트워크가 막힌 경우). `linux-x64`는 `process.execPath`를 복사해 사용.
  5. `postject dist/ai-company.exe NODE_SEA_BLOB dist/sea-prep.blob --sentinel-fuse NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2`.
  6. `dist/ai-company-windows/`에 `ai-company.exe` + `.env.example` + `사용법.txt` 복사 후 zip.
- `start.command`: 스크립트 위치로 `cd`, `node_modules` 없으면 `npm install`, `.env` 없으면 `.env.example` 복사 후 안내, `npm start`. 실행 권한(`chmod +x`).
- `README.md` (한국어, 비개발자용): 각 회사 API 키 받는 곳, `.env`에 넣는 법, Mac 실행(더블클릭 — 처음엔 우클릭 → 열기), Windows 실행(zip 풀고 `.env` 작성 후 `ai-company.exe`), 직원/팀장 바꾸는 법, 두 모드 설명, 비용 주의(모드마다 여러 AI가 동시에 호출됨).

- [ ] **Step 1: Mac 실행 확인 (Linux에서 대체 확인)** — `bash start.command` (`NO_BROWSER=1`) → 콘솔에 주소 출력, `curl` 200
- [ ] **Step 2: Windows 빌드** — `npm run build:win` → `dist/ai-company-windows.zip` 생성, `.exe` 안에 `NODE_SEA_FUSE_…:1` 문자열 존재 확인 (`grep -c`)
- [ ] **Step 3: Linux에서 같은 방식 SEA 시험** — 같은 스크립트를 `--target linux-x64`로 돌려 만든 실행 파일이 실제로 뜨고 `/api/state` 응답하는지 확인 (Windows 실행은 여기서 못 하므로 같은 경로를 Linux로 검증)
- [ ] **Step 4: Commit** — `feat: windows exe build, mac launcher, korean readme`

---

## 사용자가 해야 할 확인 (구현 후)
- Mac에서 `start.command` 더블클릭 → 채팅방이 열리는지.
- Windows에서 `ai-company.exe` 실행 → 열리는지 (여기서는 직접 실행 불가).
- `npm run smoke`로 각 회사 키가 실제로 동작하는지.
