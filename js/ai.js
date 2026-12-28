/* Spoilsmate computer opponent. No DOM. Runs on the main thread in time slices.
 *
 *   think(state, level, onDone, opts) -> cancel()
 *
 * level: 'easy' | 'medium' | 'hard'. onDone(turn, info) is always called
 * asynchronously; turn is what engine.applyTurn accepts (null if the game is
 * over). info: {time, maxSlice, depth, score}. opts (tests): depth, time (ms),
 * minDelay (ms), seed.
 *
 * Root turns are applied with engine.simulate, so card rules live in one place.
 * Below the root the search uses its own make/unmake, without cards, draws or
 * repetition keys. state.decks and state.rng are never read.
 */
(function (root) {
  'use strict';

  var E = typeof module !== 'undefined' ? require('./engine.js') : root.SpoilsEngine;

  var LEVELS = {
    easy: { depth: 1, time: 300, noise: 80, cardChance: 1 / 3, replies: false },
    medium: { depth: 2, time: 1000, noise: 0, cardChance: 1, replies: false },
    hard: { depth: 4, time: 2500, noise: 0, cardChance: 1, replies: true }
  };
  var SLICE = 10;        // ms of work before handing the thread back
  var MIN_SHOW = 500;    // a turn is never delivered sooner than this
  var INF = 1e9, MATE = 1e6, MATED = MATE - 1000;
  var QMAX = 6;
  var CARDS_DEEP = 16;   // card turns kept for depth 2 and more
  var HOLD = { quick: 40, power: 60, rare: 120 };

  // ---------- geometry ----------
  var P = 1, N = 2, B = 3, R = 4, Q = 5, K = 6;
  var CODE = { p: P, n: N, b: B, r: R, q: Q, k: K };
  var LETTER = ['', 'p', 'n', 'b', 'r', 'q', 'k'];
  var VALUE = [0, 100, 320, 330, 500, 900, 0];
  var DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];
  var RAYS = [], KNIGHT = [], KING = [];
  function at(f, r) { return f >= 0 && f < 8 && r >= 0 && r < 8 ? r * 8 + f : -1; }
  (function () {
    var jumps = [[1, 2], [2, 1], [2, -1], [1, -2], [-1, -2], [-2, -1], [-2, 1], [-1, 2]];
    for (var s = 0; s < 64; s++) {
      var f = s & 7, r = s >> 3;
      KNIGHT.push(jumps.map(function (d) { return at(f + d[0], r + d[1]); }).filter(function (t) { return t >= 0; }));
      KING.push(DIRS.map(function (d) { return at(f + d[0], r + d[1]); }).filter(function (t) { return t >= 0; }));
      RAYS.push(DIRS.map(function (d) {
        var out = [], x = f + d[0], y = r + d[1];
        while (at(x, y) >= 0) { out.push(at(x, y)); x += d[0]; y += d[1]; }
        return out;
      }));
    }
  })();
  var CASTLE_MASK = [];
  for (var cm = 0; cm < 64; cm++) CASTLE_MASK.push(15);
  CASTLE_MASK[0] = 13; CASTLE_MASK[4] = 12; CASTLE_MASK[7] = 14;
  CASTLE_MASK[56] = 7; CASTLE_MASK[60] = 3; CASTLE_MASK[63] = 11;

  // ---------- piece-square tables (written with rank 8 first) ----------
  function table(rows) {
    var v = rows.trim().split(/\s+/).map(Number), out = [];
    for (var sq = 0; sq < 64; sq++) out.push(v[(7 - (sq >> 3)) * 8 + (sq & 7)]);
    return out;
  }
  var PST = [null,
    table('0 0 0 0 0 0 0 0  50 50 50 50 50 50 50 50  10 10 20 30 30 20 10 10  5 5 10 25 25 10 5 5 ' +
      '0 0 0 20 20 0 0 0  5 -5 -10 0 0 -10 -5 5  5 10 10 -20 -20 10 10 5  0 0 0 0 0 0 0 0'),
    table('-50 -40 -30 -30 -30 -30 -40 -50  -40 -20 0 0 0 0 -20 -40  -30 0 10 15 15 10 0 -30  -30 5 15 20 20 15 5 -30 ' +
      '-30 0 15 20 20 15 0 -30  -30 5 10 15 15 10 5 -30  -40 -20 0 5 5 0 -20 -40  -50 -40 -30 -30 -30 -30 -40 -50'),
    table('-20 -10 -10 -10 -10 -10 -10 -20  -10 0 0 0 0 0 0 -10  -10 0 5 10 10 5 0 -10  -10 5 5 10 10 5 5 -10 ' +
      '-10 0 10 10 10 10 0 -10  -10 10 10 10 10 10 10 -10  -10 5 0 0 0 0 5 -10  -20 -10 -10 -10 -10 -10 -10 -20'),
    table('0 0 0 0 0 0 0 0  5 10 10 10 10 10 10 5  -5 0 0 0 0 0 0 -5  -5 0 0 0 0 0 0 -5 ' +
      '-5 0 0 0 0 0 0 -5  -5 0 0 0 0 0 0 -5  -5 0 0 0 0 0 0 -5  0 0 0 5 5 0 0 0'),
    table('-20 -10 -10 -5 -5 -10 -10 -20  -10 0 0 0 0 0 0 -10  -10 0 5 5 5 5 0 -10  -5 0 5 5 5 5 0 -5 ' +
      '0 0 5 5 5 5 0 -5  -10 5 5 5 5 5 0 -10  -10 0 5 0 0 0 0 -10  -20 -10 -10 -5 -5 -10 -10 -20')
  ];
  var KING_MID = table('-30 -40 -40 -50 -50 -40 -40 -30  -30 -40 -40 -50 -50 -40 -40 -30  -30 -40 -40 -50 -50 -40 -40 -30 ' +
    '-30 -40 -40 -50 -50 -40 -40 -30  -20 -30 -30 -40 -40 -30 -30 -20  -10 -20 -20 -20 -20 -20 -20 -10 ' +
    '20 20 0 0 0 0 20 20  20 30 10 0 0 10 30 20');
  var KING_END = table('-50 -40 -30 -20 -20 -30 -40 -50  -30 -20 -10 0 0 -10 -20 -30  -30 -10 20 30 30 20 -10 -30 ' +
    '-30 -10 30 40 40 30 -10 -30  -30 -10 30 40 40 30 -10 -30  -30 -10 20 30 30 20 -10 -30 ' +
    '-30 -30 0 0 0 0 -30 -30  -50 -30 -30 -30 -30 -30 -30 -50');
  var PASSED = [0, 10, 15, 25, 40, 60, 90, 0];

  // white-positive material and square value of a piece (kings are scored in evaluate)
  function worth(p, sq) {
    if (p.t === K) return 0;
    var v = VALUE[p.t] + PST[p.t][p.c ? sq ^ 56 : sq];
    return p.c ? -v : v;
  }

  // ---------- internal position ----------
  function cardDeck(type) { return E.CARDS.byType[type].deck; }
  function load(s) {
    var pos = {
      b: new Array(64), side: s.turn === 'w' ? 0 : 1, ply: s.ply,
      castle: (s.castling.wK ? 1 : 0) | (s.castling.wQ ? 2 : 0) | (s.castling.bK ? 4 : 0) | (s.castling.bQ ? 8 : 0),
      ep: s.ep, walls: new Int32Array(64), shield: {}, freeze: {}, effects: s.effects,
      king: [-1, -1], score: 0, npm: 0, pawns: 0,
      hands: s.hands, captured: [s.captured.w.slice(), s.captured.b.slice()],
      pt: [s.pawnsTaken.w, s.pawnsTaken.b], hc: [0, 0], commons: [0, 0], hv: [0, 0]
    };
    for (var sq = 0; sq < 64; sq++) {
      var src = s.board[sq];
      if (!src) { pos.b[sq] = null; continue; }
      var p = pos.b[sq] = { id: src.id, c: src.c === 'w' ? 0 : 1, t: CODE[src.t], src: src };
      if (p.t === K) pos.king[p.c] = sq;
      else if (p.t === P) pos.pawns++;
      else pos.npm += VALUE[p.t];
      pos.score += worth(p, sq);
    }
    for (var i = 0; i < s.effects.length; i++) {
      var e = s.effects[i];
      if (e.kind === 'wall') pos.walls[e.sq] = e.until + 1; // stored +1 so 0 means none
      else pos[e.kind][e.id] = e.until + 1;
    }
    ['w', 'b'].forEach(function (c, n) {
      s.hands[c].forEach(function (card) {
        var rare = cardDeck(card.type) === 'rare';
        pos.hc[n]++;
        if (!rare) pos.commons[n]++;
        pos.hv[n] += rare ? 70 : 35;
      });
    });
    return pos;
  }
  function on(map, id, ply) { return map[id] > ply; }

  // `min`: walls with a stored value above it block. ply = now; ply+1 = after this turn.
  function attacked(pos, sq, by, min) {
    var b = pos.b, walls = pos.walls, i, j, p, f = sq & 7, r = (sq >> 3) - (by ? -1 : 1);
    if (r >= 0 && r < 8) {
      if (f > 0 && (p = b[r * 8 + f - 1]) && p.c === by && p.t === P) return true;
      if (f < 7 && (p = b[r * 8 + f + 1]) && p.c === by && p.t === P) return true;
    }
    var list = KNIGHT[sq];
    for (i = 0; i < list.length; i++) if ((p = b[list[i]]) && p.c === by && p.t === N) return true;
    list = KING[sq];
    for (i = 0; i < list.length; i++) if ((p = b[list[i]]) && p.c === by && p.t === K) return true;
    var rays = RAYS[sq];
    for (i = 0; i < 8; i++) {
      var ray = rays[i];
      for (j = 0; j < ray.length; j++) {
        if (walls[ray[j]] > min) break;
        p = b[ray[j]];
        if (!p) continue;
        if (p.c === by && (p.t === Q || p.t === (i < 4 ? R : B))) return true;
        break;
      }
    }
    return false;
  }
  function inCheck(pos) {
    var k = pos.king[pos.side];
    return k >= 0 && attacked(pos, k, pos.side ^ 1, pos.ply);
  }

  // ---------- move generation: a move is from | to << 6 | promotion << 12 ----------
  function generate(pos, capturesOnly, out) {
    var b = pos.b, walls = pos.walls, ply = pos.ply, side = pos.side;
    function capturable(sq) {
      var v = b[sq];
      return v && v.c !== side && v.t !== K && !on(pos.shield, v.id, ply);
    }
    for (var from = 0; from < 64; from++) {
      var p = b[from];
      if (!p || p.c !== side || on(pos.freeze, p.id, ply)) continue;
      var t = p.t, i, j, to, v;
      if (t === P) {
        var dir = side ? -8 : 8, last = side ? 0 : 7, one = from + dir;
        if (one >= 0 && one < 64 && !b[one] && !(walls[one] > ply)) {
          if ((one >> 3) === last) {
            out.push(from | one << 6 | Q << 12);
            if (!capturesOnly) out.push(from | one << 6 | N << 12, from | one << 6 | R << 12, from | one << 6 | B << 12);
          } else if (!capturesOnly) {
            out.push(from | one << 6);
            var two = one + dir;
            if ((from >> 3) === (side ? 6 : 1) && !b[two] && !(walls[two] > ply)) out.push(from | two << 6);
          }
        }
        for (i = -1; i <= 1; i += 2) {
          to = at((from & 7) + i, (from >> 3) + (side ? -1 : 1));
          if (to < 0 || walls[to] > ply) continue;
          if (capturable(to)) {
            if ((to >> 3) === last) {
              out.push(from | to << 6 | Q << 12);
              if (!capturesOnly) out.push(from | to << 6 | N << 12, from | to << 6 | R << 12, from | to << 6 | B << 12);
            } else out.push(from | to << 6);
          } else if (!b[to] && pos.ep.length) {
            for (j = 0; j < pos.ep.length; j++) {
              var e = pos.ep[j];
              v = b[e.victimSq];
              if (e.sq === to && v && v.t === P && capturable(e.victimSq)) { out.push(from | to << 6); break; }
            }
          }
        }
      } else if (t === N || t === K) {
        var list = t === N ? KNIGHT[from] : KING[from];
        for (i = 0; i < list.length; i++) {
          to = list[i];
          if (walls[to] > ply) continue;
          if (b[to] ? capturable(to) : !capturesOnly) out.push(from | to << 6);
        }
        if (t === K && !capturesOnly && from === (side ? 60 : 4)) castles(pos, from, out);
      } else {
        var lo = t === B ? 4 : 0, hi = t === R ? 4 : 8;
        for (i = lo; i < hi; i++) {
          var ray = RAYS[from][i];
          for (j = 0; j < ray.length; j++) {
            to = ray[j];
            if (walls[to] > ply) break;
            if (b[to]) { if (capturable(to)) out.push(from | to << 6); break; }
            if (!capturesOnly) out.push(from | to << 6);
          }
        }
      }
    }
    return out;
  }
  function castles(pos, from, out) {
    var side = pos.side, base = side ? 56 : 0;
    function clear(sq) { return !pos.b[sq] && !(pos.walls[sq] > pos.ply); }
    function safe(a, b, c) {
      return !attacked(pos, a, side ^ 1, pos.ply) && !attacked(pos, b, side ^ 1, pos.ply) && !attacked(pos, c, side ^ 1, pos.ply);
    }
    function rook(sq) { var r = pos.b[sq]; return r && r.c === side && r.t === R; }
    if (pos.castle & (side ? 4 : 1) && rook(base + 7) && clear(base + 5) && clear(base + 6) && safe(base + 4, base + 5, base + 6)) {
      out.push(from | (base + 6) << 6);
    }
    if (pos.castle & (side ? 8 : 2) && rook(base) && clear(base + 1) && clear(base + 2) && clear(base + 3) && safe(base + 4, base + 3, base + 2)) {
      out.push(from | (base + 2) << 6);
    }
  }

  // Moves a piece. `half` keeps the same side to move (first half of Second Wind).
  function make(pos, m, half) {
    var from = m & 63, to = (m >> 6) & 63, promo = m >> 12, b = pos.b, side = pos.side, p = b[from];
    var u = {
      m: m, p: p, vsq: to, v: b[to], castle: pos.castle, ep: pos.ep, score: pos.score, npm: pos.npm, pawns: pos.pawns,
      king: pos.king[side], pt: pos.pt[side], hc0: pos.hc[0], hc1: pos.hc[1], c0: pos.commons[0], c1: pos.commons[1],
      hv0: pos.hv[0], hv1: pos.hv[1], half: half
    };
    if (p.t === P && !u.v && (from & 7) !== (to & 7)) { u.vsq = to - (side ? -8 : 8); u.v = b[u.vsq]; }
    var v = u.v, newEp = [];
    if (v) {
      b[u.vsq] = null;
      pos.score -= worth(v, u.vsq);
      pos.captured[v.c].push(v.src);
      if (v.t === P) { pos.pawns--; pos.pt[side]++; } else pos.npm -= VALUE[v.t];
      // the card this capture would draw
      if ((v.t !== P || pos.pt[side] % 2 === 0) && pos.hc[side] < 3) {
        pos.hc[side]++; pos.commons[side]++; pos.hv[side] += 35;
      }
      if (v.t === R || v.t === Q) {
        if (pos.hc[v.c] < 3) { pos.hc[v.c]++; pos.hv[v.c] += 70; }
        else if (pos.commons[v.c]) { pos.commons[v.c]--; pos.hv[v.c] += 35; }
      }
    }
    pos.score -= worth(p, from);
    b[from] = null;
    var q = p;
    if (promo) {
      q = { id: p.id, c: p.c, t: promo, src: { id: p.id, c: p.src.c, t: LETTER[promo], home: p.src.home, promoted: true } };
      pos.pawns--; pos.npm += VALUE[promo];
    }
    b[to] = q;
    pos.score += worth(q, to);
    pos.castle &= CASTLE_MASK[from] & CASTLE_MASK[to];
    if (p.t === K) {
      pos.king[side] = to;
      if (to - from === 2 || from - to === 2) {
        var rf = to > from ? from + 3 : from - 4, rt = (from + to) >> 1, rk = b[rf];
        b[rf] = null; b[rt] = rk;
        pos.score += worth(rk, rt) - worth(rk, rf);
        pos.castle &= CASTLE_MASK[rf];
        u.rf = rf; u.rt = rt;
      }
    } else if (p.t === P && (to - from === 16 || from - to === 16)) newEp.push({ sq: (from + to) >> 1, victimSq: to });
    if (!half) { pos.ep = newEp; pos.side ^= 1; pos.ply++; }
    return u;
  }
  function unmake(pos, u) {
    var from = u.m & 63, to = (u.m >> 6) & 63, b = pos.b;
    if (!u.half) { pos.side ^= 1; pos.ply--; }
    var side = pos.side;
    if (u.rf !== undefined) { b[u.rf] = b[u.rt]; b[u.rt] = null; }
    b[to] = null;
    b[from] = u.p;
    if (u.v) { b[u.vsq] = u.v; pos.captured[u.v.c].pop(); }
    pos.castle = u.castle; pos.ep = u.ep; pos.score = u.score; pos.npm = u.npm; pos.pawns = u.pawns;
    pos.king[side] = u.king; pos.pt[side] = u.pt;
    pos.hc[0] = u.hc0; pos.hc[1] = u.hc1; pos.commons[0] = u.c0; pos.commons[1] = u.c1; pos.hv[0] = u.hv0; pos.hv[1] = u.hv1;
  }
  // After make(pos, m): was the mover's king left safe, with expiring walls gone?
  function moverSafe(pos) {
    var mover = pos.side ^ 1, k = pos.king[mover];
    return k < 0 || !attacked(pos, k, pos.side, pos.ply);
  }
  function hasOrdinary(pos) {
    var moves = generate(pos, false, []);
    for (var i = 0; i < moves.length; i++) {
      var u = make(pos, moves[i]), ok = moverSafe(pos);
      unmake(pos, u);
      if (ok) return true;
    }
    return false;
  }

  // ---------- evaluation (centipawns, from the side to move) ----------
  var wMin = new Int8Array(10), bMax = new Int8Array(10);
  function evaluate(pos) {
    var b = pos.b, v = pos.score + pos.hv[0] - pos.hv[1] + (pos.pt[0] & 1 ? 15 : 0) - (pos.pt[1] & 1 ? 15 : 0);
    var sq, p, f, r;
    if (!pos.pawns && pos.npm <= 330 && !pos.hands.w.length && !pos.hands.b.length) return 0;
    var endgame = pos.npm <= 2600;
    var wk = pos.king[0], bk = pos.king[1], table_ = endgame ? KING_END : KING_MID;
    if (wk >= 0) v += table_[wk];
    if (bk >= 0) v -= table_[bk ^ 56];
    if (pos.pawns) {
      var list = [];
      for (f = 0; f < 10; f++) { wMin[f] = 8; bMax[f] = -1; }
      for (sq = 8; sq < 56; sq++) {
        p = b[sq];
        if (!p || p.t !== P) continue;
        list.push(sq);
        f = (sq & 7) + 1; r = sq >> 3;
        if (p.c) { if (r > bMax[f]) bMax[f] = r; } else if (r < wMin[f]) wMin[f] = r;
      }
      for (var i = 0; i < list.length; i++) {
        sq = list[i]; p = b[sq]; f = (sq & 7) + 1; r = sq >> 3;
        if (p.c) { if (wMin[f - 1] >= r && wMin[f] >= r && wMin[f + 1] >= r) v -= PASSED[7 - r]; }
        else if (bMax[f - 1] <= r && bMax[f] <= r && bMax[f + 1] <= r) v += PASSED[r];
      }
    }
    if (!endgame) v += shelter(pos, wk, 0) - shelter(pos, bk, 1);
    // drive a bare king to the edge when well ahead
    if (endgame && wk >= 0 && bk >= 0 && (v > 400 || v < -400)) {
      var loser = v > 0 ? bk : wk;
      var edge = Math.abs(2 * (loser & 7) - 7) + Math.abs(2 * (loser >> 3) - 7);
      var near = 14 - Math.abs((wk & 7) - (bk & 7)) - Math.abs((wk >> 3) - (bk >> 3));
      v += (v > 0 ? 1 : -1) * (edge * 5 + near * 4);
    }
    return pos.side ? -v : v;
  }
  function shelter(pos, k, c) {
    if (k < 0 || (c ? k >> 3 < 6 : k >> 3 > 1)) return 0;
    var dir = c ? -8 : 8, sum = 0;
    for (var d = -1; d <= 1; d++) {
      var f = (k & 7) + d;
      if (f < 0 || f > 7) continue;
      var s1 = k + d + dir, s2 = s1 + dir, p = pos.b[s1];
      if (p && p.t === P && p.c === c) sum += 14;
      else if ((p = pos.b[s2]) && p.t === P && p.c === c) sum += 7;
    }
    return sum;
  }

  // ---------- can a card save a player with no ordinary move? ----------
  function engineState(pos) {
    var board = new Array(64);
    for (var i = 0; i < 64; i++) board[i] = pos.b[i] ? pos.b[i].src : null;
    var c = pos.castle;
    return cleanState({
      board: board, turn: pos.side ? 'b' : 'w', ply: pos.ply,
      castling: { wK: !!(c & 1), wQ: !!(c & 2), bK: !!(c & 4), bQ: !!(c & 8) }, ep: pos.ep,
      effects: pos.effects.filter(function (e) { return e.until >= pos.ply; }),
      hands: pos.hands, captured: { w: pos.captured[0], b: pos.captured[1] },
      pawnsTaken: { w: pos.pt[0], b: pos.pt[1] }, halfmove: 0, positions: {}
    });
  }
  // Copies only what the computer may read: never decks or rng.
  function cleanState(s) {
    return {
      board: s.board, turn: s.turn, ply: s.ply, castling: s.castling, ep: s.ep, effects: s.effects,
      hands: s.hands, captured: s.captured, pawnsTaken: s.pawnsTaken, halfmove: s.halfmove,
      positions: s.positions || {}, discards: { common: [], rare: [] },
      status: { over: false, result: null, reason: null, inCheck: false, cardOnly: false }
    };
  }
  function cardSaves(pos) {
    var colour = pos.side ? 'b' : 'w', hand = pos.hands[colour];
    if (!hand.length) return false;
    var S = null, seen = {};
    for (var i = 0; i < hand.length; i++) {
      var card = hand[i], type = card.type;
      // none of these can create a move where there is none
      if (seen[type] || type === 'shield' || type === 'freeze' || type === 'secondwind') continue;
      seen[type] = true;
      if (!S) S = engineState(pos);
      var lists = allTargets(S, pos, type);
      for (var j = 0; j < lists.length; j++) {
        if (type !== 'sidestep') {
          if (E.simulate(S, { card: card.uid, targets: lists[j] })) return true;
          continue;
        }
        var moves = sidestepMoves(pos, lists[j]);
        for (var m = 0; m < moves.length; m++) {
          if (E.simulate(S, { card: card.uid, targets: lists[j], move: unpack(moves[m]) })) return true;
        }
      }
    }
    return false;
  }

  // ---------- search ----------
  function newSearch() { return { killers: [], history: new Int32Array(4096) }; }
  function order(ctx, pos, moves, ply) {
    var b = pos.b, keys = new Array(moves.length), k = ctx.killers[ply] || 0, i, j;
    for (i = 0; i < moves.length; i++) {
      var m = moves[i], v = b[(m >> 6) & 63], key;
      if (v) key = 1e7 + VALUE[v.t] * 16 - VALUE[b[m & 63].t];
      else if (m >> 12) key = m >> 12 === Q ? 9e6 : -1;
      else key = m === k ? 8e6 : ctx.history[m & 4095];
      keys[i] = key;
    }
    for (i = 1; i < moves.length; i++) { // insertion sort, lists are short
      var mv = moves[i], kv = keys[i];
      for (j = i - 1; j >= 0 && keys[j] < kv; j--) { moves[j + 1] = moves[j]; keys[j + 1] = keys[j]; }
      moves[j + 1] = mv; keys[j + 1] = kv;
    }
    return moves;
  }
  // Score for the side to move when it has no ordinary move.
  function stuck(pos, check, ply) {
    if (cardSaves(pos)) return evaluate(pos) - 150;
    return check ? -MATE + ply : 0;
  }
  function quiesce(ctx, pos, alpha, beta, qd, ply) {
    var check = qd === 0 && inCheck(pos), best = -INF, i, u, score;
    if (qd === 0 && !check && !hasOrdinary(pos)) return stuck(pos, false, ply);
    if (!check) {
      best = evaluate(pos);
      if (best >= beta || qd >= QMAX) return best;
      if (best > alpha) alpha = best;
    }
    var moves = order(ctx, pos, generate(pos, !check, []), ply), any = false;
    for (i = 0; i < moves.length; i++) {
      var victim = pos.b[(moves[i] >> 6) & 63];
      // a capture that cannot reach alpha even with a free card
      if (!check && victim && !(moves[i] >> 12) && best + VALUE[victim.t] + 200 < alpha) continue;
      u = make(pos, moves[i]);
      if (!moverSafe(pos)) { unmake(pos, u); continue; }
      any = true;
      score = -quiesce(ctx, pos, -beta, -alpha, qd + 1, ply + 1);
      unmake(pos, u);
      if (score > best) {
        best = score;
        if (score > alpha) alpha = score;
        if (alpha >= beta) break;
      }
    }
    if (check && !any) return stuck(pos, true, ply);
    return best;
  }
  function cutoff(ctx, pos, m, depth, ply) {
    if (!pos.b[(m >> 6) & 63]) { ctx.killers[ply] = m; ctx.history[m & 4095] += depth * depth; }
  }
  function shallow(ctx, pos, depth, alpha, beta, ply) {
    if (depth <= 0) return quiesce(ctx, pos, alpha, beta, 0, ply);
    var moves = order(ctx, pos, generate(pos, false, []), ply), best = -INF;
    for (var i = 0; i < moves.length; i++) {
      var u = make(pos, moves[i]);
      if (!moverSafe(pos)) { unmake(pos, u); continue; }
      var score = -shallow(ctx, pos, depth - 1, -beta, -alpha, ply + 1);
      unmake(pos, u);
      if (score > best) {
        best = score;
        if (score > alpha) alpha = score;
        if (alpha >= beta) { cutoff(ctx, pos, moves[i], depth, ply); break; }
      }
    }
    if (best === -INF) return stuck(pos, inCheck(pos), ply);
    return best;
  }
  function* deep(ctx, pos, depth, alpha, beta, ply) {
    // yields one ply earlier than "depth 2 or more", so a step stays a few ms
    if (depth < 1) return shallow(ctx, pos, depth, alpha, beta, ply);
    yield;
    var moves = order(ctx, pos, generate(pos, false, []), ply), best = -INF;
    for (var i = 0; i < moves.length; i++) {
      var u = make(pos, moves[i]);
      if (!moverSafe(pos)) { unmake(pos, u); continue; }
      var score = -(yield* deep(ctx, pos, depth - 1, -beta, -alpha, ply + 1));
      unmake(pos, u);
      if (score > best) {
        best = score;
        if (score > alpha) alpha = score;
        if (alpha >= beta) { cutoff(ctx, pos, moves[i], depth, ply); break; }
      }
    }
    if (best === -INF) return stuck(pos, inCheck(pos), ply);
    return best;
  }

  // ---------- card shortlists (DESIGN.md section 6) ----------
  function unpack(m) {
    var move = { from: m & 63, to: (m >> 6) & 63 };
    if (m >> 12) move.promo = LETTER[m >> 12];
    return move;
  }
  function squares(pos, test) {
    var out = [];
    for (var sq = 0; sq < 64; sq++) if (test(pos.b[sq], sq)) out.push(sq);
    return out;
  }
  // Every plausible target list for a card; simulate() rejects the illegal ones.
  function allTargets(S, pos, type) {
    var side = pos.side, lists = [], i;
    var own = squares(pos, function (p) { return p && p.c === side; });
    function free(sq) { return !pos.b[sq] && !(pos.walls[sq] > pos.ply); }
    switch (type) {
      case 'sidestep':
        own.forEach(function (a) {
          if (pos.b[a].t !== P) return;
          if ((a & 7) > 0 && free(a - 1)) lists.push([a, a - 1]);
          if ((a & 7) < 7 && free(a + 1)) lists.push([a, a + 1]);
        });
        break;
      case 'stride':
        if (pos.king[side] >= 0) RAYS[pos.king[side]].forEach(function (ray) {
          if (ray.length > 1 && free(ray[0]) && free(ray[1])) lists.push([ray[1]]);
        });
        break;
      case 'leap':
        own.forEach(function (a) {
          var t = pos.b[a].t;
          if (t !== B && t !== R && t !== Q) return;
          for (var d = t === B ? 4 : 0; d < (t === R ? 4 : 8); d++) {
            var passed = false;
            RAYS[a][d].forEach(function (to) {
              if (!free(to)) passed = true;
              else if (passed) lists.push([a, to]);
            });
          }
        });
        break;
      case 'swap':
        for (i = 0; i < own.length; i++) for (var j = i + 1; j < own.length; j++) {
          var x = pos.b[own[i]].t, y = pos.b[own[j]].t;
          if (x !== y && x !== K && y !== K) lists.push([own[i], own[j]]);
        }
        break;
      case 'march':
        var pawns = own.filter(function (a) { return pos.b[a].t === P; });
        pawns.forEach(function (a, n) {
          pawns.forEach(function (b, k) {
            // order only matters when one pawn clears the way for the other
            if (a !== b && (n < k || Math.abs(a - b) === 8)) lists.push([a, b]);
          });
        });
        break;
      case 'retreat':
        own.forEach(function (a) {
          var p = pos.b[a].src;
          if (p.t !== 'k' && !p.promoted && p.home !== null && p.home !== a && free(p.home)) lists.push([a]);
        });
        break;
      case 'revive':
        S.captured[S.turn].forEach(function (p) {
          if (!p.promoted && (p.t === 'n' || p.t === 'b') && p.home !== null && free(p.home)) lists.push([p.home]);
        });
        break;
      case 'wall':
        lists = squares(pos, function (p, sq) { return free(sq); }).map(function (sq) { return [sq]; });
        break;
    }
    return lists;
  }
  function wallSquares(pos) {
    var side = pos.side, enemy = side ^ 1, out = [];
    function add(sq) {
      if (sq >= 0 && sq < 64 && !pos.b[sq] && !(pos.walls[sq] > pos.ply) && out.indexOf(sq) < 0) out.push(sq);
    }
    for (var from = 0; from < 64; from++) {
      var p = pos.b[from];
      if (!p || p.c !== enemy) continue;
      if (p.t === B || p.t === R || p.t === Q) {
        for (var d = p.t === B ? 4 : 0; d < (p.t === R ? 4 : 8); d++) {
          var ray = RAYS[from][d], between = [];
          for (var j = 0; j < ray.length; j++) {
            if (pos.walls[ray[j]] > pos.ply) break;
            var v = pos.b[ray[j]];
            if (!v) { between.push(ray[j]); continue; }
            if (v.c === side && (v.t === K || v.t === Q || v.t === R)) between.forEach(add);
            break;
          }
        }
      } else if (p.t === P) {
        if (enemy ? (from >> 3) <= 3 : (from >> 3) >= 4) add(from + (enemy ? -8 : 8));
      }
    }
    if (pos.king[enemy] >= 0) KING[pos.king[enemy]].forEach(add);
    return out;
  }
  // Is this piece attacking or defending something?
  function busy(pos, from) {
    var p = pos.b[from];
    if (p.t === P) {
      var r = (from >> 3) + (p.c ? -1 : 1);
      return !!((at((from & 7) - 1, r) >= 0 && pos.b[at((from & 7) - 1, r)]) || (at((from & 7) + 1, r) >= 0 && pos.b[at((from & 7) + 1, r)]));
    }
    if (p.t === N) return KNIGHT[from].some(function (sq) { return pos.b[sq]; });
    return [4, 5, 6, 7].some(function (d) {
      var ray = RAYS[from][d];
      for (var i = 0; i < ray.length; i++) {
        if (pos.walls[ray[i]] > pos.ply) return false;
        if (pos.b[ray[i]]) return true;
      }
      return false;
    });
  }
  // Moves available after a sidestep: the sidestepped pawn stays put.
  function sidestepMoves(pos, g) {
    var p = pos.b[g[0]];
    pos.b[g[0]] = null; pos.b[g[1]] = p;
    var moves = generate(pos, false, []).filter(function (m) { return (m & 63) !== g[1]; });
    pos.b[g[0]] = p; pos.b[g[1]] = null;
    return moves;
  }

  // Simulates a turn and scores it shallowly for the player who makes it.
  function trial(ctx, S, turn) {
    var child = E.simulate(S, turn);
    if (!child) return null;
    return { turn: turn, child: child, est: -quiesce(ctx, load(child), -INF, INF, 0, 1) };
  }
  function best(list, n) {
    list.sort(function (a, b) { return b.est - a.est; });
    return n < list.length ? list.slice(0, n) : list;
  }
  /* Card turns worth searching for the player to move in S. `full` (no ordinary
   * move exists) keeps every legal one. Yields often; stops early after `until`. */
  function* shortlist(ctx, S, full, until) {
    var pos = load(S), side = pos.side, out = [], seen = {};
    var hand = S.hands[S.turn];
    function late() { return !full && until && Date.now() > until; }
    function* score(turns, keep) {
      var found = [];
      for (var i = 0; i < turns.length; i++) {
        var t = trial(ctx, S, turns[i]);
        if (t) found.push(t);
        yield;
        if (late()) break;
      }
      return keep ? best(found, keep) : found;
    }
    function add(list, uid, type) {
      var kind = E.CARDS.byType[type].kind;
      list.forEach(function (t) { t.uid = uid; t.kind = kind; out.push(t); });
    }
    for (var c = 0; c < hand.length && !late(); c++) {
      var card = hand[c], type = card.type, uid = card.uid;
      if (seen[type]) continue;
      seen[type] = true;
      var lists, i, moves, keep;
      var withMoves = function (g, ms) { return ms.map(function (m) { return { card: uid, targets: g, move: unpack(m) }; }); };
      if (type === 'shield' || type === 'freeze') {
        if (full) continue; // neither adds a move
        var targets = type === 'shield'
          ? squares(pos, function (p, sq) { return p && p.c === side && p.t !== K && attacked(pos, sq, side ^ 1, pos.ply); })
          : squares(pos, function (p, sq) { return p && p.c !== side && p.t <= B && !on(pos.freeze, p.id, pos.ply) && busy(pos, sq); });
        targets.sort(function (a, b) { return pos.b[b].t - pos.b[a].t; });
        targets = targets.slice(0, 3);
        for (i = 0; i < targets.length; i++) {
          moves = generate(pos, false, []);
          add(yield* score(withMoves([targets[i]], moves), 8), uid, type);
        }
      } else if (type === 'sidestep') {
        lists = allTargets(S, pos, type);
        for (i = 0; i < lists.length && !late(); i++) {
          add(yield* score(withMoves(lists[i], sidestepMoves(pos, lists[i])), 6), uid, type);
        }
      } else if (type === 'secondwind') {
        var firsts = [];
        moves = generate(pos, false, []);
        for (i = 0; i < moves.length; i++) {
          var u = make(pos, moves[i], true);
          var k = pos.king[side], safe = k < 0 || !attacked(pos, k, side ^ 1, pos.ply);
          unmake(pos, u);
          if (!safe) continue;
          var t = trial(ctx, S, { move: unpack(moves[i]) });
          firsts.push({ m: moves[i], est: t ? t.est : -INF });
          yield;
        }
        firsts = best(firsts, full ? INF : 8);
        for (i = 0; i < firsts.length && !late(); i++) {
          var first = firsts[i].m, u1 = make(pos, first, true);
          var moved = [pos.b[(first >> 6) & 63].id];
          if (u1.rt !== undefined) moved.push(pos.b[u1.rt].id);
          var seconds = generate(pos, false, []).filter(function (m) {
            var p = pos.b[m & 63];
            return moved.indexOf(p.id) < 0 && !pos.b[(m >> 6) & 63] && !(p.t === P && (m & 7) !== ((m >> 6) & 7));
          });
          unmake(pos, u1);
          keep = full ? 0 : 5;
          add(yield* score(seconds.map(function (m) {
            return { card: uid, targets: [], move: unpack(first), move2: unpack(m) };
          }), keep), uid, type);
        }
      } else {
        lists = type === 'wall' && !full ? wallSquares(pos).map(function (sq) { return [sq]; }) : allTargets(S, pos, type);
        keep = full ? 0 : type === 'wall' ? 6 : type === 'stride' ? 0 : 8;
        add(yield* score(lists.map(function (g) { return { card: uid, targets: g }; }), keep), uid, type);
      }
    }
    return out;
  }

  // ---------- choosing a turn ----------
  // Runs a search generator, giving up (null) once the clock passes `stop`.
  function* limited(gen, stop) {
    for (;;) {
      var step = gen.next();
      if (step.done) return step.value;
      if (stop && Date.now() > stop) return null;
      yield;
    }
  }
  function holding(state, entry) {
    var h = HOLD[entry.kind];
    return state.hands[state.turn].length >= 3 ? h / 2 : h;
  }
  // A child that would draw by repetition or the 100-ply rule is worth nothing.
  function drawn(state, child) {
    return child.halfmove >= 100 || (state.positions[E.positionKey(child)] || 0) >= 2;
  }
  /* Scores one root entry at `depth`. Values at or below `floor` come back as
   * upper bounds, which is all the caller needs. */
  function* rootScore(ctx, entry, depth, floor) {
    if (entry.draw) return 0;
    return -(yield* deep(ctx, load(entry.child), depth - 1, -INF, -floor, 1));
  }
  function* decide(ctx, state, cfg, job) {
    var moves = E.legalMoves(state), ordinary = [], i;
    for (i = 0; i < moves.length; i++) {
      var child = E.simulate(state, { move: moves[i] });
      if (!child) continue;
      ordinary.push({ turn: { move: moves[i] }, child: child, draw: drawn(state, child), est: 0 });
      yield;
    }
    var forced = !ordinary.length;
    var noise = ordinary.concat(); // one roll per turn, kept across depths
    var roll = function () { return cfg.noise ? (ctx.random() * 2 - 1) * cfg.noise : 0; };
    noise.forEach(function (e) { e.noise = roll(); });
    var current = evaluate(load(state));

    for (i = 0; i < ordinary.length; i++) {
      var t = ordinary[i];
      t.est = t.draw ? 0 : -quiesce(ctx, load(t.child), -INF, INF, 0, 1);
      yield;
    }
    best(ordinary, INF);
    job.fallback = ordinary.length ? ordinary[0].turn : null;

    var cards = [];
    if (state.hands[state.turn].length && (forced || ctx.random() < cfg.cardChance)) {
      cards = yield* shortlist(ctx, state, forced, job.start + cfg.time * 0.5);
      cards.forEach(function (e) { e.noise = roll(); e.draw = drawn(state, e.child); });
      best(cards, INF);
      if (forced && cards.length) job.fallback = cards[0].turn;
    }
    if (!ordinary.length && !cards.length) return null;

    // how many of the best entries need exact scores
    var exact = cfg.noise ? INF : cfg.replies ? 3 : 1;
    var ranked = null, reached = 0;
    var stop = job.start + cfg.time * (cfg.replies ? 0.65 : 1);
    for (var depth = 1; depth <= cfg.depth; depth++) {
      var tops = [], results = [], bestOrdinary = -INF, aborted = false;
      var all = ordinary.concat(cards), free = false;
      for (i = 0; i < all.length; i++) {
        var e = all[i], h = 0;
        if (i === ordinary.length) {
          free = bestOrdinary <= current - 300 || bestOrdinary <= -MATED;
        }
        if (e.uid !== undefined && !free) h = holding(state, e);
        var floor = tops.length >= exact ? tops[exact - 1] : -INF;
        // depth 1 always finishes, so there is something to choose from
        var raw = yield* limited(rootScore(ctx, e, depth, floor === -INF ? -INF : floor + h - e.noise), depth > 1 && stop);
        if (raw === null) { aborted = true; break; }
        var v = raw - h + e.noise;
        results.push({ e: e, v: v });
        if (e.uid === undefined && raw > bestOrdinary) bestOrdinary = raw;
        tops.push(v); tops.sort(function (a, b) { return b - a; });
        yield;
      }
      results.sort(function (a, b) { return b.v - a.v; }); // stable: ties stay ordinary
      if (aborted) {
        // a partial pass counts if it got as far as the previous best
        var previous = ranked[0].e;
        if (results.some(function (r) { return r.e === previous; })) ranked = results;
        break;
      }
      ranked = results;
      reached = depth;
      job.depth = depth;
      job.score = ranked[0].v;
      job.fallback = ranked[0].e.turn;
      // search the best first next time, and drop the weaker card turns
      ordinary = results.filter(function (r) { return r.e.uid === undefined; }).map(function (r) { return r.e; });
      cards = results.filter(function (r) { return r.e.uid !== undefined; }).map(function (r) { return r.e; });
      if (!forced) cards = cards.slice(0, CARDS_DEEP);
      if (ranked[0].v >= MATED || all.length === 1) break;
      if (Date.now() - job.start > cfg.time * (cfg.replies ? 0.35 : 0.5)) break;
    }

    if (cfg.replies && ranked.length > 1 && ranked[0].v < MATED) {
      return yield* checkReplies(ctx, ranked.slice(0, 3), reached, job);
    }
    return ranked[0].e.turn;
  }
  // Lowers the best three turns by what the opponent's cards could do to them.
  function* checkReplies(ctx, top, depth, job) {
    var inner = Math.max(0, Math.min(2, depth - 2));
    for (var i = 0; i < top.length && Date.now() < job.deadline; i++) {
      var r = top[0];
      if (r.checked) break; // already checked and still best
      r.checked = true;
      var reply = r.e.child;
      if (!r.e.draw && reply.hands[reply.turn].length && r.v > -MATED) {
        var state = cleanState(reply);
        var list = yield* shortlist(ctx, state, false, job.deadline);
        best(list, INF);
        for (var j = 0; j < list.length; j++) {
          var h = holding(state, list[j]);
          var mine = yield* limited(deep(ctx, load(list[j].child), inner, -INF, r.v - h, 2), job.deadline);
          if (mine === null) break;
          if (mine < r.v - h) r.v = mine;
          yield;
        }
      }
      top.sort(function (a, b) { return b.v - a.v; });
    }
    job.score = top[0].v;
    return top[0].e.turn;
  }

  // ---------- runner ----------
  function mulberry(seed) {
    var a = seed | 0;
    return function () {
      a = (a + 0x6D2B79F5) | 0;
      var x = Math.imul(a ^ (a >>> 15), 1 | a);
      x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
      return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
    };
  }
  var seeds = mulberry(Date.now());
  var clock = typeof performance !== 'undefined' ? function () { return performance.now(); } : Date.now;

  function think(state, level, onDone, opts) {
    opts = opts || {};
    var base = LEVELS[level] || LEVELS.medium;
    var cfg = {
      depth: opts.depth || base.depth, time: opts.time || base.time, noise: base.noise,
      cardChance: base.cardChance, replies: base.replies
    };
    var minDelay = opts.minDelay !== undefined ? opts.minDelay : MIN_SHOW;
    var ctx = newSearch();
    ctx.random = opts.seed !== undefined ? mulberry(opts.seed) : mulberry(seeds() * 4294967296);
    var job = { start: Date.now(), fallback: null, depth: 0, score: null };
    job.deadline = job.start + cfg.time;
    var over = state.status && state.status.over;
    var gen = null, timer = null, cancelled = false, maxSlice = 0;

    function finish(turn) {
      var spent = Date.now() - job.start;
      var info = { time: spent, maxSlice: maxSlice, depth: job.depth, score: job.score };
      timer = setTimeout(function () {
        if (!cancelled) onDone(turn, info);
      }, Math.max(0, minDelay - spent));
    }
    function slice() {
      if (cancelled) return;
      var t0 = clock(), step = null, turn;
      try {
        if (!gen) gen = decide(ctx, cleanState(state), cfg, job);
        do {
          step = gen.next();
        } while (!step.done && clock() - t0 < SLICE);
        turn = step.value;
      } catch (err) {
        // never leave the game waiting
        if (typeof console !== 'undefined') console.error(err);
        step = { done: true };
        turn = job.fallback || anyTurn(state);
      }
      maxSlice = Math.max(maxSlice, clock() - t0);
      if (step.done) finish(turn);
      else timer = setTimeout(slice, 0);
    }
    if (over) finish(null);
    else timer = setTimeout(slice, 0);

    return function cancel() {
      cancelled = true;
      clearTimeout(timer);
    };
  }
  function anyTurn(state) {
    var moves = E.legalMoves(state);
    if (moves.length) return { move: moves[0] };
    var hand = state.hands[state.turn];
    for (var i = 0; i < hand.length; i++) {
      var turns = E.cardTurns(state, hand[i].uid);
      if (turns.length) return turns[0];
    }
    return null;
  }

  var api = { think: think, LEVELS: LEVELS };
  // for tests: the internal move generator must agree with the engine
  api.internal = {
    moves: function (state) {
      var pos = load(state);
      return generate(pos, false, []).filter(function (m) {
        var u = make(pos, m), ok = moverSafe(pos);
        unmake(pos, u);
        return ok;
      }).map(unpack);
    }
  };
  if (typeof module !== 'undefined') module.exports = api; else root.SpoilsAI = api;
})(this);
