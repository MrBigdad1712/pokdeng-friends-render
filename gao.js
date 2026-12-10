import { randomUUID } from 'node:crypto';
import { makeDeck, points } from './game.js';

export const isGao = room => ['gao2','gao3'].includes(room.game);
const live = room => room.players.filter(player => player.cards.length && !player.folded);
export const gaoViewing = (room, player) => Boolean(room.gao?.peel && room.phase === 'playing'
  && !player.folded && player.cards.length > (player.viewed || 0));
const suit = card => 'CDHS'.indexOf(card.suit);

export function gaoHand(cards) {
  const ranks = cards.map(card => card.rank).sort((a,b) => a-b);
  const top = [...cards].sort((a,b) => (b.rank === 1 ? 14 : b.rank) - (a.rank === 1 ? 14 : a.rank) || suit(b)-suit(a))[0];
  const sameSuit = cards.every(card => card.suit === cards[0].suit);
  const score = points(cards);
  const triple = ranks[0] === ranks[2];
  const straight = ranks[1] === ranks[0]+1 && ranks[2] === ranks[1]+1;
  const face = ranks.join(',') === '11,12,13';
  if (triple) return { label:'ตอง', order:[5,ranks[0] === 3 ? 15 : ranks[0] === 1 ? 14 : ranks[0]] };
  if (straight && sameSuit) return { label:'เรียงสี', order:[4,ranks[2],suit(cards[0])] };
  if (face) return { label:'เซียน', order:[3,suit(top)] };
  if (straight) return { label:'เรียง', order:[2,ranks[2],suit(cards.find(card => card.rank === ranks[2]))] };
  if (sameSuit) return { label:'สี', order:[1,top.rank === 1 ? 14 : top.rank,suit(top)] };
  return { label:score ? score+' แต้ม' : 'บอด', order:[0,score,top.rank === 1 ? 14 : top.rank,suit(top)] };
}

function compareHands(a,b) {
  const left = gaoHand(a.cards).order;
  const right = gaoHand(b.cards).order;
  for (const [index,value] of left.entries()) {
    if (value !== right[index]) return value - right[index];
  }
  return 0;
}

export function gaoOptions(room, id, coins) {
  const player = room.players.find(item => item.id === id);
  if (room.phase !== 'playing' || room.turn !== id || !player || gaoViewing(room,player)) return null;
  const call = room.gao.price - player.streetBet;
  const max = Math.min(room.gao.raiseLimit - room.gao.raised, coins - player.bet - call);
  return { call, canCall:coins >= player.bet + call, min:room.gao.minRaise,
    max:room.gao.raises < room.gao.raiseCount ? Math.max(0,max) : 0 };
}

function nextTurn(room, after, pending) {
  const ordered = room.players;
  const index = ordered.findIndex(player => player.id === after);
  const next = [...ordered.slice(index+1),...ordered.slice(0,index+1)].find(player => pending.includes(player.id));
  room.turn = next.id;
  room.deadline = gaoViewing(room,next) ? 0 : Date.now() + room.rules.seconds*1000;
}

function openStreet(room, street) {
  room.gao.street = street;
  room.gao.price = 0;
  room.gao.raises = 0;
  room.gao.raised = 0;
  room.gao.minRaise = room.gao.ante;
  for (const player of room.players) player.streetBet = 0;
  room.gao.pending = live(room).map(player => player.id);
  room.stage = street === 1 && room.game === 'gao2' ? 'GAO_TWO' : 'GAO_THREE';
  nextTurn(room,room.dealer,room.gao.pending);
}

function finish(room, state) {
  const players = room.players.filter(player => player.cards.length);
  const contenders = live(room);
  const winner = contenders.length === 1 ? contenders[0] : [...contenders].sort((a,b) => compareHands(b,a))[0];
  const pot = players.reduce((sum,player) => sum+player.bet,0);
  for (const player of players) {
    const account = state.accounts[player.id];
    const change = (player === winner ? pot : 0) - player.bet;
    const outcome = player === winner ? 'win' : 'lose';
    Object.assign(player,{change,outcome});
    account.coins += change;
    player.coins = account.coins;
    account.history = [{ game:room.game, roundId:room.roundId, code:room.code, at:Date.now(), change,
      coins:account.coins, outcome, reason:'settlement', cards:player.cards,
      hand:player.cards.length === 3 ? gaoHand(player.cards) : null,
    },...(account.history || [])].slice(0,250);
  }
  room.gao.winner = winner.id;
  room.gao.pending = [];
  Object.assign(room,{phase:'result',stage:'ROUND_END',deadline:0,turn:null,deck:[]});
}

