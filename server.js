import { createServer } from 'node:http';
import { createHmac, randomBytes, randomInt, scrypt, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { promisify } from 'node:util';
import { initialize, readState, updateState } from './store.js';

const secret = process.env.SESSION_SECRET || randomBytes(32);
const attempts = new Map();
const derive = promisify(scrypt);
const roomLifetime = 12 * 3600_000;
await initialize();

function publicProfile(account) {
  return account ? { name: account.name, coins: account.coins } : { name: '' };
}
async function authenticate(req, path, data) {
  const raw = typeof data?.name === 'string' ? data.name.trim().normalize('NFC') : '';
  const password = data?.password;
  if (!raw || [...raw].length > 24 || /[\p{Cc}\p{Cf}]/u.test(raw)) fail('ใส่ชื่อผู้เล่น 1–24 ตัวอักษร');
  if (typeof password !== 'string' || password.length < 8 || password.length > 72) fail('รหัสผ่านต้องมี 8–72 ตัวอักษร');
  const ip = process.env.RENDER === 'true'
    ? (req.headers['x-forwarded-for'] || '').split(',').at(-1).trim() || req.socket.remoteAddress
    : req.socket.remoteAddress;
  const now = Date.now();
  for (const [key, value] of attempts) if (value.until <= now) attempts.delete(key);
  const attempt = attempts.get(ip) || { until: now + 10 * 60_000, count: 0 };
  if (attempt.count >= 30 || attempts.size > 5000) fail('ลองหลายครั้งเกินไป กรุณารอสักครู่', 429);
  attempt.count++;
  attempts.set(ip, attempt);

  const key = 'u:' + raw.toLowerCase();
  const found = (await readState()).accounts[key];
  if (path.endsWith('/login')) {
    const actual = await derive(password, found?.salt || 'missing-account', 64);
    if (!found || !timingSafeEqual(actual, Buffer.from(found.hash, 'hex'))) fail('ชื่อหรือรหัสผ่านไม่ถูกต้อง', 401);
    attempt.count--;
    return found;
  }
  if (found) fail('ชื่อนี้มีบัญชีแล้ว ให้กดเข้าสู่ระบบ', 409);
  const salt = randomBytes(16).toString('hex');
  const hash = (await derive(password, salt, 64)).toString('hex');
  return updateState(state => {
    if (state.accounts[key]) fail('ชื่อนี้มีบัญชีแล้ว ให้กดเข้าสู่ระบบ', 409);
    return state.accounts[key] = { id: key, name: raw, coins: 500, salt, hash };
  });
}

function expireRooms(state) {
  const cutoff = Date.now() - roomLifetime;
  for (const [code, room] of Object.entries(state.rooms)) if (room.touched < cutoff) delete state.rooms[code];
}
function syncWallets(room, state) {
  for (const player of room.players) player.coins = state.accounts[player.id].coins;
}
function checkFunding(room, state) {
  const dealer = room.players.find(item => item.id === room.dealer);
  const players = room.players.filter(item => item !== dealer && item.bet > 0);
  for (const item of players) {
    if (item.bet * 3 > item.coins) fail(item.name + ' มีเหรียญไม่พอ ให้ปรับยอดก่อน', 409);
  }
  if (players.reduce((total, item) => total + item.bet, 0) * 3 > dealer.coins) fail('เหรียญเจ้ามือค้ำไม่พอ ให้ลดจำนวนเหรียญที่ลง', 409);
  const seated = new Set([dealer, ...players].map(item => item.id));
  const active = Object.values(state.rooms).some(other => other !== room && other.phase === 'playing'
    && other.players.some(item => item.cards.length && seated.has(item.id)));
  if (active) fail('มีผู้เล่นกำลังเล่นอีกรอบในห้องอื่น ให้จบรอบนั้นก่อน', 409);
}
const assets = new Map([
  ['/', 'index.html', 'text/html'], ['/style.css', 'style.css', 'text/css'], ['/app.js', 'app.js', 'text/javascript'],
].map(([path, file, type]) => [path, [readFileSync(new URL('./public/' + file, import.meta.url)), type]]));

function fail(message, status = 400) {
  throw Object.assign(new Error(message), { status });
}
function sign(body) {
  return createHmac('sha256', secret).update(body).digest('hex');
}
function profile(req) {
  const match = (req.headers.cookie || '').match(/(?:^|;\s*)pok_session=([\w-]+)\.([a-f0-9]{64})(?:;|$)/);
  if (!match || !timingSafeEqual(Buffer.from(match[2]), Buffer.from(sign(match[1])))) return null;
  return JSON.parse(Buffer.from(match[1], 'base64url'));
}
function send(res, data, status = 200) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}
async function input(req) {
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) fail('รูปแบบข้อมูลไม่ถูกต้อง', 415);
  let body = '';
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 2048) fail('ข้อมูลยาวเกินไป', 413);
  }
  try { return JSON.parse(body); } catch { fail('ข้อมูลไม่ถูกต้อง'); }
}

