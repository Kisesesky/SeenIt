// SeenIt — 브라우저 쪽. 모든 텍스트는 textContent 로만 넣는다 (HTML 주입 방지).
const state = {
  roomId: null,
  participants: [],
  messages: new Map(), // id → message
  activeRun: null,
  work: new Map(), // participantId → { state, detail }
  delegation: { ok: true },
  inviteUrl: '',
  providers: [],
  endedRuns: new Set(), // 끝난 실행 ID — POST 응답보다 '끝남' 이벤트가 먼저 올 수 있다
};

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...children) => {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') node.className = v;
    else if (k === 'dataset') Object.assign(node.dataset, v);
    else if (k in node) node[k] = v;
    else node.setAttribute(k, v);
  }
  for (const c of children) if (c != null) node.append(c);
  return node;
};

const WORK_LABEL = { waiting: '대기', working: '작업 중', done: '완료', failed: '실패', cancelled: '중단' };
const KIND_LABEL = { assignment: '업무 배정', final: '최종 답', error: '오류', system: '안내' };

async function api(method, path, body) {
  const res = await fetch(path, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  if (res.status === 204) return null;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `요청 실패 (${res.status})`);
  return data;
}

// ---------- 상태 불러오기 / 실시간 ----------
let loadSeq = 0;
let partSeq = 0; // 직원 목록 새로고침 순서 — 늦게 도착한 오래된 응답은 버린다
async function loadState() {
  const mine = ++loadSeq;
  ++partSeq;
  const roomId = state.roomId;
  const s = await api('GET', `/api/rooms/${roomId}/state`);
  if (mine !== loadSeq || roomId !== state.roomId) return; // 더 나중에 시작한 불러오기가 있으면 이 (오래된) 결과는 버린다
  state.participants = s.participants;
  state.messages = new Map(s.messages.map((m) => [m.id, m]));
  state.activeRun = s.activeRun;
  state.work = new Map(s.workStates.map((w) => [w.participantId, w]));
  state.delegation = s.delegation;
  state.inviteUrl = s.inviteUrl;
  markSeen(roomId, Math.max(0, ...s.messages.map((m) => m.seq)));
  renderAll();
  renderRooms();
}

async function refreshParticipants() {
  const mine = ++partSeq;
  const roomId = state.roomId;
  const s = await api('GET', `/api/rooms/${roomId}/state`);
  if (mine !== partSeq || roomId !== state.roomId) return;
  state.participants = s.participants;
  state.delegation = s.delegation;
  renderTeam();
  renderComposer();
  renderMessages();
}

// 실시간 연결이 열린 뒤에 전체 상태를 다시 읽는다: 연결 전에 일어난 일(예: 작업 종료)을 놓치지 않기 위해.
// 연결은 고른 방 하나에 붙고, 방을 바꾸면 닫고 다시 연다. (전체 알림은 어느 연결로든 온다)
let events = null;
let retryTimer = null;
function connect() {
  clearTimeout(retryTimer);
  if (events) events.close();
  const roomId = state.roomId;
  const es = new EventSource(`/api/events?room=${encodeURIComponent(roomId)}`);
  events = es;
  es.onopen = () => {
    $('conn').textContent = '';
    loadState().catch((err) => { $('conn').textContent = `불러오지 못했습니다: ${err.message}`; });
    refreshRooms();
  };
  es.onmessage = (ev) => handleEvent(JSON.parse(ev.data));
  es.onerror = () => {
    es.close();
    if (events !== es) return; // 이미 다른 방으로 옮겼다
    $('conn').textContent = '연결이 끊겼습니다. 다시 연결하는 중…';
    retryTimer = setTimeout(connect, 3000);
  };
}

// ---------- 방 목록 / 방 바꾸기 ----------
function renderRooms() {
  renderRoomList(state.roomId);
  renderRoomHeader(state.roomId);
}

async function refreshRooms() {
  await fetchRooms();
  if (!roomList.rooms.some((r) => r.id === state.roomId)) {
    // 지금 보던 방이 지워졌으면 첫 방으로 옮긴다
    if (roomList.rooms[0]) await switchRoom(roomList.rooms[0].id);
    return;
  }
  renderRooms();
}

async function switchRoom(roomId) {
  if (roomId === state.roomId && events) return;
  state.roomId = roomId;
  localStorage.setItem(ROOM_STORAGE_KEY, roomId);
  Object.assign(state, { participants: [], messages: new Map(), activeRun: null, work: new Map(), delegation: { ok: true }, inviteUrl: '' });
  state.endedRuns = new Set();
  const room = roomList.rooms.find((r) => r.id === roomId);
  if (room) markSeen(roomId, room.lastSeq);
  renderAll();
  renderRooms();
  connect();
}

