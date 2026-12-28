/* WizChess: session, boot, save and restore, and the computer's turns. */
(function (root) {
  'use strict';
  var E = root.WizEngine, UI = root.WizUI;
  var VERSION = '1.0'; // shown in the New game box; raise with every player-visible change
  var KEY = 'wizchess.v1';
  var LETTER = { p: '', n: 'N', b: 'B', r: 'R', q: 'Q', k: 'K' };
  var session, state, history, legalCache = null;
  var thinking = null; // {cancel, timer}
  var net = null; // the online room, or null
  var NET_KEY = 'wizchess.net.v1.'; // + 'host' or 'guest'
  var FAULT = {
    full: 'That room already has two players.',
    old: 'You and your friend have different versions of the game. Both refresh the page.',
    broken: 'This game is out of step. Both refresh the page.',
    left: 'Your friend left the game.'
  };

  function fresh(choice) {
    var side = choice.sideChoice === 'random' ? (Math.random() < 0.5 ? 'w' : 'b') : choice.sideChoice;
    return {
      v: 1, seed: (Math.random() * 0x7fffffff) | 0, turns: [], ending: null,
      mode: choice.mode, level: choice.level, side: side, sideChoice: choice.sideChoice, flip: !!choice.flip, screen: 'game'
    };
  }

  // ---------- turn list ----------
  function sqName(sq) { return 'abcdefgh'[sq & 7] + ((sq >> 3) + 1); }
  function moveText(board, m) {
    var p = board[m.from];
    if (p.t === 'k' && Math.abs(m.to - m.from) === 2) return m.to > m.from ? 'O-O' : 'O-O-O';
    var takes = board[m.to] || (p.t === 'p' && (m.from & 7) !== (m.to & 7));
    return LETTER[p.t] + sqName(m.from) + (takes ? 'x' : '-') + sqName(m.to) + (m.promo ? '=' + m.promo.toUpperCase() : '');
  }
  function describe(before, turn, events, after) {
    var text = '', board = before.board.slice(), g = turn.targets || [];
    var card = turn.card ? before.hands[before.turn].filter(function (c) { return c.uid === turn.card; })[0] : null;
    if (card) {
      text = E.CARDS.byType[card.type].name;
      if (card.type === 'sidestep' || card.type === 'leap') text += ' ' + sqName(g[0]) + '-' + sqName(g[1]);
      else if (card.type === 'retreat') text += ' ' + sqName(g[0]) + '-' + sqName(board[g[0]].home);
      else if (g.length) text += ' ' + g.map(sqName).join(card.type === 'swap' ? '/' : ', ');
      if (card.type === 'sidestep') { board[g[1]] = board[g[0]]; board[g[0]] = null; }
      if (turn.move) text += (card.type === 'secondwind' ? ': ' : ', ');
    }
    if (turn.move) {
      text += moveText(board, turn.move);
      if (turn.move2) {
        var m = turn.move;
        board[m.to] = board[m.from]; board[m.from] = null;
        text += ', ' + moveText(board, turn.move2);
      }
    }
    if (after.status.over && after.status.reason === 'checkmate') text += '#';
    else if (after.status.inCheck) text += '+';
    return text;
  }
  function squaresOf(events) {
    var out = [];
    events.forEach(function (e) {
      if (e.type === 'move') out.push(e.from, e.to);
      else if (e.type === 'wallUp' || e.type === 'revive') out.push(e.sq);
      else if (e.type === 'card') e.targets.forEach(function (q) { out.push(q); });
    });
    return out;
  }

  // Replays the session. Throws if a saved turn is not legal.
  function rebuild() {
    var s = E.newGame({ seed: session.seed });
    history = { log: [], last: [] };
    session.turns.forEach(function (turn) {
      var r = E.applyTurn(s, turn);
      history.log.push(describe(s, turn, r.events, r.state));
      history.last = squaresOf(r.events);
      s = r.state;
    });
    state = s;
    legalCache = null;
  }

  function save() {
    if (session.mode === 'net') return; // the local game is left as it was
    try { root.localStorage.setItem(KEY, JSON.stringify(session)); } catch (e) { /* storage is optional */ }
  }
  function load() {
    try { return JSON.parse(root.localStorage.getItem(KEY)); } catch (e) { return null; }
  }

  function result() {
    if (session.ending) return session.ending;
    return state.status.over ? state.status : null;
  }
  function humanTurn() {
    if (session.mode !== 'net') return session.mode !== 'solo' || state.turn === session.side;
    var n = app.net;
    return state.turn === session.side && n.joined && n.online && !n.pending && !(n.ask && n.ask.by !== session.side);
  }

  // ---------- the computer ----------
  function stopThinking() {
    if (!thinking) return;
    clearTimeout(thinking.timer);
    if (typeof thinking.cancel === 'function') thinking.cancel();
    thinking = null;
  }
  function think() {
    stopThinking();
    app.aiError = '';
    if (session.mode !== 'solo' || result() || humanTurn()) return;
    var job = thinking = { cancel: null, timer: 0 };
    var started = Date.now(), position = state;
    function fail(e) {
      if (thinking !== job) return;
      thinking = null;
      app.aiError = 'The computer player is not working. Start a two player game from the Menu.';
      if (e && root.console) root.console.warn(e);
      UI.refresh();
    }
    // a short wait lets the last move appear before any work starts
    job.timer = setTimeout(function () {
      if (thinking !== job) return;
      if (!root.WizAI) { fail(); return; }
      try {
        job.cancel = root.WizAI.think(position, session.level, function (turn) {
          if (thinking !== job) return;
          job.timer = setTimeout(function () {
            if (thinking !== job) return;
            thinking = null;
            try { commit(turn); } catch (e) { thinking = job; fail(e); }
          }, Math.max(0, 500 - (Date.now() - started)));
        });
      } catch (e) { fail(e); }
    }, 220);
  }

  // ---------- actions ----------
  function commit(turn) {
    if (result()) return;
    if (net) {
      if (humanTurn()) net.room.play(turn); // onChange updates the screen
      return;
    }
    var r = E.applyTurn(state, turn);
    history.log.push(describe(state, turn, r.events, r.state));
    history.last = squaresOf(r.events);
    state = r.state;
    legalCache = null;
    session.turns.push(turn);
    session.screen = 'game';
    save();
    UI.update(r.events);
    think();
  }
  // Index of the last turn a person played, or -1.
  function undoIndex() {
    var i = session.turns.length - 1;
    if (session.mode === 'solo') while (i >= 0 && (i % 2 === 0 ? 'w' : 'b') !== session.side) i--;
    return i;
  }

  // ---------- online ----------
  function other(c) { return c === 'w' ? 'b' : 'w'; }
  function random(n) {
    var a = new Uint32Array(1), limit = Math.floor(0x100000000 / n) * n;
    do root.crypto.getRandomValues(a); while (a[0] >= limit);
    return a[0] % n;
  }
  function hex32() {
    var s = '';
    while (s.length < 32) s += '0123456789abcdef'[random(16)];
    return s;
  }
  function newSeed() { return (Math.random() * 0x7fffffff) | 0; }
  function cleanCode(text) { return root.WizNet ? root.WizNet.cleanCode(String(text || '')) : null; }

  function forget(role) {
    try { root.localStorage.removeItem(NET_KEY + role); } catch (e) { /* storage is optional */ }
  }
  // A saved room that can still be played, or null.
  function stored(role) {
    var d;
    try { d = JSON.parse(root.localStorage.getItem(NET_KEY + role)); } catch (e) { return null; }
    if (!d || !root.WizNet) return null;
    var hex = /^[0-9a-f]{32}$/;
    var ok = d.proto === root.WizNet.PROTO && cleanCode(d.code) === d.code && (d.hostSide === 'w' || d.hostSide === 'b') &&
      !!d.record && !!root.WizNet.replay(d.record) &&
      (role === 'host' ? hex.test(d.token) && (d.guestKey === null || hex.test(d.guestKey)) : hex.test(d.key));
    if (ok) return d;
    forget(role);
    return null;
  }
  function saveNet() {
    var v = net.room.view(), d = { proto: root.WizNet.PROTO, code: net.code };
    if (net.role === 'host') {
      d.token = net.token;
      d.guestKey = net.guestKey;
      d.hostSide = v.side;
    } else {
      if (v.fault === 'full' || v.fault === 'old' || v.fault === 'left') { forget('guest'); return; }
      if (!net.joinedBefore) return; // nothing worth keeping yet
      d.key = net.key;
      d.hostSide = other(session.side);
    }
    d.record = v.record;
    d.savedAt = Date.now();
    try { root.localStorage.setItem(NET_KEY + net.role, JSON.stringify(d)); } catch (e) { /* storage is optional */ }
  }

  // Copies the room's game into the session. Returns true if anything in the game changed.
  function adopt(kind, events) {
    var v = net.room.view(), rec = v.record;
    if (net.role === 'host') session.side = v.side;
    else if (v.online && v.joined) { net.joinedBefore = true; session.side = v.side; }
    session.flip = session.side === 'b';
    if (!rec) return false;
    var sameGame = rec.seed === session.seed && rec.turns.length >= session.turns.length &&
      JSON.stringify(rec.turns.slice(0, session.turns.length)) === JSON.stringify(session.turns);
    var added = sameGame ? rec.turns.length - session.turns.length : -1;
    var ended = JSON.stringify(rec.ending) !== JSON.stringify(session.ending);
    session.ending = rec.ending;
    if (added === 0) return ended;
    if (added === 1 && kind === 'turn') {
      var turn = rec.turns[rec.turns.length - 1];
      var r = E.applyTurn(state, turn);
      history.log.push(describe(state, turn, r.events, r.state));
      history.last = squaresOf(r.events);
      state = r.state;
      legalCache = null;
      session.turns.push(turn);
    } else {
      session.seed = rec.seed;
      session.turns = rec.turns.slice();
      rebuild();
    }
    return true;
  }
  function changed(n, kind, events) {
    if (net !== n) return;
    var before = session.turns.length;
    var moved = adopt(kind, events);
    if (moved) session.screen = 'game';
    saveNet();
    if (!moved && kind !== 'reset') UI.refresh();
    else UI.update(kind === 'turn' && session.turns.length === before + 1 ? events : []);
  }

  function closeRoom() {
    var n = net;
    if (!n) return;
    net = null;
    n.room.leave();
    if (n.conn) n.conn.stop(500);
    var d = stored(n.role);
    if (d && d.code === n.code) forget(n.role);
    root.history.replaceState(null, '', root.location.pathname + root.location.search);
  }
  // Back to the game on this device.
  function loadLocal() {
    if (restore(load())) return;
    // a default game sits behind the panel, so closing it still leaves a board to play
    session = fresh({ mode: 'solo', level: 'medium', sideChoice: 'w', flip: false });
    session.screen = 'new';
    rebuild();
  }

  // saved is the stored room to resume, or null for a new one
  function enter(role, code, saved, hostSide) {
    stopThinking();
    app.aiError = '';
    if (net) { closeRoom(); loadLocal(); }
    if (session.screen === 'new' && load()) { session.screen = 'game'; save(); }
    var n = net = {
      role: role, code: code, conn: null,
      status: { phase: 'connecting', error: '', canRetry: false }
    };
    var record = saved ? saved.record : null;
    var side = saved ? saved.hostSide : hostSide || 'w';
    if (role === 'guest' && saved) side = other(side);
    if (role === 'host') {
      record = record || { game: 1, seed: newSeed(), turns: [], ending: null };
      n.token = saved ? saved.token : hex32();
      n.guestKey = saved ? saved.guestKey : null;
    } else {
      n.key = saved ? saved.key : hex32();
      n.joinedBefore = !!saved;
    }
    session = {
      v: 1, mode: 'net', side: side, flip: side === 'b', screen: 'game',
      seed: record ? record.seed : 0, turns: record ? record.turns.slice() : [], ending: record ? record.ending : null,
      level: session.level, sideChoice: session.sideChoice
    };
    rebuild();
    var on = {
      status: function (s) {
        if (net !== n) return;
        n.status = s;
        UI.refresh();
      },
      code: function (c) {
        if (net !== n) return;
        n.code = c;
        root.history.replaceState(null, '', '#host=' + c);
        saveNet();
        UI.refresh();
      },
      seat: function (key) {
        if (net !== n) return;
        n.guestKey = key;
        saveNet();
        UI.refresh();
      }
    };
    function onChange(kind, events) { changed(n, kind, events); }
    if (role === 'host') {
      n.room = root.WizNet.Host({ record: record, hostSide: side, guestKey: n.guestKey, newSeed: newSeed, onChange: onChange });
    } else {
      n.room = root.WizNet.Guest({
        key: n.key, record: record, hostSide: saved ? saved.hostSide : undefined, onChange: onChange,
        send: function () {} // replaced by opened(send) once there is a connection
      });
    }
    root.history.replaceState(null, '', '#' + (role === 'host' ? 'host' : 'join') + '=' + code);
    if (role === 'host') saveNet();
    UI.update([]);
    n.conn = role === 'host'
      ? root.WizPeer.host({
        code: code, token: n.token, resume: !!saved, room: n.room, on: on,
        newCode: function () { return root.WizNet.newCode(random); }
      })
      : root.WizPeer.guest({ code: code, room: n.room, joined: !!saved, on: on });
  }
  function joinRoom(text) {
    var code = cleanCode(text);
    if (!code) return;
    var saved = stored('guest');
    enter('guest', code, saved && saved.code === code ? saved : null);
  }
  // The newest saved room under a day old.
  function recentRoom() {
    var best = null;
    ['host', 'guest'].forEach(function (role) {
      var d = stored(role);
      if (d && Date.now() - d.savedAt < 86400000 && (!best || d.savedAt > best.data.savedAt)) best = { role: role, data: d };
    });
    return best;
  }
  function hashRoom() {
    var m = /^#(join|host)=(.*)$/i.exec(root.location.hash || '');
    var code = m && cleanCode(m[2]);
    return code ? { role: m[1].toLowerCase(), code: code } : null;
  }
  function enterHash(room) {
    var saved = room.role === 'host' ? stored('host') : null;
    if (saved && saved.code === room.code) enter('host', room.code, saved);
    else joinRoom(room.code); // someone shared their own address
  }

  var app = {
    aiError: '',
    get session() { return session; },
    get state() { return state; },
    legal: function () { return legalCache || (legalCache = E.legalMoves(state)); },
    result: result,
    isHumanTurn: humanTurn,
    log: function () { return history.log; },
    lastSquares: function () { return history.last; },
    inProgress: function () { return session.turns.length > 0 && !result(); },
    canUndo: function () {
      if (!net) return !!session.ending || undoIndex() >= 0;
      var n = app.net;
      return !result() && n.joined && n.online && !n.pending && !n.ask && session.turns.length > (session.side === 'w' ? 0 : 1);
    },
    get net() {
      if (!net) return null;
      var v = net.room.view();
      return {
        role: net.role,
        code: net.code,
        link: root.location.origin + root.location.pathname + '#join=' + net.code,
        online: v.online,
        joined: v.joined || (net.role === 'host' ? !!net.guestKey : net.joinedBefore),
        pending: v.pending,
        ask: v.ask || null,
        fault: v.fault || null,
        phase: net.status.phase,
        error: FAULT[v.fault] || net.status.error,
        canRetry: !v.fault && net.status.canRetry
      };
    },
    cleanCode: cleanCode,
    createRoom: function (sideChoice) {
      if (!root.WizNet || !root.WizPeer) return;
      var side = sideChoice === 'w' || sideChoice === 'b' ? sideChoice : random(2) ? 'w' : 'b';
      enter('host', root.WizNet.newCode(random), null, side);
    },
    joinRoom: joinRoom,
    leaveRoom: function () {
      if (!net) return;
      closeRoom();
      loadLocal();
      UI.update();
      if (session.screen === 'new') UI.showNew();
      think();
    },
    retryRoom: function () { if (net && net.conn) net.conn.retry(); },
    get rejoinCode() {
      var r = net ? null : recentRoom();
      return r ? r.data.code : null;
    },
    rejoin: function () {
      var r = net ? null : recentRoom();
      if (r) enter(r.role, r.data.code, r.data);
    },
    ask: function (kind) { if (net) net.room.ask(kind); },
    answer: function (ok) { if (net) net.room.answer(!!ok); },
    commit: commit,
    resume: think, // the computer waits while the New game box is up at start
    undo: function () {
      if (net) { if (app.canUndo()) net.room.ask('undo'); return; }
      stopThinking();
      if (session.ending) session.ending = null;
      else {
        var i = undoIndex();
        if (i < 0) return;
        session.turns.length = i;
        rebuild();
      }
      session.screen = 'game';
      save();
      UI.update();
      think();
    },
    newGame: function (choice) {
      stopThinking();
      closeRoom();
      session = fresh(choice);
      rebuild();
      save();
      UI.update();
      think();
    },
    resign: function () {
      if (result()) return;
      if (net) { net.room.resign(); return; }
      stopThinking();
      var loser = session.mode === 'solo' ? session.side : state.turn;
      session.ending = { result: loser === 'w' ? 'b' : 'w', reason: 'resigned' };
      session.screen = 'game';
      save();
      UI.update();
    },
    agreeDraw: function () {
      if (net || result()) return; // online draws go through ask and answer
      stopThinking();
      session.ending = { result: 'draw', reason: 'agreed' };
      session.screen = 'game';
      save();
      UI.update();
    },
    setFlip: function (value) {
      if (net) return; // your own colour is always at the bottom
      session.flip = !!value;
      save();
      UI.update();
    },
    setScreen: function (screen) {
      if (session.screen === screen) return;
      session.screen = screen;
      save();
      UI.refresh();
    }
  };

  function restore(data) {
    if (!data || data.v !== 1 || !Array.isArray(data.turns)) return false;
    session = {
      v: 1, seed: data.seed | 0, turns: data.turns.slice(), ending: data.ending || null,
      mode: data.mode === 'friend' ? 'friend' : 'solo',
      level: /^(easy|medium|hard)$/.test(data.level) ? data.level : 'medium',
      side: data.side === 'b' ? 'b' : 'w',
      sideChoice: /^(w|b|random)$/.test(data.sideChoice) ? data.sideChoice : data.side === 'b' ? 'b' : 'w',
      flip: !!data.flip,
      screen: /^(new|view)$/.test(data.screen) ? data.screen : 'game'
    };
    try { rebuild(); } catch (e) { return false; }
    return true;
  }

  function start(data) {
    if (!restore(data && data.v === 1 ? data : load())) loadLocal();
    UI.init(app);
    root.document.getElementById('version').textContent = 'Version ' + VERSION;
    var room = hashRoom();
    if (room && root.WizNet && root.WizPeer) {
      enterHash(room);
    } else {
      UI.update();
      UI.showNew(); // every visit starts here; closing it starts the computer
    }
    root.addEventListener('hashchange', function () {
      var next = hashRoom();
      if (next && (!net || next.code !== net.code)) root.location.reload();
    });
  }

  var hot = root.claude && root.claude.hot;
  if (hot && hot.snapshot) hot.snapshot(function () { return net ? load() : session; });
  if (hot && hot.ready) hot.ready(start);
  else start((hot && hot.data) || {});
})(this);
