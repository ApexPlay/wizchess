'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('../js/engine.js');

// ---------- helpers ----------
const sq = (n) => (n.charCodeAt(0) - 97) + 8 * (+n[1] - 1);
const name = (i) => 'abcdefgh'[i & 7] + ((i >> 3) + 1);
const names = (list) => list.map(name).sort();
const fen = (f, opts) => E.fromFEN(f, opts);
const mv = (s, promo) => ({ from: sq(s.slice(0, 2)), to: sq(s.slice(2, 4)), ...(promo ? { promo } : {}) });
const uid = (s, type, c = s.turn) => {
  const card = s.hands[c].find((x) => x.type === type);
  assert.ok(card, `${c} holds no ${type}`);
  return card.uid;
};
const play = (s, m, promo) => E.applyTurn(s, { move: mv(m, promo) }).state;
const cardTurn = (s, type, targets = [], move, move2) => ({
  card: uid(s, type),
  targets: targets.map(sq),
  ...(move ? { move: mv(move) } : {}),
  ...(move2 ? { move2: mv(move2) } : {})
});
const use = (s, type, targets, move, move2) => E.applyTurn(s, cardTurn(s, type, targets, move, move2)).state;
const refused = (s, turn, why) => assert.throws(() => E.applyTurn(s, turn), /Illegal turn/, why);
const noCard = (s, type, targets, move, move2) => refused(s, cardTurn(s, type, targets, move, move2), `${type} ${targets} ${move} ${move2}`);
const noMove = (s, m) => refused(s, { move: mv(m) }, m);
const hasMove = (s, m) => E.legalMoves(s).some((x) => x.from === mv(m).from && x.to === mv(m).to);
const piece = (s, n) => s.board[sq(n)];
const targets = (s, type, chosen = []) => names(E.cardTargets(s, uid(s, type), chosen.map(sq)));
const hands = (w = [], b = []) => ({ hands: { w, b } });
const types = (s, c) => s.hands[c].map((x) => x.type);
const totalCards = (s) => ['w', 'b'].reduce((n, c) => n + s.hands[c].length, 0) +
  s.decks.common.length + s.decks.rare.length + s.discards.common.length + s.discards.rare.length;

function perft(s, depth) {
  const moves = E.legalMoves(s);
  if (depth === 1) return moves.length;
  let n = 0;
  for (const move of moves) n += perft(E.simulate(s, { move }), depth - 1);
  return n;
}

// ---------- chess ----------
test('1. perft', () => {
  const cases = [
    ['rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1', [20, 400, 8902]],
    ['r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1', [48, 2039, 97862]],
    ['8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1', [14, 191, 2812]],
    ['r3k2r/Pppp1ppp/1b3nbN/nP6/BBP1P3/q4N2/Pp1P2PP/R2Q1RK1 w kq - 0 1', [6, 264, 9467]]
  ];
  for (const [f, counts] of cases) {
    const s = fen(f);
    counts.forEach((n, i) => assert.equal(perft(s, i + 1), n, `${f} depth ${i + 1}`));
  }
  assert.equal(perft(E.newGame({ seed: 7 }), 3), 8902);
});

test('2. mate, stalemate and automatic draws', () => {
  let s = E.newGame({ seed: 1 });
  for (const m of ['f2f3', 'e7e5', 'g2g4', 'd8h4']) s = play(s, m);
  assert.deepEqual([s.status.over, s.status.result, s.status.reason], [true, 'b', 'checkmate']);
  assert.deepEqual(E.legalMoves(s), []);
  refused(s, { move: mv('a2a3') });

  assert.equal(fen('7k/5Q2/6K1/8/8/8/8/8 b').status.reason, 'stalemate');

  s = E.newGame({ seed: 1 });
  const shuffle = ['g1f3', 'g8f6', 'f3g1', 'f6g8'];
  for (let i = 0; i < 7; i++) s = play(s, shuffle[i % 4]);
  assert.equal(s.status.over, false);
  s = play(s, shuffle[3]);
  assert.equal(s.status.reason, 'repetition');

  s = play(fen('4k3/8/8/8/8/8/8/R3K3 w - - 99 80'), 'a1a2');
  assert.equal(s.status.reason, 'hundredPlies');
  // mate is checked before the 100-ply draw
  s = play(fen('6k1/5ppp/8/8/8/8/8/4R1K1 w - - 99 80'), 'e1e8');
  assert.equal(s.status.reason, 'checkmate');

  for (const f of ['4k3/8/8/8/8/8/8/4K3 w', '4k3/8/8/8/8/8/8/1N2K3 w', '4k3/8/8/8/8/8/8/2B1K3 w', '4kb2/8/8/8/8/8/8/2B1K3 w']) {
    assert.equal(fen(f).status.reason, 'deadPosition', f);
  }
  for (const f of ['2b1k3/8/8/8/8/8/8/2B1K3 w', '4k3/8/8/8/8/8/8/1NN1K3 w']) {
    assert.equal(fen(f).status.over, false, f);
  }
  assert.equal(fen('4k3/8/8/8/8/8/8/4K3 w', hands(['wall'])).status.over, false);
});

