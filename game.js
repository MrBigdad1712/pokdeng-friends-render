import { randomInt } from 'node:crypto';

export function makeDeck() {
  const cards = [...'SHDC'].flatMap(suit => Array.from({ length: 13 }, (_, index) => ({
    id: suit + (index + 1), suit, rank: index + 1,
  })));
  for (let index = cards.length - 1; index > 0; index--) {
    const other = randomInt(index + 1);
    [cards[index], cards[other]] = [cards[other], cards[index]];
  }
  return cards;
}
export function points(cards) {
  return cards.reduce((total, card) => total + (card.rank >= 10 ? 0 : card.rank), 0) % 10;
}
const names = { pok9:'ป๊อก 9', pok8:'ป๊อก 8', triple:'ตอง', straightFlush:'เรียงสี', straight:'เรียง', face:'เซียน', normal:'ไพ่ธรรมดา' };
export function hand(cards, special = true) {
  const score = points(cards);
  const ranks = cards.map(card => card.rank).sort((a, b) => a - b);
  const sameRank = ranks.every(rank => rank === ranks[0]);
  const sameSuit = cards.every(card => card.suit === cards[0].suit);
  const result = (type, strength, value, multiplier) => ({ points: score, type, label: names[type], strength, value, multiplier, pok: type === 'pok8' || type === 'pok9' });
  const ordinaryMultiplier = sameSuit || (cards.length === 2 && sameRank) ? cards.length : 1;
  if (cards.length === 2 && score >= 8) return result(score === 9 ? 'pok9' : 'pok8', score === 9 ? 6 : 5, score, ordinaryMultiplier);
  if (special && cards.length === 3) {
    if (sameRank) return result('triple', 4, ranks[0], 5);
    const aceHigh = ranks.join(',') === '1,12,13';
    const consecutive = ranks[1] === ranks[0] + 1 && ranks[2] === ranks[1] + 1;
    if (aceHigh || consecutive) return result(sameSuit ? 'straightFlush' : 'straight', sameSuit ? 3 : 2, aceHigh ? 14 : ranks[2], sameSuit ? 5 : 3);
    if (ranks.every(rank => rank >= 11)) return result('face', 1, score, 3);
  }
  return result('normal', 0, score, ordinaryMultiplier);
}
export function compare(own, dealer, tie = 'push') {
  return own.strength - dealer.strength || own.value - dealer.value || (tie === 'dealer' ? -1 : 0);
}
export const defaultRules = Object.freeze({
  name: 'โต๊ะวงป๊อก', seats: 20, active: 17, dealerMode: 'manual', tenure: 1,
  seconds: 15, turnMode: 'sequential', minDraw: 0, maxDraw: 7, forceBelow: 0,
  special: true, tie: 'push', spectators: true, chat: true, squeeze: true, autoStart: false,
  mode: 'normal', visibility: 'private', animation: 'normal',
});
export function rulesFrom(input) {
  const value = { ...defaultRules };
  if (typeof input?.name === 'string' && input.name.trim()) value.name = input.name.trim().slice(0, 48);
  const ranges = { seats:[2,20], active:[2,17], tenure:[1,20], minDraw:[0,7], maxDraw:[0,7], forceBelow:[0,8] };
  for (const [key, [min,max]] of Object.entries(ranges)) {
    if (Number.isInteger(input?.[key]) && input[key] >= min && input[key] <= max) value[key] = input[key];
  }
  const enums = { seconds:[5,10,15,20,30], dealerMode:['manual','fixed','rotate','random','queue'], turnMode:['sequential','parallel'], tie:['push','dealer'], mode:['normal','fast','practice'], visibility:['private','public'], animation:['normal','fast','off'] };
  for (const [key, options] of Object.entries(enums)) if (options.includes(input?.[key])) value[key] = input[key];
  for (const key of ['special','spectators','chat','squeeze','autoStart']) if (typeof input?.[key] === 'boolean') value[key] = input[key];
  if(value.mode==='fast'){value.seconds=Math.min(10,value.seconds);if(value.animation==='normal')value.animation='fast';}
  value.active = Math.min(value.active, value.seats);
  value.maxDraw = Math.max(value.minDraw, value.maxDraw);
  return value;
}
export function drawAllowed(cards, rules) {
  const score = points(cards);
  return cards.length === 2 && score >= rules.minDraw && score <= rules.maxDraw && score < 8;
}
export function mustDraw(cards, rules) {
  return drawAllowed(cards, rules) && points(cards) < rules.forceBelow;
}
