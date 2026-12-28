'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('../js/engine.js');
const AI = require('../js/ai.js');

const sq = (n) => (n.charCodeAt(0) - 97) + 8 * (+n[1] - 1);
const LEVELS = ['easy', 'medium', 'hard'];
const think = (state, level, opts) => new Promise((resolve) => {
  AI.think(state, level, (turn, info) => resolve({ turn, info }), { minDelay: 0, seed: 5, ...opts });
});

function rng(seed) {
  let a = seed * 2654435761 % 4294967296;
  return () => {
    a = (a * 1664525 + 1013904223) % 4294967296;
    return a / 4294967296;
  };
}
// A random but capture-hungry game, so that hands fill and cards get played.
function randomState(seed, plies) {
  const r = rng(seed);
  const pick = (list) => list[Math.floor(r() * list.length)];
  let s = E.newGame({ seed });
  for (let i = 0; i < plies && !s.status.over; i++) {
    const moves = E.legalMoves(s);
    let turn = null;
    const hand = s.hands[s.turn];
    if (hand.length && (!moves.length || r() < 0.15)) {
      for (const card of hand) {
        if (card.type === 'shield' || card.type === 'secondwind') continue;
        const turns = E.cardTurns(s, card.uid);
        if (turns.length) { turn = pick(turns); break; }
      }
    }
    if (!turn) {
      if (!moves.length) break;
      const captures = moves.filter((m) => s.board[m.to]);
      turn = { move: captures.length && r() < 0.7 ? pick(captures) : pick(moves) };
    }
    const next = E.applyTurn(s, turn).state;
    if (next.status.over) break;
    s = next;
  }
  return s;
}
const midGames = () => Array.from({ length: 50 }, (_, i) => randomState(i + 1, 14 + (i * 7) % 40));

const key = (m) => `${m.from}-${m.to}-${m.promo || ''}`;

test('the search move generator agrees with the engine', () => {
  for (let seed = 1; seed <= 150; seed++) {
    const s = randomState(seed + 100, 10 + seed % 60);
    assert.deepEqual(AI.internal.moves(s).map(key).sort(), E.legalMoves(s).map(key).sort(), `seed ${seed}`);
  }
});

test('24. every level returns a legal turn from 50 mid-game states', async (t) => {
  const states = midGames();
  assert.ok(states.filter((s) => s.hands[s.turn].length).length >= 10, 'enough states hold cards');
  let slowest = 0, cardTurns = 0;
  for (const level of LEVELS) {
    for (const [i, s] of states.entries()) {
      const before = JSON.stringify(s);
      const { turn, info } = await think(s, level, { time: level === 'hard' ? 600 : 300 });
      assert.ok(turn, `${level} state ${i}`);
      E.applyTurn(s, turn); // throws if illegal
      assert.equal(JSON.stringify(s), before, 'input unchanged');
      slowest = Math.max(slowest, info.maxSlice);
      if (turn.card !== undefined) cardTurns++;
    }
  }
  t.diagnostic(`longest slice ${slowest.toFixed(1)} ms, ${cardTurns} card turns chosen`);
});

test('24. every level finds the saving card', async () => {
  const s = E.fromFEN('4R1k1/5ppp/8/8/8/8/8/6K1 b', { hands: { b: ['wall'] } });
  for (const level of LEVELS) {
    for (let seed = 1; seed <= 5; seed++) {
      const { turn } = await think(s, level, { seed });
      assert.deepEqual(turn, { card: s.hands.b[0].uid, targets: [sq('f8')] }, level);
    }
  }
});

test('24. a player with no ordinary move plays a card', async () => {
  const s = E.fromFEN('7k/5Q2/6K1/8/8/8/8/8 b', { hands: { b: ['wall'] } });
  for (const level of LEVELS) {
    const { turn } = await think(s, level);
    assert.notEqual(turn.card, undefined, level);
    E.applyTurn(s, turn);
  }
});

