import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gaoHand } from '../gao.js';
import { compare, drawAllowed, hand, makeDeck, mustDraw, points, rulesFrom } from '../game.js';

const cards = (...encoded) => encoded.map(([rank, suit]) => ({ rank, suit }));
test('52 distinct cards and enough for 17 complete hands', () => {
  for (let run = 0; run < 20; run++) {
    const deck = makeDeck();
    assert.equal(deck.length, 52);
    assert.equal(new Set(deck.map(card => card.id)).size, 52);
    const hands = Array.from({ length: 17 }, () => [deck.pop(), deck.pop(), deck.pop()]);
    assert(hands.every(items => items.every(Boolean)));
    assert.equal(deck.length, 1);
  }
});
test('points, pok and multiplier are independent', () => {
  assert.equal(points(cards([7, 'S'], [8, 'D'])), 5);
  assert.equal(hand(cards([9, 'S'], [13, 'S'])).type, 'pok9');
  assert.equal(hand(cards([8, 'S'], [13, 'D'])).type, 'pok8');
  assert.equal(hand(cards([8, 'S'], [10, 'D'], [12, 'C'])).type, 'normal');
  assert.equal(hand(cards([3, 'S'], [3, 'D'])).multiplier, 2);
  assert.equal(hand(cards([2, 'S'], [5, 'S'], [7, 'S'])).multiplier, 3);
  const weak = hand(cards([1, 'S'], [10, 'S']));
  const strong = hand(cards([2, 'S'], [10, 'H']));
  assert(compare(weak, strong) < 0);
  assert.equal(compare(strong, strong), 0);
  assert.equal(compare(strong, strong, 'dealer'), -1);
});
test('special hands and overlapping patterns follow the rules', () => {
  const triple = hand(cards([11, 'S'], [11, 'D'], [11, 'C']));
  const low = hand(cards([1, 'S'], [2, 'S'], [3, 'S']));
  const high = hand(cards([12, 'D'], [13, 'D'], [1, 'D']));
  const run = hand(cards([11, 'S'], [12, 'S'], [13, 'H']));
  const faces = hand(cards([11, 'S'], [11, 'D'], [13, 'C']));
  assert.deepEqual([triple.type, low.type, high.type, run.type, faces.type], ['triple','straightFlush','straightFlush','straight','face']);
  assert.deepEqual([triple.multiplier, low.multiplier, high.multiplier, run.multiplier, faces.multiplier], [5,5,5,3,3]);
  assert(compare(triple, high)>0);
  assert(compare(high, low)>0);
  assert(compare(run, faces)>0);
  assert.equal(hand(cards([2, 'S'], [3, 'S'], [4, 'S']), false).type, 'normal');
});
test('draw ranges and capped seating', () => {
  const rules = rulesFrom({ minDraw: 2, maxDraw: 5, forceBelow: 4, seats: 9, active: 17 });
  assert.equal(rules.active, 9);
  assert.equal(drawAllowed(cards([9, 'S'], [13, 'D']), rules), false);
  assert.equal(drawAllowed(cards([3, 'S'], [13, 'D']), rules), true);
  assert.equal(mustDraw(cards([3, 'S'], [13, 'D']), rules), true);
  assert.equal(mustDraw(cards([4, 'S'], [13, 'D']), rules), false);
});
test('Gao Gae distinguishes straights, picture hands and straight flushes', () => {
  const cards = (...values) => values.map(([suit,rank]) => ({suit,rank}));
  const hands = [
    cards(['H',2],['H',5],['H',8]),
    cards(['C',1],['H',2],['S',3]),
    cards(['C',11],['H',12],['S',13]),
    cards(['S',11],['S',12],['S',13]),
    cards(['C',3],['H',3],['S',3]),
  ].map(gaoHand);
  assert.deepEqual(hands.map(hand => hand.label),['สี','เรียง','เซียน','เรียงสี','ตอง']);
  assert.deepEqual(hands.map(hand => hand.order[0]),[1,2,3,4,5]);
});

test('Gao Gae flush compares suit before high card', () => {
  const flush = (suit, ranks) => gaoHand(ranks.map(rank => ({suit,rank}))).order;
  const diamonds = flush('D',[1,9,12]);
  const hearts = flush('H',[13,7,3]);
  assert.equal(diamonds[0],hearts[0]);
  assert.ok(hearts[1] > diamonds[1]);
  assert.ok(flush('H',[1,5,8])[2] > hearts[2]);
});