// ---------- mate with cards ----------
test('3. back rank mate, Shield and Wall', () => {
  const f = '4R1k1/5ppp/8/8/8/8/8/6K1 b';
  for (const opts of [undefined, hands([], ['shield'])]) {
    const s = fen(f, opts);
    assert.deepEqual([s.status.over, s.status.result, s.status.reason], [true, 'w', 'checkmate']);
  }
  const s = fen(f, hands([], ['wall']));
  assert.equal(s.status.over, false);
  assert.equal(s.status.inCheck, true);
  assert.equal(s.status.cardOnly, true);
  assert.deepEqual(E.legalMoves(s), []);
  assert.deepEqual(targets(s, 'wall'), ['f8']);
  assert.equal(use(s, 'wall', ['f8']).status.inCheck, false);
});

test('4. smothered mate stands against Wall and Freeze', () => {
  for (const card of ['wall', 'freeze']) {
    const s = fen('6rk/5Npp/8/8/8/8/8/6K1 b', hands([], [card]));
    assert.equal(s.status.reason, 'checkmate', card);
  }
});

test('5. a card holder is not stalemated', () => {
  const s = fen('7k/5Q2/6K1/8/8/8/8/8 b', hands([], ['wall']));
  assert.equal(s.status.over, false);
  assert.equal(s.status.inCheck, false);
  assert.deepEqual(E.legalMoves(s), []);
  assert.ok(E.hasLegalTurn(s));
  const turns = E.cardTurns(s, uid(s, 'wall'));
  assert.ok(turns.length > 0);
  assert.doesNotThrow(() => E.applyTurn(s, turns[0]));
});

test('6. a mating capture draws nothing', () => {
  const s = fen('3r2k1/5ppp/8/8/8/8/8/3R2K1 w');
  const r = E.applyTurn(s, { move: mv('d1d8') });
  assert.equal(r.state.status.reason, 'checkmate');
  assert.deepEqual([r.state.hands.w, r.state.hands.b], [[], []]);
  assert.ok(!r.events.some((e) => e.type === 'draw'));
});

// ---------- card limits ----------
function rng(seed) {
  let x = seed >>> 0 || 1;
  return (n) => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x % n; };
}
const freeze = (o) => { if (o && typeof o === 'object' && !Object.isFrozen(o)) { Object.freeze(o); Object.values(o).forEach(freeze); } return o; };

test('7. 200 random games keep the card limits', () => {
  const used = {};
  let cardCount = 0;
  for (let seed = 1; seed <= 200; seed++) {
    const rand = rng(seed * 7919);
    let s = freeze(E.newGame({ seed }));
    const turns = [];
    while (!s.status.over && turns.length < 160) {
      let turn = null;
      const hand = s.hands[s.turn];
      const ordinary = E.legalMoves(s);
      if (hand.length && (!ordinary.length || rand(3) === 0)) {
        const options = E.cardTurns(s, hand[rand(hand.length)].uid);
        if (options.length) turn = options[rand(options.length)];
      }
      if (!turn && ordinary.length) {
        const captures = ordinary.filter((m) => s.board[m.to]);
        const pool = captures.length && rand(10) < 7 ? captures : ordinary;
        turn = { move: pool[rand(pool.length)] };
      }
      if (!turn) turn = hand.flatMap((c) => E.cardTurns(s, c.uid))[0];
      assert.ok(turn, `no turn in a live game, seed ${seed}`);

      const before = JSON.stringify(s);
      const r = E.applyTurn(s, turn); // input is deeply frozen: any mutation throws
      assert.equal(JSON.stringify(s), before);
      const next = r.state;
      if (turn.card) {
        const type = hand.find((c) => c.uid === turn.card).type;
        used[type] = (used[type] || 0) + 1;
        cardCount++;
        for (const c of ['w', 'b']) {
          const king = next.board.findIndex((p) => p && p.t === 'k' && p.c === c);
          assert.ok(!E.isAttacked(next, king, c === 'w' ? 'b' : 'w'), `${type} left a king attacked, seed ${seed}`);
        }
        assert.ok(E.legalMoves({ ...next, status: { over: false } }).length, `${type} left no reply, seed ${seed}`);
        const moveCaptures = r.events.filter((e) => e.type === 'capture').length;
        if (type !== 'secondwind' && !['shield', 'freeze', 'sidestep'].includes(type)) {
          assert.equal(moveCaptures, 0, `${type} captured`);
        }
      }
      for (const c of ['w', 'b']) {
        assert.ok(next.hands[c].length <= 3);
        assert.equal(next.board.filter((p) => p && p.t === 'k' && p.c === c).length, 1);
      }
      assert.equal(totalCards(next), 33);
      const ids = next.board.filter(Boolean).concat(next.captured.w, next.captured.b).map((p) => p.id);
      assert.equal(new Set(ids).size, 32);
      turns.push(turn);
      s = freeze(next);
    }
    assert.deepEqual(E.replay(seed, turns), s, `replay seed ${seed}`);
  }
  for (const c of E.CARDS.list) assert.ok(used[c.type], `random games never used ${c.type}`);
  assert.ok(cardCount > 200);
});

