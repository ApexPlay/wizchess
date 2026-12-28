'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('../js/engine.js');
const N = require('../js/net.js');

const KEY = 'a'.repeat(32), KEY2 = 'b'.repeat(32);
const SEED = 12345;

// Two arrays of strings pumped by hand between a Host and a Guest.
function room(hostSide = 'w') {
  const toHost = [], toGuest = [], hostLog = [], guestLog = [];
  let seed = SEED;
  const host = N.Host({
    record: { game: 1, seed: SEED, turns: [], ending: null }, hostSide, guestKey: null,
    newSeed: () => ++seed, onChange: (kind, events) => hostLog.push({ kind, events })
  });
  const channel = host.connect((t) => toGuest.push(t));
  const send = (t) => toHost.push(t);
  const guest = N.Guest({ key: KEY, record: null, send, onChange: (kind, events) => guestLog.push({ kind, events }) });
  function pump() {
    while (toHost.length || toGuest.length) {
      if (toHost.length) channel.receive(toHost.shift());
      else guest.receive(toGuest.shift());
    }
  }
  guest.opened(send);
  pump();
  return { host, guest, channel, toHost, toGuest, hostLog, guestLog, pump };
}

function equalSides(r) {
  const a = r.host.view(), b = r.guest.view();
  assert.deepEqual(b.record, a.record);
  assert.deepEqual(b.state, a.state);
  assert.deepEqual(b.ask, a.ask);
  assert.notEqual(b.side, a.side);
}
const player = (r) => (r.host.view().state.turn === r.host.view().side ? r.host : r.guest);
function playOne(r, turn) {
  assert.equal(player(r).play(turn), true);
  r.pump();
}
const firstMove = (r) => ({ move: E.legalMoves(r.host.view().state)[0] });

test('1. sync', () => {
  const r = room();
  assert.equal(r.guest.view().side, 'b');
  assert.equal(r.guestLog[0].kind, 'reset');
  assert.equal(r.host.view().joined, true);
  equalSides(r);

  let cards = 0, draws = 0;
  const movers = new Set();
  for (let i = 0; i < 80 && !(i >= 6 && cards && draws); i++) {
    const s = r.host.view().state;
    assert.equal(s.status.over, false);
    let turn = null;
    for (const card of s.hands[s.turn]) {
      turn = E.cardTurns(s, card.uid)[0];
      if (turn) { cards++; break; }
    }
    if (!turn) {
      // take something when possible: captures cause draws
      const moves = E.legalMoves(s);
      turn = { move: moves.find((m) => s.board[m.to]) || moves[(i * 7) % moves.length] };
    }
    movers.add(player(r) === r.host ? 'host' : 'guest');
    playOne(r, turn);
    const last = r.guestLog[r.guestLog.length - 1];
    assert.equal(last.kind, 'turn');
    if (last.events.some((e) => e.type === 'draw')) draws++;
    equalSides(r);
  }
  assert.ok(cards > 0, 'no card was played');
  assert.ok(draws > 0, 'no card was drawn');
  assert.equal(movers.size, 2);
  assert.equal(r.guest.view().pending, false);
});

test('2. rejection', () => {
  const r = room();
  const before = r.host.view().record;
  const move = { from: 12, to: 28 };
  const turnMsg = (turn, extra) => JSON.stringify({ t: 'turn', game: 1, n: 0, turn, ...extra });
  const unchanged = (text) => {
    r.channel.receive(text);
    assert.deepEqual(r.host.view().record, before, String(text).slice(0, 80));
  };

  // the host's turn: a move that is fine for White, sent by the guest
  unchanged(turnMsg({ move }));
  assert.equal(r.guest.play({ move }), false);
  playOne(r, { move });
  Object.assign(before, r.host.view().record);

  const reply = { from: 52, to: 36 };
  const good = (turn, extra) => turnMsg(turn, { n: 1, ...extra });
  const s = r.host.view().state;
  [
    'not json', '{"t":', 'null', '[]', '"turn"', 17, null, { t: 'turn' },
    JSON.stringify({ t: 'launch' }), JSON.stringify({ t: '__proto__' }), JSON.stringify({ t: 'constructor' }),
    JSON.stringify({ t: 'ask', game: 1, n: 1, kind: '<img src=x onerror=1>' }),
    JSON.stringify({ t: 'resign', game: '<b>1</b>' }),
    JSON.stringify({ t: 'answer', id: 1, ok: '<script>' }),
    good({ move: { ...reply, promo: '<i>' } }),
    good({ move: { from: 52, to: 64 } }),
    good({ move: { from: -1, to: 36 } }),
    good({ targets: [1, 2, 3], move: reply }),
    good({ move: { from: 52, to: 20 } }), // illegal
    good({ move: reply }, { n: 0 }), // stale
    good({ move: reply }, { game: 2 }),
    good({ card: s.hands.w.length ? s.hands.w[0].uid : s.decks.common[0].uid, targets: [], move: reply }), // not in hand
    'x'.repeat(100001)
  ].forEach(unchanged);
  assert.equal(r.host.view().online, true, '19 malformed messages so far');
  unchanged(JSON.stringify({ t: 'full' })); // wrong direction: the 20th
  assert.equal(r.host.view().online, false, '20 malformed messages close the channel');

  assert.equal(N.replay({ game: 1, seed: 1, turns: [{ move: { from: 0, to: 63 } }], ending: null }), null);
  assert.equal(N.replay(null), null);
  assert.equal(N.cleanCode(' abc-d ef '), 'ABCDEF');
  assert.equal(N.cleanCode('abcde0'), null);
  assert.equal(N.newCode(() => 0), 'AAAAAA');

  // extra fields are dropped, not stored
  const r2 = room('b');
  assert.equal(r2.guest.view().side, 'w');
  r2.channel.receive(turnMsg({ move: { ...move, evil: '<b>' }, evil: 1 }, { evil: 2 }));
  assert.deepEqual(r2.host.view().record.turns, [{ move }]);
});

