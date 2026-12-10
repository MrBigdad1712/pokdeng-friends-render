const get = id => document.getElementById(id);
const make = (tag, content, css) => {
  const element = document.createElement(tag);
  if (content) element.textContent = content;
  if (css) element.className = css;
  return element;
};
let room = null;
let account = null;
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
function submitMove(name, data = {}) {
  return run(async () => {
    const { code, round, phase } = room;
    show(await api('/rooms/' + code + '/' + name, { ...data, round, phase }));
  });
}
function action(label, name, secondary = false, disabled = false) {
  const button = make('button', label, secondary ? 'secondary' : '');
  button.type = 'button';
  button.disabled = disabled;
  button.addEventListener('click', () => submitMove(name));
  return button;
}
function seat(player, state) {
  const node = make('div', '', 'seat');
  if (player.id === state.me) node.classList.add('is-me');
  if (player.id === state.dealer) node.classList.add('is-dealer');
  const role = (player.id === state.me ? ' · คุณ' : '') + (player.id === state.dealer ? ' · เจ้า' : '');
  const name = make('strong', player.name + role);
  name.title = player.name + role;
  const delta = player.change ? ' (' + (player.change > 0 ? '+' : '') + player.change + ')' : '';
  node.append(name, make('small', player.coins + ' เหรียญ' + delta));
  if (player.cards.length) node.append(cards(player.cards));
  const detail = handLabel(player.hand) || (state.phase === 'playing' && !player.bet && player.id !== state.dealer
    ? 'พักรอบนี้' : player.bet ? 'ลง ' + player.bet : '');
  if (detail) node.append(make('small', detail));
  if (state.requests.includes(player.id)) node.append(make('small', 'ขอเป็นเจ้ามือ'));
  return node;
}
function setInput(id, value, max) {
  const input = get(id);
  if (max !== undefined) input.max = max;
  if (input.dataset.saved !== String(value)) {
    input.value = value;
    input.dataset.saved = value;
  }
}
function show(next) {
  if (JSON.stringify(next) === JSON.stringify(room)) return;
  const previous = room;
  room = next;
  account.coins = next.players.find(player => player.id === next.me).coins;
  get('lobby').hidden = true;
  get('game').hidden = false;
  get('room-code').textContent = room.code;
  const me = room.players.find(player => player.id === room.me);
  const dealer = room.players.find(player => player.id === room.dealer);
  const isDealer = room.me === room.dealer;
  const host = room.host === room.me;
  const waiting = room.phase === 'waiting';
  const playing = room.phase === 'playing';
  const dealerWaiting = isDealer && room.players.some(player => player.id !== room.me && !player.done);
  const canDraw = room.remaining > (!isDealer && !dealer.done ? 1 : 0);
  const status = waiting ? 'เปิดรับเหรียญ' : !playing ? 'รอบ ' + room.round + ' · เปิดไพ่แล้ว'
    : 'รอบ ' + room.round + ' · ' + (!me.cards.length ? 'พักรอบนี้' : me.done ? 'รอเปิดไพ่' : dealerWaiting ? 'รอผู้เล่นคนอื่น' : canDraw ? 'เลือกจั่วหรืออยู่' : 'ไพ่จั่วสำหรับคุณหมดแล้ว');
  get('status').textContent = status;
  const total = room.players.reduce((sum, player) => sum + player.bet, 0);
  const info = [room.players.length + '/20 คน', 'ลิมิต ' + room.limit, 'ลงรวม ' + total, playing ? 'ไพ่เหลือ ' + room.remaining : ''];
  get('table-info').textContent = info.filter(Boolean).join(' · ');
  get('table-scroll').classList.toggle('wide-table', room.players.length > 8);
  const others = room.players.filter(player => player.id !== room.me);
  const columns = Math.ceil(room.players.length / 2);
  get('felt').style.setProperty('--table-width', Math.max(300, columns * 82 + 44) + 'px');
  get('felt').style.setProperty('--seats', Math.max(1, columns));
  get('seats-top').replaceChildren(...others.slice(0, columns).map(player => seat(player, room)));
  get('seats-bottom').replaceChildren(...[me, ...others.slice(columns)].map(player => seat(player, room)));
  get('mine').replaceChildren(make('strong', 'คุณมี ' + me.coins + ' เหรียญ'));
  if (me.cards.length) get('mine').append(cards(me.cards), make('strong', handLabel(me.hand)));

  get('bet-form').hidden = !waiting || isDealer;
  get('limit-form').hidden = !waiting || !isDealer;
  if (previous?.code !== room.code || previous.phase !== room.phase || previous.dealer !== room.dealer) {
    delete get('bet').dataset.saved;
    delete get('limit').dataset.saved;
  }
  if (waiting) {
    setInput('bet', me.bet, Math.min(room.limit, Math.floor(me.coins / 3)));
    setInput('limit', room.limit, Math.floor(me.coins / 3));
  }

  const actions = get('actions');
  actions.replaceChildren();
  if (playing) {
    if (!me.done && !dealerWaiting) actions.append(action('จั่ว 1 ใบ', 'draw', false, !canDraw), action('อยู่', 'stand', true));
    if (host || isDealer) actions.append(action('ยกเลิกรอบนี้', 'reset', true));
  } else if (isDealer) {
    actions.append(waiting ? action('แจกไพ่', 'start', false, !total) : action('เปิดรับเหรียญรอบใหม่', 'prepare'));
  } else {
    actions.append(action(room.requests.includes(room.me) ? 'ยกเลิกคำขอเป็นเจ้า' : 'ขอเป็นเจ้ามือ', 'request', true, me.coins < 3 && !room.requests.includes(room.me)));
  }
  const choices = room.players.filter(player => player.id !== room.dealer && player.coins >= 3)
    .sort((a, b) => Number(room.requests.includes(b.id)) - Number(room.requests.includes(a.id)));
  get('dealer-form').hidden = playing || (!host && !isDealer) || !choices.length;
  const select = get('dealer');
  const selected = select.value;
  select.replaceChildren(...choices.map(player => {
    const option = make('option', player.name + (room.requests.includes(player.id) ? ' · ขอเป็นเจ้ามือ' : ''));
    option.value = player.id;
    return option;
  }));
  if (choices.some(player => player.id === selected)) select.value = selected;
}
get('bet-form').addEventListener('submit', event => {
  event.preventDefault();
  submitMove('bet', { amount: get('bet').valueAsNumber });
});
get('limit-form').addEventListener('submit', event => {
  event.preventDefault();
  submitMove('limit', { amount: get('limit').valueAsNumber });
});
get('dealer-form').addEventListener('submit', event => {
  event.preventDefault();
  submitMove('dealer', { playerId: get('dealer').value });
});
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
    show(await (joining ? api('/rooms/' + code + '/join', {}) : api('/rooms', {})));
    history.replaceState(null, '', '/?room=' + room.code);
  });
});
function lobby() {
  room = null;
  get('game').hidden = true;
  get('lobby').hidden = false;
  showAccount(account);
}
get('back').addEventListener('click', () => {
  if (busy) return;
  get('code').value = room.code;
  lobby();
  notice();
  history.replaceState(null, '', '/');
  run(async () => showAccount(await api('/profile')));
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
        if (error.status === 401) account = null;
        if ([401, 403, 404].includes(error.status)) lobby();
        notice(error.status ? error.message : 'กำลังเชื่อมต่อใหม่…');
        pollError = true;
      }
    }
  }
  setTimeout(poll, 1250);
}
function showAccount(next) {
  account = next?.name ? next : null;
  get('account-form').hidden = Boolean(account);
  get('wallet').hidden = !account;
  get('entry').hidden = !account;
  if (!account) return;
  get('balance').textContent = account.name + ' · ' + account.coins + ' เหรียญ';
  get('name').value = account.name;
  try { localStorage.setItem('pok-name', account.name); } catch { /* Private mode */ }
}
async function restoreRoom() {
  const code = get('code').value;
  if (!account || !code) return;
  try { show(await api('/rooms/' + code)); }
  catch (error) { if (error.status !== 403) throw error; }
}
get('account-form').addEventListener('submit', event => {
  event.preventDefault();
  run(async () => {
    const path = event.submitter?.value === 'register' ? '/register' : '/login';
    const next = await api(path, { name: get('name').value, password: get('password').value });
    get('password').value = '';
    showAccount(next);
    await restoreRoom();
  });
});
get('logout').addEventListener('click', () => run(async () => {
  await api('/logout', {});
  showAccount(null);
}));
run(async () => {
  showAccount(await api('/profile'));
  await restoreRoom();
});
poll();