test('8. no card turn may stalemate', () => {
  const s = fen('n6k/5Q2/6K1/8/8/8/P7/8 w', hands(['freeze']));
  noCard(s, 'freeze', ['a8'], 'a2a3');
  assert.equal(use(s, 'freeze', ['a8'], 'f7f1').status.over, false);
});

test('9. no card turn may give check', () => {
  const s = fen('4k3/8/8/8/8/8/P7/R3K2R w', hands(['shield']));
  noCard(s, 'shield', ['a2'], 'h1h8');
  assert.equal(play(s, 'h1h8').status.inCheck, true);
  const barred = E.blockedByCheckRule(s, uid(s, 'shield'), [sq('a2')]);
  assert.ok(barred.some((m) => m.from === sq('h1') && m.to === sq('h8')));
  const legal = E.cardMoves(s, uid(s, 'shield'), [sq('a2')]);
  assert.ok(legal.length && !legal.some((m) => m.from === sq('h1') && m.to === sq('h8')));
});

test('10. one card per turn, from your own hand', () => {
  const s = fen('4k3/8/8/8/8/8/P7/4K3 w', hands(['shield', 'wall'], ['freeze']));
  const move = mv('a2a3');
  const shield = uid(s, 'shield');
  refused(s, { card: shield, card2: uid(s, 'wall'), targets: [sq('a2')], move });
  refused(s, { card: [shield, uid(s, 'wall')], targets: [sq('a2')], move });
  refused(s, { card: 999, targets: [sq('a2')], move });
  refused(s, { card: uid(s, 'freeze', 'b'), targets: [sq('a2')], move });
  refused(s, { move, move2: mv('a3a4') });
  refused(s, { move, targets: [sq('a2')] });
  assert.equal(E.cardInfo(s, uid(s, 'freeze', 'b')).playable, false);
  assert.equal(E.cardInfo(s, shield).playable, true);
});

// ---------- each card ----------
test('11. Shield', () => {
  let s = fen('4k3/8/8/3r4/8/8/3Q4/6K1 w', hands(['shield']));
  noCard(s, 'shield', ['g1'], 'g1h1');
  assert.ok(!targets(s, 'shield').includes('g1'));
  s = use(s, 'shield', ['d2'], 'g1h1');
  assert.ok(!hasMove(s, 'd5d2'), 'a piece cannot capture it');
  noMove(s, 'd5d2');
  s = play(s, 'e8e7');
  assert.equal(s.effects.length, 0, 'ends after one opponent turn');
  s = play(s, 'h1g1');
  assert.ok(hasMove(s, 'd5d2'));

  s = use(fen('4k3/4N3/8/8/8/8/P7/6K1 w', { ...hands(['shield']), effects: [{ kind: 'wall', sq: sq('a5') }] }), 'shield', ['e7'], 'g1h1');
  assert.ok(!hasMove(s, 'e8e7'), 'a king cannot capture it');
  assert.ok(hasMove(play(play(s, 'e8d8'), 'h1g1'), 'd8e7'));

  s = use(fen('4k3/8/8/8/3p4/8/4P3/4K3 w', hands(['shield'])), 'shield', ['e2'], 'e2e4');
  assert.ok(!hasMove(s, 'd4e3'), 'en passant refused, and the shield followed the pawn');
  s = play(fen('4k3/8/8/8/3p4/8/4P3/4K3 w'), 'e2e4');
  assert.ok(hasMove(s, 'd4e3'));
});

