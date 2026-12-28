/* WizChess rules engine. No DOM, no timers, no Math.random.
 *
 * Online play replays {seed, turns} on two devices: raise PROTO in net.js
 * whenever the messages, the engine or the cards change in a way that alters replay.
 *
 * Squares are 0-63 (a1 = 0, h8 = 63). State is plain JSON. Card types are the
 * `type` strings in cards.js. States returned by applyTurn/simulate may share
 * unchanged pieces and arrays with their input, so treat states as read-only.
 */
(function (root) {
  'use strict';

  var CARDS = typeof module !== 'undefined' ? require('./cards.js') : root.WizCards;
  var HAND_LIMIT = 3;
  var VALUE_DRAWS = { n: true, b: true, r: true, q: true };

  // ---------- board geometry ----------
  var DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]; // 0-3 straight, 4-7 diagonal
  var RAYS = [], KNIGHT = [], KING = [];
  function file(sq) { return sq & 7; }
  function row(sq) { return sq >> 3; }
  function at(f, r) { return f >= 0 && f < 8 && r >= 0 && r < 8 ? r * 8 + f : -1; }
  function steps(sq, list) {
    var out = [];
    list.forEach(function (d) { var t = at(file(sq) + d[0], row(sq) + d[1]); if (t >= 0) out.push(t); });
    return out;
  }
  for (var s0 = 0; s0 < 64; s0++) {
    KNIGHT.push(steps(s0, [[1, 2], [2, 1], [2, -1], [1, -2], [-1, -2], [-2, -1], [-2, 1], [-1, 2]]));
    KING.push(steps(s0, DIRS));
    RAYS.push(DIRS.map(function (d) {
      var out = [], f = file(s0) + d[0], r = row(s0) + d[1];
      while (at(f, r) >= 0) { out.push(at(f, r)); f += d[0]; r += d[1]; }
      return out;
    }));
  }

  function other(c) { return c === 'w' ? 'b' : 'w'; }
  function forward(c) { return c === 'w' ? 8 : -8; }
  function lastRow(c) { return c === 'w' ? 7 : 0; }
  function secondRow(c) { return c === 'w' ? 1 : 6; }

  // ---------- effects ----------
  function wallMap(effects, expiringPly) {
    var w = new Array(64);
    for (var i = 0; i < effects.length; i++) {
      var e = effects[i];
      if (e.kind === 'wall' && e.until !== expiringPly) w[e.sq] = true;
    }
    return w;
  }
  function hasEffect(s, kind, id) {
    for (var i = 0; i < s.effects.length; i++) {
      var e = s.effects[i];
      if (e.kind === kind && e.id === id) return true;
    }
    return false;
  }
  function empty(s, walls, sq) { return !s.board[sq] && !walls[sq]; }

  // ---------- attacks ----------
  function attacked(board, walls, sq, by) {
    var i, j, p, f = file(sq), r = row(sq) - (by === 'w' ? 1 : -1);
    for (i = -1; i <= 1; i += 2) {
      var from = at(f + i, r);
      if (from >= 0 && (p = board[from]) && p.c === by && p.t === 'p') return true;
    }
    var n = KNIGHT[sq];
    for (i = 0; i < n.length; i++) if ((p = board[n[i]]) && p.c === by && p.t === 'n') return true;
    var k = KING[sq];
    for (i = 0; i < k.length; i++) if ((p = board[k[i]]) && p.c === by && p.t === 'k') return true;
    for (i = 0; i < 8; i++) {
      var ray = RAYS[sq][i];
      for (j = 0; j < ray.length; j++) {
        if (walls[ray[j]]) break;
        p = board[ray[j]];
        if (!p) continue;
        if (p.c === by && (p.t === 'q' || p.t === (i < 4 ? 'r' : 'b'))) return true;
        break;
      }
    }
    return false;
  }
  function kingSquare(board, c) {
    for (var i = 0; i < 64; i++) { var p = board[i]; if (p && p.t === 'k' && p.c === c) return i; }
    return -1;
  }
  function kingAttacked(board, walls, c) {
    var k = kingSquare(board, c);
    return k >= 0 && attacked(board, walls, k, other(c));
  }
  function isAttacked(state, sq, byColour) {
    return attacked(state.board, wallMap(state.effects), sq, byColour);
  }

  // ---------- ordinary move generation (pseudo-legal) ----------
  function pieceMoves(s, walls, from, out) {
    var board = s.board, p = board[from];
    if (!p || p.c !== s.turn || hasEffect(s, 'freeze', p.id)) return out;
    var c = p.c, i, j, t;
    function capturable(sq) {
      var v = board[sq];
      return v && v.c !== c && v.t !== 'k' && !walls[sq] && !hasEffect(s, 'shield', v.id);
    }
    function add(to) {
      if (!walls[to] && (!board[to] || capturable(to))) out.push({ from: from, to: to });
    }
    if (p.t === 'p') {
      var addPawn = function (to) {
        if (row(to) === lastRow(c)) 'qrbn'.split('').forEach(function (pr) { out.push({ from: from, to: to, promo: pr }); });
        else out.push({ from: from, to: to });
      };
      var one = from + forward(c);
      if (one >= 0 && one < 64 && empty(s, walls, one)) {
        addPawn(one);
        var two = one + forward(c);
        if (row(from) === secondRow(c) && empty(s, walls, two)) out.push({ from: from, to: two });
      }
      for (i = -1; i <= 1; i += 2) {
        t = at(file(from) + i, row(from) + (c === 'w' ? 1 : -1));
        if (t < 0 || walls[t]) continue;
        if (capturable(t)) addPawn(t);
        else if (!board[t] && epEntry(s, t, c)) out.push({ from: from, to: t });
      }
    } else if (p.t === 'n' || p.t === 'k') {
      var list = p.t === 'n' ? KNIGHT[from] : KING[from];
      for (i = 0; i < list.length; i++) add(list[i]);
      if (p.t === 'k') castles(s, walls, from, out);
    } else {
      var lo = p.t === 'b' ? 4 : 0, hi = p.t === 'r' ? 4 : 8;
      for (i = lo; i < hi; i++) {
        var ray = RAYS[from][i];
        for (j = 0; j < ray.length; j++) {
          add(ray[j]);
          if (board[ray[j]] || walls[ray[j]]) break;
        }
      }
    }
    return out;
  }
  function epEntry(s, sq, c) {
    for (var i = 0; i < s.ep.length; i++) {
      var e = s.ep[i];
      if (e.sq !== sq) continue;
      var v = s.board[e.victimSq];
      if (v && v.c !== c && v.t === 'p' && !hasEffect(s, 'shield', v.id)) return e;
    }
    return null;
  }
  function castles(s, walls, from, out) {
    var c = s.turn, base = c === 'w' ? 0 : 56, enemy = other(c);
    if (from !== base + 4) return;
    function side(right, rookSq, between, path) {
      if (!s.castling[right]) return;
      var rook = s.board[rookSq];
      if (!rook || rook.c !== c || rook.t !== 'r') return;
      for (var i = 0; i < between.length; i++) if (!empty(s, walls, base + between[i])) return;
      for (i = 0; i < path.length; i++) if (attacked(s.board, walls, base + path[i], enemy)) return;
      out.push({ from: from, to: base + path[2] });
    }
    side(c + 'K', base + 7, [5, 6], [4, 5, 6]);
    side(c + 'Q', base, [1, 2, 3], [4, 3, 2]);
  }
  function allPseudo(s, walls) {
    var out = [];
    for (var sq = 0; sq < 64; sq++) if (s.board[sq]) pieceMoves(s, walls, sq, out);
    return out;
  }

  // Is the mover's king safe after this pseudo-legal move? Board is restored.
  function safeAfter(board, m, wallsAfter, c, ksq) {
    var p = board[m.from], victim = board[m.to], epSq = -1, epPiece = null, rf = -1, rt = -1;
    if (p.t === 'p' && !victim && file(m.from) !== file(m.to)) {
      epSq = m.to - forward(c); epPiece = board[epSq]; board[epSq] = null;
    }
    if (p.t === 'k' && Math.abs(m.to - m.from) === 2) {
      rf = m.to > m.from ? m.from + 3 : m.from - 4; rt = (m.from + m.to) >> 1;
      board[rt] = board[rf]; board[rf] = null;
    }
    board[m.to] = p; board[m.from] = null;
    var k = p.t === 'k' ? m.to : ksq;
    var ok = k < 0 || !attacked(board, wallsAfter, k, other(c));
    board[m.from] = p; board[m.to] = victim;
    if (epSq >= 0) board[epSq] = epPiece;
    if (rf >= 0) { board[rf] = board[rt]; board[rt] = null; }
    return ok;
  }
  function ordinaryMoves(s, firstOnly) {
    var walls = wallMap(s.effects), after = wallMap(s.effects, s.ply);
    var board = s.board.slice(), view = { board: board, turn: s.turn, ep: s.ep, effects: s.effects, castling: s.castling };
    var ksq = kingSquare(board, s.turn), out = [], buf = [];
    for (var sq = 0; sq < 64; sq++) {
      var p = board[sq];
      if (!p || p.c !== s.turn) continue;
      buf.length = 0;
      pieceMoves(view, walls, sq, buf);
      for (var i = 0; i < buf.length; i++) {
        if (safeAfter(board, buf[i], after, s.turn, ksq)) {
          out.push(buf[i]);
          if (firstOnly) return out;
        }
      }
    }
    return out;
  }
  function legalMoves(state) {
    return state.status && state.status.over ? [] : ordinaryMoves(state);
  }

  // ---------- applying a turn ----------
  function work(state) {
    return {
      board: state.board.slice(), turn: state.turn, ply: state.ply,
      castling: { wK: state.castling.wK, wQ: state.castling.wQ, bK: state.castling.bK, bQ: state.castling.bQ },
      ep: state.ep, effects: state.effects.slice(),
      hands: { w: state.hands.w, b: state.hands.b },
      decks: state.decks, discards: state.discards, rng: state.rng,
      captured: { w: state.captured.w, b: state.captured.b },
      pawnsTaken: { w: state.pawnsTaken.w, b: state.pawnsTaken.b },
      halfmove: state.halfmove, positions: state.positions, status: state.status
    };
  }
  var ROOK_RIGHTS = { 0: ['wQ'], 4: ['wK', 'wQ'], 7: ['wK'], 56: ['bQ'], 60: ['bK', 'bQ'], 63: ['bK'] };
  function touch(s, sq) {
    var r = ROOK_RIGHTS[sq];
    if (r) for (var i = 0; i < r.length; i++) s.castling[r[i]] = false;
  }
  // Moves a piece to an empty square (card moves and the second half of ordinary moves).
  function relocate(t, from, to, ev, extra) {
    var p = t.s.board[from];
    t.s.board[to] = p; t.s.board[from] = null;
    touch(t.s, from); touch(t.s, to);
    if (p.t === 'p') t.irreversible = true;
    if (ev) ev.push(Object.assign({ type: 'move', from: from, to: to, id: p.id }, extra));
  }
  // Performs a move that pieceMoves generated. Returns the ids of the pieces moved.
  function doMove(t, m) {
    var s = t.s, ev = t.ev, p = s.board[m.from], c = p.c, ids = [p.id];
    var vsq = m.to, victim = s.board[m.to];
    if (p.t === 'p' && !victim && file(m.from) !== file(m.to)) { vsq = m.to - forward(c); victim = s.board[vsq]; }
    if (victim) {
      s.board[vsq] = null;
      s.captured[victim.c] = s.captured[victim.c].concat([victim]);
      s.effects = s.effects.filter(function (e) { return e.id !== victim.id; });
      if (victim.t === 'p') s.pawnsTaken[c]++;
      t.captures.push({ by: c, victim: victim, sq: vsq, pawnCount: s.pawnsTaken[c] });
      t.irreversible = true;
      if (ev) ev.push({ type: 'capture', sq: vsq, piece: victim, by: c });
    }
    relocate(t, m.from, m.to, ev);
    if (p.t === 'k' && Math.abs(m.to - m.from) === 2) {
      var rf = m.to > m.from ? m.from + 3 : m.from - 4, rt = (m.from + m.to) >> 1;
      ids.push(s.board[rf].id);
      relocate(t, rf, rt, null);
      if (ev) ev.push({ type: 'castle', from: rf, to: rt, id: ids[1] });
    }
    if (p.t === 'p') {
      if (Math.abs(m.to - m.from) === 16) t.newEp.push({ sq: (m.from + m.to) >> 1, victimSq: m.to });
      if (m.promo) {
        s.board[m.to] = { id: p.id, c: c, t: m.promo, home: p.home, promoted: true };
        if (ev) ev.push({ type: 'promote', sq: m.to, t: m.promo, id: p.id });
      }
    }
    return ids;
  }
  function findMove(s, m, walls) {
    if (!m || !s.board[m.from]) return null;
    var list = pieceMoves(s, walls, m.from, []);
    for (var i = 0; i < list.length; i++) {
      if (list[i].to === m.to && (list[i].promo || null) === (m.promo || null)) return list[i];
    }
    return null;
  }
  function ownMovable(s, sq) {
    var p = s.board[sq];
    return p && p.c === s.turn && !hasEffect(s, 'freeze', p.id) ? p : null;
  }

  // Applies the non-move part of a card. Returns false if the targets are not allowed.
  function playCard(t, type, g) {
    var s = t.s, ev = t.ev, walls = wallMap(s.effects), c = s.turn, p, q, i;
    var count = { shield: 1, freeze: 1, sidestep: 2, stride: 1, leap: 2, swap: 2, retreat: 1, wall: 1, march: 2, revive: 1, secondwind: 0 }[type];
    if (g.length !== count) return false;
    for (i = 0; i < g.length; i++) if (!(g[i] >= 0 && g[i] < 64 && g[i] === (g[i] | 0))) return false;
    switch (type) {
      case 'shield':
        p = s.board[g[0]];
        if (!p || p.c !== c || p.t === 'k') return false;
        s.effects.push({ kind: 'shield', id: p.id, until: s.ply + 1 });
        return true;
      case 'freeze':
        p = s.board[g[0]];
        if (!p || p.c === c || 'pnb'.indexOf(p.t) < 0) return false;
        s.effects.push({ kind: 'freeze', id: p.id, until: s.ply + 1 });
        return true;
      case 'sidestep':
        p = ownMovable(s, g[0]);
        if (!p || p.t !== 'p' || row(g[1]) !== row(g[0]) || Math.abs(g[1] - g[0]) !== 1 || !empty(s, walls, g[1])) return false;
        relocate(t, g[0], g[1], ev);
        t.excluded = [p.id];
        return true;
      case 'stride': {
        var k = kingSquare(s.board, c);
        if (k < 0 || !ownMovable(s, k)) return false;
        for (i = 0; i < 8; i++) if (RAYS[k][i][1] === g[0]) break;
        if (i === 8) return false;
        var mid = RAYS[k][i][0];
        if (!empty(s, walls, mid) || !empty(s, walls, g[0])) return false;
        var lifted = s.board.slice(); lifted[k] = null;
        if (attacked(lifted, walls, mid, other(c)) || attacked(lifted, walls, g[0], other(c))) return false;
        relocate(t, k, g[0], ev);
        return true;
      }
      case 'leap': {
        p = ownMovable(s, g[0]);
        if (!p || 'brq'.indexOf(p.t) < 0 || !empty(s, walls, g[1])) return false;
        for (i = p.t === 'b' ? 4 : 0; i < (p.t === 'r' ? 4 : 8); i++) {
          var ray = RAYS[g[0]][i], n = ray.indexOf(g[1]);
          if (n < 0) continue;
          for (var j = 0; j < n; j++) {
            if (!empty(s, walls, ray[j])) { relocate(t, g[0], g[1], ev, { leap: true }); return true; }
          }
          return false;
        }
        return false;
      }
      case 'swap':
        p = ownMovable(s, g[0]); q = ownMovable(s, g[1]);
        if (!p || !q || p.t === q.t || p.t === 'k' || q.t === 'k') return false;
        if (p.t === 'p' && (row(g[1]) === 0 || row(g[1]) === 7)) return false;
        if (q.t === 'p' && (row(g[0]) === 0 || row(g[0]) === 7)) return false;
        s.board[g[0]] = q; s.board[g[1]] = p;
        touch(s, g[0]); touch(s, g[1]);
        if (p.t === 'p' || q.t === 'p') t.irreversible = true;
        if (ev) ev.push({ type: 'move', from: g[0], to: g[1], id: p.id, swap: true },
          { type: 'move', from: g[1], to: g[0], id: q.id, swap: true });
        return true;
      case 'retreat':
        p = ownMovable(s, g[0]);
        if (!p || p.t === 'k' || p.promoted || p.home === null || p.home === g[0] || !empty(s, walls, p.home)) return false;
        relocate(t, g[0], p.home, ev);
        return true;
      case 'wall':
        if (!empty(s, walls, g[0])) return false;
        s.effects.push({ kind: 'wall', sq: g[0], until: s.ply + 4 });
        if (ev) ev.push({ type: 'wallUp', sq: g[0] });
        return true;
      case 'march': {
        var first = s.board[g[0]], second = s.board[g[1]];
        if (!first || !second || first.id === second.id) return false;
        for (i = 0; i < 2; i++) {
          p = ownMovable(s, g[i]);
          if (!p || p.t !== 'p') return false;
          var to = g[i] + forward(c);
          if (to < 0 || to > 63 || row(to) === lastRow(c) || !empty(s, walls, to)) return false;
          relocate(t, g[i], to, ev);
        }
        return true;
      }
      case 'revive': {
        if (!empty(s, walls, g[0])) return false;
        var lost = s.captured[c];
        for (i = 0; i < lost.length; i++) {
          p = lost[i];
          if (p.home === g[0] && !p.promoted && (p.t === 'n' || p.t === 'b')) {
            s.captured[c] = lost.slice(0, i).concat(lost.slice(i + 1));
            s.board[g[0]] = p;
            if (ev) ev.push({ type: 'revive', sq: g[0], piece: p });
            return true;
          }
        }
        return false;
      }
      case 'secondwind':
        return true;
    }
    return false;
  }

  function findCard(state, uid) {
    var colours = ['w', 'b'];
    for (var i = 0; i < 2; i++) {
      var h = state.hands[colours[i]];
      for (var j = 0; j < h.length; j++) if (h[j].uid === uid) return { card: h[j], colour: colours[i] };
    }
    return null;
  }

  var TURN_KEYS = { card: true, targets: true, move: true, move2: true };
  // Performs a turn through end-of-turn step 3 (without recording the position).
  // Returns {t} on success or {error, code}; code '2b' = barred only by the no-check rule.
  function attempt(state, turn, events) {
    function fail(error, code) { return { error: error, code: code }; }
    if (!turn || typeof turn !== 'object') return fail('no turn given');
    for (var key in turn) if (!TURN_KEYS[key]) return fail('unknown field ' + key);
    var s = work(state);
    var t = { s: s, ev: events, captures: [], newEp: [], irreversible: false, excluded: [], card: null };
    var isCard = turn.card !== undefined && turn.card !== null;
    var targets = turn.targets || [];
    var type = null;

    if (isCard) {
      var found = findCard(state, turn.card);
      if (!found) return fail('that card is not in hand');
      if (found.colour !== state.turn) return fail("that is the opponent's card");
      type = found.card.type;
      t.card = found.card;
      s.hands[s.turn] = s.hands[s.turn].filter(function (c) { return c.uid !== turn.card; });
      if (events) events.push({ type: 'card', color: s.turn, card: found.card, targets: targets.slice() });
      if (!playCard(t, type, targets)) return fail(CARDS.byType[type].name + ' cannot be used there');
      t.irreversible = true;
    } else if (targets.length) return fail('targets without a card');

    var needsMove = !isCard || type === 'shield' || type === 'freeze' || type === 'sidestep' || type === 'secondwind';
    var needsSecond = type === 'secondwind';
    if (!needsMove !== !turn.move) return fail(needsMove ? 'a move is required' : 'this card replaces the move');
    if (!needsSecond !== !turn.move2) return fail(needsSecond ? 'a second move is required' : 'only Second Wind allows a second move');

    if (needsMove) {
      var m = findMove(s, turn.move, wallMap(s.effects));
      if (!m) return fail('that move is not possible');
      if (t.excluded.indexOf(s.board[m.from].id) >= 0) return fail('the sidestepped pawn cannot also move');
      var moved = doMove(t, m);
      if (needsSecond) {
        var walls = wallMap(s.effects);
        if (kingAttacked(s.board, walls, s.turn)) return fail('the first move must leave your king safe');
        var m2 = findMove(s, turn.move2, walls);
        if (!m2) return fail('that second move is not possible');
        if (moved.indexOf(s.board[m2.from].id) >= 0) return fail('Second Wind needs two different pieces');
        if (s.board[m2.to] || (s.board[m2.from].t === 'p' && file(m2.from) !== file(m2.to))) {
          return fail('the second move may not capture');
        }
        doMove(t, m2);
      }
    }

    // end of turn: 1 expire, 2 legality, 3 update
    var mover = s.turn, enemy = other(mover);
    s.effects = s.effects.filter(function (e) {
      if (e.until !== s.ply) return true;
      if (events && e.kind === 'wall') events.push({ type: 'wallDown', sq: e.sq });
      return false;
    });
    var after = wallMap(s.effects);
    if (kingAttacked(s.board, after, mover)) return fail('your king would be attacked', '2a');
    if (isCard && kingAttacked(s.board, after, enemy)) return fail('a card turn cannot give check', '2b');
    s.ep = t.newEp;
    s.halfmove = t.irreversible ? 0 : s.halfmove + 1;
    s.ply += 1;
    s.turn = enemy;
    if (isCard && !ordinaryMoves(s, true).length) return fail('the opponent would have no ordinary move', '2c');
    if (t.card) {
      var deck = CARDS.byType[type].deck;
      s.discards = { common: s.discards.common, rare: s.discards.rare };
      s.discards[deck] = s.discards[deck].concat([t.card]);
    }
    return { t: t };
  }

  /* Fast path for the computer player: applies a turn (with all legality tests)
   * but draws no cards, records no position and does not judge the end of the
   * game (status.over is always false; status.inCheck is set). Never reads decks
   * or rng. Returns the new state, or null if the turn is illegal. */
  function simulate(state, turn) {
    var r = attempt(state, turn, null);
    if (r.error) return null;
    var s = r.t.s;
    s.status = { over: false, result: null, reason: null, inCheck: kingAttacked(s.board, wallMap(s.effects), s.turn), cardOnly: false };
    return s;
  }

  // ---------- enumerating card turns ----------
  // Structural candidates; each still has to pass attempt().
  function candidates(state, card, prefix) {
    var type = card.type, c = state.turn, walls = wallMap(state.effects);
    function fits(g) {
      for (var i = 0; prefix && i < prefix.length; i++) if (g[i] !== prefix[i]) return false;
      return true;
    }
    function squares(test) {
      var out = [];
      for (var i = 0; i < 64; i++) if (test(state.board[i], i)) out.push(i);
      return out;
    }
    var own = squares(function (p) { return p && p.c === c; });
    var free = squares(function (p, i) { return !p && !walls[i]; });
    var lists = [];
    switch (type) {
      case 'shield': case 'retreat': lists = own.map(function (a) { return [a]; }); break;
      case 'freeze': lists = squares(function (p) { return p && p.c !== c; }).map(function (a) { return [a]; }); break;
      case 'sidestep':
        own.forEach(function (a) { if (state.board[a].t === 'p') lists.push([a, a - 1], [a, a + 1]); });
        break;
      case 'stride': {
        var k = kingSquare(state.board, c);
        if (k >= 0) RAYS[k].forEach(function (ray) { if (ray.length > 1) lists.push([ray[1]]); });
        break;
      }
      case 'leap':
        own.forEach(function (a) {
          if ('brq'.indexOf(state.board[a].t) >= 0) RAYS[a].forEach(function (ray) {
            ray.forEach(function (b) { lists.push([a, b]); });
          });
        });
        break;
      case 'swap': case 'march':
        own.forEach(function (a) { own.forEach(function (b) { if (a !== b) lists.push([a, b]); }); });
        break;
      case 'wall': case 'revive': lists = free.map(function (a) { return [a]; }); break;
      case 'secondwind': lists = [[]]; break;
    }
    return lists.filter(fits);
  }
  // Calls visit(turn, result) for each candidate turn of the card until it returns true.
  function eachCandidate(state, card, prefix, visit, move1) {
    var type = card.type, lists = candidates(state, card, prefix);
    function run(turn) { return visit(turn, attempt(state, turn, null)); }
    for (var i = 0; i < lists.length; i++) {
      var g = lists[i];
      var t = { s: work(state), ev: null, captures: [], newEp: [], irreversible: false, excluded: [] };
      if (!playCard(t, type, g)) continue;
      if (type === 'shield' || type === 'freeze' || type === 'sidestep') {
        var moves = allPseudo(t.s, wallMap(t.s.effects));
        for (var j = 0; j < moves.length; j++) if (run({ card: card.uid, targets: g, move: moves[j] })) return true;
      } else if (type === 'secondwind') {
        var firsts = move1 ? [move1] : allPseudo(t.s, wallMap(t.s.effects));
        for (var a = 0; a < firsts.length; a++) {
          var t1 = { s: work(state), ev: null, captures: [], newEp: [], irreversible: false, excluded: [] };
          var m1 = findMove(t1.s, firsts[a], wallMap(t1.s.effects));
          if (!m1) continue;
          doMove(t1, m1);
          if (kingAttacked(t1.s.board, wallMap(t1.s.effects), state.turn)) continue;
          var seconds = allPseudo(t1.s, wallMap(t1.s.effects));
          for (var b = 0; b < seconds.length; b++) {
            var m2 = seconds[b];
            if (t1.s.board[m2.to]) continue;
            if (run({ card: card.uid, targets: [], move: m1, move2: m2 })) return true;
          }
        }
      } else if (run({ card: card.uid, targets: g })) return true;
    }
    return false;
  }
  function usableCard(state, uid) {
    if (state.status && state.status.over) return null;
    var found = findCard(state, uid);
    return found && found.colour === state.turn ? found.card : null;
  }
  function hasCardTurn(state) {
    var tried = {};
    return state.hands[state.turn].some(function (card) {
      if (tried[card.type]) return false;
      tried[card.type] = true;
      return eachCandidate(state, card, null, function (turn, r) { return !r.error; });
    });
  }
  function hasLegalTurn(state) {
    return ordinaryMoves(state, true).length > 0 || hasCardTurn(state);
  }
  /* Every legal turn that uses this card, as turn objects ready for applyTurn. */
  function cardTurns(state, uid) {
    var card = usableCard(state, uid), out = [];
    if (card) eachCandidate(state, card, null, function (turn, r) { if (!r.error) out.push(turn); return false; });
    return out;
  }
  function cardTargets(state, uid, chosen) {
    var card = usableCard(state, uid), out = [];
    chosen = chosen || [];
    if (!card) return out;
    var n = chosen.length;
    // group by the next square so each stops at its first legal completion
    var next = [];
    candidates(state, card, chosen).forEach(function (g) {
      if (g.length > n && next.indexOf(g[n]) < 0) next.push(g[n]);
    });
    next.forEach(function (sq) {
      if (eachCandidate(state, card, chosen.concat([sq]), function (turn, r) { return !r.error; })) out.push(sq);
    });
    return out.sort(function (a, b) { return a - b; });
  }
  function moveKey(m) { return m.from + ':' + m.to + ':' + (m.promo || ''); }
  /* Legal moves after a quick card (targets chosen), or for Second Wind: the first
   * half when move1 is absent, the second half when it is given. */
  function cardMoves(state, uid, targets, move1) {
    var card = usableCard(state, uid), out = [], seen = {};
    if (!card) return out;
    var wind = card.type === 'secondwind';
    eachCandidate(state, card, targets || [], function (turn, r) {
      var m = wind && move1 ? turn.move2 : turn.move;
      if (!r.error && m && !seen[moveKey(m)]) { seen[moveKey(m)] = true; out.push(m); }
      return false;
    }, move1);
    return out;
  }
  /* What rule 2b (and nothing else) bars. Quick cards and Second Wind: moves
   * {from,to,promo?}. Cards without a move (Royal Stride, Power, Revive): one
   * {from?,to} per barred next square, `to` being the square to mark. */
  function blockedByCheckRule(state, uid, targets, move1) {
    var card = usableCard(state, uid), good = {}, bad = {}, out = [];
    if (!card) return out;
    targets = targets || [];
    var type = card.type, wind = type === 'secondwind';
    var moving = wind || type === 'shield' || type === 'freeze' || type === 'sidestep';
    var n = targets.length;
    eachCandidate(state, card, targets, function (turn, r) {
      var m;
      if (moving) m = wind && move1 ? turn.move2 : turn.move;
      else if (turn.targets.length > n) m = n ? { from: targets[n - 1], to: turn.targets[n] } : { to: turn.targets[n] };
      if (!m) return false;
      var key = moveKey(m);
      if (!r.error) good[key] = true;
      else if (r.code === '2b') bad[key] = m;
      return false;
    }, move1);
    for (var k in bad) if (!good[k]) out.push(bad[k]);
    return out;
  }
  function cardInfo(state, uid) {
    function no(reason) { return { playable: false, reason: reason }; }
    if (state.status && state.status.over) return no('The game is over.');
    var found = findCard(state, uid);
    if (!found) return no('That card is not in hand.');
    if (found.colour !== state.turn) return no("It is not that player's turn.");
    var barred = false;
    if (eachCandidate(state, found.card, null, function (turn, r) {
      if (r.code === '2b' || r.code === '2c') barred = true;
      return !r.error;
    })) return { playable: true, reason: '' };
    if (barred) return no('Every use would give check or stalemate.');
    if (kingAttacked(state.board, wallMap(state.effects), state.turn)) return no('It cannot get you out of check.');
    return no({
      shield: 'No piece can be shielded now.', freeze: 'There is no enemy piece to freeze.',
      sidestep: 'No pawn can step sideways now.', stride: 'Your king has no safe stride.',
      leap: 'Nothing has a piece to leap.', swap: 'No two pieces can trade places.',
      retreat: 'No piece can go home now.', wall: 'There is no square for a wall.',
      march: 'You need two pawns free to advance.', revive: 'No lost knight or bishop can return.',
      secondwind: 'You cannot make two moves now.'
    }[found.card.type]);
  }

  // ---------- judging, keys, draws ----------
  function positionKey(s) {
    var walls = wallMap(s.effects), board = '', where = {}, i;
    for (i = 0; i < 64; i++) {
      var p = s.board[i];
      if (p) { board += p.c === 'w' ? p.t.toUpperCase() : p.t; where[p.id] = i; }
      else board += walls[i] ? '#' : '.';
    }
    var castle = ['wK', 'wQ', 'bK', 'bQ'].map(function (k) { return s.castling[k] ? '1' : '0'; }).join('');
    var ep = s.ep.filter(function (e) {
      if (s.board[e.sq] || walls[e.sq]) return false;
      return [-1, 1].some(function (d) {
        var from = at(file(e.sq) + d, row(e.sq) - (s.turn === 'w' ? 1 : -1));
        if (from < 0) return false;
        var q = s.board[from];
        return q && q.c === s.turn && q.t === 'p' && !hasEffect(s, 'freeze', q.id) && !!epEntry(s, e.sq, s.turn);
      });
    }).map(function (e) { return e.sq; }).sort();
    var effects = s.effects.map(function (e) {
      return e.kind + (e.kind === 'wall' ? e.sq : where[e.id]) + '+' + (e.until - s.ply);
    }).sort();
    function hand(c) { return s.hands[c].map(function (x) { return x.type; }).sort(); }
    return [board, s.turn, castle, ep, effects, hand('w'), hand('b')].join('|');
  }
  function deadPosition(s) {
    if (s.hands.w.length || s.hands.b.length) return false;
    var minors = [];
    for (var i = 0; i < 64; i++) {
      var p = s.board[i];
      if (!p || p.t === 'k') continue;
      if (p.t !== 'n' && p.t !== 'b') return false;
      minors.push({ p: p, shade: (file(i) + row(i)) & 1 });
    }
    if (minors.length < 2) return true;
    var a = minors[0], b = minors[1];
    return minors.length === 2 && a.p.t === 'b' && b.p.t === 'b' && a.p.c !== b.p.c && a.shade === b.shade;
  }
  // Mate and stalemate only; fills status.
  function judgeTurn(s) {
    var inCheck = kingAttacked(s.board, wallMap(s.effects), s.turn);
    var status = { over: false, result: null, reason: null, inCheck: inCheck, cardOnly: false };
    if (!ordinaryMoves(s, true).length) {
      if (hasCardTurn(Object.assign({}, s, { status: status }))) status.cardOnly = inCheck;
      else {
        status.over = true;
        status.result = inCheck ? other(s.turn) : 'draw';
        status.reason = inCheck ? 'checkmate' : 'stalemate';
      }
    }
    return status;
  }
  function judge(s) {
    var status = judgeTurn(s);
    if (!status.over) {
      var reason = s.positions[positionKey(s)] >= 3 ? 'repetition'
        : s.halfmove >= 100 ? 'hundredPlies'
          : deadPosition(s) ? 'deadPosition' : null;
      if (reason) { status.over = true; status.result = 'draw'; status.reason = reason; status.cardOnly = false; }
    }
    return status;
  }

  function random(s) { // mulberry32
    s.rng = (s.rng + 0x6D2B79F5) | 0;
    var x = Math.imul(s.rng ^ (s.rng >>> 15), 1 | s.rng);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  }
  function shuffle(s, a) {
    for (var i = a.length - 1; i > 0; i--) {
      var j = Math.floor(random(s) * (i + 1)), tmp = a[i];
      a[i] = a[j]; a[j] = tmp;
    }
    return a;
  }
  // s.hands, s.decks and s.discards must be private copies.
  function draw(s, colour, deck, fromSq, ev) {
    function lost(reason) { ev.push({ type: 'drawLost', color: colour, deck: deck, reason: reason, from: fromSq }); }
    var hand = s.hands[colour], drop = -1;
    if (hand.length >= HAND_LIMIT) {
      if (deck === 'rare') for (var i = 0; i < hand.length; i++) {
        if (CARDS.byType[hand[i].type].deck === 'common') { drop = i; break; }
      }
      if (drop < 0) return lost('fullHand');
    }
    if (!s.decks[deck].length) {
      if (!s.discards[deck].length) return lost('empty');
      s.decks[deck] = shuffle(s, s.discards[deck]);
      s.discards[deck] = [];
    }
    var replaced = null;
    if (drop >= 0) {
      replaced = hand.splice(drop, 1)[0];
      s.discards.common.push(replaced);
    }
    var card = s.decks[deck].pop();
    hand.push(card);
    ev.push({ type: 'draw', color: colour, deck: deck, card: card, replaced: replaced, from: fromSq });
  }

  function applyTurn(state, turn) {
    if (state.status.over) throw new Error('Illegal turn: the game is over');
    var events = [];
    var r = attempt(state, turn, events);
    if (r.error) throw new Error('Illegal turn: ' + r.error);
    var t = r.t, s = t.s;
    s.hands = { w: s.hands.w.slice(), b: s.hands.b.slice() };
    s.captured = { w: s.captured.w.slice(), b: s.captured.b.slice() };
    s.decks = { common: s.decks.common.slice(), rare: s.decks.rare.slice() };
    s.discards = { common: s.discards.common.slice(), rare: s.discards.rare.slice() };
    s.positions = Object.assign({}, s.positions);

    var key = positionKey(s);
    s.positions[key] = (s.positions[key] || 0) + 1;
    s.status = judge(s);

    if (!s.status.over) {
      var drew = events.length;
      t.captures.forEach(function (cap) {
        var v = cap.victim;
        if (VALUE_DRAWS[v.t] || (v.t === 'p' && cap.pawnCount % 2 === 0)) draw(s, cap.by, 'common', cap.sq, events);
        if (v.t === 'r' || v.t === 'q') draw(s, v.c, 'rare', cap.sq, events);
      });
      if (events.length !== drew) {
        // hands changed: re-key the position, and a replaced card may have been the only way out
        s.positions[key] -= 1;
        if (!s.positions[key]) delete s.positions[key];
        var now = positionKey(s);
        s.positions[now] = (s.positions[now] || 0) + 1;
        s.status = judgeTurn(s);
      }
    }
    if (s.status.inCheck) events.push({ type: 'check', color: s.turn, sq: kingSquare(s.board, s.turn) });
    if (s.status.over) events.push({ type: 'end', result: s.status.result, reason: s.status.reason });
    return { state: s, events: events };
  }

  // ---------- setting up ----------
  function makeCards() {
    var decks = { common: [], rare: [] }, uid = 1;
    CARDS.list.forEach(function (def) {
      for (var i = 0; i < def.count; i++) decks[def.deck].push({ uid: uid++, type: def.type });
    });
    return decks;
  }
  function blank(seed) {
    return {
      board: new Array(64).fill(null), turn: 'w', ply: 0,
      castling: { wK: false, wQ: false, bK: false, bQ: false }, ep: [], effects: [],
      hands: { w: [], b: [] }, decks: makeCards(), discards: { common: [], rare: [] },
      rng: (seed === undefined ? 1 : seed) | 0,
      captured: { w: [], b: [] }, pawnsTaken: { w: 0, b: 0 }, halfmove: 0, positions: {},
      status: { over: false, result: null, reason: null, inCheck: false, cardOnly: false }
    };
  }
  var BACK = 'rnbqkbnr';
  function homesFor(c, t) {
    var out = [], base = c === 'w' ? 0 : 56;
    for (var f = 0; f < 8; f++) {
      if (t === 'p') out.push(secondRow(c) * 8 + f);
      else if (BACK[f] === t) out.push(base + f);
    }
    return out;
  }
  // items: [{piece, sq}] where sq is null for captured pieces
  function assignHomes(items) {
    var taken = {};
    items.forEach(function (it) {
      var p = it.piece;
      if (p.home !== undefined) { if (p.home !== null) taken[p.home] = true; }
      else if (it.sq !== null && homesFor(p.c, p.t).indexOf(it.sq) >= 0) { p.home = it.sq; taken[it.sq] = true; }
    });
    items.forEach(function (it) {
      var p = it.piece;
      if (p.home !== undefined) return;
      var free = homesFor(p.c, p.t).filter(function (h) {
        return !taken[h] && (p.t !== 'b' || it.sq === null || ((file(h) + row(h)) & 1) === ((file(it.sq) + row(it.sq)) & 1));
      });
      if (p.t === 'p' && it.sq !== null) free.sort(function (a, b) { return Math.abs(file(a) - file(it.sq)) - Math.abs(file(b) - file(it.sq)); });
      p.home = free.length ? free[0] : null;
      if (p.home !== null) taken[p.home] = true;
    });
  }
  function squareIndex(name) { return at(name.charCodeAt(0) - 97, name.charCodeAt(1) - 49); }
  function finishSetup(s) {
    s.positions[positionKey(s)] = 1;
    s.status = judge(s);
    return s;
  }

  function newGame(opts) {
    var s = blank(opts && opts.seed), id = 1;
    shuffle(s, s.decks.common);
    shuffle(s, s.decks.rare);
    for (var sq = 0; sq < 64; sq++) {
      var r = row(sq), c = r < 2 ? 'w' : 'b', t = r === 1 || r === 6 ? 'p' : r === 0 || r === 7 ? BACK[file(sq)] : null;
      if (t) s.board[sq] = { id: id++, c: c, t: t, home: sq, promoted: false };
    }
    s.castling = { wK: true, wQ: true, bK: true, bQ: true };
    return finishSetup(s);
  }

  /* opts: hands {w:[type],b:[type]} (taken from the decks, oldest first);
   * captured {w:[type or {t,home,promoted}],b:[...]}; effects (shield/freeze may
   * name `sq` instead of `id`; until defaults to the card's normal duration);
   * pawnsTaken {w,b}; seed. */
  function fromFEN(fen, opts) {
    opts = opts || {};
    var s = blank(opts.seed), parts = fen.trim().split(/\s+/), id = 1, items = [];
    shuffle(s, s.decks.common);
    shuffle(s, s.decks.rare);
    parts[0].split('/').forEach(function (line, i) {
      var f = 0, r = 7 - i;
      line.split('').forEach(function (ch) {
        if (ch >= '1' && ch <= '8') { f += +ch; return; }
        var lower = ch.toLowerCase();
        var p = { id: id++, c: ch === lower ? 'b' : 'w', t: lower, home: undefined, promoted: false };
        s.board[r * 8 + f] = p;
        items.push({ piece: p, sq: r * 8 + f });
        f++;
      });
    });
    ['w', 'b'].forEach(function (c) {
      ((opts.captured && opts.captured[c]) || []).forEach(function (x) {
        if (typeof x === 'string') x = { t: x };
        var p = { id: x.id || id++, c: c, t: x.t, home: x.home, promoted: !!x.promoted };
        s.captured[c].push(p);
        items.push({ piece: p, sq: null });
      });
    });
    assignHomes(items);
    s.turn = parts[1] || 'w';
    var rights = parts[2] || '-';
    s.castling = { wK: rights.indexOf('K') >= 0, wQ: rights.indexOf('Q') >= 0, bK: rights.indexOf('k') >= 0, bQ: rights.indexOf('q') >= 0 };
    if (parts[3] && parts[3] !== '-') {
      var sq = squareIndex(parts[3]);
      s.ep = [{ sq: sq, victimSq: sq - forward(s.turn) }];
    }
    s.halfmove = +(parts[4] || 0);
    s.ply = 2 * (+(parts[5] || 1) - 1) + (s.turn === 'b' ? 1 : 0);
    ['w', 'b'].forEach(function (c) {
      ((opts.hands && opts.hands[c]) || []).forEach(function (type) {
        var deck = s.decks[CARDS.byType[type].deck];
        for (var i = deck.length - 1; i >= 0; i--) if (deck[i].type === type) { s.hands[c].push(deck.splice(i, 1)[0]); return; }
        throw new Error('No ' + type + ' card left');
      });
    });
    (opts.effects || []).forEach(function (e) {
      var until = e.until !== undefined ? e.until : s.ply + (e.kind === 'wall' ? 3 : 0);
      if (e.kind === 'wall') s.effects.push({ kind: 'wall', sq: e.sq, until: until });
      else s.effects.push({ kind: e.kind, id: e.id !== undefined ? e.id : s.board[e.sq].id, until: until });
    });
    if (opts.pawnsTaken) s.pawnsTaken = { w: opts.pawnsTaken.w || 0, b: opts.pawnsTaken.b || 0 };
    return finishSetup(s);
  }

  function replay(seed, turns) {
    var s = newGame({ seed: seed });
    for (var i = 0; i < turns.length; i++) s = applyTurn(s, turns[i]).state;
    return s;
  }

  var api = {
    newGame: newGame, fromFEN: fromFEN, applyTurn: applyTurn, legalMoves: legalMoves,
    cardInfo: cardInfo, cardTargets: cardTargets, cardMoves: cardMoves,
    blockedByCheckRule: blockedByCheckRule, hasLegalTurn: hasLegalTurn, isAttacked: isAttacked,
    replay: replay,
    // beyond the spec
    simulate: simulate, cardTurns: cardTurns, positionKey: positionKey, CARDS: CARDS
  };
  if (typeof module !== 'undefined') module.exports = api; else root.WizEngine = api;
})(this);
