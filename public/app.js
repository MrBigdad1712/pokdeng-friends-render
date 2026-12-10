const get = id => document.getElementById(id);
const make = (tag, content, css) => {
  const element = document.createElement(tag);
  if (content) element.textContent = content;
  if (css) element.className = css;
  return element;
};
let room = null;
let busy = false;
let pollError = false;
const invite = new URLSearchParams(location.search).get('room');
if (/^\d{6}$/.test(invite || '')) get('code').value = invite;
try { get('name').value = localStorage.getItem('pok-name') || ''; } catch { /* Private mode */ }

function notice(message = '') {
  get('notice').textContent = message;
  get('notice').hidden = !message;
}
async function api(path, data) {
  const response = await fetch('/api' + path, {
    cache: 'no-store',
    ...(data === undefined ? {} : {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
    }),
  });
  const result = await response.json();
  if (!response.ok) throw Object.assign(new Error(result.error), { status: response.status });
  return result;
}
function cards(items) {
  const row = make('div', '', 'cards');
  for (const item of items) {
    const card = make('div', '', 'card');
    if (!item) {
      card.classList.add('hidden-card');
      card.setAttribute('aria-label', 'ไพ่คว่ำ');
    } else {
      card.textContent = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'][item.rank - 1];
      if ('HD'.includes(item.suit)) card.classList.add('red');
      card.append(make('span', { H: '♥', D: '♦', S: '♠', C: '♣' }[item.suit]));
    }
    row.append(card);
  }
  return row;
}
function handLabel(hand) {
  if (!hand) return '';
  return (hand.pok ? 'ป๊อก ' + hand.points : hand.points + ' แต้ม')
    + (hand.multiplier > 1 ? ' · ' + hand.multiplier + ' เด้ง' : '');
}
function action(label, name, options = {}) {
  const button = make('button', label, options.secondary ? 'secondary' : '');
  button.type = 'button';
  button.disabled = Boolean(options.disabled);
  button.addEventListener('click', () => run(async () => {
    show(await api('/rooms/' + room.code + '/' + name, {}));
  }));
  return button;
}
function show(next) {
  if (JSON.stringify(next) === JSON.stringify(room)) return;
  room = next;
  get('lobby').hidden = true;
  get('game').hidden = false;
  get('room-code').textContent = room.code;
  const me = room.players.find(player => player.id === room.me);
  const host = room.host === room.me;
  const dealerWaiting = room.me === room.dealer && room.players.some(player => player.id !== room.me && !player.done);
  const status = room.phase === 'waiting' ? 'ส่งรหัสให้เพื่อนเข้าห้อง'
    : room.phase === 'result' ? 'รอบ ' + room.round + ' · เปิดไพ่แล้ว'
    : 'รอบ ' + room.round + ' · ' + (me.done ? 'รอเปิดไพ่' : dealerWaiting ? 'รอผู้เล่นคนอื่น' : 'เลือกจั่วหรืออยู่');
  get('status').textContent = status;
  get('mine').replaceChildren();
  if (me.cards.length) get('mine').append(cards(me.cards), make('strong', handLabel(me.hand)));
  const actions = get('actions');
  actions.replaceChildren();
  if (room.phase === 'playing') {
    if (!me.done && !dealerWaiting) actions.append(action('จั่ว 1 ใบ', 'draw'), action('อยู่', 'stand', { secondary: true }));
    if (host) actions.append(action('ยกเลิกรอบนี้', 'reset', { secondary: true }));
  } else if (host) {
    actions.append(action(room.phase === 'waiting' ? 'แจกไพ่' : 'เริ่มรอบถัดไป', 'start', { disabled: room.players.length < 2 }));
  }
  get('players').replaceChildren(...room.players.map(player => {
    const row = make('div', '', 'player');
    const label = make('div');
    const roles = (player.id === room.me ? ' · คุณ' : '') + (player.id === room.dealer ? ' · เจ้ามือ' : '');
    label.append(make('strong', player.name + roles));
    const delta = player.change ? ' (' + (player.change > 0 ? '+' : '') + player.change + ')' : '';
    const detail = [player.score + ' คะแนน' + delta, handLabel(player.hand), room.phase === 'playing' && player.done ? 'เลือกแล้ว' : ''].filter(Boolean);
    label.append(make('small', detail.join(' · ')));
    row.append(label);
    if (player.id !== room.me && player.cards.length) row.append(cards(player.cards));
    return row;
  }));
}
async function run(task) {
  if (busy) return;
  busy = true;
  notice();
  try { await task(); } catch (error) { notice(error.message || 'เชื่อมต่อไม่ได้ ลองใหม่อีกครั้ง'); }
  finally { busy = false; }
}
get('entry').addEventListener('submit', event => {
  event.preventDefault();
  run(async () => {
    const joining = event.submitter?.value === 'join';
    const code = get('code').value.trim();
    if (joining && !/^\d{6}$/.test(code)) throw new Error('ใส่รหัสห้อง 6 หลัก');
    const result = await api('/profile', { name: get('name').value });
    try { localStorage.setItem('pok-name', result.name); } catch { /* Private mode */ }
    show(await (joining ? api('/rooms/' + code + '/join', {}) : api('/rooms', {})));
    history.replaceState(null, '', '/?room=' + room.code);
  });
});
function lobby() {
  room = null;
  get('game').hidden = true;
  get('lobby').hidden = false;
}
get('back').addEventListener('click', () => {
  if (busy) return;
  get('code').value = room.code;
  lobby();
  notice();
  history.replaceState(null, '', '/');
});
get('share').addEventListener('click', async () => {
  const url = location.origin + '/?room=' + room.code;
  if (navigator.share) {
    try { await navigator.share({ title: 'วงป๊อก', url }); return; }
    catch (error) { if (error.name === 'AbortError') return; }
  }
  try { await navigator.clipboard.writeText(url); notice('คัดลอกลิงก์แล้ว'); }
  catch { notice(url); }
});

async function poll() {
  if (room && !busy) {
    const current = room;
    try {
      const next = await api('/rooms/' + current.code);
      if (room === current && !busy) {
        show(next);
        if (pollError) notice();
        pollError = false;
      }
    } catch (error) {
      if (room === current && !busy) {
        if ([401, 403, 404].includes(error.status)) lobby();
        notice(error.status ? error.message : 'กำลังเชื่อมต่อใหม่…');
        pollError = true;
      }
    }
  }
  setTimeout(poll, 1250);
}
run(async () => {
  const profile = await api('/profile');
  if (profile.name && !get('name').value) get('name').value = profile.name;
  if (profile.name && get('code').value) {
    try { show(await api('/rooms/' + get('code').value)); }
    catch (error) { if (error.status !== 403) throw error; }
  }
});
poll();