test('12. Freeze', () => {
  const base = '4k3/8/8/8/1b6/8/8/R3K3 w';
  let s = fen('4k3/1p6/2nb4/8/8/8/3R4/R2QK3 w', hands(['freeze']));
  assert.deepEqual(targets(s, 'freeze'), ['b7', 'c6', 'd6']);
  noCard(s, 'freeze', ['e8'], 'a1a2');
  s = fen('3qk2r/8/8/8/8/8/8/R3K3 w', hands(['freeze']));
  assert.deepEqual(targets(s, 'freeze'), [], 'R, Q and K are not targets');

  // target cannot move for one turn, then can
  s = use(fen('4k3/8/2n5/8/8/8/8/R3K3 w', hands(['freeze'])), 'freeze', ['c6'], 'a1a2');
  assert.ok(!E.legalMoves(s).some((m) => m.from === sq('c6')));
  s = play(play(s, 'e8e7'), 'a2a1');
  assert.ok(E.legalMoves(s).some((m) => m.from === sq('c6')));

  // still gives check
  s = fen(base, { effects: [{ kind: 'freeze', sq: sq('b4') }] });
  assert.equal(s.status.inCheck, true);
  // still guards squares
  s = fen('4k3/8/8/8/8/4n3/8/4K3 w', { effects: [{ kind: 'freeze', sq: sq('e3') }] });
  assert.ok(!hasMove(s, 'e1f1') && !hasMove(s, 'e1d1'));

  // no card moves it
  const frozen = (f, at, extra) => fen(f, { ...hands(extra), effects: [{ kind: 'freeze', sq: sq(at) }] });
  s = frozen('4k3/8/8/8/8/8/3P4/2B1K3 w', 'c1', ['swap', 'retreat', 'leap']);
  assert.ok(!targets(s, 'swap').includes('c1'));
  noCard(s, 'swap', ['d2', 'c1']);
  assert.deepEqual(targets(s, 'leap'), []);
  noCard(s, 'leap', ['c1', 'e3']);
  s = frozen('4k3/8/8/8/8/8/8/4K1B1 w', 'g1', ['retreat']);
  noCard(s, 'retreat', ['g1']);
  s = frozen('4k3/8/8/8/8/2P5/3P4/4K3 w', 'c3', ['sidestep', 'march', 'retreat']);
  noCard(s, 'sidestep', ['c3', 'b3'], 'e1f1');
  noCard(s, 'march', ['c3', 'd2']);
  noCard(s, 'march', ['d2', 'c3']);
  noCard(s, 'retreat', ['c3']);
});

test('13. Sidestep', () => {
  let s = fen('4k3/8/8/8/P6P/8/8/4K3 w', hands(['sidestep']));
  assert.deepEqual(targets(s, 'sidestep', ['a4']), ['b4']);
  noCard(s, 'sidestep', ['a4', 'h3'], 'e1e2');
  noCard(s, 'sidestep', ['h4', 'a5'], 'e1e2');
  noCard(s, 'sidestep', ['a4', 'b4'], 'b4b5');
  assert.equal(use(s, 'sidestep', ['a4', 'b4'], 'h4h5').turn, 'b');

  s = fen('4k3/8/8/8/1nPp4/8/8/4K3 w', { ...hands(['sidestep']), effects: [{ kind: 'wall', sq: sq('c5') }] });
  noCard(s, 'sidestep', ['c4', 'b4'], 'e1e2');
  noCard(s, 'sidestep', ['c4', 'd4'], 'e1e2');

  // blocks a check, then an unrelated move
  s = fen('4r1k1/8/8/8/8/8/3P4/R3K3 w', hands(['sidestep']));
  assert.equal(s.status.inCheck, true);
  noMove(s, 'a1a2');
  const next = use(fen('4r1k1/8/8/8/8/3P4/8/R3K3 w', hands(['sidestep'])), 'sidestep', ['d3', 'e3'], 'a1a2');
  assert.equal(next.turn, 'b');
});