function makeDeck() {
  const cards = [...'SHDC'].flatMap(suit => Array.from({ length: 13 }, (_, index) => ({ suit, rank: index + 1 })));
  for (let index = cards.length - 1; index > 0; index--) {
    const other = randomInt(index + 1);
    [cards[index], cards[other]] = [cards[other], cards[index]];
  }
  return cards;
}
function hand(cards) {
  const points = cards.reduce((total, card) => total + (card.rank >= 10 ? 0 : card.rank), 0) % 10;
  const pok = cards.length === 2 && points >= 8;
  const sameSuit = cards.every(card => card.suit === cards[0].suit);
  const sameRank = cards.every(card => card.rank === cards[0].rank);
  return { points, pok, multiplier: sameSuit || sameRank ? cards.length : 1 };
}
function addPlayer(room, user) {
  const player = room.players.find(item => item.id === user.id);
  if (player) { player.name = user.name; return; }
  if (room.phase === 'playing') fail('กำลังเล่นอยู่ ลองเข้าหลังจบรอบ', 409);
  if (room.players.length >= 20) fail('ห้องเต็มแล้ว', 409);
  room.players.push({ id: user.id, name: user.name, coins: user.coins, bet: 0, cards: [], done: false, change: 0 });
}
function view(room, id) {
  return {
    code: room.code, round: room.round, phase: room.phase, limit: room.limit, requests: room.requests, remaining: room.deck?.length || 0, me: id, host: room.host, dealer: room.dealer,
    players: room.players.map(player => {
      const visible = player.id === id || room.phase === 'result';
      return { id: player.id, name: player.name, coins: player.coins, bet: player.bet, done: player.done,
        cards: visible ? player.cards : player.cards.map(() => null),
        hand: visible && player.cards.length ? hand(player.cards) : null,
        change: room.phase === 'result' ? player.change : null };
    }),
  };
}
function finishIfReady(room) {
  if (room.players.some(player => !player.done)) return;
  const dealer = room.players.find(player => player.id === room.dealer);
  const house = hand(dealer.cards);
  for (const player of room.players) {
    if (player === dealer || !player.bet) continue;
    const own = hand(player.cards);
    const comparison = Number(own.pok) - Number(house.pok) || own.points - house.points;
    player.change = player.bet * (comparison > 0 ? own.multiplier : comparison < 0 ? -house.multiplier : 0);
    player.coins += player.change;
    dealer.change -= player.change;
  }
  dealer.coins += dealer.change;
  room.phase = 'result';
}
function prepare(room) {
  const dealer = room.players.find(item => item.id === room.dealer);
  room.phase = 'waiting';
  room.deck = [];
  room.limit = Math.max(1, Math.min(room.limit, Math.floor(dealer.coins / 3)));
  for (const item of room.players) Object.assign(item, { bet: 0, cards: [], done: false, change: 0 });
}
function move(room, user, action, data, state) {
  if (data?.round !== room.round || data?.phase !== room.phase) fail('สถานะโต๊ะเปลี่ยนแล้ว ลองอีกครั้ง', 409);
  const player = room.players.find(item => item.id === user.id);
  const dealer = room.players.find(item => item.id === room.dealer);
  if (action === 'reset') {
    if (room.host !== user.id && room.dealer !== user.id) fail('เฉพาะเจ้าของห้องหรือเจ้ามือ', 403);
    if (room.phase !== 'playing') fail('ไม่มีรอบให้ยกเลิก', 409);
    prepare(room);
    return;
  }
  if (['limit', 'bet', 'request', 'dealer', 'prepare', 'start'].includes(action)) {
    if (room.phase === 'playing') fail('รอให้จบรอบก่อน', 409);
    if (action === 'request') {
      if (player === dealer) fail('คุณเป็นเจ้ามืออยู่แล้ว');
      if (room.requests.includes(user.id)) room.requests = room.requests.filter(id => id !== user.id);
      else room.requests.push(user.id);
      return;
    }
    if (action === 'dealer') {
      if (room.host !== user.id && dealer !== player) fail('เฉพาะเจ้าของห้องหรือเจ้ามือ', 403);
      const next = room.players.find(item => item.id === data?.playerId);
      if (!next) fail('ไม่พบผู้เล่น');
      if (next.coins < 3) fail('เจ้ามือต้องมีอย่างน้อย 3 เหรียญ');
      room.dealer = next.id;
      room.requests = room.requests.filter(id => id !== next.id);
      prepare(room);
      return;
    }
    if (action === 'bet') {
      if (room.phase !== 'waiting' || player === dealer) fail('ยังลงเหรียญไม่ได้', 409);
      const amount = data?.amount;
      if (!Number.isSafeInteger(amount) || amount < 0 || amount > room.limit) fail('เกินลิมิตต่อมือ');
      if (amount * 3 > player.coins) fail('เหรียญไม่พอเผื่อ 3 เด้ง');
      const otherBets = room.players.reduce((total, item) => total + (item === player ? 0 : item.bet), 0);
      if ((otherBets + amount) * 3 > dealer.coins) fail('เหรียญเจ้ามือค้ำไม่พอ ลองลดจำนวน');
      player.bet = amount;
      return;
    }
    if (player !== dealer) fail('เฉพาะเจ้ามือ', 403);
    if (action === 'prepare') {
      if (room.phase !== 'result') fail('โต๊ะกำลังรอแจกไพ่', 409);
      prepare(room);
      return;
    }
    if (room.phase !== 'waiting') fail('เปิดรับเหรียญรอบใหม่ก่อน', 409);
    if (action === 'limit') {
      const amount = data?.amount;
      if (!Number.isSafeInteger(amount) || amount < 1 || amount > Math.floor(dealer.coins / 3)) {
        fail('ลิมิตต้องอยู่ระหว่าง 1 ถึง ' + Math.floor(dealer.coins / 3) + ' เหรียญ');
      }
      if (room.players.some(item => item.bet > amount)) fail('มีผู้เล่นลงเกินลิมิตใหม่นี้ ให้ปรับยอดก่อน');
      room.limit = amount;
      return;
    }
    if (!room.players.some(item => item.bet > 0)) fail('รอให้เพื่อนลงเหรียญอย่างน้อย 1 คน');
    checkFunding(room, state);
    room.deck = makeDeck();
    room.round++;
    room.phase = 'playing';
    for (const item of room.players) {
      if (item === dealer || item.bet > 0) {
        item.cards = [room.deck.pop(), room.deck.pop()];
        item.done = hand(item.cards).pok;
      } else {
        item.cards = [];
        item.done = true;
      }
      item.change = 0;
    }
    finishIfReady(room);
    return;
  }
  if (room.phase !== 'playing' || player.done) fail('เลือกไปแล้วหรือจบรอบแล้ว', 409);
  if (player === dealer && room.players.some(item => item !== player && !item.done)) fail('รอผู้เล่นคนอื่นก่อน', 409);
  const reserve = player !== dealer && !dealer.done ? 1 : 0;
  if (action === 'draw') {
    if (room.deck.length <= reserve) fail('ไพ่จั่วหมดแล้ว ให้กดอยู่', 409);
    player.cards.push(room.deck.pop());
  }
  player.done = true;
  finishIfReady(room);
}

createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  const path = (req.url || '').split('?')[0];
  try {
    if (req.method === 'GET' && assets.has(path)) {
      const [body, type] = assets.get(path);
      res.writeHead(200, { 'Content-Type': type + '; charset=utf-8', 'Cache-Control': 'no-cache' });
      return res.end(body);
    }
    if (req.method === 'GET' && path === '/health') return send(res, { ok: true });
    const session = profile(req);
    const secure = process.env.RENDER === 'true' ? '; Secure' : '';
    if (req.method === 'POST' && /^\/api\/(register|login)$/.test(path)) {
      const account = await authenticate(req, path, await input(req));
      const body = Buffer.from(JSON.stringify({ id: account.id })).toString('base64url');
      res.setHeader('Set-Cookie', 'pok_session=' + body + '.' + sign(body) + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000' + secure);
      return send(res, publicProfile(account));
    }
    if (req.method === 'POST' && path === '/api/logout') {
      await input(req);
      res.setHeader('Set-Cookie', 'pok_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0' + secure);
      return send(res, { name: '' });
    }
    if (path === '/api/profile' && req.method === 'GET') {
      const account = session && (await readState()).accounts[session.id];
      return send(res, publicProfile(account));
    }
    if (!session) fail('เข้าสู่ระบบก่อนเข้าห้อง', 401);
    if (req.method === 'POST' && path === '/api/rooms') {
      await input(req);
      const result = await updateState(state => {
        expireRooms(state);
        const user = state.accounts[session.id];
        if (!user) fail('เข้าสู่ระบบใหม่ก่อนเข้าห้อง', 401);
        if (Object.keys(state.rooms).length >= 500) fail('ห้องเต็มชั่วคราว ลองใหม่อีกครั้ง', 503);
        let code;
        do { code = randomInt(100000, 1000000).toString(); } while (state.rooms[code]);
        const room = { code, round: 0, phase: 'waiting', host: user.id, dealer: user.id, limit: 10, requests: [], players: [], touched: Date.now() };
        addPlayer(room, user);
        state.rooms[code] = room;
        return view(room, user.id);
      });
      return send(res, result, 201);
    }
    const route = path.match(/^\/api\/rooms\/(\d{6})(?:\/(join|draw|stand|start|reset|limit|bet|request|dealer|prepare))?$/);
    if (!route) fail('ไม่พบหน้านี้', 404);
    const [, code, action] = route;
    function access(state) {
      const user = state.accounts[session.id];
      if (!user) fail('เข้าสู่ระบบใหม่ก่อนเข้าห้อง', 401);
      const room = state.rooms[code];
      if (!room || room.touched < Date.now() - roomLifetime) fail('ไม่พบห้องนี้ ลองเช็กรหัสหรือสร้างห้องใหม่', 404);
      if (action !== 'join' && !room.players.some(player => player.id === user.id)) fail('กดเข้าห้องก่อน', 403);
      return { user, room };
    }
    if (req.method === 'GET' && !action) {
      const state = await readState();
      const { user, room } = access(state);
      return send(res, view({ ...room, players: room.players.map(player => ({
        ...player, coins: state.accounts[player.id].coins,
      })) }, user.id));
    }
    if (req.method !== 'POST' || !action) fail('คำสั่งไม่ถูกต้อง', 405);
    const data = await input(req);
    const result = await updateState(state => {
      expireRooms(state);
      const { user, room } = access(state);
      syncWallets(room, state);
      if (action === 'join') addPlayer(room, user);
      else {
        const wasResult = room.phase === 'result';
        move(room, user, action, data, state);
        if (!wasResult && room.phase === 'result') {
          for (const player of room.players) state.accounts[player.id].coins = player.coins;
        }
      }
      room.touched = Date.now();
      return view(room, user.id);
    });
    return send(res, result);
  } catch (error) {
    if (!error.status) console.error(error);
    if (!res.destroyed) send(res, { error: error.status ? error.message : 'เซิร์ฟเวอร์ขัดข้อง ลองอีกครั้ง' }, error.status || 500);
  }
}).listen(Number(process.env.PORT || 3000), '0.0.0.0');
