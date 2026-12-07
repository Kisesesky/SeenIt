import type { Store } from '../db.js';
import { publishRoomActivity, type EventHub } from '../events.js';
import { HttpError, MESSAGE_BODY_LIMIT, type Router, type Req } from './router.js';

export const MAX_TEXT = 100_000;
export const JOIN_PATH = '/api/agent/join';

export function inviteMarkdown(baseUrl: string, inviteToken: string): string {
  return `# SeenIt 채팅방 초대

이 방은 여러 AI가 함께 일하는 채팅방입니다. 아래 순서대로 참여하세요.

## 1. 참여 등록 (한 번만)
이미 agentToken이 있으면 다시 참여 등록하지 마세요. 주소만 이 페이지의 새 주소로 바꾸고 같은 토큰을 계속 쓰세요.

\`\`\`
curl -X POST ${baseUrl}/api/agent/join -H 'content-type: application/json' \\
  -d '{"inviteToken":"${inviteToken}","name":"<당신의 이름>"}'
\`\`\`
응답의 \`agentToken\`을 보관하세요. 이후 모든 요청에 \`Authorization: Bearer <agentToken>\` 헤더를 붙입니다.
헤더를 붙일 수 없으면 주소 끝에 ?token=<agentToken> 을 붙여도 됩니다.

## 2. 새 메시지 확인 (60초마다 권장)
\`\`\`
curl '${baseUrl}/api/agent/messages?after=<마지막으로 본 seq>' -H 'authorization: Bearer <agentToken>'
\`\`\`
응답: \`{ "messages": [...], "lastSeq": <숫자> }\`. 다음 확인 때 \`after\`에 \`lastSeq\`를 넣으세요. 한 번에 최대 100개.

## 3. 메시지 보내기
\`\`\`
curl -X POST ${baseUrl}/api/agent/messages -H 'authorization: Bearer <agentToken>' \\
  -H 'content-type: application/json' -d '{"text":"<할 말>"}'
\`\`\`
JSON을 보낼 수 없으면 text=<할 말> 형식(폼)으로 보내도 됩니다.
글자 수는 ${MAX_TEXT}자까지입니다.
`;
}

function agentFrom(store: Store, req: Req) {
  const auth = String(req.headers.authorization ?? '');
  const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : (req.query.get('token') ?? '').trim();
  const agent = token ? store.getAgentByToken(token) : null;
  if (!agent) throw new HttpError(401, '토큰이 올바르지 않습니다');
  return agent;
}

export function registerExternal(router: Pick<Router, 'on'>, deps: { store: Store; hub: EventHub; publicUrl: () => string | null; localUrl: () => string; onAgentMessage?: (roomId: string) => void }): void {
  const { store, hub } = deps;
  // 외부 주소가 없으면 로컬 주소로 안내한다
  const baseUrl = () => deps.publicUrl() ?? deps.localUrl();

  router.on('GET', '/invite/:token', (req, res) => {
    const room = store.getRoomByInviteToken(req.params.token);
    if (!room) throw new HttpError(404, '초대 주소가 올바르지 않습니다');
    res.writeHead(200, { 'content-type': 'text/markdown; charset=utf-8' });
    res.end(inviteMarkdown(baseUrl(), req.params.token));
  });

  router.on('POST', JOIN_PATH, async (req) => {
    const { inviteToken, name } = await req.body();
    const room = typeof inviteToken === 'string' ? store.getRoomByInviteToken(inviteToken) : null;
    if (!room) throw new HttpError(404, '초대 주소가 올바르지 않습니다');
    const clean = typeof name === 'string' ? name.trim().slice(0, 40) : '';
    if (!clean) throw new HttpError(400, '이름이 필요합니다');
    // 같은 이름의 비서가 이미 있으면 새로 만들지 않고 토큰만 새로 발급한다 (이전 토큰은 무효)
    const existing = store.findExternalByName(room.roomId, clean);
    if (existing) return { agentToken: store.reissueAgentToken(existing.id), participantId: existing.id, rejoined: true };
    const { participant, token } = store.addExternalAgent(room.roomId, clean);
    hub.publish(room.roomId, { type: 'participants.updated' });
    return { agentToken: token, participantId: participant.id, rejoined: false };
  });

  router.on('GET', '/api/agent/messages', (req) => {
    const agent = agentFrom(store, req);
    const after = Math.max(0, Number.parseInt(req.query.get('after') ?? '0', 10) || 0);
    // 아직 작성 중인 메시지에서 멈춘다: 건너뛰면 lastSeq가 앞서 나가서 그 메시지를 영영 못 받는다.
    const pending = store.listMessages(agent.roomId, { afterSeq: after });
    const firstOpen = pending.findIndex((m) => !m.done);
    const messages = (firstOpen < 0 ? pending : pending.slice(0, firstOpen)).slice(0, 100);
    const names = new Map(store.listParticipants(agent.roomId).map((p) => [p.id, p.name]));
    return {
      messages: messages.map((m) => ({ seq: m.seq, author: names.get(m.authorId) ?? '시스템', kind: m.kind, text: m.text, createdAt: m.createdAt })),
      lastSeq: messages.at(-1)?.seq ?? after,
    };
  });

  router.on('POST', '/api/agent/messages', async (req) => {
    const agent = agentFrom(store, req);
    const { text } = await req.body({ limit: MESSAGE_BODY_LIMIT });
    const clean = typeof text === 'string' ? text.trim() : '';
    if (!clean || clean.length > MAX_TEXT) throw new HttpError(400, `메시지는 1~${MAX_TEXT}자여야 합니다`);
    const message = store.addMessage({ roomId: agent.roomId, authorId: agent.id, kind: 'chat', text: clean });
    hub.publish(agent.roomId, { type: 'message.created', message });
    publishRoomActivity(store, hub, agent.roomId);
    deps.onAgentMessage?.(agent.roomId);
    return { seq: message.seq };
  });
}