export function gaoMove(room, user, action, data, state, fail) {
  if (action === 'start') {
    if (room.host !== user.id) fail('เฉพาะเจ้าของห้องที่เริ่มตาได้',403);
    if (room.phase === 'playing') fail('รอให้ตานี้จบก่อน',409);
    const {ante,raiseLimit,raiseCount} = data;
    if (!Number.isSafeInteger(ante) || ante < 1 || ante > 1000
        || !Number.isSafeInteger(raiseLimit) || raiseLimit < ante || raiseLimit > 10000
        || !Number.isSafeInteger(raiseCount) || raiseCount < 1 || raiseCount > 10) fail('ตั้งค่าต๋งและลิมิตเกให้ถูกต้อง');
    const occupied = new Set(Object.values(state.rooms).filter(other => other !== room && other.phase === 'playing')
      .flatMap(other => other.players.filter(player => player.cards.length).map(player => player.owner || player.id)));
    const participants = room.players.filter(player => player.coins >= ante && !occupied.has(player.id)).slice(0,17);
    if (participants.length < 2) fail('ต้องมีผู้เล่นว่างที่มีเหรียญพออย่างน้อย 2 คน',409);
    room.dealer = room.gao?.winner || participants[0].id;
    room.deck = makeDeck();
    room.round++;
    Object.assign(room,{roundId:randomUUID(),phase:'playing',gao:{ante,raiseLimit,raiseCount,peel:true}});
    for (const player of room.players) Object.assign(player,{cards:[],viewed:0,bet:0,folded:false,change:0,outcome:null});
    const cards = room.game === 'gao2' ? 2 : 3;
    for (let index=0; index<cards; index++) for (const player of participants) player.cards.push(room.deck.pop());
    for (const player of participants) player.bet = ante;
    openStreet(room,1);
    return;
  }
  const player = room.players.find(item => item.id === user.id);
  if (action === 'viewed') {
    if (!gaoViewing(room,player) || data.count !== player.cards.length) fail('ชุดไพ่เปลี่ยนแล้ว',409);
    player.viewed = data.count;
    if (room.turn === user.id) room.deadline = Date.now() + room.rules.seconds*1000;
    return;
  }
  if (room.turn !== user.id || room.phase !== 'playing') fail('ยังไม่ถึงตาคุณ',409);
  const options = gaoOptions(room,user.id,state.accounts[user.id].coins);
  if (!options) fail('เปิดไพ่ของคุณก่อน',409);
  room.gao.pending = room.gao.pending.filter(id => id !== user.id);
  if (action === 'gao-fold') player.folded = true;
  else if (action === 'gao-call' && options.canCall) player.bet += options.call;
  else if (action === 'gao-raise' && Number.isSafeInteger(data.amount) && data.amount >= options.min && data.amount <= options.max) {
    player.bet += options.call + data.amount;
    room.gao.price += data.amount;
    room.gao.raised += data.amount;
    room.gao.raises++;
    room.gao.minRaise = data.amount;
    room.gao.pending = live(room).filter(item => item !== player).map(item => item.id);
  } else fail('เหรียญไม่พอ หรือคำสั่งเกเกินลิมิต',409);
  if (!player.folded) player.streetBet = room.gao.price;

  if (live(room).length === 1) finish(room,state);
  else if (room.gao.pending.length) nextTurn(room,user.id,room.gao.pending);
  else if (room.game === 'gao2' && room.gao.street === 1) {
    for (const contender of live(room)) contender.cards.push(room.deck.pop());
    openStreet(room,2);
  } else finish(room,state);
}
