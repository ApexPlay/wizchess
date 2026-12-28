/* WizChess online play: validation and the Host / Guest protocol.
 * No DOM, timers, storage or PeerJS; the transport hands strings in and out.
 * The host holds the only authoritative record { game, seed, turns, ending };
 * the guest sends requests and draws whatever state comes back.
 */
(function (root) {
  'use strict';

  var E = typeof module !== 'undefined' ? require('./engine.js') : root.WizEngine;

  var PROTO = 1; // raise when messages, engine or cards change in a way that alters replay
  var ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  var CODE = new RegExp('^[' + ALPHABET + ']{6}$');
  var KEY = /^[0-9a-f]{32}$/;
  var MAX_LENGTH = 100000, MAX_TURNS = 1000, MAX_BAD = 20;
  var MAX_SEED = 0x7ffffffe, MAX_COUNT = Number.MAX_SAFE_INTEGER;
  var KINDS = ['undo', 'draw', 'rematch'];

  function newCode(random) {
    var code = '';
    for (var i = 0; i < 6; i++) code += ALPHABET[random(ALPHABET.length)];
    return code;
  }
  function cleanCode(text) {
    if (typeof text !== 'string') return null;
    var code = text.replace(/[\s-]/g, '').toUpperCase();
    return CODE.test(code) ? code : null;
  }

  // ---------- validation: always build new objects from known fields ----------
  function isObject(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }
  function int(v, lo, hi) { return Number.isInteger(v) && v >= lo && v <= hi; }
  function oneOf(v, list) { return list.indexOf(v) >= 0; }
  function isColour(v) { return v === 'w' || v === 'b'; }
  function other(c) { return c === 'w' ? 'b' : 'w'; }
  function absent(v) { return v === undefined || v === null; }

  function cleanMove(m) {
    if (!isObject(m) || !int(m.from, 0, 63) || !int(m.to, 0, 63)) return null;
    var out = { from: m.from, to: m.to };
    if (!absent(m.promo)) {
      if (!oneOf(m.promo, ['q', 'r', 'b', 'n'])) return null;
      out.promo = m.promo;
    }
    return out;
  }
  function cleanTurn(turn) {
    if (!isObject(turn)) return null;
    var out = {};
    if (!absent(turn.card)) {
      if (!int(turn.card, 1, MAX_COUNT)) return null;
      out.card = turn.card;
    }
    if (!absent(turn.targets)) {
      var g = turn.targets;
      if (!Array.isArray(g) || g.length > 2) return null;
      out.targets = [];
      for (var i = 0; i < g.length; i++) {
        if (!int(g[i], 0, 63)) return null;
        out.targets.push(g[i]);
      }
    }
    var names = ['move', 'move2'];
    for (var j = 0; j < 2; j++) {
      if (absent(turn[names[j]])) continue;
      var m = cleanMove(turn[names[j]]);
      if (!m) return null;
      out[names[j]] = m;
    }
    return out;
  }
  function cleanTurns(list) {
    if (!Array.isArray(list) || list.length > MAX_TURNS) return null;
    var out = [];
    for (var i = 0; i < list.length; i++) {
      var turn = cleanTurn(list[i]);
      if (!turn) return null;
      out.push(turn);
    }
    return out;
  }
  // undefined = not valid (null is a valid ending)
  function cleanEnding(e) {
    if (e === null) return null;
    if (!isObject(e)) return undefined;
    if (e.reason === 'resigned' && isColour(e.result)) return { result: e.result, reason: 'resigned' };
    if (e.reason === 'agreed' && e.result === 'draw') return { result: 'draw', reason: 'agreed' };
    return undefined;
  }
  function cleanRecord(r) {
    if (!isObject(r) || !int(r.game, 1, MAX_COUNT) || !int(r.seed, 0, MAX_SEED)) return null;
    var turns = cleanTurns(r.turns), ending = cleanEnding(r.ending);
    if (!turns || ending === undefined) return null;
    return { game: r.game, seed: r.seed, turns: turns, ending: ending };
  }
  // The pending ask; undefined = not valid.
  function cleanAsk(a) {
    if (a === null) return null;
    if (!isObject(a) || !int(a.id, 1, MAX_COUNT) || !oneOf(a.kind, KINDS) || !isColour(a.by)) return undefined;
    return { id: a.id, kind: a.kind, by: a.by };
  }

  var DECODERS = {
    hello: function (m) {
      if (!int(m.proto, 0, MAX_COUNT)) return null;
      // another version is answered with 'old' whatever else it says
      if (m.proto !== PROTO) return { t: 'hello', proto: m.proto };
      return typeof m.key === 'string' && KEY.test(m.key) ? { t: 'hello', proto: m.proto, key: m.key } : null;
    },
    turn: function (m) {
      var turn = cleanTurn(m.turn);
      if (!turn || !int(m.game, 1, MAX_COUNT) || !int(m.n, 0, MAX_TURNS)) return null;
      return { t: 'turn', game: m.game, n: m.n, turn: turn };
    },
    ask: function (m) {
      if (!int(m.game, 1, MAX_COUNT) || !int(m.n, 0, MAX_TURNS) || !oneOf(m.kind, KINDS)) return null;
      return { t: 'ask', game: m.game, n: m.n, kind: m.kind };
    },
    answer: function (m) {
      if (!int(m.id, 1, MAX_COUNT) || typeof m.ok !== 'boolean') return null;
      return { t: 'answer', id: m.id, ok: m.ok };
    },
    resign: function (m) { return int(m.game, 1, MAX_COUNT) ? { t: 'resign', game: m.game } : null; },
    state: function (m) {
      if (!int(m.proto, 0, MAX_COUNT)) return null;
      if (m.proto !== PROTO) return { t: 'state', proto: m.proto };
      var r = cleanRecord(m), ask = cleanAsk(m.ask);
      if (!r || ask === undefined || !isColour(m.hostSide)) return null;
      return { t: 'state', proto: m.proto, game: r.game, seed: r.seed, turns: r.turns, ending: r.ending, hostSide: m.hostSide, ask: ask };
    }
  };
  ['ping', 'pong', 'bye', 'full', 'old'].forEach(function (t) {
    DECODERS[t] = function () { return { t: t }; };
  });

  function decode(text) {
    if (typeof text !== 'string' || text.length > MAX_LENGTH) return null;
    var m;
    try { m = JSON.parse(text); } catch (e) { return null; }
    if (!isObject(m) || typeof m.t !== 'string' || !Object.prototype.hasOwnProperty.call(DECODERS, m.t)) return null;
    return DECODERS[m.t](m);
  }

  function replay(record) {
    try {
      var r = cleanRecord(record);
      return r ? { state: E.replay(r.seed, r.turns) } : null;
    } catch (e) { return null; }
  }

  // ---------- shared by both ends ----------
  function isOver(record, state) { return !!record.ending || state.status.over; }
  // Turns alternate from White, so Black has moved once there are two.
  function hasMoved(record, colour) { return record.turns.length >= (colour === 'w' ? 1 : 2); }
  function canAsk(kind, by, record, state) {
    if (kind === 'rematch') return isOver(record, state);
    if (isOver(record, state)) return false;
    return kind === 'draw' || (kind === 'undo' && hasMoved(record, by));
  }
  function copyRecord(r) {
    return r && { game: r.game, seed: r.seed, turns: r.turns.slice(), ending: r.ending };
  }
  function copyAsk(a) { return a && { id: a.id, kind: a.kind, by: a.by }; }
  function transmit(send, message) {
    if (!send) return;
    try { send(JSON.stringify(message)); } catch (e) { /* a dead channel is reported by close */ }
  }

  // ---------- host ----------
  function Host(opts) {
    var newSeed = opts.newSeed;
    var onChange = opts.onChange || function () {};
    var record = opts.record ? cleanRecord(opts.record) : { game: 1, seed: newSeed(), turns: [], ending: null };
    var first = record && replay(record);
    var state = first ? first.state : null;
    var hostSide = opts.hostSide === 'b' ? 'b' : 'w';
    var guestKey = KEY.test(opts.guestKey) ? opts.guestKey : null;
    var fault = state ? null : 'broken';
    var ask = null, askId = 0, gone = false;
    var current = null; // the bound channel

    function stateMessage() {
      return {
        t: 'state', proto: PROTO, game: record.game, seed: record.seed, turns: record.turns,
        ending: record.ending, hostSide: hostSide, ask: ask
      };
    }
    function sendState() { if (current && state) transmit(current.send, stateMessage()); }
    function changed(kind, events) {
      sendState();
      onChange(kind, events);
    }
    function ready() { return !gone && !!state && guestKey !== null; }

    function playTurn(colour, turn) {
      if (!ready() || !current || isOver(record, state) || state.turn !== colour) return false;
      if ((ask && ask.by !== colour) || record.turns.length >= MAX_TURNS) return false;
      var clean = cleanTurn(turn), r;
      if (!clean) return false;
      try { r = E.applyTurn(state, clean); } catch (e) { return false; }
      state = r.state;
      record.turns.push(clean);
      ask = null; // the asker moving cancels the ask
      changed('turn', r.events);
      return true;
    }
    function makeAsk(by, kind) {
      if (!ready() || !current || ask || !canAsk(kind, by, record, state)) return false;
      ask = { id: ++askId, kind: kind, by: by };
      changed('status');
      return true;
    }
    function answerAsk(by, ok) {
      if (!ready() || !ask || ask.by === by || !canAsk(ask.kind, ask.by, record, state)) return false;
      var asked = ask;
      ask = null;
      if (!ok) changed('status');
      else if (asked.kind === 'draw') {
        record.ending = { result: 'draw', reason: 'agreed' };
        changed('status');
      } else if (asked.kind === 'undo') {
        var lastMover = record.turns.length % 2 ? 'w' : 'b';
        record.turns.length -= lastMover === asked.by ? 1 : 2;
        state = E.replay(record.seed, record.turns);
        changed('reset');
      } else {
        record = { game: record.game + 1, seed: newSeed(), turns: [], ending: null };
        hostSide = other(hostSide);
        state = E.replay(record.seed, record.turns);
        changed('reset');
      }
      return true;
    }
    function resignAs(colour) {
      if (!ready() || isOver(record, state)) return false;
      record.ending = { result: other(colour), reason: 'resigned' };
      ask = null;
      changed('status');
      return true;
    }

    // Returns false if the message was refused, so that the state is sent again.
    function handle(m) {
      var guest = other(hostSide);
      if (m.t === 'turn') return m.game === record.game && m.n === record.turns.length && playTurn(guest, m.turn);
      if (m.t === 'ask') return m.game === record.game && m.n === record.turns.length && makeAsk(guest, m.kind);
      if (m.t === 'answer') return !!ask && ask.id === m.id && answerAsk(guest, m.ok);
      return m.game === record.game && resignAs(guest);
    }

    function connect(send, drop) {
      var channel = { send: send, drop: drop, dead: false, bad: 0 };

      function kill() {
        channel.dead = true;
        if (channel.drop) channel.drop();
      }
      function disconnected() {
        channel.dead = true;
        if (current !== channel) return;
        current = null;
        ask = null;
        onChange('status');
      }
      function hello(m) {
        if (m.proto !== PROTO) {
          transmit(send, { t: 'old' });
          if (!current) { fault = 'old'; onChange('status'); }
          return;
        }
        if (guestKey !== null && m.key !== guestKey) {
          transmit(send, { t: 'full' });
          kill();
          return;
        }
        if (current === channel) { sendState(); return; }
        var joining = guestKey === null, old = current;
        guestKey = m.key;
        current = channel;
        fault = null;
        if (old) {
          old.dead = true;
          ask = null;
          if (old.drop) old.drop();
        }
        changed(joining ? 'reset' : 'status');
      }

      return {
        receive: function (text) {
          if (channel.dead || gone || !state) return;
          var m = decode(text);
          if (!m || m.t === 'state' || m.t === 'full' || m.t === 'old' || m.t === 'pong') {
            if (++channel.bad >= MAX_BAD) {
              var bound = current === channel;
              kill();
              if (bound) disconnected();
            }
            return;
          }
          if (m.t === 'hello') hello(m);
          else if (current !== channel) return;
          else if (m.t === 'ping') transmit(send, { t: 'pong' });
          else if (m.t === 'bye') {
            channel.dead = true;
            current = null;
            guestKey = null;
            ask = null;
            fault = 'left';
            onChange('status');
          } else if (!handle(m)) sendState();
        },
        close: disconnected
      };
    }

    return {
      connect: connect,
      play: function (turn) { return playTurn(hostSide, turn); },
      ask: function (kind) { return makeAsk(hostSide, kind); },
      answer: function (ok) { return answerAsk(hostSide, !!ok); },
      resign: function () { return resignAs(hostSide); },
      leave: function () {
        if (gone) return;
        gone = true;
        if (current) transmit(current.send, { t: 'bye' });
        current = null;
        ask = null;
      },
      view: function () {
        return {
          side: hostSide, record: copyRecord(record), state: state, ask: copyAsk(ask),
          online: current !== null, joined: guestKey !== null, pending: false, fault: fault
        };
      }
    };
  }

  // ---------- guest ----------
  function Guest(opts) {
    var key = opts.key;
    var send = opts.send;
    var onChange = opts.onChange || function () {};
    var record = null, state = null;
    var stored = opts.record && replay(opts.record);
    if (stored) { record = cleanRecord(opts.record); state = stored.state; }
    var side = opts.hostSide === 'w' ? 'b' : opts.hostSide === 'b' ? 'w' : 'b';
    var ask = null, online = false, pending = false, fault = null, shut = false, gone = false;

    function offline(why) {
      online = false;
      pending = false;
      ask = null;
      if (why) fault = why;
      onChange('status');
    }

    function sameTurns(a, b, n) {
      for (var i = 0; i < n; i++) if (JSON.stringify(a[i]) !== JSON.stringify(b[i])) return false;
      return true;
    }
    function onState(m) {
      if (m.proto !== PROTO) { offline('old'); return; }
      var next = { game: m.game, seed: m.seed, turns: m.turns, ending: m.ending };
      var same = !!record && record.game === m.game && record.seed === m.seed;
      var n = same ? record.turns.length : 0;
      var kind = 'reset', events, s;
      try {
        if (same && m.turns.length === n && sameTurns(record.turns, m.turns, n)) {
          kind = 'status';
          s = state;
        } else if (same && m.turns.length === n + 1 && sameTurns(record.turns, m.turns, n)) {
          var r = E.applyTurn(state, m.turns[n]);
          kind = 'turn';
          events = r.events;
          s = r.state;
        } else s = E.replay(m.seed, m.turns);
      } catch (e) {
        online = true;
        pending = false;
        fault = 'broken';
        onChange('status');
        return;
      }
      record = next;
      state = s;
      side = other(m.hostSide);
      ask = m.ask;
      online = true;
      pending = false;
      fault = null;
      onChange(kind, events);
    }

    function canSend() { return !gone && online && !fault && !!state; }

    return {
      opened: function (newSend) {
        if (gone) return;
        if (newSend) send = newSend;
        shut = false;
        transmit(send, { t: 'hello', proto: PROTO, key: key });
      },
      closed: function () {
        if (gone || shut) return;
        shut = true;
        offline();
      },
      receive: function (text) {
        if (gone || shut) return;
        var m = decode(text);
        if (!m) return;
        if (m.t === 'state') onState(m);
        else if (m.t === 'full') offline('full');
        else if (m.t === 'old') offline('old');
        else if (m.t === 'bye') offline('left');
      },
      play: function (turn) {
        if (!canSend() || pending || isOver(record, state) || state.turn !== side) return false;
        if (ask && ask.by !== side) return false;
        var clean = cleanTurn(turn);
        if (!clean) return false;
        pending = true;
        transmit(send, { t: 'turn', game: record.game, n: record.turns.length, turn: clean });
        onChange('status');
        return true;
      },
      ask: function (kind) {
        if (!canSend() || pending || ask || !canAsk(kind, side, record, state)) return false;
        transmit(send, { t: 'ask', game: record.game, n: record.turns.length, kind: kind });
        return true;
      },
      answer: function (ok) {
        if (!canSend() || !ask || ask.by === side) return false;
        transmit(send, { t: 'answer', id: ask.id, ok: !!ok });
        return true;
      },
      resign: function () {
        if (!canSend() || isOver(record, state)) return false;
        transmit(send, { t: 'resign', game: record.game });
        return true;
      },
      leave: function () {
        if (gone) return;
        if (!shut) transmit(send, { t: 'bye' });
        gone = true;
        online = false;
        pending = false;
        ask = null;
      },
      view: function () {
        return {
          side: side, record: copyRecord(record), state: state, ask: copyAsk(ask),
          online: online, joined: record !== null, pending: pending, fault: fault
        };
      }
    };
  }

  var api = {
    PROTO: PROTO, newCode: newCode, cleanCode: cleanCode, decode: decode, replay: replay,
    Host: Host, Guest: Guest
  };
  if (typeof module !== 'undefined') module.exports = api; else root.WizNet = api;
})(this);