$('room-items').addEventListener('click', (ev) => {
  const item = ev.target.closest('[data-room-id]');
  if (item) switchRoom(item.dataset.roomId).catch(() => {});
});

function handleEvent(e) {
  switch (e.type) {
    case 'rooms.updated':
      refreshRooms().catch(() => {});
      break;
    case 'room.activity': {
      const room = roomList.rooms.find((r) => r.id === e.roomId);
      if (room) { room.running = e.running; room.lastSeq = e.lastSeq; }
      if (e.roomId === state.roomId) markSeen(e.roomId, e.lastSeq); // 보고 있는 방은 안 읽음이 없다
      if (room) renderRoomList(state.roomId);
      break;
    }
    case 'message.created':
    case 'message.done':
      state.messages.set(e.message.id, e.message);
      upsertBubble(e.message);
      break;
    case 'message.delta': {
      const m = state.messages.get(e.messageId);
      if (m) { m.text += e.delta; upsertBubble(m); }
      break;
    }
    case 'run.updated':
      if (e.run.status !== 'running') state.endedRuns.add(e.run.id);
      state.activeRun = e.run.status === 'running' ? e.run : null;
      if (!state.activeRun) state.work.clear();
      renderComposer();
      renderTeam();
      break;
    case 'work.state':
      state.work.set(e.participantId, e);
      renderTeam();
      break;
    case 'participants.updated':
      refreshParticipants().catch((err) => { $('conn').textContent = `직원 목록을 불러오지 못했습니다: ${err.message}`; });
      break;
  }
}

// ---------- 그리기 ----------
function renderAll() { renderMessages(); renderTeam(); renderComposer(); }

const byId = (id) => state.participants.find((p) => p.id === id);
const modelLabel = (p) => (p && p.kind === 'model' ? p.modelId : p && p.kind === 'external' ? '외부' : '');

function bubble(m) {
  const author = byId(m.authorId);
  const name = author ? author.name : '시스템';
  const node = el('li', { class: `bubble kind-${m.kind} who-${author ? author.kind : 'system'}${m.done ? '' : ' streaming'}`, dataset: { id: m.id, author: name } },
    el('div', { class: 'meta' },
      el('span', { class: 'name' }, (author && author.isLead ? '👑 ' : '') + name),
      modelLabel(author) ? el('span', { class: 'badge' }, modelLabel(author)) : null,
      KIND_LABEL[m.kind] ? el('span', { class: 'badge kind' }, KIND_LABEL[m.kind]) : null),
    el('div', { class: 'text' }, m.text || (m.done ? '' : '…')));
  return node;
}

function renderMessages() {
  const list = $('messages');
  list.replaceChildren(...[...state.messages.values()].sort((a, b) => a.seq - b.seq).map(bubble));
  list.scrollTop = list.scrollHeight;
}

function upsertBubble(m) {
  const list = $('messages');
  const nearBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 80;
  const existing = list.querySelector(`[data-id="${CSS.escape(m.id)}"]`);
  const fresh = bubble(m);
  if (existing) existing.replaceWith(fresh); else list.append(fresh);
  if (nearBottom) list.scrollTop = list.scrollHeight;
}

function renderTeam() {
  const staff = state.participants.filter((p) => p.kind !== 'user');
  $('team').replaceChildren(...staff.map((p) => {
    const w = state.work.get(p.id);
    let status = '';
    let cls = 'idle';
    if (p.kind === 'model' && !p.available) { status = '(키 없음)'; cls = 'off'; }
    else if (!p.enabled) { status = '(꺼짐)'; cls = 'off'; }
    else if (w) { status = WORK_LABEL[w.state] + (w.detail ? `: ${w.detail}` : ''); cls = w.state; }
    else if (p.kind === 'external') { status = '외부 비서'; }
    return el('li', { class: `member ${cls}`, dataset: { name: p.name }, title: p.role },
      el('span', { class: 'who' }, (p.isLead ? '👑 ' : '') + p.name),
      el('span', { class: 'state' }, status));
  }));
}

function renderComposer() {
  const running = Boolean(state.activeRun);
  $('input').disabled = running;
  $('send').textContent = running ? '중단' : '보내기';
  $('send').classList.toggle('stop', running);
  const delegateRadio = document.querySelector('input[value=delegate]');
  delegateRadio.disabled = !state.delegation.ok || running;
  document.querySelector('input[value=broadcast]').disabled = running;
  $('delegate-reason').textContent = state.delegation.ok ? '' : state.delegation.reason;
  if (!state.delegation.ok && delegateRadio.checked) document.querySelector('input[value=broadcast]').checked = true;
}

