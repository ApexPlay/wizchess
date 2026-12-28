/* Spoilsmate: session, boot, save and restore, and the computer's turns. */
(function (root) {
  'use strict';
  var E = root.SpoilsEngine, UI = root.SpoilsUI;
  var KEY = 'spoilsmate.v1';
  var LETTER = { p: '', n: 'N', b: 'B', r: 'R', q: 'Q', k: 'K' };
  var session, state, history, legalCache = null;
  var thinking = null; // {cancel, timer}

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
    try { root.localStorage.setItem(KEY, JSON.stringify(session)); } catch (e) { /* storage is optional */ }
  }
  function load() {
    try { return JSON.parse(root.localStorage.getItem(KEY)); } catch (e) { return null; }
  }

  function result() {
    if (session.ending) return session.ending;
    return state.status.over ? state.status : null;
  }
  function humanTurn() { return session.mode !== 'solo' || state.turn === session.side; }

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
    if (result() || humanTurn()) return;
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
      if (!root.SpoilsAI) { fail(); return; }
      try {
        job.cancel = root.SpoilsAI.think(position, session.level, function (turn) {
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
    canUndo: function () { return !!session.ending || undoIndex() >= 0; },
    commit: commit,
    undo: function () {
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
      session = fresh(choice);
      rebuild();
      save();
      UI.update();
      think();
    },
    resign: function () {
      if (result()) return;
      stopThinking();
      var loser = session.mode === 'solo' ? session.side : state.turn;
      session.ending = { result: loser === 'w' ? 'b' : 'w', reason: 'resigned' };
      session.screen = 'game';
      save();
      UI.update();
    },
    agreeDraw: function () {
      if (result()) return;
      stopThinking();
      session.ending = { result: 'draw', reason: 'agreed' };
      session.screen = 'game';
      save();
      UI.update();
    },
    setFlip: function (value) {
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
    var restored = restore(data && data.v === 1 ? data : load());
    if (!restored) {
      // a default game sits behind the panel, so closing it still leaves a board to play
      session = fresh({ mode: 'solo', level: 'medium', sideChoice: 'w', flip: false });
      session.screen = 'new';
      rebuild();
    }
    UI.init(app);
    UI.update();
    if (session.screen === 'new') UI.showNew();
    think();
  }

  var hot = root.claude && root.claude.hot;
  if (hot && hot.snapshot) hot.snapshot(function () { return session; });
  if (hot && hot.ready) hot.ready(start);
  else start((hot && hot.data) || {});
})(this);