test('3. asks, resign and rematch', () => {
  const r = room();
  const turns = () => r.host.view().record.turns.length;
  for (let i = 0; i < 3; i++) playOne(r, firstMove(r));

  // White (the host) moved last: one turn dropped
  assert.equal(r.host.ask('undo'), true);
  r.pump();
  assert.equal(r.guest.view().ask.by, 'w');
  assert.equal(r.guest.play(firstMove(r)), false, 'must answer first');
  r.guest.answer(true);
  r.pump();
  assert.equal(turns(), 2);
  assert.equal(r.guestLog[r.guestLog.length - 1].kind, 'reset');
  equalSides(r);

  // Black moved last, White asks: two turns dropped
  r.host.ask('undo');
  r.pump();
  r.guest.answer(true);
  r.pump();
  assert.equal(turns(), 0);
  equalSides(r);

  playOne(r, firstMove(r));
  assert.equal(r.guest.ask('undo'), false, 'no turn of its own yet');
  assert.equal(r.guest.ask('draw'), true);
  r.pump();
  r.host.answer(false);
  r.pump();
  assert.equal(r.host.view().ask, null);
  assert.equal(r.host.view().record.ending, null);
  assert.equal(turns(), 1);
  equalSides(r);

  assert.equal(r.host.ask('rematch'), false);
  r.guest.resign();
  r.pump();
  assert.deepEqual(r.guest.view().record.ending, { result: 'w', reason: 'resigned' });
  equalSides(r);

  r.guest.ask('rematch');
  r.pump();
  r.host.answer(true);
  r.pump();
  assert.equal(r.host.view().side, 'b');
  assert.equal(r.guest.view().side, 'w');
  assert.equal(r.guest.view().record.game, 2);
  assert.equal(r.guest.view().record.ending, null);
  assert.equal(turns(), 0);
  equalSides(r);
});

test('4. seat', () => {
  const r = room();
  playOne(r, firstMove(r));

  const strangerGot = [];
  let dropped = false;
  const stranger = r.host.connect((t) => strangerGot.push(t), () => { dropped = true; });
  stranger.receive(JSON.stringify({ t: 'hello', proto: N.PROTO, key: KEY2 }));
  assert.deepEqual(strangerGot.map((t) => N.decode(t).t), ['full']);
  assert.equal(dropped, true);
  assert.equal(r.host.view().online, true);

  const got = [];
  const again = r.host.connect((t) => got.push(t));
  again.receive(JSON.stringify({ t: 'hello', proto: N.PROTO, key: KEY }));
  const state = N.decode(got[0]);
  assert.equal(state.t, 'state');
  assert.deepEqual(state.turns, r.host.view().record.turns);

  // the old channel is ignored, closing it included
  const record = r.host.view().record;
  r.channel.receive(JSON.stringify({ t: 'resign', game: 1 }));
  r.channel.receive(JSON.stringify({ t: 'bye' }));
  r.channel.close();
  assert.deepEqual(r.host.view().record, record);
  assert.equal(r.host.view().online, true);
  assert.equal(r.host.view().joined, true);
  assert.equal(r.toGuest.length, 0);
});
