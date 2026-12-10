import QRCode from 'qrcode';
import bcrypt from 'bcryptjs';
import { WebSocketServer } from 'ws';
import { makeDeck, hand, compare, rulesFrom, points, drawAllowed, mustDraw } from './game.js';
import { isGao, gaoHand, gaoMove, gaoOptions, gaoViewing } from './gao.js';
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
  return account ? { name:account.name, display:account.display||account.name, avatar:account.avatar||'♠', coins:account.coins } : { name: '' };
}
async function authenticate(req, path, data) {
  const raw = typeof data?.name === 'string' ? data.name.trim().normalize('NFC') : '';
  const password = data?.password;
  if (!raw || [...raw].length > 24 || /[\p{Cc}\p{Cf}]/u.test(raw)) fail('ใส่ชื่อผู้เล่น 1–24 ตัวอักษร');
  if (typeof password !== 'string' || password.length < 8 || Buffer.byteLength(password) > 72) fail('รหัสผ่านต้องมี 8–72 ตัวอักษร');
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
    const valid = found?.bcrypt
      ? await bcrypt.compare(password, found.bcrypt)
      : timingSafeEqual(await derive(password, found?.salt || 'missing-account', 64), Buffer.from(found?.hash || '00'.repeat(64), 'hex'));
    if (!found || !valid) fail('ชื่อหรือรหัสผ่านไม่ถูกต้อง', 401);
    attempt.count--;
    const upgraded = found.bcrypt || await bcrypt.hash(password, 11);
    return updateState(state => {
      const account = state.accounts[key];
      if ((account.bcrypt || account.hash) !== (found.bcrypt || found.hash)) fail('ลองเข้าสู่ระบบอีกครั้ง', 409);
      account.bcrypt = upgraded;
      delete account.salt;
      delete account.hash;
      account.session = randomBytes(24).toString('hex');
      account.sessionExpires = Date.now()+30*86400_000;
      return account;
    });
  }
  if (found) fail('ชื่อนี้มีบัญชีแล้ว ให้กดเข้าสู่ระบบ', 409);
  const passwordHash = await bcrypt.hash(password, 11);
  return updateState(state => {
    if (state.accounts[key]) fail('ชื่อนี้มีบัญชีแล้ว ให้กดเข้าสู่ระบบ', 409);
    return state.accounts[key] = { id: key, name: raw, coins: 500, bcrypt: passwordHash, session: randomBytes(24).toString('hex'), sessionExpires: Date.now()+30*86400_000 };
  });
}

function expireRooms(state) {
  const cutoff = Date.now() - roomLifetime;
  for (const [code, room] of Object.entries(state.rooms)) if (room.touched < cutoff) delete state.rooms[code];
}
function syncWallets(room, state) {
  for (const player of room.players) if (!player.ai) player.coins = state.accounts[ownerOf(player)].coins;
}
const ownerOf=player=>player.owner || player.id;
const ownedSeats=(room,id)=>room.players.filter(player=>ownerOf(player)===id);
const primarySeat=player=>!player.owner;
function plannedSeats(room) {
  return room.players.length+Object.entries(room.seatWishes || {}).reduce((delta,[id,count])=>delta+count-ownedSeats(room,id).length,0);
}
function placeSeats(room) {
  const taken=new Set();
  for(const player of room.players) {
    if(!Number.isInteger(player.position) || player.position<1 || player.position>room.rules.seats || taken.has(player.position)) delete player.position;
    else taken.add(player.position);
  }
  for(const player of room.players.filter(item=>!item.position)) {
    let position=1;
    while(taken.has(position)) position++;
    taken.add(position);
    player.position=position;
  }
}
function resizeSeats(room,id,count) {
  const own=ownedSeats(room,id).sort((a,b)=>(a.leg||1)-(b.leg||1));
  const base=own[0];
  const removed=new Set(own.slice(count).map(player=>player.id));
  room.players=room.players.filter(player=>!removed.has(player.id));
  for(let index=own.length;index<count;index++) {
    room.players.push({id:'seat-'+randomBytes(10).toString('hex'),owner:id,leg:index+1,name:base.name,avatar:base.avatar,
      coins:base.coins,bet:0,cards:[],ready:false,done:false,change:0});
  }
  placeSeats(room);
}
function applySeatWishes(room) {
  const wishes=Object.entries(room.seatWishes);
  for(const [id,count] of wishes.filter(([id,count])=>count<ownedSeats(room,id).length)) resizeSeats(room,id,count);
  for(const [id,count] of wishes.filter(([id,count])=>count>ownedSeats(room,id).length)) resizeSeats(room,id,count);
  room.seatWishes={};
}
const assets = new Map([
  ['/', 'index.html', 'text/html'], ['/style.css', 'style.css', 'text/css'], ['/app.js', 'app.js', 'text/javascript'],
  ['/table-banner.webp', 'table-banner.webp', 'image/webp'],
  ...['spades','hearts','diamonds','clubs'].map(suit=>['/deck-'+suit+'.webp','deck-'+suit+'.webp','image/webp']),
].map(([path, file, type]) => [path, [readFileSync(new URL('./public/' + file, import.meta.url)), type]]));
const effects = new Map();
const effectKinds = new Set(['boom','bonk','egg','hearts','party','flower']);
function recentEffects(code) {
  return (effects.get(code) || []).filter(effect=>effect.at>Date.now()-8000);
}
setInterval(()=>{
  for (const code of effects.keys()) {
    const recent=recentEffects(code);
    if (recent.length) effects.set(code,recent);
    else effects.delete(code);
  }
},10000).unref();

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

