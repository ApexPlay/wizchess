/* WizChess internet play: PeerJS connections, keep-alive, redialling and failure texts.
   It only carries strings; what they mean is up to net.js. */
(function (root) {
  'use strict';
  var SCRIPT = 'js/vendor/peerjs-1.5.5.min.js';
  var PREFIX = 'wizchess-v1-';
  var PING = 5000, SILENCE = 20000, BROKER = 10000, DIAL = 20000;
  var UNREACHABLE = "Can't reach the meeting service. Check your internet connection and try again.";
  var NO_ROOM = "No open room with that code. Check the code, and ask your friend to keep the game open on their screen.";
  var BLOCKED = "Your two networks won't connect directly. Some work, school and mobile networks block this. " +
    'Try the same Wi-Fi, or switch one device to mobile data.';
  var BROWSER = "This browser can't play online. Try a current Chrome, Edge, Firefox or Safari.";
  var REOPENING = 'Reopening your room…';

  var waiting = null;
  function load(done) {
    if (root.Peer) { done(true); return; }
    if (waiting) { waiting.push(done); return; }
    waiting = [done];
    var s = document.createElement('script');
    function end(ok) {
      var list = waiting;
      waiting = null;
      if (!ok) s.remove();
      list.forEach(function (f) { f(ok); });
    }
    s.src = SCRIPT;
    s.onload = function () { end(!!root.Peer); };
    s.onerror = function () { end(false); };
    document.head.appendChild(s);
  }

  function destroy(peer) {
    if (peer) try { peer.destroy(); } catch (e) { /* already gone */ }
  }
  function typeOf(text) {
    var m = typeof text === 'string' ? root.WizNet.decode(text) : null;
    return m ? m.t : null;
  }
  function onVisible(fn) {
    function listener() { if (document.visibilityState === 'visible') fn(); }
    document.addEventListener('visibilitychange', listener);
    return function () { document.removeEventListener('visibilitychange', listener); };
  }
  function status(on, phase, error, canRetry) {
    on.status({ phase: phase, error: error || '', canRetry: !!canRetry });
  }

  // opts: {code, token, resume, room (WizNet.Host), newCode(), on: {status(s), code(c), seat(key|null)}}
  function host(opts) {
    var room = opts.room, on = opts.on, code = opts.code, resume = opts.resume;
    var peer = null, gen = 0, opened = false, stopped = false, tries = 0, busySince = 0;
    var timer = 0, links = [], seated = null;

    function drop(link) {
      var i = links.indexOf(link);
      if (i < 0) return;
      links.splice(i, 1);
      clearTimeout(link.timer);
      if (link === seated) seated = null;
      try { link.conn.close(); } catch (e) { /* already closed */ }
      if (link.channel) link.channel.close();
    }
    function shut() {
      gen++;
      clearTimeout(timer);
      links.slice().forEach(drop);
      destroy(peer);
      peer = null;
      opened = false;
    }
    function fail(text, canRetry) {
      shut();
      status(on, 'connecting', text, canRetry);
    }

    function receive(link, data) {
      if (!link.channel) return;
      link.last = Date.now();
      var type = typeOf(data);
      if (!type && ++link.bad >= 20) { drop(link); return; }
      link.sent = [];
      link.channel.receive(data);
      var sent = link.sent;
      link.sent = null;
      if (type === 'ping' && sent.indexOf('pong') < 0) link.send('{"t":"pong"}');
      if (type === 'hello' && sent.indexOf('state') >= 0) {
        seated = link;
        on.seat(root.WizNet.decode(data).key);
      }
      if (type === 'bye' && link === seated) {
        on.seat(null);
        drop(link);
      }
      if (sent.indexOf('old') >= 0) setTimeout(function () { drop(link); }, 500);
    }

    function incoming(conn, my) {
      var link = { conn: conn, channel: null, last: Date.now(), bad: 0, sent: null, timer: 0 };
      link.send = function (text) {
        if (link.sent) link.sent.push(typeOf(text));
        if (conn.open) conn.send(text);
      };
      links.push(link);
      link.timer = setTimeout(function () {
        if (my !== gen || conn.open) return;
        drop(link);
        status(on, 'open', BLOCKED, false);
      }, DIAL);
      conn.on('open', function () {
        if (my !== gen) return;
        clearTimeout(link.timer);
        link.last = Date.now();
        // net.js drops a full or replaced link; the delay lets its last message leave
        link.channel = room.connect(link.send, function () { setTimeout(function () { drop(link); }, 500); });
        status(on, 'open');
      });
      conn.on('data', function (data) { if (my === gen) receive(link, data); });
      conn.on('close', function () { if (my === gen) drop(link); });
      conn.on('error', function () { if (my === gen) drop(link); });
    }

    function open() {
      var my = ++gen;
      load(function (ok) {
        if (my !== gen || stopped) return;
        if (!ok) { fail(UNREACHABLE, true); return; }
        timer = setTimeout(function () { if (my === gen) fail(UNREACHABLE, true); }, BROKER);
        try { peer = new root.Peer(PREFIX + code, { token: opts.token }); }
        catch (e) { fail(BROWSER, false); return; }
        peer.on('open', function () {
          if (my !== gen) return;
          clearTimeout(timer);
          opened = true;
          resume = true;
          busySince = 0;
          status(on, 'open');
        });
        peer.on('connection', function (conn) { if (my === gen) incoming(conn, my); });
        peer.on('disconnected', function () {
          if (my === gen && opened) setTimeout(function () { if (my === gen) reconnect(); }, 3000);
        });
        peer.on('error', function (err) {
          if (my !== gen) return;
          var type = err && err.type;
          if (type === 'unavailable-id') {
            if (!resume) {
              if (++tries > 5) { fail(UNREACHABLE, true); return; }
              shut();
              code = opts.newCode();
              on.code(code);
              open();
              return;
            }
            // the broker has not forgotten the old page yet
            busySince = busySince || Date.now();
            if (Date.now() - busySince > 60000) { busySince = 0; fail(UNREACHABLE, true); return; }
            shut();
            status(on, 'connecting', REOPENING, false);
            var wait = gen;
            timer = setTimeout(function () { if (wait === gen) open(); }, 3000);
          } else if (type === 'browser-incompatible') fail(BROWSER, false);
          else if (type === 'webrtc' || type === 'negotiation-failed') status(on, opened ? 'open' : 'connecting', BLOCKED, false);
          else if (!opened) fail(UNREACHABLE, true);
        });
      });
    }
    function reconnect() {
      if (peer && peer.disconnected && !peer.destroyed) peer.reconnect();
    }

    var unwatch = onVisible(reconnect);
    var beat = setInterval(function () {
      links.slice().forEach(function (link) {
        if (link.channel && Date.now() - link.last > SILENCE) drop(link);
      });
    }, PING);
    open();

    return {
      // the delay lets a last "bye" leave before the connection goes
      stop: function (delay) {
        stopped = true;
        gen++;
        clearTimeout(timer);
        clearInterval(beat);
        unwatch();
        var old = peer;
        setTimeout(function () { destroy(old); }, delay || 0);
      },
      retry: function () {
        if (stopped) return;
        shut();
        tries = 0;
        busySince = 0;
        status(on, 'connecting');
        open();
      }
    };
  }

  // opts: {code, room (WizNet.Guest), joined (played here before), on: {status(s)}}
  function guest(opts) {
    var room = opts.room, on = opts.on, joined = opts.joined;
    var peer = null, conn = null, gen = 0, stopped = false;
    var timer = 0, beat = 0, last = 0, redials = 0, offlineSince = 0;

    function teardown() {
      gen++;
      clearTimeout(timer);
      clearInterval(beat);
      var old = peer, wasOpen = !!(conn && conn.wizOpen);
      peer = null;
      conn = null;
      destroy(old);
      if (wasOpen) room.closed();
    }
    function lost(why) {
      teardown();
      if (!joined) { status(on, 'connecting', why || UNREACHABLE, true); return; }
      offlineSince = offlineSince || Date.now();
      var wait = redials < 3 ? 2000 << redials : 15000;
      redials++;
      status(on, 'open', Date.now() - offlineSince > 60000 ? BLOCKED : '', false);
      var my = gen;
      timer = setTimeout(function () { if (my === gen) dial(); }, wait);
    }
    function send(text) {
      if (conn && conn.open) conn.send(text);
    }
    // full, old version, out of step or the host has left: nothing to redial for
    function halt() {
      stopped = true;
      gen++;
      clearTimeout(timer);
      clearInterval(beat);
      var old = peer;
      setTimeout(function () { destroy(old); }, 500);
      status(on, joined ? 'open' : 'connecting', '', false);
    }

    function dial() {
      teardown();
      var my = gen;
      load(function (ok) {
        if (my !== gen || stopped) return;
        if (!ok) { lost(UNREACHABLE); return; }
        timer = setTimeout(function () { if (my === gen) lost(UNREACHABLE); }, BROKER);
        try { peer = new root.Peer(); }
        catch (e) { status(on, 'connecting', BROWSER, false); return; }
        peer.on('error', function (err) {
          if (my !== gen) return;
          var type = err && err.type;
          if (type === 'browser-incompatible') { teardown(); status(on, 'connecting', BROWSER, false); }
          else if (type === 'peer-unavailable') lost(NO_ROOM);
          else if (type === 'webrtc' || type === 'negotiation-failed') lost(BLOCKED);
          // an open data connection outlives the broker
          else if (!(conn && conn.open)) lost(UNREACHABLE);
        });
        var dialled = false;
        peer.on('open', function () {
          if (my !== gen || dialled) return;
          dialled = true;
          clearTimeout(timer);
          timer = setTimeout(function () { if (my === gen) lost(BLOCKED); }, DIAL);
          var c = conn = peer.connect(PREFIX + opts.code, { reliable: true });
          c.on('open', function () {
            if (my !== gen) return;
            clearTimeout(timer);
            c.wizOpen = true;
            last = Date.now();
            beat = setInterval(function () {
              if (Date.now() - last > SILENCE) lost('');
              else send('{"t":"ping"}');
            }, PING);
            room.opened(send);
          });
          c.on('data', function (data) {
            if (my !== gen) return;
            last = Date.now();
            var type = typeOf(data);
            if (type === 'state') { joined = true; redials = 0; offlineSince = 0; }
            room.receive(data);
            if (my !== gen) return;
            if (room.view().fault) halt();
            else if (type === 'state') status(on, 'open');
          });
          c.on('close', function () { if (my === gen) lost(''); });
          c.on('error', function () { if (my === gen) lost(''); });
        });
      });
    }

    var unwatch = onVisible(function () {
      if (!stopped && joined && !(conn && conn.open)) { redials = 0; dial(); }
    });
    dial();

    return {
      stop: function (delay) {
        stopped = true;
        gen++;
        clearTimeout(timer);
        clearInterval(beat);
        unwatch();
        var old = peer;
        setTimeout(function () { destroy(old); }, delay || 0);
      },
      retry: function () {
        stopped = false;
        redials = 0;
        status(on, joined ? 'open' : 'connecting');
        dial();
      }
    };
  }

  root.WizPeer = { host: host, guest: guest };
})(this);