test('14. Royal Stride', () => {
  let s = fen('4k3/8/8/8/8/8/8/R3K2R w KQ', hands(['stride']));
  assert.deepEqual(targets(s, 'stride'), ['c1', 'c3', 'e3', 'g1', 'g3']);
  const after = use(s, 'stride', ['g1']);
  assert.equal(piece(after, 'h1').t, 'r', 'not castling: the rook stays');
  assert.equal(piece(after, 'f1'), null);
  assert.deepEqual([after.castling.wK, after.castling.wQ], [false, false]);

  s = fen('4k3/5r2/8/8/8/8/8/4K3 w', hands(['stride'])); // f file attacked
  noCard(s, 'stride', ['g1']); // through f1
  noCard(s, 'stride', ['g3']); // through f2
  s = fen('4k3/6r1/8/8/8/8/8/4K3 w', hands(['stride']));
  noCard(s, 'stride', ['g1']); // onto g1
  s = fen('4k3/8/8/8/8/8/4P3/4KN2 w', hands(['stride']));
  noCard(s, 'stride', ['g1']); // occupied transit
  noCard(s, 'stride', ['e3']);
  s = fen('4k3/8/8/8/8/8/8/4K3 w', { ...hands(['stride']), effects: [{ kind: 'wall', sq: sq('f1') }, { kind: 'wall', sq: sq('c1') }] });
  noCard(s, 'stride', ['g1']);
  noCard(s, 'stride', ['c1']);

  s = fen('4k3/8/8/8/8/8/8/r3K3 w', hands(['stride'])); // checked along the rank
  assert.equal(s.status.inCheck, true);
  noCard(s, 'stride', ['g1']); // along the checking line
  assert.equal(use(s, 'stride', ['e3']).status.inCheck, false);
});

test('15. Leap', () => {
  let s = fen('4k3/8/8/8/8/8/P7/R2NK3 w', hands(['leap']));
  noCard(s, 'leap', ['a1', 'b1']); // nothing to jump
  noCard(s, 'leap', ['a1', 'a2']); // onto a piece
  noCard(s, 'leap', ['d1', 'd3']); // knight
  noCard(s, 'leap', ['a2', 'a4']); // pawn
  noCard(s, 'leap', ['e1', 'e3']); // king
  assert.equal(piece(use(s, 'leap', ['a1', 'a3']), 'a3').t, 'r');
  assert.deepEqual(targets(s, 'leap'), ['a1']);
  s = fen('4k3/8/8/8/8/8/8/R3K3 w', { ...hands(['leap']), effects: [{ kind: 'wall', sq: sq('a3') }, { kind: 'wall', sq: sq('a5') }] });
  noCard(s, 'leap', ['a1', 'a3']); // onto a wall
  noCard(s, 'leap', ['a1', 'a2']);
  assert.equal(piece(use(s, 'leap', ['a1', 'a7']), 'a7').t, 'r'); // any number may be passed
});

test('16. Swap', () => {
  const s = fen('4k3/8/8/8/8/P7/1P6/RN2K2R w KQ', hands(['swap']));
  noCard(s, 'swap', ['a1', 'h1']); // same type
  noCard(s, 'swap', ['a3', 'b2']);
  noCard(s, 'swap', ['e1', 'b1']); // king
  noCard(s, 'swap', ['a3', 'b1']); // pawn to row 1
  noCard(s, 'swap', ['b1', 'a3']);
  noCard(s, 'swap', ['h1', 'a3']); // the pawn would land on h1
});

test('16b. Swap loses the castling right', () => {
  const s = fen('4k3/8/8/8/8/2N5/8/R3K2R w KQ', hands(['swap']));
  const after = use(s, 'swap', ['h1', 'c3']);
  assert.equal(piece(after, 'h1').t, 'n');
  assert.deepEqual([after.castling.wK, after.castling.wQ], [false, true]);
});

test('17. Retreat', () => {
  let s = fen('4k3/8/8/8/8/6N1/8/4K1N1 w', hands(['retreat']));
  // g1 knight is home on g1; the g3 knight's home is b1
  assert.equal(piece(s, 'g3').home, sq('b1'));
  noCard(s, 'retreat', ['g1']); // already home
  noCard(s, 'retreat', ['e1']); // king
  assert.equal(piece(use(s, 'retreat', ['g3']), 'b1').t, 'n');
  s = fen('4k3/8/8/8/8/6N1/8/1B2K1N1 w', hands(['retreat']));
  noCard(s, 'retreat', ['g3']); // occupied
  s = fen('4k3/8/8/8/8/6N1/8/4K1N1 w', { ...hands(['retreat']), effects: [{ kind: 'wall', sq: sq('b1') }] });
  noCard(s, 'retreat', ['g3']); // walled

  s = fen('7k/P7/8/8/8/8/8/4K3 w', hands(['retreat']));
  s = play(play(s, 'a7a8', 'q'), 'h8h7');
  noCard(s, 'retreat', ['a8']); // promoted

  s = fen('4k3/8/8/8/8/7R/8/4K3 w', hands(['retreat']));
  const after = use(s, 'retreat', ['h3']);
  assert.equal(after.castling.wQ || after.castling.wK, false);

  // a returned pawn may double-step
  s = fen('4k3/8/8/8/4P3/8/8/4K3 w', hands(['retreat']));
  const home = piece(s, 'e4').home;
  s = use(s, 'retreat', ['e4']);
  s = play(s, 'e8d7');
  assert.ok(E.legalMoves(s).some((m) => m.from === home && m.to === home + 16));
});