test('24. Medium and Hard find a mate in 1', async () => {
  const cases = [
    E.fromFEN('6k1/5ppp/8/8/8/8/8/4R1K1 w'),
    E.fromFEN('6k1/5ppp/8/8/8/8/8/4R1K1 w', { hands: { w: ['wall', 'leap', 'secondwind'], b: ['freeze'] } }),
    E.fromFEN('r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 4 4'),
    E.fromFEN('rnbqkbnr/pppp1ppp/8/4p3/6P1/5P2/PPPPP2P/RNBQKBNR b KQkq - 0 2')
  ];
  for (const [i, s] of cases.entries()) {
    for (const level of ['medium', 'hard']) {
      const { turn } = await think(s, level);
      const after = E.applyTurn(s, turn).state;
      assert.equal(after.status.reason, 'checkmate', `${level} case ${i}`);
    }
  }
});

test('25. Hard never reads the decks or the RNG', async () => {
  let compared = 0;
  for (const seed of [3, 8, 13, 21, 34]) {
    const s = randomState(seed, 30);
    const opts = { depth: 2, time: 1e9 };
    const first = await think(s, 'hard', opts);
    const changed = { ...s, rng: s.rng + 12345, decks: { common: s.decks.common.slice().reverse(), rare: [] } };
    assert.deepEqual((await think(changed, 'hard', opts)).turn, first.turn);
    const trap = { ...s };
    for (const name of ['decks', 'rng']) {
      Object.defineProperty(trap, name, { enumerable: true, get() { throw new Error(`read ${name}`); } });
    }
    assert.deepEqual((await think(trap, 'hard', opts)).turn, first.turn);
    compared++;
  }
  assert.equal(compared, 5);
});

test('25. cancel stops onDone', async () => {
  const s = E.newGame({ seed: 1 });
  let calls = 0;
  const done = () => { calls++; };
  AI.think(s, 'hard', done)(); // before the first slice
  const later = AI.think(s, 'hard', done, { minDelay: 2000 });
  await new Promise((r) => setTimeout(r, 60)); // mid search
  later();
  const waiting = AI.think(E.fromFEN('6k1/5ppp/8/8/8/8/8/4R1K1 w'), 'medium', done, { minDelay: 2000 });
  // Searched, waiting out the delay (long, so a slow machine cannot reach it first).
  await new Promise((r) => setTimeout(r, 200));
  waiting();
  await new Promise((r) => setTimeout(r, 3000));
  assert.equal(calls, 0);
});

test('a turn is shown no sooner than 500 ms', async () => {
  const s = E.fromFEN('6k1/5ppp/8/8/8/8/8/4R1K1 w');
  const start = Date.now();
  await new Promise((r) => AI.think(s, 'medium', r));
  assert.ok(Date.now() - start >= 495);
});

test('25. slices stay under 50 ms in busy positions with full hands', async (t) => {
  const kiwipete = 'r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1';
  const hands = [
    { w: ['shield', 'freeze', 'secondwind'], b: ['shield', 'wall', 'secondwind'] },
    { w: ['sidestep', 'swap', 'leap'], b: ['freeze', 'leap', 'swap'] },
    { w: ['wall', 'march', 'retreat'], b: ['sidestep', 'stride', 'revive'] }
  ];
  let slowest = 0;
  for (const h of hands) {
    const s = E.fromFEN(kiwipete, { hands: h });
    for (const level of LEVELS) {
      // Wall-clock slices include whatever else the machine is doing, so a
      // position gets up to three tries to show its own cost.
      let info, worst = Infinity;
      for (let attempt = 0; attempt < 3 && worst >= 50; attempt++) {
        let turn;
        ({ turn, info } = await think(s, level));
        E.applyTurn(s, turn);
        worst = Math.min(worst, info.maxSlice);
      }
      slowest = Math.max(slowest, worst);
      t.diagnostic(`${level}: ${info.time} ms, depth ${info.depth}, longest slice ${worst.toFixed(1)} ms`);
    }
  }
  assert.ok(slowest < 50, `longest slice ${slowest.toFixed(1)} ms`);
});
