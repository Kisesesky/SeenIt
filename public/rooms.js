// SeenIt — 방 목록(왼쪽 사이드바). app.js 보다 먼저 불러온다.
// 여기서는 방 목록·작업 중·안 읽음 표시만 맡고, 방을 실제로 바꾸는 일은 app.js 의 switchRoom 이 한다.
const ROOM_STORAGE_KEY = 'seenit.room';
const SEEN_STORAGE_KEY = 'seenit.seen';
const ROOM_TEMPLATES = [
  { id: 'minutes', label: '회의록' },
  { id: 'schedule', label: '일정관리' },
  { id: 'blank', label: '빈 방' },
];

const roomList = {
  rooms: [], // { id, name, instructions, running, lastSeq }
  seen: loadSeen(), // roomId → 마지막으로 본 seq
};

function loadSeen() {
  try { return new Map(Object.entries(JSON.parse(localStorage.getItem(SEEN_STORAGE_KEY) || '{}'))); }
  catch { return new Map(); }
}

function saveSeen() {
  try { localStorage.setItem(SEEN_STORAGE_KEY, JSON.stringify(Object.fromEntries(roomList.seen))); } catch { /* 저장 못 해도 괜찮다 */ }
}

function markSeen(roomId, seq) {
  if (seq <= (roomList.seen.get(roomId) ?? 0)) return;
  roomList.seen.set(roomId, seq);
  saveSeen();
}

function isUnread(room, currentId) {
  return room.id !== currentId && room.lastSeq > (roomList.seen.get(room.id) ?? 0);
}

async function fetchRooms() {
  const rooms = await api('GET', '/api/rooms');
  // 처음 보는 방은 이미 있던 메시지를 읽은 것으로 친다 (새로 생긴 일만 안 읽음으로 표시한다)
  for (const r of rooms) if (!roomList.seen.has(r.id)) roomList.seen.set(r.id, r.lastSeq);
  saveSeen();
  roomList.rooms = rooms;
  return rooms;
}

function chooseInitialRoom(rooms) {
  const saved = localStorage.getItem(ROOM_STORAGE_KEY);
  return (rooms.find((r) => r.id === saved) || rooms[0] || {}).id || null;
}

function renderRoomList(currentId) {
  const items = roomList.rooms.map((r) => {
    const cls = ['room-item', r.id === currentId ? 'current' : '', r.running ? 'running' : '', isUnread(r, currentId) ? 'unread' : ''].filter(Boolean).join(' ');
    const button = el('button', { type: 'button', class: cls, dataset: { roomId: r.id } },
      el('span', { class: 'room-name' }, r.name),
      el('span', { class: 'room-dot', title: r.running ? '작업 중' : '새 메시지' }));
    if (r.id === currentId) button.setAttribute('aria-current', 'true');
    return el('li', {}, button);
  });
  $('room-items').replaceChildren(...items);
}

function renderRoomHeader(currentId) {
  const room = roomList.rooms.find((r) => r.id === currentId);
  $('room-title').textContent = room ? room.name : '';
  const purpose = room ? room.instructions.split('\n')[0] : '';
  $('room-purpose').textContent = purpose;
  $('room-purpose').title = purpose;
}

// ---------- 새 방 ----------
function setupNewRoomDialog(onCreated) {
  const select = $('new-room-template');
  select.replaceChildren(...ROOM_TEMPLATES.map((t) => el('option', { value: t.id }, t.label)));
  $('new-room-open').addEventListener('click', () => {
    $('new-room-error').textContent = '';
    $('new-room-name').value = '';
    $('new-room').showModal();
    $('new-room-name').focus();
  });
  $('new-room-cancel').addEventListener('click', () => $('new-room').close());
  $('new-room-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    $('new-room-error').textContent = '';
    try {
      const room = await api('POST', '/api/rooms', { name: $('new-room-name').value, template: select.value });
      $('new-room').close();
      await onCreated(room.id);
    } catch (err) {
      $('new-room-error').textContent = err.message;
    }
  });
}