test('18. Wall', () => {
  let s = fen('r3k3/8/8/8/8/8/8/R3K3 w', hands(['wall']));
  s = use(s, 'wall', ['a4']);
  assert.ok(!hasMove(s, 'a8a4') && !hasMove(s, 'a8a1'), 'first opponent turn');
  s = play(s, 'e8e7');
  assert.ok(!hasMove(s, 'a1a4') && !hasMove(s, 'a1a8'), 'the placer is affected too');
  s = play(s, 'e1e2');
  assert.ok(!hasMove(s, 'a8a1'), 'second opponent turn');
  s = play(s, 'e7e8');
  assert.equal(s.effects.length, 1);
  const r = E.applyTurn(s, { move: mv('e2e1') });
  assert.ok(r.events.some((e) => e.type === 'wallDown'));
  assert.ok(hasMove(r.state, 'a8a1'));

  const wall = (at, until) => ({ effects: [{ kind: 'wall', sq: sq(at), ...(until === undefined ? {} : { until }) }] });
  s = fen('4k3/8/8/8/8/8/4P3/4K3 w', wall('e4'));
  assert.ok(hasMove(s, 'e2e3') && !hasMove(s, 'e2e4'));
  s = fen('4k3/8/8/8/8/8/4P3/4K3 w', wall('e3'));
  assert.ok(!hasMove(s, 'e2e3') && !hasMove(s, 'e2e4'));
  for (const at of ['f1', 'g1', 'b1']) {
    s = fen('4k3/8/8/8/8/8/8/R3K2R w KQ', wall(at));
    assert.ok(!hasMove(s, at === 'b1' ? 'e1c1' : 'e1g1'), at);
  }
  s = fen('4k3/8/8/8/8/8/3PPP2/4K1N1 w', wall('g2'));
  assert.ok(hasMove(s, 'g1f3') && hasMove(s, 'g1h3'), 'knights jump walls');

  // placer's expiry turn: the own king must be safe without the wall
  s = fen('4r1k1/8/8/8/8/8/8/R3K3 w', wall('e4', 0));
  noMove(s, 'a1a2');
  assert.ok(hasMove(s, 'e1d1'));

  // expiry may uncover check on an ordinary turn (and mate)
  s = fen('4k3/8/8/8/8/8/8/K3R3 w', wall('e4', 0));
  assert.equal(play(s, 'a1b1').status.inCheck, true);
  const mate = fen('6k1/5ppp/8/8/8/8/8/K3R3 w');
  const blocked = fen('4R1k1/5ppp/8/8/8/8/8/K7 w', wall('f8', 0));
  assert.equal(mate.status.over, false);
  assert.equal(play(blocked, 'a1b1').status.reason, 'checkmate');
  // but not on a card turn
  s = fen('4k3/8/8/8/8/8/P7/K3R3 w', { ...hands(['shield']), ...wall('e4', 0) });
  noCard(s, 'shield', ['a2'], 'a1b1');
  assert.equal(use(s, 'shield', ['a2'], 'e1d1').status.inCheck, false);
});

test('19. Twin March', () => {
  let s = fen('4k3/8/8/8/8/8/4P3/4K3 w', hands(['march']));
  assert.deepEqual(targets(s, 'march'), []);

  s = fen('4k3/8/8/8/8/4P3/4P3/4K3 w', hands(['march']));
  noCard(s, 'march', ['e2', 'e3']);
  noCard(s, 'march', ['e2', 'e2']);
  const after = use(s, 'march', ['e3', 'e2']);
  assert.ok(piece(after, 'e3') && piece(after, 'e4'));

  s = fen('4k3/P7/8/8/8/8/1P5P/4K3 w', hands(['march']));
  noCard(s, 'march', ['a7', 'h2']);
  noCard(s, 'march', ['h2', 'a7']);
  assert.deepEqual(targets(s, 'march'), ['b2', 'h2']);

  s = fen('4k3/8/8/8/3p1p2/8/4P2P/4K3 w', hands(['march']));
  assert.equal(use(s, 'march', ['e2', 'h2']).ep.length, 0);
  s = use(fen('4k3/8/8/8/3p4/4P3/7P/4K3 w', hands(['march'])), 'march', ['e3', 'h2']);
  assert.deepEqual(s.ep, []);
});

