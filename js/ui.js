/* WizChess interface: rendering, input, animation and panels.
 * The session and the game state belong to main.js (`app`). This file holds only
 * what is half done: the selection, the card being played and open prompts. */
(function (root) {
  'use strict';
  var E = root.WizEngine, CARDS = root.WizCards;
  var TARGETS = { shield: 1, freeze: 1, sidestep: 2, stride: 1, leap: 2, swap: 2, retreat: 1, wall: 1, march: 2, revive: 1, secondwind: 0 };
  var QUICK_MOVE = { shield: true, freeze: true, sidestep: true };
  var NAMES = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };
  var KINDS = { quick: 'Quick', power: 'Power', rare: 'Rare' };
  var CHECK_RULE = "That gives check. Card turns can't.";

  var app, el = {}, cells = [], marks = [], pieceEls = {};
  var orient = 'w', flipTimer = 0, focusIndex = 52;
  var sel = null;      // selected square for a move
  var card = null;     // the card being played (see startCard)
  var info = null;     // text about a tapped card, or a short notice
  var promo = null;    // {from, to} waiting for a piece choice
  var offer = null;    // colour that has offered a draw
  var note = '';       // what the last turn brought (draws)
  var token = 0;       // cancels deferred card calculations
  var drag = null, suppressClick = false;
  var lobbyDismissed = false, lobbyCode = null; // the online lobby, closed early by the person

  function $(id) { return document.getElementById(id); }
  function make(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  }
  function svg(id, cls) {
    var n = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    var u = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    u.setAttribute('href', '#' + id);
    n.setAttribute('aria-hidden', 'true');
    n.setAttribute('focusable', 'false');
    if (cls) n.setAttribute('class', cls);
    n.appendChild(u);
    return n;
  }
  function other(c) { return c === 'w' ? 'b' : 'w'; }
  function colourName(c) { return c === 'w' ? 'White' : 'Black'; }
  function sqName(sq) { return 'abcdefgh'[sq & 7] + ((sq >> 3) + 1); }
  function reducedMotion() { return !!(root.matchMedia && root.matchMedia('(prefers-reduced-motion: reduce)').matches); }
  // display position (0 = top left) <-> square
  function squareAt(i) {
    var r = i >> 3, f = i & 7;
    return orient === 'w' ? (7 - r) * 8 + f : r * 8 + (7 - f);
  }
  var indexOfSquare = squareAt; // the mapping is its own inverse in both orientations
  function wantedOrient() {
    var s = app.session;
    if (s.mode !== 'friend') return s.side;
    return s.flip ? app.state.turn : 'w';
  }
  function playerName(c) {
    var s = app.session;
    if (s.mode === 'friend') return colourName(c);
    return c === s.side ? 'You' : s.mode === 'net' ? 'Your friend' : 'Computer, ' + s.level;
  }
  function canAct() { return !app.result() && app.isHumanTurn(); }

  // ---------- online ----------
  function online() { return app.session.mode === 'net'; }
  // The other person's ask, waiting for an answer here
  function asked() { var n = app.net; return n && n.ask && n.ask.by !== app.session.side ? n.ask : null; }
  // Nothing may be played until a draw offer or an ask is answered, or a sent move comes back
  function held() { return !!(offer || asked() || (app.net && app.net.pending)); }
  function linked(n) { return !!(n && n.joined && n.online && !n.pending && !n.fault); }
  function canAsk() { return linked(app.net) && !app.net.ask; }
  // A guest's turn is only sent: keep the selection on screen until the answer
  function commit(turn, from) {
    app.commit(turn);
    if (app.net && app.net.pending) {
      if (from !== undefined) sel = from;
      render();
    }
  }

  // ---------- what is on the board right now ----------
  function applyMove(board, m) {
    var p = board[m.from];
    if (p.t === 'p' && !board[m.to] && (m.from & 7) !== (m.to & 7)) board[m.to - (p.c === 'w' ? 8 : -8)] = null;
    if (p.t === 'k' && Math.abs(m.to - m.from) === 2) {
      var rf = m.to > m.from ? m.from + 3 : m.from - 4, rt = (m.from + m.to) >> 1;
      board[rt] = board[rf]; board[rf] = null;
    }
    board[m.to] = m.promo ? { id: p.id, c: p.c, t: m.promo, home: p.home, promoted: true } : p;
    board[m.from] = null;
  }
  // The state plus the uncommitted part of a quick card or Second Wind.
  function view() {
    var s = app.state, board = s.board, effects = s.effects, moved = null;
    if (card && !card.busy) {
      var g = card.targets;
      if (card.ready && (card.type === 'shield' || card.type === 'freeze')) {
        effects = effects.concat([{ kind: card.type, id: board[g[0]].id, until: s.ply + 1 }]);
      } else if (card.ready && card.type === 'sidestep') {
        board = board.slice();
        board[g[1]] = board[g[0]]; board[g[0]] = null;
        moved = board[g[1]].id;
      } else if (card.move1) {
        moved = board[card.move1.from].id;
        board = board.slice();
        applyMove(board, card.move1);
      }
    }
    return { board: board, effects: effects, ply: s.ply, moved: moved };
  }
  // Moves the person may make now (ordinary, after a quick card, or Second Wind).
  function moves() {
    if (!canAct()) return [];
    if (!card) return app.legal();
    return card.moves && !card.busy ? card.moves : [];
  }
  function movesFrom(sq) { return moves().filter(function (m) { return m.from === sq; }); }

  // ---------- rendering ----------
  function render() {
    var v = view(), s = app.state, result = app.result();
    renderBoard(v);
    renderPieces(v);
    renderMarks(v);
    renderBar(el.topBar, other(orient), true);
    renderBar(el.bottomBar, orient, false);
    renderHand(el.topHand, other(orient));
    renderHand(el.bottomHand, orient);
    if (asked()) promo = null;
    renderPrompt();
    renderPromo();
    renderOver(result);
    renderLog(el.log);
    renderLog(el.menuLog);
    var undo = !app.canUndo();
    Array.prototype.forEach.call(document.querySelectorAll('[data-act="undo"]'), function (b) { b.disabled = undo; });
    var friend = app.session.mode === 'friend', net = online();
    $('drawBtn').hidden = !(friend || net);
    $('flipRow').hidden = !friend;
    $('flipBox').checked = !!app.session.flip;
    $('drawBtn').disabled = !!result || (net && !canAsk());
    $('resignBtn').disabled = !!result || (net && !linked(app.net));
    $('onlineLabel').hidden = $('leaveBtn').hidden = !net;
    $('onlineLabel').textContent = net && app.net ? 'Online game \u00b7 ' + app.net.code : '';
    $('overNew').hidden = $('overUndo').hidden = net;
    $('rematchBtn').hidden = $('overLeave').hidden = !net;
    $('rematchBtn').disabled = !canAsk();
    renderLobby();
    return s;
  }

  function kingInCheck(v) {
    if (!app.state.status.inCheck || v.board !== app.state.board) return -1;
    for (var i = 0; i < 64; i++) {
      var p = v.board[i];
      if (p && p.t === 'k' && p.c === app.state.turn) return i;
    }
    return -1;
  }
  function effectOn(v, kind, id) { return v.effects.some(function (e) { return e.kind === kind && e.id === id; }); }
  function wallAt(v, sq) {
    for (var i = 0; i < v.effects.length; i++) if (v.effects[i].kind === 'wall' && v.effects[i].sq === sq) return v.effects[i];
    return null;
  }
  function wallTurns(v, wall) {
    var d = wall.until - v.ply;
    return d >= 3 ? 2 : d >= 1 ? 1 : 0;
  }

  function renderBoard(v) {
    var check = kingInCheck(v), last = app.lastSquares();
    for (var i = 0; i < 64; i++) {
      var sq = squareAt(i), b = cells[i], p = v.board[sq], wall = wallAt(v, sq);
      var cls = 'sq';
      if (((sq & 7) + (sq >> 3)) % 2 === 0) cls += ' dark';
      if (last.indexOf(sq) >= 0) cls += ' last';
      if (p && effectOn(v, 'freeze', p.id)) cls += ' frozen';
      var chosen = sel === sq || (card && !card.ready && !card.busy && card.targets.indexOf(sq) >= 0) || (promo && promo.from === sq);
      if (chosen) cls += ' sel';
      if (check === sq) cls += ' check';
      b.className = cls;
      b.dataset.sq = sq;
      var label = sqName(sq) + ', ' + (wall ? 'wall, ' + (wallTurns(v, wall) || 'last') + ' turn' + (wallTurns(v, wall) === 2 ? 's' : '') + ' left'
        : p ? colourName(p.c).toLowerCase() + ' ' + NAMES[p.t] : 'empty');
      if (p && effectOn(v, 'shield', p.id)) label += ', shielded';
      if (p && effectOn(v, 'freeze', p.id)) label += ', frozen';
      if (check === sq) label += ', in check';
      if (chosen) label += ', selected';
      b.dataset.base = label;
      b.tabIndex = i === focusIndex ? 0 : -1;
      var f = b.querySelector('.f'), r = b.querySelector('.r');
      if (f) f.textContent = sqName(sq)[0];
      if (r) r.textContent = sqName(sq)[1];
    }
  }

  function renderPieces(v) {
    var seen = {};
    for (var sq = 0; sq < 64; sq++) {
      var p = v.board[sq];
      if (!p) continue;
      var key = p.c + p.id, n = pieceEls[key];
      seen[key] = true;
      if (!n) {
        n = pieceEls[key] = make('div', 'piece');
        el.pieces.appendChild(n);
      }
      var shield = effectOn(v, 'shield', p.id), frozen = effectOn(v, 'freeze', p.id);
      var sig = p.c + p.t + (shield ? 's' : '') + (frozen ? 'f' : '');
      if (n.dataset.sig !== sig) {
        n.dataset.sig = sig;
        n.textContent = '';
        n.appendChild(svg('pc-' + p.t, 'pc ' + p.c));
        if (shield) n.appendChild(make('span', 'badge shield')).appendChild(svg('art-shield'));
        if (frozen) n.appendChild(make('span', 'badge freeze')).appendChild(svg('art-freeze'));
      }
      var i = indexOfSquare(sq);
      n.style.transform = 'translate(' + (i & 7) * 100 + '%,' + (i >> 3) * 100 + '%)';
      n.classList.toggle('moved', v.moved === p.id);
      n.classList.toggle('dragging', !!(drag && drag.moving && drag.from === sq));
    }
    Object.keys(pieceEls).forEach(function (k) {
      if (!seen[k]) { pieceEls[k].remove(); delete pieceEls[k]; }
    });
  }

  function renderMarks(v) {
    var dest = {}, barred = {}, targets = {};
    if (sel !== null) {
      movesFrom(sel).forEach(function (m) { dest[m.to] = v.board[m.to] || isEnPassant(v, m) ? 'ring' : 'dot'; });
      if (card && card.blocked) card.blocked.forEach(function (m) { if (m.from === sel && !dest[m.to]) barred[m.to] = true; });
    }
    if (card && !card.busy && !card.ready && card.type !== 'secondwind') {
      (card.squares || []).forEach(function (q) { targets[q] = true; });
      (card.blocked || []).forEach(function (m) { if (!targets[m.to]) barred[m.to] = true; });
    }
    for (var i = 0; i < 64; i++) {
      var sq = squareAt(i), m = marks[i], wall = wallAt(v, sq);
      var cls = 'mk' + (targets[sq] ? ' target' : dest[sq] ? ' ' + dest[sq] : barred[sq] ? ' barred' : '');
      m.className = cls;
      var turns = wall ? wallTurns(v, wall) : -1;
      if (m.dataset.wall !== String(turns)) {
        m.dataset.wall = turns;
        m.textContent = '';
        if (wall) {
          var w = m.appendChild(make('div', 'wall'));
          w.appendChild(make('b', '', turns === 0 ? 'last turn' : String(turns)));
        }
      }
      var extra = targets[sq] ? ', card target' : dest[sq] ? (dest[sq] === 'ring' ? ', can capture' : ', can move here') : barred[sq] ? ', barred: gives check' : '';
      cells[i].setAttribute('aria-label', cells[i].dataset.base + extra);
    }
  }
  function isEnPassant(v, m) {
    var p = v.board[m.from];
    return !!p && p.t === 'p' && (m.from & 7) !== (m.to & 7);
  }

  function renderBar(node, colour, isTop) {
    node.textContent = '';
    node.classList.toggle('active', !app.result() && app.state.turn === colour);
    var first = isTop ? node.appendChild(make('div')) : node;
    var second = isTop ? node.appendChild(make('div')) : node;
    first.appendChild(make('span', 'who', playerName(colour)));
    var lost = app.state.captured[other(colour)];
    var taken = second.appendChild(make('span', 'taken'));
    taken.setAttribute('role', 'img');
    var said = [];
    ['p', 'n', 'b', 'r', 'q'].forEach(function (t) {
      var n = lost.filter(function (p) { return p.t === t; }).length;
      for (var i = 0; i < n; i++) taken.appendChild(svg('pc-' + t, 'pc ' + other(colour) + (i ? '' : ' first')));
      if (n) said.push(n + ' ' + NAMES[t] + (n > 1 ? 's' : ''));
    });
    taken.setAttribute('aria-label', said.length ? 'Captured ' + said.join(', ') : 'Nothing captured');
    if (app.state.pawnsTaken[colour] % 2) second.appendChild(make('span', 'pawns', '1 pawn towards a card'));
    if (!isTop) {
      var d = app.state.decks;
      var decks = node.appendChild(make('span', 'decks', 'Decks ' + d.common.length + ' + ' + d.rare.length));
      decks.title = d.common.length + ' common and ' + d.rare.length + ' rare cards left to draw';
    }
  }

  function cardFace(button, def) {
    var pennant = button.appendChild(make('span', 'pennant'));
    var face = pennant.appendChild(make('span', 'face'));
    var kind = face.appendChild(make('span', 'kind'));
    kind.appendChild(svg('art-' + def.type));
    kind.appendChild(make('span', '', KINDS[def.kind]));
    face.appendChild(make('span', 'name', def.name));
    face.appendChild(make('span', 'short', def.short));
  }
  // A hand holds three buttons, or three plain spans for a hand that stays face down
  function setSlots(node, backs) {
    if (!!node.dataset.backs === backs) return;
    if (backs) node.dataset.backs = '1'; else delete node.dataset.backs;
    node.textContent = '';
    for (var k = 0; k < 3; k++) {
      var n = node.appendChild(make(backs ? 'span' : 'button', 'card empty'));
      if (!backs) n.type = 'button';
    }
  }
  // Online, the friend's hand: only how many cards. Nothing about which cards reaches the page.
  function renderBacks(node, count) {
    node.setAttribute('aria-label', "Your friend's hand, " + count + (count === 1 ? ' card' : ' cards'));
    for (var i = 0; i < 3; i++) {
      var slot = node.children[i], sig = i < count ? 'back' : 'empty';
      if (slot.dataset.sig === sig) continue;
      slot.dataset.sig = sig;
      slot.className = 'card ' + sig;
      slot.setAttribute('aria-hidden', 'true');
      slot.textContent = i < count ? '' : 'No card';
    }
  }
  function renderHand(node, colour) {
    var hand = app.state.hands[colour];
    var hidden = online() && colour !== app.session.side;
    setSlots(node, hidden);
    node.dataset.colour = colour;
    if (hidden) { renderBacks(node, hand.length); return; }
    node.setAttribute('aria-label', (app.session.mode === 'friend' ? colourName(colour) + "'s" : colour === app.session.side ? 'Your' : "Computer's") + ' cards');
    for (var i = 0; i < 3; i++) {
      var b = node.children[i], c = hand[i];
      var chosen = !!(c && card && card.uid === c.uid);
      var tag = chosen ? (card.ready || card.move1 ? 'Ready' : 'Chosen') : '';
      var sig = c ? c.uid + c.type + tag : 'empty';
      if (b.dataset.sig === sig) continue;
      b.dataset.sig = sig;
      b.textContent = '';
      b.removeAttribute('aria-label');
      if (!c) {
        b.className = 'card empty';
        b.disabled = true;
        b.textContent = 'Capture to earn';
        b.title = 'Capture a knight, bishop, rook or queen, or every second pawn, to draw a card';
        delete b.dataset.uid;
        continue;
      }
      var def = CARDS.byType[c.type];
      b.className = 'card ' + def.kind + (chosen ? ' chosen' : '');
      b.disabled = false;
      b.dataset.uid = c.uid;
      b.setAttribute('aria-pressed', chosen ? 'true' : 'false');
      b.setAttribute('aria-label', def.name + ', ' + KINDS[def.kind] + ' card. ' + def.short + (tag ? '. ' + tag : ''));
      cardFace(b, def);
      if (tag) b.appendChild(make('span', 'tag', tag));
    }
  }

  function resultText(r) {
    var reasons = {
      checkmate: 'Checkmate', stalemate: 'Stalemate', repetition: 'The same position came up three times',
      hundredPlies: 'Fifty moves each without a capture, pawn move or card', deadPosition: 'Neither side can mate',
      resigned: (r.result === 'w' ? 'Black' : 'White') + ' resigned', agreed: 'Both players agreed'
    };
    var title = r.result === 'draw' ? 'Draw'
      : app.session.mode === 'friend' ? colourName(r.result) + ' wins'
        : r.result === app.session.side ? 'You win' : online() ? 'Your friend wins' : 'The computer wins';
    return { title: title, reason: reasons[r.reason] || r.reason };
  }

  var ASKS = { undo: 'asks to undo a turn', draw: 'offers a draw', rematch: 'asks for a rematch' };
  var WAITING = 'Waiting for your friend to answer\u2026';
  // What the connection has to say, ahead of anything about the game
  function netPrompt(n) {
    var host = n.role === 'host';
    var retry = ['Try again', function () { app.retryRoom(); }], leave = ['Leave', function () { app.leaveRoom(); }];
    if (n.fault) return { text: n.error || 'The online game stopped.', buttons: [leave] };
    if (!n.joined) {
      var room = ['Room', function () { lobbyDismissed = false; openDialog($('netDlg')); }];
      return { text: n.error || (host ? 'Waiting for your friend to join' : 'Connecting\u2026'), buttons: n.canRetry ? [retry, room] : [room] };
    }
    if (!n.online) {
      var lost = host ? 'Your friend is disconnected. Waiting for them to come back\u2026' : 'Connection lost. Reconnecting\u2026';
      var alone = n.error && (n.canRetry || n.phase === 'connecting'); // the room itself is not open
      return { text: alone ? n.error : lost + (n.error ? ' ' + n.error : ''), buttons: n.canRetry ? [retry, leave] : null };
    }
    var q = asked();
    if (q) {
      return {
        text: 'Your friend ' + ASKS[q.kind] + '. Do you accept?',
        buttons: [['Accept', function () { app.answer(true); }], ['Decline', function () { app.answer(false); }]]
      };
    }
    return n.pending ? { text: 'Sending your move\u2026' } : null;
  }

  function promptContent() {
    var s = app.state, r = app.result(), solo = app.session.mode === 'solo';
    if (offer) {
      return {
        text: colourName(offer) + ' offers a draw. ' + colourName(other(offer)) + ', do you accept?',
        buttons: [['Accept', function () { offer = null; app.agreeDraw(); }], ['Decline', function () { offer = null; info = { text: 'Draw declined.' }; render(); }]]
      };
    }
    var n = app.net, state = n && netPrompt(n);
    if (state) return state;
    var mine = !!(n && n.ask); // an ask of ours, still unanswered
    if (info) return { text: info.text, info: !!info.card, buttons: info.card ? [['Close', function () { info = null; render(); }]] : null };
    if (r) {
      var t = resultText(r), over = t.title + '. ' + t.reason + '.';
      if (mine) return { text: over + ' ' + WAITING };
      // with the game-over panel closed, this is where a rematch is asked for
      return { text: over, buttons: n && app.session.screen === 'view' && canAsk() ? [['Rematch', function () { app.ask('rematch'); }]] : null };
    }
    var check = s.status.inCheck;
    if (card) {
      var def = CARDS.byType[card.type], text;
      if (card.busy) text = def.name + ': working out the options...';
      else if (card.ready) text = def.name + ' is ready. ' + def.prompts[def.prompts.length - 1] + '.';
      else if (card.type === 'secondwind') text = def.name + ': ' + def.prompts[card.move1 ? 1 : 0] + '.';
      else text = def.name + ': ' + def.prompts[card.targets.length] + '.';
      return { text: text, check: check, buttons: [['Cancel', cancelCard]] };
    }
    if (n) {
      var turn = mine ? WAITING : s.turn === app.session.side ? 'Your turn.' : 'Your friend is thinking\u2026';
      if (!app.isHumanTurn()) return { text: note ? note + ' ' + turn : turn, check: check };
    } else if (!app.isHumanTurn()) {
      return { text: app.aiError || 'The computer is thinking...', check: check };
    }
    var who = solo ? 'Your move.' : n ? turn : colourName(s.turn) + ' to move.';
    if (!app.legal().length) {
      var stuck = check ? 'Only a card can save you.' : 'No ordinary move. You must play a card.';
      return { text: mine ? stuck + ' ' + WAITING : stuck, check: check };
    }
    return { text: note ? note + ' ' + who : who, check: check };
  }
  var lastPrompt = '';
  function renderPrompt() {
    var c = promptContent(), node = el.prompt;
    var sig = JSON.stringify([c.text, c.check, c.info, (c.buttons || []).map(function (b) { return b[0]; })]);
    if (node.dataset.sig === sig) return;
    node.dataset.sig = sig;
    var hadFocus = node.contains(document.activeElement);
    node.textContent = '';
    node.classList.toggle('info', !!c.info);
    var p = node.appendChild(make('p'));
    if (c.check) p.appendChild(make('span', 'check-word', 'Check'));
    p.appendChild(document.createTextNode(c.text));
    (c.buttons || []).forEach(function (b) {
      var btn = node.appendChild(make('button', '', b[0]));
      btn.type = 'button';
      btn.addEventListener('click', function () { b[1](); });
    });
    if (hadFocus) (node.querySelector('button') || cells[focusIndex]).focus();
    var said = (c.check ? 'Check. ' : '') + c.text;
    if (said !== lastPrompt) { lastPrompt = said; announce(said); }
  }
  var pending = [], announceTimer = 0;
  function announce(text) {
    pending.push(text);
    clearTimeout(announceTimer);
    announceTimer = setTimeout(function () { el.live.textContent = pending.join(' '); pending = []; }, 60);
  }

  function renderPromo() {
    var box = el.promo;
    box.hidden = !promo;
    if (!promo) return;
    var colour = app.state.turn, i = indexOfSquare(promo.to), sig = colour + promo.to + orient;
    if (box.dataset.sig !== sig) {
      box.dataset.sig = sig;
      box.textContent = '';
      ['q', 'r', 'b', 'n'].forEach(function (t) {
        var b = box.appendChild(make('button'));
        b.type = 'button';
        b.setAttribute('aria-label', NAMES[t]);
        b.appendChild(svg('pc-' + t, 'pc ' + colour));
        b.addEventListener('click', function () {
          var m = { from: promo.from, to: promo.to, promo: t };
          promo = null;
          play(m);
        });
      });
      var col = i & 7, top = i >> 3;
      box.style.left = col < 4 ? 'calc(' + (col + 1) + ' * var(--sq))' : '';
      box.style.right = col < 4 ? '' : 'calc(' + (8 - col) + ' * var(--sq))';
      box.style.top = top < 4 ? '0' : '';
      box.style.bottom = top < 4 ? '' : '0';
      box.querySelector('button').focus();
    }
  }

  function renderOver(r) {
    var show = !!r && app.session.screen !== 'view';
    el.over.hidden = !show;
    if (!show) return;
    var t = resultText(r);
    $('overTitle').textContent = t.title;
    $('overReason').textContent = t.reason + '.';
  }

  function renderLog(node) {
    var log = app.log(), sig = log.join('|');
    if (node.dataset.sig === sig && node.children.length) { fadeLog(node); return; }
    node.dataset.sig = sig;
    node.textContent = '';
    if (!log.length) { node.appendChild(make('li', 'none', 'No turns yet.')); return; }
    for (var i = 0; i < log.length; i += 2) {
      var li = node.appendChild(make('li'));
      li.appendChild(make('span', '', (i / 2 + 1) + '.'));
      logCell(li, log[i]);
      logCell(li, log[i + 1] || '');
    }
    node.scrollTop = node.scrollHeight;
    fadeLog(node);
  }
  // A card's name is set smaller than the moves, so card turns stay on one line
  function logCell(li, text) {
    var cell = li.appendChild(make('span'));
    var def = Object.keys(CARDS.byType).map(function (t) { return CARDS.byType[t]; })
      .filter(function (d) { return text.indexOf(d.name) === 0; })[0];
    if (def) cell.appendChild(make('small', '', def.name));
    cell.appendChild(document.createTextNode(def ? text.slice(def.name.length) : text));
  }
  // Fade the top edge only while there are turns scrolled out above it
  function fadeLog(node) { node.classList.toggle('more-above', node.scrollTop > 1); }

  // ---------- playing ----------
  function reset() {
    token++;
    sel = null; card = null; info = null; promo = null;
    endDrag();
  }
  function play(move) {
    var turn;
    if (!card) turn = { move: move };
    else if (card.type === 'secondwind') {
      if (!card.move1) { firstOfTwo(move); return; }
      turn = { card: card.uid, move: card.move1, move2: move };
    } else turn = { card: card.uid, targets: card.targets.slice(), move: move };
    commit(turn, move.from);
  }
  // Runs a slow engine call after the screen has shown that the card was taken up.
  function later(work) {
    var mine = ++token;
    card.busy = true;
    render();
    setTimeout(function () {
      if (mine !== token || !card) return;
      card.busy = false;
      work();
      render();
      if (card && card.byKey && !card.busy) focusChoice();
    }, 30);
  }
  // After a card is picked from the keyboard, start the arrows on something it can use.
  function focusChoice() {
    var sq = card.squares && card.squares.length ? card.squares[0] : card.moves && card.moves.length ? card.moves[0].from : -1;
    if (sq < 0) return;
    card.byKey = false;
    cells[focusIndex].tabIndex = -1;
    focusIndex = indexOfSquare(sq);
    cells[focusIndex].tabIndex = 0;
    cells[focusIndex].focus();
  }
  function firstOfTwo(move) {
    sel = null;
    card.move1 = move;
    later(function () {
      card.moves = E.cardMoves(app.state, card.uid, [], move);
      card.blocked = E.blockedByCheckRule(app.state, card.uid, [], move);
    });
  }
  // Works out what the next step of the card offers.
  function step() {
    var s = app.state, g = card.targets;
    sel = null;
    card.ready = false; card.move1 = null; card.moves = null; card.blocked = null; card.squares = null;
    later(function () {
      if (card.type === 'secondwind') {
        card.moves = E.cardMoves(s, card.uid, [], null);
        card.blocked = E.blockedByCheckRule(s, card.uid, [], null);
      } else if (QUICK_MOVE[card.type] && g.length === TARGETS[card.type]) {
        card.ready = true;
        card.moves = E.cardMoves(s, card.uid, g);
        card.blocked = E.blockedByCheckRule(s, card.uid, g);
      } else {
        card.squares = E.cardTargets(s, card.uid, g);
        card.blocked = QUICK_MOVE[card.type] ? null : E.blockedByCheckRule(s, card.uid, g);
      }
    });
  }
  function cancelCard() {
    reset();
    render();
  }
  function cardText(def) { return def.name + ' (' + KINDS[def.kind] + '). ' + def.text; }

  function tapCard(uid, byKey) {
    var s = app.state, colour = null, found = null;
    ['w', 'b'].forEach(function (c) { s.hands[c].forEach(function (x) { if (x.uid === uid) { found = x; colour = c; } }); });
    if (!found || held()) return;
    if (card && card.uid === uid) { cancelCard(); return; }
    var def = CARDS.byType[found.type];
    var shown = info && info.card === uid;
    reset();
    if (!canAct() || colour !== s.turn) {
      var mine = app.session.mode === 'friend' || colour === app.session.side;
      var why = app.result() ? ' The game is over.' : mine ? ' It is not your turn.' : '';
      info = shown ? null : { card: uid, text: cardText(def) + why };
      render();
      return;
    }
    card = { uid: uid, type: found.type, targets: [], byKey: byKey };
    var chosen = card;
    later(function () {
      var test = E.cardInfo(s, uid);
      if (!test.playable) {
        card = null;
        info = { card: uid, text: cardText(def) + ' ' + test.reason };
        return;
      }
      if (card === chosen) step();
    });
  }

  function tapSquare(sq) {
    if (held()) return;
    if (promo) { promo = null; render(); return; }
    var hadInfo = !!info;
    info = null;
    if (!canAct()) {
      if (!app.result() && !hadInfo) {
        if (!online()) info = { text: 'The computer is thinking...' };
        else if (app.state.turn !== app.session.side) info = { text: 'Your friend is thinking\u2026' };
      }
      render();
      return;
    }
    if (card && card.busy) return;
    if (card && !card.ready && card.type !== 'secondwind') { tapTarget(sq); return; }

    var s = app.state, v = view();
    if (sel !== null) {
      var found = movesFrom(sel).filter(function (m) { return m.to === sq; });
      if (found.length) {
        if (found[0].promo) { promo = { from: sel, to: sq }; sel = null; render(); return; }
        sel = null;
        play(found[0]);
        return;
      }
      if (card && card.blocked && card.blocked.some(function (m) { return m.from === sel && m.to === sq; })) {
        info = { text: CHECK_RULE };
        render();
        return;
      }
    }
    var p = v.board[sq];
    if (p && p.c === s.turn && (movesFrom(sq).length || (card && card.blocked && card.blocked.some(function (m) { return m.from === sq; })))) {
      sel = sel === sq ? null : sq;
    } else if (sel !== null) {
      sel = null;
    } else if (card) {
      // an unlit square takes back the last step only
      if (card.move1) { card.targets = []; step(); return; }
      if (card.ready) { card.targets.pop(); step(); return; }
    } else if (p && p.c === s.turn) {
      info = { text: 'That ' + NAMES[p.t] + ' cannot move now.' };
    }
    render();
  }
  function tapTarget(sq) {
    if ((card.squares || []).indexOf(sq) >= 0) {
      card.targets.push(sq);
      if (card.targets.length === TARGETS[card.type] && !QUICK_MOVE[card.type]) {
        commit({ card: card.uid, targets: card.targets.slice() });
      } else step();
      return;
    }
    if ((card.blocked || []).some(function (m) { return m.to === sq; })) info = { text: CHECK_RULE };
    else if (card.targets.length) { card.targets.pop(); step(); return; }
    render();
  }

  // ---------- drag ----------
  function pointerDown(e) {
    if (e.button !== 0 || drag || held() || promo || !canAct()) return;
    var b = e.target.closest('.sq');
    if (!b) return;
    var sq = +b.dataset.sq;
    if (!movesFrom(sq).length) return;
    drag = { id: e.pointerId, from: sq, x: e.clientX, y: e.clientY, touch: e.pointerType !== 'mouse', moving: false };
  }
  function pointerMove(e) {
    if (!drag || e.pointerId !== drag.id) return;
    if (!drag.moving) {
      if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 7) return;
      var p = view().board[drag.from];
      if (!p) { drag = null; return; }
      drag.moving = true;
      sel = drag.from;
      info = null;
      var size = el.board.clientWidth / 8 * (drag.touch ? 1.3 : 1);
      drag.ghost = make('div', 'ghost' + (drag.touch ? ' touch' : ''));
      drag.ghost.style.width = drag.ghost.style.height = size + 'px';
      drag.ghost.appendChild(svg('pc-' + p.t, 'pc ' + p.c));
      drag.size = size;
      document.body.appendChild(drag.ghost);
      render();
    }
    drag.ghost.style.left = (e.clientX - drag.size / 2) + 'px';
    drag.ghost.style.top = (e.clientY - drag.size * (drag.touch ? 1.45 : 0.5)) + 'px';
  }
  function pointerUp(e) {
    if (!drag || e.pointerId !== drag.id) return;
    var from = drag.from, moving = drag.moving;
    endDrag();
    if (!moving) return;
    suppressClick = true;
    setTimeout(function () { suppressClick = false; }, 50);
    var under = e.type === 'pointerup' && document.elementFromPoint(e.clientX, e.clientY);
    var b = under && under.closest('.sq');
    if (b && +b.dataset.sq !== from) {
      sel = from;
      tapSquare(+b.dataset.sq);
    } else render();
  }
  function endDrag() {
    if (drag && drag.ghost) drag.ghost.remove();
    drag = null;
  }

  // ---------- keyboard ----------
  function boardKey(e) {
    var d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    if (!d) return;
    e.preventDefault();
    var f = Math.min(7, Math.max(0, (focusIndex & 7) + d[0])), r = Math.min(7, Math.max(0, (focusIndex >> 3) + d[1]));
    cells[focusIndex].tabIndex = -1;
    focusIndex = r * 8 + f;
    cells[focusIndex].tabIndex = 0;
    cells[focusIndex].focus();
  }
  function globalKey(e) {
    if (document.querySelector('dialog[open]') || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === 'Escape') {
      if (promo || card || sel !== null || info) { reset(); render(); }
      else if (!el.over.hidden) app.setScreen('view');
    } else if (e.key === '1' || e.key === '2' || e.key === '3') {
      // the hand of the player who may act, otherwise the hand at the bottom
      // (online, only ever one's own)
      var colour = canAct() && !online() ? app.state.turn : orient;
      var c = app.state.hands[colour][+e.key - 1];
      if (c) tapCard(c.uid, true);
    }
  }

  // ---------- panels ----------
  function openDialog(d) {
    if (d.open) return;
    if (d.showModal) d.showModal(); else d.setAttribute('open', '');
  }
  function closeDialogs() {
    Array.prototype.forEach.call(document.querySelectorAll('dialog[open]'), function (d) { d.close(); });
  }
  // ---------- the online lobby ----------
  function setText(node, text) { if (node.textContent !== text) node.textContent = text; }
  function renderLobby() {
    var n = app.net, d = $('netDlg');
    if (!n) { lobbyDismissed = false; lobbyCode = null; if (d.open) d.close(); return; }
    if (n.code !== lobbyCode) {
      lobbyCode = n.code;
      lobbyDismissed = false;
      $('copyBtn').textContent = 'Copy link';
      $('netLink').hidden = true;
    }
    var host = n.role === 'host';
    setText($('netCode'), host && n.code ? n.code : '');
    $('netCode').hidden = !host || !n.code;
    $('netShare').hidden = !host || !n.code || !!n.fault || n.phase !== 'open'; // a link opened before the room exists fails
    if ($('netShare').hidden) $('netLink').hidden = true;
    $('netSide').hidden = !(host || n.phase === 'open');
    setText($('netSide'), 'You play ' + colourName(app.session.side) + '.');
    setText($('netStatus'), n.error || (n.phase === 'connecting'
      ? (host ? 'Opening your room\u2026' : 'Connecting\u2026')
      : (host ? 'Waiting for your friend to join' : 'Connecting\u2026')));
    $('netRetry').hidden = !n.canRetry;
    $('netKeep').hidden = !host;
    if (n.joined) { if (n.online && d.open) d.close(); }
    else if (!lobbyDismissed && !document.querySelector('dialog[open]')) openDialog(d);
  }
  function copyLink() {
    var link = app.net && app.net.link;
    if (!link) return;
    var byHand = function () {
      var box = $('netLink');
      box.value = link;
      box.hidden = false;
      box.focus();
      box.select();
    };
    if (!navigator.clipboard) { byHand(); return; }
    navigator.clipboard.writeText(link).then(function () { $('copyBtn').textContent = 'Link copied'; }, byHand);
  }
  function shareLink() {
    if (!app.net || !navigator.share) return;
    navigator.share({ title: 'WizChess', url: app.net.link }).catch(function () { /* closed without sharing */ });
  }

  // ---------- new game ----------
  function syncNewForm() {
    var f = el.newForm.elements, mode = f.mode.value, typed = f.joinCode.value.trim() !== '';
    var show = function (cls, on) {
      Array.prototype.forEach.call(el.newForm.querySelectorAll(cls), function (n) { n.hidden = !on; });
    };
    show('.solo-only', mode === 'solo');
    show('.friend-only', mode === 'friend');
    show('.net-only', mode === 'net');
    show('.side-pick', mode === 'solo' || (mode === 'net' && !typed));
    $('startBtn').textContent = mode !== 'net' ? 'Start' : typed ? 'Join room' : 'Create room';
  }
  function showNew() {
    var s = app.session, f = el.newForm.elements;
    f.mode.value = s.mode;
    f.level.value = s.level;
    f.side.value = s.sideChoice;
    f.flip.checked = !!s.flip;
    f.joinCode.value = '';
    $('joinError').hidden = true;
    $('rejoinBtn').hidden = !!app.net || !app.rejoinCode;
    syncNewForm();
    var resume = !app.net && app.inProgress(); // one tap back to the saved game
    $('continueBtn').hidden = !resume;
    $('startBtn').classList.toggle('primary', !resume);
    $('endsNote').textContent = app.net ? 'This ends your online game.' : 'This ends the current game.';
    $('endsNote').hidden = !(app.net || app.inProgress());
    openDialog($('newDlg'));
  }
  function act(name) {
    if (name === 'undo') { offer = null; app.undo(); }
    else if (name === 'new') { closeDialogs(); app.setScreen('new'); showNew(); }
    else if (name === 'view') { app.setScreen('view'); cells[focusIndex].focus(); }
    else if (name === 'menu') { render(); openDialog($('menuDlg')); }
    else if (name === 'rules') openDialog($('rulesDlg'));
    else if (name === 'resign') { closeDialogs(); offer = null; app.resign(); }
    else if (name === 'draw') {
      closeDialogs();
      if (app.result()) return;
      if (online()) { app.ask('draw'); return; }
      reset();
      offer = app.state.turn;
      render();
    } else if (name === 'rematch') app.ask('rematch');
    else if (name === 'leave') { closeDialogs(); app.leaveRoom(); }
    else if (name === 'retry') app.retryRoom();
    else if (name === 'rejoin') { closeDialogs(); app.rejoin(); }
    else if (name === 'copy') copyLink();
    else if (name === 'share') shareLink();
  }

  function buildRules() {
    var list = $('ruleCards');
    CARDS.list.forEach(function (def) {
      var li = list.appendChild(make('li'));
      var art = li.appendChild(make('span', 'card ' + def.kind));
      art.setAttribute('aria-hidden', 'true');
      cardFace(art, def);
      var p = li.appendChild(make('p'));
      p.appendChild(make('b', '', def.name + ', ' + KINDS[def.kind] + '. '));
      p.appendChild(document.createTextNode(def.text));
    });
  }

  function build() {
    ['board', 'pieces', 'marks', 'promo', 'over', 'topBar', 'bottomBar', 'topHand', 'bottomHand', 'prompt', 'log', 'menuLog', 'live', 'newForm']
      .forEach(function (id) { el[id] = $(id); });
    var row;
    for (var i = 0; i < 64; i++) {
      if (i % 8 === 0) {
        row = el.board.appendChild(make('div', 'row8'));
        row.setAttribute('role', 'row');
      }
      var b = row.appendChild(make('button', 'sq'));
      b.type = 'button';
      b.setAttribute('role', 'gridcell');
      if (i % 8 === 0) b.appendChild(make('span', 'coord r')).setAttribute('aria-hidden', 'true');
      if (i >= 56) b.appendChild(make('span', 'coord f')).setAttribute('aria-hidden', 'true');
      cells.push(b);
      marks.push(el.marks.appendChild(make('div', 'mk')));
    }
    [el.topHand, el.bottomHand].forEach(function (hand) {
      hand.dataset.backs = '1';
      setSlots(hand, false);
      hand.addEventListener('click', function (e) {
        var c = e.target.closest('.card');
        if (c && c.dataset.uid) tapCard(+c.dataset.uid, e.detail === 0);
      });
    });
    buildRules();

    el.board.addEventListener('click', function (e) {
      var b = e.target.closest('.sq');
      if (!b || suppressClick) return;
      cells[focusIndex].tabIndex = -1;
      focusIndex = cells.indexOf(b);
      b.tabIndex = 0;
      tapSquare(+b.dataset.sq);
    });
    el.log.addEventListener('scroll', function () { fadeLog(el.log); });
    el.board.addEventListener('keydown', boardKey);
    el.board.addEventListener('pointerdown', pointerDown);
    el.board.addEventListener('dragstart', function (e) { e.preventDefault(); });
    root.addEventListener('pointermove', pointerMove);
    root.addEventListener('pointerup', pointerUp);
    root.addEventListener('pointercancel', pointerUp);
    document.addEventListener('keydown', globalKey);
    document.addEventListener('click', function (e) {
      var b = e.target.closest('[data-act]');
      if (!b || b.disabled) return;
      if (b.dataset.act === 'close') b.closest('dialog').close();
      else act(b.dataset.act);
    });
    el.newForm.addEventListener('change', syncNewForm);
    el.newForm.addEventListener('input', function (e) {
      if (e.target.name !== 'joinCode') return;
      $('joinError').hidden = true;
      syncNewForm();
    });
    el.newForm.addEventListener('submit', function (e) {
      e.preventDefault();
      var f = el.newForm.elements;
      var choice = { mode: f.mode.value, level: f.level.value, sideChoice: f.side.value, flip: f.flip.checked };
      var typed = f.joinCode.value.trim(), code = null;
      if (choice.mode === 'net' && typed) {
        code = app.cleanCode(typed);
        if (!code) {
          $('joinError').hidden = false;
          f.joinCode.focus();
          return;
        }
      }
      $('newDlg').close();
      offer = null;
      if (choice.mode !== 'net') app.newGame(choice);
      else if (code) app.joinRoom(code);
      else app.createRoom(choice.sideChoice);
    });
    $('netDlg').addEventListener('close', function () {
      var n = app.net;
      if (n && !n.joined && !this.open) { lobbyDismissed = true; render(); }
    });
    $('shareBtn').hidden = !navigator.share;
    $('newDlg').addEventListener('close', function () {
      if (app.session.screen === 'new') app.setScreen('game');
      app.resume();
    });
    $('flipBox').addEventListener('change', function (e) { app.setFlip(e.target.checked); });
  }

  // ---------- animation ----------
  function flyCard(ev) {
    // by place in the hand: a face-down card carries no id
    var hand = el.bottomHand.dataset.colour === ev.color ? el.bottomHand : el.topHand;
    var slot = hand.children[app.state.hands[ev.color].map(function (c) { return c.uid; }).indexOf(ev.card.uid)];
    if (!slot || reducedMotion() || !slot.animate) return;
    var a = cells[indexOfSquare(ev.from)].getBoundingClientRect(), b = slot.getBoundingClientRect();
    var n = make('div', 'fly ' + ev.deck);
    document.body.appendChild(n);
    n.style.left = (a.left + a.width / 2 - 17) + 'px';
    n.style.top = (a.top + a.height / 2 - 23) + 'px';
    slot.classList.add('arriving');
    var done = function () { n.remove(); slot.classList.remove('arriving'); };
    var anim = n.animate([{ transform: 'none' }, {
      transform: 'translate(' + (b.left + b.width / 2 - a.left - a.width / 2) + 'px,' + (b.top + b.height / 2 - a.top - a.height / 2) + 'px)'
    }], { duration: 350, easing: 'ease-in-out' });
    anim.onfinish = done;
    anim.oncancel = done;
    setTimeout(done, 600);
  }

  var WizUI = {
    init: function (controller) { app = controller; build(); },
    /* The game changed. `events` is set when a turn was just played. */
    update: function (events) {
      reset();
      offer = null;
      note = '';
      clearTimeout(flipTimer);
      var want = wantedOrient();
      var draws = [];
      (events || []).forEach(function (ev) {
        var mode = app.session.mode, mine = ev.color === app.session.side;
        var who = ev.color && (mode === 'friend' ? colourName(ev.color) : mine ? 'You' : mode === 'net' ? 'Your friend' : 'The computer');
        if (ev.type === 'draw') {
          draws.push(ev);
          // online, the friend's card is never named
          var what = mode === 'net' && !mine ? (ev.deck === 'rare' ? 'a rare card' : 'a common card') : CARDS.byType[ev.card.type].name;
          note += (note ? ' ' : '') + who + ' drew ' + what + '.';
        } else if (ev.type === 'drawLost' && ev.reason === 'fullHand') {
          note += (note ? ' ' : '') + who + ' had a full hand; a card was missed.';
        }
      });
      // in a two player game that turns the board, let the move finish first
      var turnLater = events && app.session.mode === 'friend' && app.session.flip && want !== orient && !reducedMotion();
      if (!turnLater) setOrient(want);
      else render();
      if (events) {
        var log = app.log();
        if (log.length) announce(colourName(other(app.state.turn)) + ': ' + log[log.length - 1] + '.');
      }
      draws.forEach(flyCard);
      if (turnLater) flipTimer = setTimeout(function () { setOrient(wantedOrient()); }, 550);
    },
    refresh: function () { render(); },
    showNew: showNew
  };
  function setOrient(want) {
    var changed = want !== orient;
    orient = want;
    if (changed) el.pieces.classList.add('no-anim');
    render();
    if (changed) {
      void el.pieces.offsetWidth;
      el.pieces.classList.remove('no-anim');
    }
  }
  root.WizUI = WizUI;
})(this);