function normalize(room) {
  room.rules ||= rulesFrom(room.phase === 'playing' ? { special: false, turnMode: 'parallel' } : {});
  room.version ??= 0;
  room.stage ||= room.phase === 'playing' ? 'PLAYER_TURN' : room.phase === 'result' ? 'ROUND_END' : 'WAITING';
  room.roundId ||= room.code + '-' + room.round;
  room.actions ||= {};
  room.chat ||= [];
  room.timeline ||= [];
  room.seatWishes ||= {};
  placeSeats(room);
  room.dealerRounds ??= 0;
  return room;
}
function transition(room, stage, ms = 0) {
  room.stage = stage;
  room.deadline = ms ? Date.now() + ms : null;
  room.timeline.push({ stage, at: Date.now() });
  room.timeline = room.timeline.slice(-24);
}
function addPlayer(room, user) {
  const player = room.players.find(item => item.id === user.id);
  if (player) { player.lastSeen = Date.now(); return; }
  if (room.players.length >= room.rules.seats || plannedSeats(room)>=room.rules.seats) fail('ห้องเต็มแล้ว', 409);
  if (room.phase === 'playing' && !room.rules.spectators) fail('โต๊ะนี้ไม่รับผู้ชมระหว่างรอบ', 409);
  room.players.push({ id: user.id, name: user.display || user.name, avatar: user.avatar || '♠', coins: user.coins, bet: 0, cards: [], done: room.phase === 'playing', ready:false, lastSeen:Date.now(), change: 0 });
  placeSeats(room);
}
function view(room, id) {
  normalize(room);
  const gao = isGao(room);
  return {
    game:room.game || 'pok',
    gao:gao ? { ...room.gao, pot:room.players.reduce((sum,player)=>sum+player.bet,0),
      options:gaoOptions(room,id,room.players.find(player=>player.id===id)?.coins) } : null,
    code: room.code, round: room.round, roundId:room.roundId, version:room.version, stage:room.stage, deadline:room.deadline,
    now:Date.now(), turn:room.turn, rules:room.rules, phase: room.phase, limit: room.limit, requests: room.requests,
    remaining: room.deck?.length || 0, me:id, host:room.host, dealer:room.dealer, paused:Boolean(room.paused), practiceAI:Boolean(room.ai),
    chat:room.chat, effects:recentEffects(room.code), timeline:room.timeline, options: optionsFor(room,id),
    preselect: preselectionFor(room,id),
    desiredLegs:room.seatWishes[id] || ownedSeats(room,id).length,
    players:room.players.map(player => {
      const mine=ownerOf(player)===id;
      const announcedPok = player.id!==room.dealer && player.viewed === 2 && player.cards.length === 2
        && hand(player.cards,room.rules.special).pok;
      const visible = mine || (room.phase === 'result' && (!gao || !player.folded)) || (!gao && announcedPok);
      return { id:player.id, owner:ownerOf(player), leg:player.leg || 1, position:player.position, name:player.name, avatar:player.avatar, coins:player.coins, bet:player.bet,
        ready:Boolean(player.ready), online:player.ai || online(ownerOf(player)), active:player.cards.length > 0, cards:visible ? player.cards : player.cards.map(() => null),
        folded:gao && Boolean(player.folded),
        hand:visible && player.cards.length ? (gao ? (player.cards.length === 3 ? gaoHand(player.cards) : null) : hand(player.cards,room.rules.special)) : null,
        viewing:mine && (gao ? gaoViewing(room,player) : needsCardView(room,player)),
        viewed:mine ? player.viewed || 0 : undefined,
        options:mine ? optionsFor(room,player.id) : undefined,
        preselect:mine ? preselectionFor(room,player.id) : undefined,
        change:room.phase === 'result' ? player.change : null, outcome:room.phase === 'result' ? player.outcome : null };
    }),
  };
}
function needsCardView(room,player) {
  return room.phase==='playing' && room.rules.squeeze && !player.ai && player.cards.length > (player.viewed || 0);
}
function finishViewing(room,state) {
  if (room.stage === 'CARD_VIEWING') {
    transition(room,'CHECK_POK');
  }
  advance(room,state);
}
function choiceOptions(room,player) {
  if (!player || player.done || room.paused || room.phase!=='playing' || !player.cards.length || needsCardView(room,player)) return {};
  return { draw:drawAllowed(player.cards,room.rules) && room.deck.length>0, stand:!mustDraw(player.cards,room.rules) };
}
function optionsFor(room, id) {
  const allowed = room.stage === 'DEALER_TURN' ? id === room.dealer
    : room.stage === 'PLAYER_TURN' && id !== room.dealer && (room.rules.turnMode === 'parallel' || room.turn === id);
  return allowed ? choiceOptions(room,room.players.find(item=>item.id===id)) : {};
}
function preselectionFor(room,id) {
  if (room.stage!=='PLAYER_TURN' || (id!==room.dealer && (room.rules.turnMode==='parallel' || room.turn===id))) return {};
  const player=room.players.find(item=>item.id===id);
  const options=choiceOptions(room,player);
  return options.draw || options.stand ? {...options,choice:player.queuedChoice || null} : {};
}
function startTurnClock(room) {
  const pending=room.players.filter(player=>!player.done && player.cards.length
    && (room.turn ? player.id===room.turn : player.id!==room.dealer));
  if (pending.length && !pending.some(player=>needsCardView(room,player))) {
    room.deadline=Date.now()+(pending[0].ai ? 650 : room.rules.seconds*1000);
  }
}
function settle(room,state) {
  transition(room,'REVEAL');
  transition(room,'SETTLEMENT');
  const dealer = room.players.find(player => player.id === room.dealer);
  const house = hand(dealer.cards,room.rules.special);
  let dealerDelta=0;
  for (const player of room.players) {
    if (player === dealer || !player.cards.length) continue;
    const own = hand(player.cards,room.rules.special);
    const comparison = compare(own,house,room.rules.tie);
    player.outcome = comparison > 0 ? 'win' : comparison < 0 ? 'lose' : 'tie';
    const difference = player.bet * (comparison > 0 ? own.multiplier : comparison < 0 ? -house.multiplier : 0);
    player.change = room.rules.mode === 'practice' ? 0 : difference;
    dealerDelta-=difference;
    dealer.change -= player.change;
  }
  dealer.outcome = room.players.every(player => player === dealer || !player.cards.length || player.outcome === 'tie') ? 'tie'
    : dealerDelta > 0 ? 'win' : dealerDelta < 0 ? 'lose' : 'tie';
  const settled=new Map();
  for (const player of room.players.filter(item=>item.cards.length && !item.ai)) {
    const id=ownerOf(player);
    if(!settled.has(id)) settled.set(id,[]);
    settled.get(id).push({seatId:player.id,leg:player.leg||1,hand:hand(player.cards,room.rules.special),
      cards:player.cards,choice:player.choice,dealer:player===dealer,change:player.change,outcome:player.outcome});
  }
  for (const [id,hands] of settled) {
    const account=state.accounts[id];
    const change=hands.reduce((sum,item)=>sum+item.change,0);
    account.coins+=change;
    account.history ||= [];
    const outcome=hands.length===1 ? hands[0].outcome : change>0 ? 'win' : change<0 ? 'lose' : 'tie';
    account.history.unshift({...hands[0],hands,roundId:room.roundId,code:room.code,at:Date.now(),change,coins:account.coins,outcome,reason:'settlement'});
    account.history=account.history.slice(0,250);
  }
  syncWallets(room,state);
  room.phase='result';
  transition(room,'ROUND_END');
}
function advance(room,state) {
  const pending=room.players.filter(player=>player.id!==room.dealer && !player.done && player.cards.length);
  const dealer=room.players.find(player=>player.id===room.dealer);
  room.turn=null;
  if (pending.length) {
    room.turn=room.rules.turnMode==='parallel' ? null : pending[0].id;
    transition(room,'PLAYER_TURN');
  } else if (!dealer.done) {
    room.turn=dealer.id;
    transition(room,'DEALER_TURN');
  } else if (room.players.some(player=>needsCardView(room,player))) return transition(room,'CARD_VIEWING');
  else return settle(room,state);
  const current=room.turn && room.players.find(player=>player.id===room.turn);
  if(current?.queuedChoice && optionsFor(room,current.id)[current.queuedChoice]) {
    return finishChoice(room,state,current,current.queuedChoice);
  }
  startTurnClock(room);
}
function finishChoice(room,state,player,choice) {
  player.queuedChoice=null;
  player.choice=choice;
  player.done=true;
  if (choice==='draw') player.cards.push(room.deck.pop());
  if (room.stage==='PLAYER_TURN' && room.rules.turnMode==='parallel') {
    const others=room.players.filter(item=>item.id!==room.dealer && item.cards.length);
    if (others.some(item=>!item.done)) return;
  }
  advance(room,state);
}
function tick(room,state) {
  if (isGao(room)) {
    if (room.phase !== 'playing' || !room.deadline || room.deadline > Date.now()) return false;
    gaoMove(room,{id:room.turn},'gao-fold',{},state,fail);
    room.version++;
    room.touched = Date.now();
    return true;
  }
  if (room.paused || !room.deadline || room.deadline>Date.now()) return false;
  if (room.stage==='CARD_VIEWING' || room.stage==='DRAW_VIEWING') {
    finishViewing(room,state);
  } else {
    const pending=room.players.filter(player=>!player.done && player.cards.length
      && (room.turn ? player.id===room.turn : player.id!==room.dealer));
    for (const player of pending) finishChoice(room,state,player,(mustDraw(player.cards,room.rules) || (player.ai && points(player.cards)<5 && drawAllowed(player.cards,room.rules))) ? 'draw' : 'stand');
  }
  room.version++;
  room.touched=Date.now();
  return true;
}
function setDealer(room, id) {
  room.dealer=id;
  room.dealerRounds=0;
  room.requests=room.requests.filter(item=>item!==id);
}
function prepare(room, rotate = true) {
  transition(room,'NEXT_ROUND');
  const eligible=room.players.filter(item=>primarySeat(item) && (item.coins >= (room.rules.special ? 5 : 3) || room.rules.mode==='practice'));
  if (rotate && room.dealerRounds>=room.rules.tenure && eligible.length>1) {
    transition(room,'DEALER_SELECTION');
    const current=eligible.findIndex(item=>item.id===room.dealer);
    const others=eligible.filter(item=>item.id!==room.dealer);
    const next= room.rules.dealerMode==='rotate' ? eligible[(current+1)%eligible.length]
      : room.rules.dealerMode==='random' ? others[randomInt(others.length)]
      : room.rules.dealerMode==='queue' ? others.find(item=>item.id===room.requests[0]) : null;
    if (next) setDealer(room,next.id);
  }
  const dealer=room.players.find(item=>item.id===room.dealer);
  room.phase='waiting';
  room.paused=false;
  room.deck=[];
  room.turn=null;
  applySeatWishes(room);
  room.limit=room.rules.mode==='practice' ? room.limit : Math.max(1,Math.min(room.limit,Math.floor(dealer.coins/(room.rules.special ? 5 : 3))));
  for (const item of room.players) Object.assign(item,{bet:0,cards:[],ready:false,done:false,change:0,choice:null,queuedChoice:null,outcome:null});
  transition(room,'BETTING');
}
function startRound(room,state) {
  const dealer=room.players.find(item=>item.id===room.dealer);
  const possible=room.players.filter(item=>ownerOf(item)!==ownerOf(dealer) && item.bet>0)
    .sort((a,b)=>(a.lastPlayed||0)-(b.lastPlayed||0));
  const selected=possible.slice(0,room.rules.active-1);
  if (!selected.length) fail('รอเพื่อนลงเหรียญหรือเข้าคิวอย่างน้อย 1 คน');
  const seated=new Set([dealer,...selected].map(item=>item.id));
  const accountIds=new Set([dealer,...selected].map(ownerOf));
  const risk=room.rules.special ? 5 : 3;
  if (room.rules.mode!=='practice') {
    const commitments=new Map();
    for(const item of selected) commitments.set(ownerOf(item),(commitments.get(ownerOf(item))||0)+item.bet*risk);
    if ([...commitments].some(([id,amount])=>amount>state.accounts[id].coins)) fail('เหรียญรวมทุกขาไม่พอ ให้ปรับยอดก่อน',409);
    if (selected.reduce((total,item)=>total+item.bet,0)*risk>dealer.coins) fail('เหรียญเจ้ามือค้ำไม่พอ',409);
  }
  const active=Object.values(state.rooms).some(other=>other!==room && other.phase==='playing'
    && other.players.some(item=>item.cards.length && accountIds.has(ownerOf(item))));
  if (active) fail('มีผู้เล่นกำลังเล่นในอีกห้อง',409);
  room.round++;
  room.roundId=randomBytes(12).toString('hex');
  room.dealerRounds=(room.dealerRounds||0)+1;
  room.phase='playing';
  room.actions={};
  transition(room,'BET_LOCKED');
  transition(room,'SHUFFLING');
  room.deck=makeDeck();
  room.players.sort((a,b)=>a.position-b.position);
  const seats=room.players.filter(item=>seated.has(item.id));
  for (const item of room.players) Object.assign(item,{cards:[],viewed:0,done:!seated.has(item.id),change:0,choice:null,queuedChoice:null,outcome:null});
  transition(room,'DEALING');
  for (let pass=0;pass<2;pass++) for (const item of seats) item.cards.push(room.deck.pop());
  for (const item of seats) {
    item.done=hand(item.cards,room.rules.special).pok;
    item.lastPlayed=room.round;
  }
  const previewDelay=room.rules.animation==='off' ? 50 : room.rules.animation==='fast' ? 2000 : 5000;
  if (room.rules.squeeze) advance(room,state);
  else transition(room,'CARD_VIEWING',room.rules.squeeze ? 0 : previewDelay);
}
function move(room,user,action,data,state) {
  const seatActions=['draw','stand','viewed','preselect','bet','seat','ready'];
  const player=room.players.find(item=>item.id===(seatActions.includes(action) && data.seatId ? data.seatId : user.id));
  if(!player || ownerOf(player)!==user.id) fail('ควบคุมได้เฉพาะขาของคุณ',403);
  const dealer=room.players.find(item=>item.id===room.dealer);
  const host=room.host===user.id;
  if (typeof data?.actionId!=='string' || !/^[a-zA-Z0-9-]{12,64}$/.test(data.actionId)) fail('รหัสคำสั่งไม่ถูกต้อง');
  if (room.actions[data.actionId]?.user === user.id) return;
  if (data.roundId!==room.roundId || data.version!==room.version) {
    if (!(data.roundId===room.roundId && ['viewed','draw','stand','preselect','seat','legs'].includes(action))) fail('สถานะโต๊ะเปลี่ยนแล้ว ลองอีกครั้ง',409);
  }
  const risk=room.rules.special ? 5 : 3;
  if (action==='seat') {
    const position=data.position;
    if(!Number.isInteger(position) || position<1 || position>room.rules.seats) fail('เลือกหมายเลขที่นั่งให้ถูกต้อง');
    const occupant=room.players.find(item=>item.position===position);
    if(occupant && ownerOf(occupant)!==user.id) fail('ที่นั่งนี้มีคนอยู่แล้ว',409);
    if(occupant) occupant.position=player.position;
    player.position=position;
  } else if (action==='legs') {
    const count=data.count;
    if(!Number.isInteger(count) || count<1 || count>3) fail('เลือกได้ 1 ถึง 3 ขา');
    const own=ownedSeats(room,user.id);
    if(plannedSeats(room)-(room.seatWishes[user.id] || own.length)+count>room.rules.seats
      || (room.phase==='waiting' && room.players.length-own.length+count>room.rules.seats)) fail('ที่นั่งว่างไม่พอ',409);
    if(room.phase==='waiting') resizeSeats(room,user.id,count);
    else if(count===own.length) delete room.seatWishes[user.id];
    else room.seatWishes[user.id]=count;
  } else if (action==='chat') {
    if (!room.rules.chat) fail('โต๊ะนี้ปิดแชต',403);
    if (player.lastMessage && Date.now()-player.lastMessage<1000) fail('รอสักครู่ก่อนส่งข้อความอีกครั้ง',429);
    const text=typeof data.text==='string' ? data.text.trim().slice(0,250) : '';
    if (!text) fail('พิมพ์ข้อความก่อนส่ง');
    room.chat.push({id:data.actionId, sender:player.name, user:player.id, text, at:Date.now()});
    room.chat=room.chat.slice(-75);
    player.lastMessage=Date.now();
  } else if (action==='pause') {
    if (!host && player!==dealer) fail('เฉพาะเจ้าของห้องหรือเจ้ามือ',403);
    if (room.paused) {
      const resume=room.paused;
      room.paused=null;
      transition(room,resume.stage,resume.remaining);
    } else {
      room.paused={stage:room.stage,remaining:room.deadline ? Math.max(1,room.deadline-Date.now()) : 0};
      transition(room,'PAUSED');
    }
  } else if (action==='reset') {
    if ((!host && player!==dealer) || room.phase!=='playing') fail('ยกเลิกรอบไม่ได้',403);
    prepare(room,false);
  } else if (room.paused) fail('พักเกมอยู่',409);
  else if (action==='viewed') {
    if (data.count!==player.cards.length || !needsCardView(room,player)) return;
    player.viewed=data.count;
    if (room.stage==='CARD_VIEWING' && !room.players.some(item=>needsCardView(room,item))) finishViewing(room,state);
    if (room.stage==='DRAW_VIEWING' && !room.players.some(item=>item.cards.length===3 && needsCardView(room,item))) finishViewing(room,state);
    if (!room.deadline && ['PLAYER_TURN','DEALER_TURN'].includes(room.stage)) startTurnClock(room);
  } else if (action==='preselect') {
    const options=preselectionFor(room,player.id);
    const choice=data.choice;
    if ((!options.draw && !options.stand) || (choice!==null && (!['draw','stand'].includes(choice) || !options[choice]))) {
      fail('ตั้งล่วงหน้าไม่ได้ในจังหวะนี้',409);
    }
    player.queuedChoice=choice;
  } else if (action==='draw' || action==='stand') {
    if ((room.deadline && room.deadline<=Date.now()) || !optionsFor(room,player.id)[action]) fail('ตอนนี้ใช้คำสั่งนี้ไม่ได้',409);
    finishChoice(room,state,player,action);
  } else {
    if (room.phase==='playing') fail('รอให้จบรอบก่อน',409);
    if (action==='settings') {
      if (!host) fail('เฉพาะเจ้าของห้อง',403);
      if (Math.max(room.players.length,plannedSeats(room))>data.rules?.seats) fail('จำนวนที่นั่งน้อยกว่าขาที่จองไว้');
      room.rules=rulesFrom(room.ai ? {...data.rules,mode:'practice',dealerMode:'fixed'} : data.rules);
      prepare(room,false);
    } else if (action==='request') {
      if(room.ai) fail('โต๊ะฝึกมีเจ้ามือ AI อยู่แล้ว');
      if (player===dealer) fail('คุณเป็นเจ้ามืออยู่แล้ว');
      room.requests=room.requests.includes(user.id) ? room.requests.filter(id=>id!==user.id) : [...room.requests,user.id];
    } else if (action==='dealer' || action==='host' || action==='kick') {
      if (!host && (action!=='dealer' || dealer!==player)) fail('ไม่มีสิทธิ์เปลี่ยนโต๊ะ',403);
      const next=room.players.find(item=>item.id===data.playerId && primarySeat(item) && !item.ai);
      if (!next) fail('ไม่พบผู้เล่น');
      if (action==='dealer') {
        if(room.ai) fail('โต๊ะฝึกมีเจ้ามือ AI อยู่แล้ว');
        if (next.coins<risk && room.rules.mode!=='practice') fail('ผู้เล่นมีเหรียญไม่พอเป็นเจ้ามือ');
        setDealer(room,next.id);
        prepare(room,false);
      } else if (action==='host') room.host=next.id;
      else {
        if (next.id===room.host || next.id===room.dealer) fail('ส่งต่อเจ้ามือหรือเจ้าของห้องก่อน');
        room.players=room.players.filter(item=>ownerOf(item)!==next.id);
        delete room.seatWishes[next.id];
        room.requests=room.requests.filter(id=>id!==next.id);
      }
    } else if (action==='ready') {
      if(ownerOf(player)===ownerOf(dealer)) fail('ขาเจ้ามือไม่ต้องกดพร้อม',409);
      player.ready=!player.ready;
      transition(room,player.ready?'READY':'BETTING');
      maybeAutoStart(room,state,dealer);
    } else if (action==='bet') {
      if (room.phase!=='waiting' || ownerOf(player)===ownerOf(dealer)) fail('ยังลงเหรียญไม่ได้',409);
      const amount=data.amount;
      if (!Number.isSafeInteger(amount) || amount<0 || amount>room.limit) fail('เกินลิมิตต่อมือ');
      const otherBets=ownedSeats(room,user.id).filter(item=>item!==player).reduce((sum,item)=>sum+item.bet,0);
      if (room.rules.mode!=='practice' && (amount+otherBets)*risk>player.coins) fail('เหรียญรวมทุกขาไม่พอเผื่อจำนวนเด้ง');
      player.bet=amount;
      player.ready=amount>0;
      transition(room,'BETTING');
      maybeAutoStart(room,state,dealer);
    } else {
      if (player!==dealer && !(host && (action==='start' || (room.ai && action==='prepare')))) fail('เฉพาะเจ้ามือ',403);
      if (action==='prepare') {
        if (room.phase!=='result') fail('โต๊ะกำลังรอแจกไพ่',409);
        prepare(room);
      } else if (action==='limit') {
        if (room.phase!=='waiting') fail('เปิดรับเหรียญรอบใหม่ก่อน',409);
        const amount=data.amount;
        const cap=room.rules.mode==='practice' ? 10000 : Math.floor(dealer.coins/risk);
        if (!Number.isSafeInteger(amount) || amount<1 || amount>cap) fail('ลิมิตต้องอยู่ระหว่าง 1 ถึง '+cap+' เหรียญ');
        if (room.players.some(item=>item.bet>amount)) fail('ให้ผู้เล่นปรับยอดก่อนลดลิมิต');
        room.limit=amount;
      } else if (action==='start') {
        if (room.phase!=='waiting') fail('เปิดรับเหรียญรอบใหม่ก่อน',409);
        startRound(room,state);
      }
    }
  }
  room.actions[data.actionId]={user:user.id,type:action,at:Date.now()};
  const ids=Object.keys(room.actions);
  if (ids.length>256) delete room.actions[ids[0]];
  room.version++;
}
function maybeAutoStart(room,state,dealer) {
  if(!room.rules.autoStart) return;
  const bettors=room.players.filter(item=>ownerOf(item)!==ownerOf(dealer));
  if (bettors.every(item=>item.ready) && bettors.some(item=>item.bet>0)) startRound(room,state);
}
function currentAccount(state,session) {
  const account=session && state.accounts[session.id];
  return account?.session && account.session===session.token && (!account.sessionExpires || account.sessionExpires>Date.now()) ? account : null;
}
const connections=new Map();
const requestBuckets=new Map();
function allowRequest(key,limit) {
  const second=Math.floor(Date.now()/1000);
  const current=requestBuckets.get(key);
  if (current?.second===second) return ++current.uses<=limit;
  if(requestBuckets.size>=2000) for(const [item,bucket] of requestBuckets) if(bucket.second!==second) requestBuckets.delete(item);
  if(requestBuckets.size>=4000) return false;
  requestBuckets.set(key,{second,uses:1});
  return true;
}
function clientAddress(req){
  return process.env.RENDER==='true' ? (req.headers['x-forwarded-for']||'').split(',').at(-1).trim()||req.socket.remoteAddress : req.socket.remoteAddress;
}
function online(id) {
  return [...connections.values()].some(client=>client.user===id && client.socket.readyState===1);
}
const due=new Map(Object.values((await readState()).rooms).filter(room=>room.deadline).map(room=>[room.code,room.deadline]));
function notify(code,version,deadline) {
  if (deadline) due.set(code,deadline); else due.delete(code);
  for (const client of connections.values()) if (client.code===code && client.socket.readyState===1) {
    client.socket.send(JSON.stringify({version}));
  }
}
const server = createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy','same-origin');
  res.setHeader('Content-Security-Policy', "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  const path = (req.url || '').split('?')[0];
  try {
    if (req.method === 'GET' && assets.has(path)) {
      const [body, type] = assets.get(path);
      res.writeHead(200, { 'Content-Type': type + '; charset=utf-8', 'Cache-Control': 'no-cache' });
      return res.end(body);
    }
    if (req.method === 'GET' && path === '/health') return send(res, { ok: true });
    if (!allowRequest(req.method+':'+clientAddress(req),req.method==='GET'?160:80)) fail('มีคำขอมากเกินไป ลองใหม่อีกครั้ง',429);
    const session = profile(req);
    const secure = process.env.RENDER === 'true' ? '; Secure' : '';
    if (req.method === 'POST' && /^\/api\/(register|login)$/.test(path)) {
      const account = await authenticate(req, path, await input(req));
      const body = Buffer.from(JSON.stringify({ id: account.id, token:account.session })).toString('base64url');
      res.setHeader('Set-Cookie', 'pok_session=' + body + '.' + sign(body) + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000' + secure);
      return send(res, publicProfile(account));
    }
    if (req.method === 'POST' && path === '/api/logout') {
      await input(req);
      if (session) await updateState(state => { const account=currentAccount(state,session); if (account) delete account.session; });
      res.setHeader('Set-Cookie', 'pok_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0' + secure);
      return send(res, { name: '' });
    }
    if (path === '/api/profile' && req.method === 'GET') {
      const account = session && currentAccount(await readState(),session);
      return send(res, publicProfile(account));
    }
    if (!session) fail('เข้าสู่ระบบก่อนเข้าห้อง', 401);
    if (path === '/api/loans' && ['GET','POST'].includes(req.method)) {
      const loanView = account => ({ coins:account.coins, debt:account.loanDebt || 0, limit:500,
        history:(account.loanHistory || []).slice(-50).reverse() });
      if (req.method === 'GET') {
        const account = currentAccount(await readState(),session);
        if (!account) fail('กรุณาเข้าสู่ระบบ',401);
        return send(res,loanView(account));
      }
      const { action, amount, requestId } = await input(req);
      if (!['borrow','repay'].includes(action) || !Number.isSafeInteger(amount) || amount < 1 || amount > 500
          || typeof requestId !== 'string' || !/^[0-9a-f-]{36}$/.test(requestId)) fail('ข้อมูลรายการกู้หรือคืนเหรียญไม่ถูกต้อง');
      const result = await updateState(state => {
        const account = currentAccount(state,session);
        if (!account) fail('กรุณาเข้าสู่ระบบ',401);
        const previous = account.loanHistory?.find(entry => entry.id === requestId);
        if (previous) {
          if (previous.action !== action || previous.amount !== amount) fail('รหัสรายการถูกใช้แล้ว',409);
          return loanView(account);
        }
        const debt = account.loanDebt || 0;
        if (action === 'borrow' && debt + amount > 500) fail('ยอดค้างรวมเกินวงเงิน 500 เหรียญ',409);
        if (action === 'repay') {
          if (amount > debt || amount > account.coins) fail('ยอดคืนเกินหนี้ค้างหรือเหรียญที่มี',409);
          if (Object.values(state.rooms).some(room => room.phase === 'playing'
              && room.players.some(player => ownerOf(player) === account.id && player.cards.length)
              && room.rules?.mode !== 'practice')) fail('รอให้รอบที่กำลังเล่นจบก่อนคืนเหรียญ',409);
        }
        const change = action === 'borrow' ? amount : -amount;
        account.coins += change;
        account.loanDebt = debt + change;
        account.loanHistory ||= [];
        account.loanHistory.push({id:requestId,action,amount,at:Date.now(),coins:account.coins,debt:account.loanDebt});
        return loanView(account);
      });
      return send(res,result);
    }
    if (path === '/api/history' && req.method === 'GET') {
      const user=currentAccount(await readState(),session);
      if (!user) fail('กรุณาเข้าสู่ระบบ',401);
      return send(res,{history:user.history||[]});
    }
    if (path === '/api/lobby' && req.method === 'GET') {
      const state=await readState();
      const user=currentAccount(state,session);
      if (!user) fail('กรุณาเข้าสู่ระบบ',401);
      return send(res,{ rooms:Object.values(state.rooms).filter(room=>room.rules?.visibility==='public' && Date.now()-room.touched<roomLifetime)
        .map(room=>({code:room.code,name:room.rules.name,count:room.players.length,capacity:room.rules.seats,locked:Boolean(room.lock)})),
        friends:(user.friends||[]).map(id=>state.accounts[id]).filter(Boolean).map(friend=>({
          name:friend.name, display:friend.display||friend.name, online:online(friend.id), invite:user.invites?.[friend.id]||null,
        })),
      });
    }
    if (['/api/settings','/api/friend','/api/invite'].includes(path) && req.method==='POST') {
      const data=await input(req);
      const state=await readState();
      const user=currentAccount(state,session);
      if (!user) fail('กรุณาเข้าสู่ระบบ',401);
      let passwordHash;
      if (path==='/api/settings' && data.password) {
        if (typeof data.password!=='string' || data.password.length<8 || Buffer.byteLength(data.password)>72) fail('รหัสผ่านใหม่ต้องมีอย่างน้อย 8 ตัวอักษร และไม่เกิน 72 ไบต์');
        if (typeof data.current!=='string' || !await bcrypt.compare(data.current,user.bcrypt)) fail('รหัสผ่านเดิมไม่ถูกต้อง',403);
        passwordHash=await bcrypt.hash(data.password,11);
      }
      return send(res,await updateState(draft=>{
        const account=currentAccount(draft,session);
        if (!account) fail('กรุณาเข้าสู่ระบบ',401);
        if (path==='/api/settings') {
          if (typeof data.display==='string' && data.display.trim()) account.display=data.display.trim().normalize('NFC').slice(0,24);
          if (['♠','♥','♦','♣','★','●'].includes(data.avatar)) account.avatar=data.avatar;
          if (passwordHash) {
            if (account.bcrypt!==user.bcrypt) fail('รหัสผ่านมีการเปลี่ยนแล้ว',409);
            account.bcrypt=passwordHash;
          }
        } else {
          const key='u:'+String(data.name||'').trim().normalize('NFC').toLowerCase();
          const target=draft.accounts[key];
          if (!target || target===account) fail('ไม่พบบัญชีเพื่อน',404);
          account.friends ||= [];
          if (path==='/api/friend') account.friends=account.friends.includes(key) ? account.friends.filter(item=>item!==key) : [...account.friends.slice(0,99),key];
          else {
            const room=draft.rooms[data.code];
            if (!account.friends.includes(key) || !room?.players.some(item=>item.id===account.id)) fail('ส่งคำเชิญไม่ได้',403);
            target.invites ||= {};
            target.invites[account.id]=room.code;
            target.friends ||= [];
            if (!target.friends.includes(account.id)) target.friends.push(account.id);
          }
        }
        return publicProfile(account);
      }));
    }
    if (req.method === 'POST' && path === '/api/rooms') {
      const data=await input(req);
      const result = await updateState(state => {
        expireRooms(state);
        const user = currentAccount(state,session);
        if (!user) fail('เข้าสู่ระบบใหม่ก่อนเข้าห้อง', 401);
        if (Object.keys(state.rooms).length >= 500) fail('ห้องเต็มชั่วคราว ลองใหม่อีกครั้ง', 503);
        let code;
        do { code = randomInt(100000, 1000000).toString(); } while (state.rooms[code]);
        const room = { code, instanceId:randomBytes(12).toString('hex'), round: 0, phase: 'waiting', host: user.id, dealer: user.id, limit: 10, requests: [], players: [], touched: Date.now() };
        room.rules=rulesFrom(data?.rules);
        if (['gao2','gao3'].includes(data?.game) && !data.ai) {
          room.game = data.game;
          room.rules = rulesFrom({...room.rules,mode:'normal',seats:17,active:17,seconds:30});
        }
        room.lock=typeof data?.password==='string' && data.password.length ? sign('room:'+code+':'+data.password.slice(0,64)) : null;
        normalize(room);
        addPlayer(room, user);
        if(data?.ai===true){
          room.ai=true;
          room.rules=rulesFrom({...room.rules,mode:'practice',dealerMode:'fixed',active:4});
          const bot={id:'ai:'+room.code,name:'เจ้ามือ AI',avatar:'♣',coins:0,bet:0,cards:[],done:false,ready:true,ai:true};
          room.players.push(bot);
          room.dealer=bot.id;
        }
        state.rooms[code] = room;
        return view(room, user.id);
      });
      return send(res, result, 201);
    }
    const route = path.match(/^\/api\/rooms\/(\d{6})(?:\/(join|draw|stand|viewed|preselect|seat|legs|start|reset|limit|bet|request|dealer|prepare|settings|ready|chat|pause|host|kick|effect|qr|gao-call|gao-fold|gao-raise))?$/);
    if (!route) fail('ไม่พบหน้านี้', 404);
    const [, code, action] = route;
    function access(state) {
      const user = currentAccount(state,session);
      if (!user) fail('เข้าสู่ระบบใหม่ก่อนเข้าห้อง', 401);
      const room = state.rooms[code];
      if (!room || room.touched < Date.now() - roomLifetime) fail('ไม่พบห้องนี้ ลองเช็กรหัสหรือสร้างห้องใหม่', 404);
      if (action !== 'join' && !room.players.some(player => player.id === user.id)) fail('กดเข้าห้องก่อน', 403);
      return { user, room };
    }
    if (req.method==='GET' && action==='qr') {
      access(await readState());
      const url=new URL('/?room='+code,process.env.RENDER_EXTERNAL_URL || 'http://'+req.headers.host);
      const image=await QRCode.toBuffer(url.href,{width:220});
      res.writeHead(200,{'Content-Type':'image/png','Cache-Control':'no-store'});
      return res.end(image);
    }
    if (req.method === 'GET' && !action) {
      const state = await readState();
      const { user, room } = access(state);
      return send(res, view({ ...room, players: room.players.map(player => ({
        ...player, name:state.accounts[ownerOf(player)]?.display||player.name, avatar:state.accounts[ownerOf(player)]?.avatar||player.avatar, coins:state.accounts[ownerOf(player)]?.coins ?? player.coins,
      })) }, user.id));
    }
    if (req.method !== 'POST' || !action) fail('คำสั่งไม่ถูกต้อง', 405);
    const data = await input(req);
    if (action==='effect') {
      const {user,room}=access(await readState());
      const target=room.players.find(player=>player.id===data.target && ownerOf(player)!==user.id);
      if (!target || !effectKinds.has(data.kind)) fail('เลือกเพื่อนและเอฟเฟกต์บนโต๊ะก่อน');
      const recent=recentEffects(code);
      if (recent.some(effect=>effect.from===user.id && effect.at>Date.now()-2200)) fail('เว้นจังหวะก่อนส่งเอฟเฟกต์อีกครั้ง',429);
      const effect={id:randomBytes(10).toString('hex'),kind:data.kind,from:user.id,to:target.id,at:Date.now()};
      effects.set(code,[...recent.slice(-79),effect]);
      const message=JSON.stringify({effect});
      for (const entry of connections.values()) {
        if (entry.code===code && entry.socket.readyState===1 && room.players.some(player=>player.id===entry.user)) entry.socket.send(message);
      }
      return send(res,effect);
    }
    const result = await updateState(state => {
      expireRooms(state);
      const { user, room } = access(state);
      normalize(room);
      syncWallets(room,state);
      if (action==='join') {
        const member=room.players.some(item=>item.id===user.id);
        if(!member && room.ai) fail('โต๊ะนี้ใช้สำหรับฝึกคนเดียว',403);
        if (!member && room.lock && sign('room:'+code+':'+String(data.password||'').slice(0,64))!==room.lock) fail('ใส่รหัสผ่านห้องให้ถูกต้อง',403);
        addPlayer(room,user);
        if (!member) room.version++;
      } else if (isGao(room)) {
        if (!['start','viewed','gao-call','gao-fold','gao-raise'].includes(action)) fail('คำสั่งนี้ใช้กับห้องเก้าเกไม่ได้',409);
        if (typeof data.actionId !== 'string' || !/^[a-zA-Z0-9-]{12,64}$/.test(data.actionId)) fail('รหัสคำสั่งไม่ถูกต้อง');
        if (!Object.hasOwn(room.actions,data.actionId)) {
          if (data.roundId !== room.roundId || (action !== 'viewed' && data.version !== room.version)) fail('สถานะโต๊ะเปลี่ยนแล้ว ลองอีกครั้ง',409);
          gaoMove(room,user,action,data,state,fail);
          room.actions[data.actionId] = {user:user.id,type:action,at:Date.now()};
          const ids = Object.keys(room.actions);
          if (ids.length > 256) delete room.actions[ids[0]];
          room.version++;
        } else if (room.actions[data.actionId].user !== user.id) fail('รหัสคำสั่งถูกใช้แล้ว',409);
      } else {
        move(room,user,action,data,state);
      }
      room.touched = Date.now();
      return view(room, user.id);
    });
    notify(code,result.version,result.deadline);
    return send(res, result);
  } catch (error) {
    if (!error.status) console.error(error);
    if (!res.destroyed) send(res, { error: error.status ? error.message : 'เซิร์ฟเวอร์ขัดข้อง ลองอีกครั้ง' }, error.status || 500);
  }
});