test('20. Revive', () => {
  const lost = (list, extra) => ({ captured: { w: list }, ...hands(['revive']), ...extra });
  let s = fen('4k3/8/8/8/8/8/8/4K3 w', lost([{ t: 'n', home: sq('g1') }]));
  const id = s.captured.w[0].id;
  assert.deepEqual(targets(s, 'revive'), ['g1']);
  noCard(s, 'revive', ['b1']);
  const after = use(s, 'revive', ['g1']);
  assert.deepEqual([piece(after, 'g1').id, after.captured.w.length], [id, 0]);

  s = fen('4k3/8/8/8/8/8/8/4K1B1 w', lost([{ t: 'n', home: sq('g1') }]));
  noCard(s, 'revive', ['g1']); // occupied
  s = fen('4k3/8/8/8/8/8/8/4K3 w', lost([{ t: 'n', home: sq('g1') }], { effects: [{ kind: 'wall', sq: sq('g1') }] }));
  noCard(s, 'revive', ['g1']); // walled
  s = fen('4k3/p7/8/8/8/8/8/4K3 w', lost([{ t: 'n', home: sq('g1'), promoted: true }, { t: 'r', home: sq('h1') }, { t: 'q', home: sq('d1') }]));
  for (const h of ['g1', 'h1', 'd1']) noCard(s, 'revive', [h]);

  s = fen('4k3/8/8/8/8/8/8/r3K3 w', lost([{ t: 'n', home: sq('b1') }]));
  assert.equal(s.status.inCheck, true);
  assert.equal(use(s, 'revive', ['b1']).status.inCheck, false);
});

test('21. Second Wind', () => {
  let s = fen('4k3/8/8/8/8/8/PP6/4K2R w K', hands(['secondwind']));
  noCard(s, 'secondwind', [], 'a2a3', 'a3a4'); // same piece
  noCard(s, 'secondwind', [], 'e1g1', 'g1g2'); // king after castling
  noCard(s, 'secondwind', [], 'e1g1', 'f1f4'); // rook after castling
  noCard(s, 'secondwind', [], 'e1e2', 'e1g1'); // castling after the king moved
  noCard(s, 'secondwind', [], 'h1f1', 'e1c1');
  assert.equal(use(s, 'secondwind', [], 'e1g1', 'a2a3').turn, 'b');

  // two double steps give two en passant chances
  s = fen('4k3/8/8/8/1p1p4/8/P3P3/4K3 w', hands(['secondwind']));
  const two = use(s, 'secondwind', [], 'a2a4', 'e2e4');
  assert.equal(two.ep.length, 2);
  assert.ok(hasMove(two, 'b4a3') && hasMove(two, 'd4e3'));

  s = fen('4k3/8/8/3p4/4P3/8/P7/4K3 w', hands(['secondwind']));
  noCard(s, 'secondwind', [], 'a2a3', 'e4d5'); // second may not capture
  const r = E.applyTurn(fen('4k3/8/8/3n4/4P3/8/P7/4K3 w', hands(['secondwind'])), {
    card: uid(s, 'secondwind'), targets: [], move: mv('e4d5'), move2: mv('a2a3')
  });
  assert.equal(r.state.hands.w.length, 1);
  assert.ok(r.events.some((e) => e.type === 'draw' && e.color === 'w'));

  // first move must leave the own king safe, even if the second would fix it
  s = fen('4r1k1/8/8/8/8/8/4R2P/3RK3 w', hands(['secondwind']));
  noCard(s, 'secondwind', [], 'e2a2', 'd1d2');
  noCard(s, 'secondwind', [], 'e2a2', 'e1f1');

  const card = uid(s, 'secondwind');
  const firsts = E.cardMoves(s, card, []);
  assert.ok(firsts.length && !firsts.some((m) => m.from === sq('e2') && m.to === sq('a2')));
  assert.ok(E.cardMoves(s, card, [], firsts[0]).length);
});