// ---------- 보내기 / 중단 ----------
$('composer').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  $('form-error').textContent = '';
  try {
    if (state.activeRun) {
      await api('POST', `/api/rooms/${state.roomId}/runs/${state.activeRun.id}/cancel`);
      return;
    }
    const text = $('input').value.trim();
    if (!text) return;
    const mode = document.querySelector('input[name=mode]:checked').value;
    const { run } = await api('POST', `/api/rooms/${state.roomId}/messages`, { text, mode });
    if (!state.endedRuns.has(run.id)) state.activeRun = run;
    $('input').value = '';
    renderComposer();
  } catch (err) {
    $('form-error').textContent = err.message;
  }
});

$('input').addEventListener('keydown', (ev) => {
  if (ev.key === 'Enter' && !ev.shiftKey && !ev.isComposing) {
    ev.preventDefault();
    $('composer').requestSubmit();
  }
});

// ---------- 설정 ----------
function providerSelect(value) {
  const select = el('select', { name: 'provider' });
  for (const pr of state.providers) {
    select.append(el('option', { value: pr.id, selected: pr.id === value }, pr.label + (pr.available ? '' : ' (키 없음)')));
  }
  return select;
}

function staffRow(p) {
  const isNew = !p.id;
  const row = el('div', { class: 'staff-row', dataset: { name: p.name || '', id: p.id || '' } },
    el('label', {}, '이름', el('input', { name: 'name', value: p.name || '', maxLength: 40 })),
    el('label', {}, '회사', providerSelect(p.provider || 'anthropic')),
    el('label', {}, '모델 ID', el('input', { name: 'modelId', value: p.modelId || '' })),
    el('label', { class: 'wide' }, '담당 업무', el('input', { name: 'role', value: p.role || '' })),
    el('label', { class: 'check' }, el('input', { type: 'checkbox', name: 'enabled', checked: p.enabled !== false }), '일하기'),
    el('div', { class: 'row-actions' },
      p.isLead ? el('span', { class: 'badge' }, '👑 팀장') : isNew ? null : el('button', { type: 'button', class: 'ghost', dataset: { action: 'lead' } }, '팀장으로'),
      el('button', { type: 'button', dataset: { action: 'save' } }, isNew ? '추가' : '저장'),
      isNew ? null : el('button', { type: 'button', class: 'ghost danger', dataset: { action: 'delete' } }, '삭제'),
      el('span', { class: 'row-msg' })));

  row.addEventListener('click', async (ev) => {
    const action = ev.target.dataset && ev.target.dataset.action;
    if (!action) return;
    const msg = row.querySelector('.row-msg');
    msg.textContent = '';
    row.dataset.saved = '0';
    const value = (n) => row.querySelector(`[name=${n}]`);
    try {
      if (action === 'save') {
        const body = { name: value('name').value, provider: value('provider').value, modelId: value('modelId').value, role: value('role').value, enabled: value('enabled').checked };
        await (isNew ? api('POST', `/api/rooms/${state.roomId}/participants`, body) : api('PUT', `/api/rooms/${state.roomId}/participants/${p.id}`, body));
        await refreshParticipants();
        if (isNew) renderSettings(); else { msg.textContent = '저장됨'; row.dataset.saved = '1'; }
      } else if (action === 'lead') {
        await api('POST', `/api/rooms/${state.roomId}/participants/${p.id}/lead`);
        await refreshParticipants();
        renderSettings();
      } else if (action === 'delete') {
        if (!confirm(`${p.name} 직원을 삭제할까요?`)) return;
        await api('DELETE', `/api/rooms/${state.roomId}/participants/${p.id}`);
        await refreshParticipants();
        renderSettings();
      }
    } catch (err) {
      msg.textContent = err.message;
    }
  });
  return row;
}

function renderSettings() {
  $('staff-list').replaceChildren(...state.participants.filter((p) => p.kind === 'model').map(staffRow));
}

$('open-settings').addEventListener('click', async () => {
  state.providers = await api('GET', '/api/providers');
  renderSettings();
  $('settings').showModal();
});
$('add-staff').addEventListener('click', () => {
  $('staff-list').append(staffRow({ enabled: true, provider: 'anthropic' }));
});

$('invite').addEventListener('click', () => {
  $('invite-url').value = state.inviteUrl;
  $('invite-dialog').showModal();
});
$('copy-invite').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText(state.inviteUrl); $('copy-invite').textContent = '복사됨'; }
  catch { $('invite-url').select(); }
});

setupNewRoomDialog(async (roomId) => {
  await fetchRooms();
  await switchRoom(roomId);
});

(async function start() {
  try {
    const rooms = await fetchRooms();
    state.roomId = chooseInitialRoom(rooms);
    if (!state.roomId) { $('conn').textContent = '방이 없습니다.'; return; }
    localStorage.setItem(ROOM_STORAGE_KEY, state.roomId);
    renderRooms();
    loadState().catch(() => {}); // 첫 화면을 빨리 그린다
    connect();
  } catch (err) {
    $('conn').textContent = `불러오지 못했습니다: ${err.message}`;
  }
})();