const sockets=new WebSocketServer({noServer:true,maxPayload:512});
server.on('upgrade',async (req,socket,head)=>{
  socket.on('error',()=>{});
  try {
    const match=req.url?.match(/^\/live\/(\d{6})$/);
    const origin=req.headers.origin && new URL(req.headers.origin);
    if (!allowRequest('ws:'+clientAddress(req),50)) return socket.destroy();
    if (!match || !origin || origin.host!==req.headers.host) return socket.destroy();
    const state=await readState();
    const user=currentAccount(state,profile(req));
    const room=state.rooms[match[1]];
    if (!user || !room?.players.some(item=>item.id===user.id)) return socket.destroy();
    sockets.handleUpgrade(req,socket,head,client=>{
      const key=user.id;
      connections.get(key)?.socket.close(1000,'replaced');
      connections.set(key,{socket:client,user:key,code:room.code,alive:true});
      client.on('error',()=>{});
      client.on('message',()=>client.close(1008,'receive only'));
      client.on('pong',()=>{ const entry=connections.get(key); if(entry?.socket===client) entry.alive=true; });
      client.on('close',()=>{ if(connections.get(key)?.socket===client) connections.delete(key); });
      client.send(JSON.stringify({version:room.version}));
    });
  } catch { socket.destroy(); }
});
setInterval(()=>{
  for (const entry of connections.values()) {
    if (!entry.alive) entry.socket.terminate();
    else { entry.alive=false; entry.socket.ping(); }
  }
},30000).unref();
let ticking=false;
setInterval(async ()=>{
  if (ticking) return;
  ticking=true;
  try {
    const clock=Date.now();
    if (![...due.values()].some(deadline=>deadline<=clock)) return;
    const updates=await updateState(draft=>{
      expireRooms(draft);
      const result=[];
      for (const room of Object.values(draft.rooms)) if (tick(normalize(room),draft)) result.push([room.code,room.version,room.deadline]);
      return result;
    });
    for (const [code,deadline] of due) if (deadline<=clock) due.delete(code);
    for (const [code,version,deadline] of updates) notify(code,version,deadline);
  } catch (error) { console.error(JSON.stringify({event:'clock_error',code:error.code||'internal'})); }
  finally { ticking=false; }
},750).unref();
server.listen(Number(process.env.PORT || 3000),'0.0.0.0');