// ---------- earning ----------
test('22. earning cards', () => {
  for (const [p, deck] of [['n', 'common'], ['b', 'common'], ['r', 'common'], ['q', 'common']]) {
    const s = play(fen(`7k/8/8/3${p}4/4P3/8/P7/K7 w`), 'e4d5');
    assert.equal(s.hands.w.length, 1, p);
    assert.equal(E.CARDS.byType[s.hands.w[0].type].deck, deck);
    assert.equal(s.hands.b.length, p === 'r' || p === 'q' ? 1 : 0, p);
    if (s.hands.b.length) assert.equal(E.CARDS.byType[s.hands.b[0].type].deck, 'rare');
  }
  let s = fen('4k3/8/8/1p1p4/2P5/8/8/4K3 w');
  s = play(s, 'c4b5'); // first pawn
  assert.deepEqual([s.hands.w.length, s.pawnsTaken.w], [0, 1]);
  s = fen('4k3/8/8/3p4/2P5/8/8/4K3 w', { pawnsTaken: { w: 1 } });
  assert.equal(play(s, 'c4d5').hands.w.length, 1); // second pawn

  s = fen('1r5k/P7/8/8/8/8/8/K7 w');
  s = play(s, 'a7a8', 'q');
  assert.equal(s.hands.b.length, 0);
  const after = play(s, 'b8a8');
  assert.equal(after.hands.w.length, 1, 'losing a promoted queen gives a rare');
  assert.equal(E.CARDS.byType[after.hands.w[0].type].deck, 'rare');
  assert.equal(after.captured.w[0].t, 'q');

  // a card drawn this turn cannot be used until the next
  const won = play(fen('7k/8/8/3n4/4P3/8/P7/K7 w'), 'e4d5');
  assert.equal(won.turn, 'b');
  assert.equal(E.cardInfo(won, won.hands.w[0].uid).playable, false);
});

test('23. full hands and empty decks', () => {
  const take = (p, w) => E.applyTurn(fen(`7k/8/8/3${p}4/4P3/8/P7/K7 w`, hands(w[0], w[1])), { move: mv('e4d5') });
  let r = take('n', [['shield', 'freeze', 'wall']]);
  const before = fen('7k/8/8/3n4/4P3/8/P7/K7 w', hands(['shield', 'freeze', 'wall']));
  assert.deepEqual(types(r.state, 'w'), ['shield', 'freeze', 'wall']);
  assert.deepEqual(r.state.decks, before.decks);
  assert.ok(r.events.some((e) => e.type === 'drawLost'));

  r = take('r', [[], ['revive', 'shield', 'wall']]);
  assert.deepEqual(types(r.state, 'b').slice(0, 2), ['revive', 'wall']);
  assert.equal(E.CARDS.byType[r.state.hands.b[2].type].deck, 'rare');
  assert.deepEqual(r.state.discards.common.map((c) => c.type), ['shield']);

  r = take('r', [[], ['revive', 'secondwind', 'revive']]);
  assert.deepEqual(types(r.state, 'b'), ['revive', 'secondwind', 'revive']);
  assert.equal(r.state.decks.rare.length, 3);

  // empty deck reshuffles its discards
  let s = fen('7k/8/8/3n4/4P3/8/P7/K7 w');
  s.discards.common = s.decks.common;
  s.decks.common = [];
  r = E.applyTurn(s, { move: mv('e4d5') });
  assert.equal(r.state.hands.w.length, 1);
  assert.equal(r.state.decks.common.length, 26);
  assert.equal(r.state.discards.common.length, 0);
  assert.notEqual(r.state.rng, s.rng);
  assert.equal(s.decks.common.length, 0);

  // both empty draws nothing
  s.discards.common = [];
  r = E.applyTurn(s, { move: mv('e4d5') });
  assert.equal(r.state.hands.w.length, 0);
});

// ---------- beyond the numbered tests ----------
test('a rare draw that replaces the only saving card ends the game', () => {
  // Rxe8 captures a rook and mates unless Black's Wall (its oldest common) survives.
  const s = fen('4r1k1/5ppp/8/8/8/8/8/4R1K1 w', hands([], ['wall', 'shield', 'shield']));
  const r = E.applyTurn(s, { move: mv('e1e8') });
  assert.ok(!r.state.hands.b.some((c) => c.type === 'wall'));
  assert.equal(r.state.status.over, !E.hasLegalTurn(r.state));
});

test('simulate draws nothing and rejects illegal turns', () => {
  const s = fen('7k/8/8/3r4/4P3/8/P7/K7 w');
  const n = E.simulate(s, { move: mv('e4d5') });
  assert.equal(n.decks, s.decks);
  assert.equal(n.rng, s.rng);
  assert.deepEqual([n.hands.w.length, n.hands.b.length, n.captured.b.length], [0, 0, 1]);
  assert.equal(E.simulate(s, { move: mv('e4e6') }), null);
});
