/* Vanishing Tic Tac Toe - client */
(function () {
  'use strict';

  var core = window.GameCore;
  var MAX = core.MAX_MARKS;
  var $ = function (sel) {
    return document.querySelector(sel);
  };

  var els = {
    home: $('#view-home'),
    game: $('#view-game'),
    create: $('#btn-create'),
    joinForm: $('#join-form'),
    codeInput: $('#code-input'),
    joinBtn: $('#btn-join'),
    local: $('#btn-local'),
    homeMsg: $('#home-msg'),
    roomChip: $('#room-chip'),
    roomCode: $('#room-code'),
    modeChip: $('#mode-chip'),
    share: $('#btn-share'),
    back: $('#btn-home'),
    turn: $('#turn-pill'),
    timer: $('#timer'),
    timerValue: $('#timer-value'),
    board: $('#board'),
    grid: $('#grid'),
    lineSvg: $('#winline'),
    lineEl: $('#winline-line'),
    pX: $('#p-X'),
    pO: $('#p-O'),
    status: $('#status'),
    banner: $('#banner'),
    bannerText: $('#banner-text'),
    bannerShare: $('#btn-banner-share'),
    bannerNew: $('#btn-banner-new'),
    overlay: $('#overlay'),
    overBadge: $('#over-badge'),
    overTitle: $('#over-title'),
    overSub: $('#over-sub'),
    again: $('#btn-again'),
    leave: $('#btn-leave'),
    toast: $('#toast'),
  };

  var S = {
    mode: null, // 'local' | 'online'
    you: null, // 'X' | 'O' when online
    room: null,
    state: null,
    oldest: { X: null, O: null },
    counts: { X: 0, O: 0 },
    present: { X: false, O: false },
    everPresent: { X: false, O: false },
    ready: { X: false, O: false },
    seen: [null, null, null, null, null, null, null, null, null],
    timers: new Map(),
    lineKey: '',
    ws: null,
    joined: false,
    leaving: false,
    retries: 0,
    overlayRound: null,
    overlayTimer: null,
    overSubBase: '',
    transport: null,
    pollTimer: null,
    timeLeftMs: null,
    clockBase: 0,
    busy: false,
    tokens: {},
  };

  /* ---------------------------------------------------------------- */
  /* Cells                                                             */
  /* ---------------------------------------------------------------- */

  var cells = [];
  for (var i = 0; i < 9; i += 1) {
    (function (index) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'cell';
      btn.setAttribute('aria-label', 'Row ' + (Math.floor(index / 3) + 1) + ', column ' + ((index % 3) + 1) + ', empty');
      btn.addEventListener('click', function () {
        onCellTap(index);
      });
      els.grid.appendChild(btn);
      cells.push(btn);
    })(i);
  }

  /* ---------------------------------------------------------------- */
  /* Small helpers                                                     */
  /* ---------------------------------------------------------------- */

  function markSVG(mark) {
    if (mark === 'X') {
      return '<svg class="mark x" viewBox="0 0 100 100" aria-hidden="true"><path d="M29 29 L71 71"/><path d="M71 29 L29 71"/></svg>';
    }
    return '<svg class="mark o" viewBox="0 0 100 100" aria-hidden="true"><circle cx="50" cy="50" r="23"/></svg>';
  }

  var toastTimer = null;
  function toast(text) {
    els.toast.textContent = text;
    els.toast.hidden = false;
    requestAnimationFrame(function () {
      els.toast.classList.add('show');
    });
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      els.toast.classList.remove('show');
      setTimeout(function () {
        els.toast.hidden = true;
      }, 220);
    }, 2400);
  }

  function homeMsg(text) {
    els.homeMsg.textContent = text || '';
  }

  function tokenKey(code) {
    return 'vttt:token:' + code;
  }

  /* sessionStorage, not localStorage: a second tab must not steal the seat. */
  function tokenFor(code) {
    if (!code) return '';
    if (S.tokens[code]) return S.tokens[code];
    try {
      var saved = sessionStorage.getItem(tokenKey(code));
      if (saved) S.tokens[code] = saved;
      return saved || '';
    } catch (err) {
      return '';
    }
  }

  function saveToken(code, token) {
    if (!code || !token) return;
    S.tokens[code] = token;
    try {
      sessionStorage.setItem(tokenKey(code), token);
    } catch (err) {
      /* private mode: the token lives in memory only */
    }
  }

  function linkFor(code) {
    return location.origin + location.pathname + '?room=' + encodeURIComponent(code);
  }

  function setRoomUrl(code) {
    try {
      var url = code ? '?room=' + code : location.pathname;
      history.replaceState(null, '', url);
    } catch (err) {
      /* ignore */
    }
  }

  function copyText(text, okText) {
    function done() {
      toast(okText || 'Copied');
    }
    function fallback() {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.top = '-1000px';
      document.body.appendChild(ta);
      ta.select();
      try {
        document.execCommand('copy');
        done();
      } catch (err) {
        toast(text);
      }
      document.body.removeChild(ta);
    }
    if (navigator.clipboard && window.isSecureContext) {
      navigator.clipboard.writeText(text).then(done, fallback);
    } else {
      fallback();
    }
  }

  function shareRoom() {
    if (!S.room) return;
    var url = linkFor(S.room);
    if (navigator.share) {
      navigator
        .share({
          title: 'Vanishing Tic Tac Toe',
          text: 'Play with me. Room code ' + S.room,
          url: url,
        })
        .catch(function (err) {
          if (err && err.name === 'AbortError') return;
          copyText(url, 'Link copied');
        });
      return;
    }
    copyText(url, 'Link copied');
  }

  /* ---------------------------------------------------------------- */
  /* Views                                                             */
  /* ---------------------------------------------------------------- */

  function showHome() {
    els.game.classList.remove('active');
    els.home.classList.add('active');
    window.scrollTo(0, 0);
  }

  function showGame() {
    els.home.classList.remove('active');
    els.game.classList.add('active');
    window.scrollTo(0, 0);
  }

  function setBusy(isBusy, label) {
    S.busy = isBusy;
    els.create.disabled = isBusy;
    els.local.disabled = isBusy;
    els.joinBtn.disabled = isBusy;
    els.create.textContent = isBusy && label ? label : 'Create game';
  }

  /* ---------------------------------------------------------------- */
  /* Board rendering                                                   */
  /* ---------------------------------------------------------------- */

  function clearTimer(index) {
    var t = S.timers.get(index);
    if (t) {
      clearTimeout(t);
      S.timers.delete(index);
    }
  }

  function pendingTimer(index) {
    return Boolean(S.timers.get(index));
  }

  function setMark(cell, index, mark) {
    clearTimer(index);
    cell.innerHTML = markSVG(mark);
    S.seen[index] = mark;
  }

  function vanishMark(cell, index) {
    clearTimer(index);
    var svg = cell.firstElementChild;
    if (svg) svg.classList.add('out');
    S.seen[index] = null;
    var timer = setTimeout(function () {
      if (!S.seen[index]) cell.innerHTML = '';
      S.timers.delete(index);
    }, 380);
    S.timers.set(index, timer);
  }

  function clearBoardDom() {
    S.timers.forEach(function (timer) {
      clearTimeout(timer);
    });
    S.timers.clear();
    cells.forEach(function (cell) {
      cell.innerHTML = '';
      cell.className = 'cell';
    });
    S.seen = [null, null, null, null, null, null, null, null, null];
    S.lineKey = '';
  }

  function renderBoard() {
    var st = S.state;
    var vanishing = {
      X: S.oldest.X,
      O: S.oldest.O,
    };
    for (var index = 0; index < 9; index += 1) {
      var cell = cells[index];
      var want = st.board[index] || null;
      var have = S.seen[index];

      if (want && want !== have) {
        setMark(cell, index, want);
      } else if (!want && have) {
        vanishMark(cell, index);
      }

      var willVanish =
        st.status === 'playing' &&
        ((want === 'X' && vanishing.X === index) || (want === 'O' && vanishing.O === index));
      cell.classList.toggle('oldest', Boolean(willVanish));
      cell.classList.toggle('win', Boolean(st.line && st.line.indexOf(index) !== -1));
      cell.setAttribute(
        'aria-label',
        'Row ' + (Math.floor(index / 3) + 1) + ', column ' + ((index % 3) + 1) + ', ' + (want || 'empty')
      );
      cell.setAttribute('aria-disabled', st.status === 'playing' ? 'false' : 'true');
    }
  }

  function renderPlayers() {
    ['X', 'O'].forEach(function (mark) {
      var el = mark === 'X' ? els.pX : els.pO;
      var count = S.counts[mark] || 0;
      var next = S.oldest[mark];
      var dots = el.querySelectorAll('.dots i');
      for (var d = 0; d < dots.length; d += 1) {
        dots[d].classList.toggle('on', d < count);
        dots[d].classList.toggle('next', Boolean(next) && d === 0 && count >= MAX);
      }
      var hint = el.querySelector('.hint');
      if (count >= MAX) {
        hint.textContent = 'next mark vanishes';
      } else if (count === 0) {
        hint.textContent = 'no marks yet';
      } else if (count === 1) {
        hint.textContent = '1 mark on board';
      } else {
        hint.textContent = count + ' marks on board';
      }
      el.classList.toggle('warn', count >= MAX && S.state.status === 'playing');
      el.classList.toggle('turn', S.state.turn === mark && S.state.status === 'playing');
      el.classList.toggle('you', S.mode === 'online' && S.you === mark);
    });
  }

  function renderTurn() {
    var st = S.state;
    els.turn.classList.remove('x', 'o', 'done');

    if (st.status === 'won') {
      els.turn.classList.add(st.winner === 'X' ? 'x' : 'o', 'done');
      els.turn.innerHTML = '<span class="chip ' + (st.winner === 'X' ? 'x' : 'o') + '">' + st.winner + '</span><span>wins</span>';
      return;
    }
    if (st.status === 'draw') {
      els.turn.classList.add('done');
      els.turn.innerHTML = '<span>Draw</span>';
      return;
    }
    if (st.status === 'timeup') {
      els.turn.classList.add('done');
      els.turn.innerHTML = '<span>Time up</span>';
      return;
    }

    var mark = st.turn;
    var mine = S.mode === 'online' && S.you === mark;
    var label = mine ? 'Your turn' : mark + "'s turn";
    els.turn.classList.add(mark === 'X' ? 'x' : 'o');
    els.turn.innerHTML = '<span class="chip ' + (mark === 'X' ? 'x' : 'o') + '">' + mark + '</span><span>' + label + '</span>';
  }

  function renderStatus() {
    var st = S.state;
    if (S.mode === 'local') {
      els.status.textContent =
        st.status === 'playing' ? 'Tap an empty cell. Both players share this screen.' : 'Round over.';
      return;
    }
    var other = S.you === 'X' ? 'O' : 'X';
    if (st.status !== 'playing') {
      if (st.status === 'draw') els.status.textContent = 'Draw.';
      else if (st.status === 'timeup') els.status.textContent = 'Time up. No three in a row in 5 minutes.';
      else els.status.textContent = st.winner + ' won this round.';
      return;
    }
    if (!S.present[other]) {
      els.status.textContent = 'Share the code so your friend can join.';
      return;
    }
    els.status.textContent = st.turn === S.you ? 'Your turn. Tap a cell.' : 'Waiting for ' + other + ' to play.';
  }

  function renderBanner() {
    if (S.mode !== 'online' || !S.state) {
      els.banner.hidden = true;
      return;
    }
    var other = S.you === 'X' ? 'O' : 'X';
    if (S.state.status !== 'playing' || S.present[other]) {
      els.banner.hidden = true;
      return;
    }
    els.banner.hidden = false;
    if (S.everPresent[other]) {
      els.bannerText.textContent = 'Opponent left. Share the code again and wait for them.';
      els.bannerNew.hidden = false;
    } else {
      els.bannerText.textContent = 'Waiting for your friend to join.';
      els.bannerNew.hidden = true;
    }
  }

  function renderTop() {
    if (S.mode === 'online') {
      els.roomChip.hidden = !S.room;
      els.share.hidden = !S.room;
      els.modeChip.hidden = Boolean(S.room);
      els.roomCode.textContent = S.room || '-----';
    } else {
      els.roomChip.hidden = true;
      els.share.hidden = true;
      els.modeChip.hidden = false;
      els.modeChip.textContent = 'Playing on this device';
    }
  }

  function renderWinLine() {
    var st = S.state;
    var line = st.line;
    if (!line || line.length !== 3) {
      els.lineSvg.style.opacity = '0';
      S.lineKey = '';
      return;
    }
    var box = els.board.getBoundingClientRect();
    var a = cells[line[0]].getBoundingClientRect();
    var b = cells[line[2]].getBoundingClientRect();
    if (!box.width) return;

    var x1 = a.left + a.width / 2 - box.left;
    var y1 = a.top + a.height / 2 - box.top;
    var x2 = b.left + b.width / 2 - box.left;
    var y2 = b.top + b.height / 2 - box.top;

    els.lineSvg.setAttribute('viewBox', '0 0 ' + box.width + ' ' + box.height);
    els.lineEl.setAttribute('x1', String(x1));
    els.lineEl.setAttribute('y1', String(y1));
    els.lineEl.setAttribute('x2', String(x2));
    els.lineEl.setAttribute('y2', String(y2));
    els.lineEl.style.stroke = st.winner === 'X' ? 'var(--x)' : 'var(--o)';
    els.lineSvg.style.opacity = '1';

    var key = line.join('-') + ':' + Math.round(box.width);
    if (key === S.lineKey) return;
    S.lineKey = key;

    var length = Math.sqrt((x2 - x1) * (x2 - x1) + (y2 - y1) * (y2 - y1));
    els.lineEl.style.transition = 'none';
    els.lineEl.style.strokeDasharray = String(length);
    els.lineEl.style.strokeDashoffset = String(length);
    void els.lineEl.getBoundingClientRect();
    requestAnimationFrame(function () {
      els.lineEl.style.transition = 'stroke-dashoffset 0.45s ease-out';
      els.lineEl.style.strokeDashoffset = '0';
    });
  }

  function renderOverlay() {
    var st = S.state;
    var ended = st.status === 'won' || st.status === 'draw' || st.status === 'timeup';

    if (!ended) {
      clearTimeout(S.overlayTimer);
      S.overlayTimer = null;
      S.overlayRound = null;
      els.overlay.hidden = true;
      els.overlay.classList.remove('show');
      return;
    }

    var key = st.status + ':' + (st.winner || 'draw');

    if (S.overlayRound !== key) {
      S.overlayRound = key;
      if (st.status === 'timeup') {
        els.overBadge.className = 'badge';
        els.overBadge.innerHTML = '';
        els.overTitle.textContent = 'Time up';
        S.overSubBase = 'No three in a row in 5 minutes.';
      } else if (st.status === 'draw') {
        els.overBadge.className = 'badge';
        els.overBadge.innerHTML = '';
        els.overTitle.textContent = 'Draw';
        S.overSubBase = 'The board is full. No line.';
      } else {
        els.overBadge.className = 'badge ' + (st.winner === 'X' ? 'x' : 'o');
        els.overBadge.innerHTML = markSVG(st.winner);
        els.overTitle.textContent = st.winner + ' wins!';
        S.overSubBase = 'Three in a row.';
      }
      els.overlay.hidden = true;
      clearTimeout(S.overlayTimer);
      S.overlayTimer = setTimeout(function () {
        els.overlay.hidden = false;
        requestAnimationFrame(function () {
          els.overlay.classList.add('show');
        });
      }, 900);
    }

    var sub = S.overSubBase;
    if (S.mode === 'online') {
      var other = S.you === 'X' ? 'O' : 'X';
      var mineReady = Boolean(S.ready[S.you]);
      els.again.disabled = mineReady;
      els.again.textContent = mineReady ? 'Waiting for your friend…' : 'Play again';
      if (!mineReady && S.present[other] && S.ready[other]) sub = 'Your friend wants to play again.';
    } else {
      els.again.disabled = false;
      els.again.textContent = 'Play again';
    }
    els.overSub.textContent = sub;
  }

  function render() {
    if (!S.state) return;
    renderTop();
    renderBoard();
    renderPlayers();
    renderTurn();
    renderTimer();
    renderStatus();
    renderBanner();
    renderOverlay();
    renderWinLine();
  }

  /* ---------------------------------------------------------------- */
  /* Local play                                                        */
  /* ---------------------------------------------------------------- */

  function startLocal() {
    closeSocket();
    S.mode = 'local';
    S.you = null;
    S.room = null;
    S.joined = false;
    S.state = core.newRound();
    S.oldest = { X: null, O: null };
    S.counts = { X: 0, O: 0 };
    S.present = { X: true, O: true };
    S.ready = { X: false, O: false };
    S.overlayRound = null;
    clearBoardDom();
    setRoomUrl(null);
    homeMsg('');
    showGame();
    updateLocalOldest();
    render();
  }

  function updateLocalOldest() {
    S.oldest = {
      X: core.nextToVanish(S.state, 'X'),
      O: core.nextToVanish(S.state, 'O'),
    };
    S.counts = { X: S.state.queues.X.length, O: S.state.queues.O.length };
  }

  /* ---------------------------------------------------------------- */
  /* Online play                                                       */
  /* ---------------------------------------------------------------- */

  /*
   * Two transports:
   * - 'ws'   the Node server in server.js (WebSocket)
   * - 'http' the hosted Worker on Sites (small HTTP calls + polling)
   * The page asks /api/ping once and picks one.
   */

  function apiFetch(path, payload, method) {
    var init = { cache: 'no-store', credentials: 'same-origin' };
    if (payload) {
      init.method = method || 'POST';
      init.headers = { 'Content-Type': 'application/json' };
      init.body = JSON.stringify(payload);
    } else if (method) {
      init.method = method;
    }
    return fetch(path, init).then(function (res) {
      return res
        .json()
        .catch(function () {
          return {};
        })
        .then(function (value) {
          if (!res.ok) {
            var error = new Error(value.code || 'http-' + res.status);
            error.code = value.code || 'http-' + res.status;
            error.state = value.state;
            throw error;
          }
          return value;
        });
    });
  }

  function detectTransport() {
    if (S.transport) return Promise.resolve(S.transport);
    return fetch('/api/ping', { cache: 'no-store' })
      .then(function (res) {
        return res.ok ? res.json() : null;
      })
      .catch(function () {
        return null;
      })
      .then(function (value) {
        S.transport = value && value.transport === 'http' ? 'http' : 'ws';
        return S.transport;
      });
  }

  function stopPolling() {
    clearTimeout(S.pollTimer);
    S.pollTimer = null;
  }

  function pollSoon(delay) {
    stopPolling();
    if (S.leaving || S.mode !== 'online' || S.transport !== 'http' || !S.room) return;
    S.pollTimer = setTimeout(pollState, delay);
  }

  function pollState() {
    S.pollTimer = null;
    if (S.leaving || S.mode !== 'online' || !S.room || S.transport !== 'http') return;
    var token = tokenFor(S.room);
    apiFetch(
      '/api/state?room=' + encodeURIComponent(S.room) + '&token=' + encodeURIComponent(token),
      null,
      'GET'
    )
      .then(function (msg) {
        applyState(msg.state);
        if (!els.game.classList.contains('active')) showGame();
        render();
        var mine = S.state.status === 'playing' && S.state.turn === S.you;
        pollSoon(document.visibilityState === 'hidden' ? 6000 : mine ? 3000 : 1200);
      })
      .catch(function (err) {
        if (err.code === 'no-room' || err.code === 'no-seat') {
          toast('This game is gone. Start a new one.');
          leaveOnline(true);
          return;
        }
        pollSoon(2500);
      });
  }

  function httpConnect(opts) {
    var silent = Boolean(opts.silent);
    S.leaving = false;
    S.mode = 'online';
    if (opts.room) S.room = String(opts.room).toUpperCase();
    if (!silent) {
      setBusy(true, opts.create ? 'Creating…' : 'Joining…');
      homeMsg(opts.create ? 'Creating a game…' : 'Looking for room ' + (opts.room || '…'));
    }
    var payload = opts.create ? {} : { room: opts.room, token: opts.token || tokenFor(opts.room) };
    apiFetch(opts.create ? '/api/create' : '/api/join', payload)
      .then(function (msg) {
        S.joined = true;
        S.everPresent = { X: false, O: false };
        saveToken(msg.state.room, msg.token);
        applyState(msg.state);
        setBusy(false);
        homeMsg('');
        setRoomUrl(msg.state.room);
        showGame();
        render();
        pollSoon(400);
      })
      .catch(function (err) {
        setBusy(false);
        if (err.code === 'full' || err.code === 'no-room') {
          S.mode = null;
          S.room = null;
          S.state = null;
          S.you = null;
          S.joined = false;
          clearBoardDom();
          setRoomUrl(null);
          showHome();
          homeMsg(
            err.code === 'full'
              ? 'This game is full. Two players are already playing.'
              : 'No game with that code. Check the code and use the same link as your friend.'
          );
          return;
        }
        showHome();
        homeMsg('Cannot reach the game server. Try again.');
      });
  }

  function httpMove(cell) {
    if (!S.room) return;
    apiFetch('/api/move', { room: S.room, token: tokenFor(S.room), cell: cell })
      .then(function (msg) {
        applyState(msg.state);
        render();
        pollSoon(600);
      })
      .catch(function (err) {
        if (err.code) toast(rejectText(err.code));
        if (err.state) {
          applyState(err.state);
          render();
        }
        pollSoon(900);
      });
  }

  function httpRematch() {
    if (!S.room) return;
    apiFetch('/api/rematch', { room: S.room, token: tokenFor(S.room) })
      .then(function (msg) {
        applyState(msg.state);
        render();
        pollSoon(400);
      })
      .catch(function (err) {
        if (err.code) toast(rejectText(err.code));
      });
  }

  function httpLeave() {
    if (!S.room) return;
    try {
      fetch('/api/leave', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ room: S.room, token: tokenFor(S.room) }),
        keepalive: true,
        cache: 'no-store',
      });
    } catch (err) {
      /* ignore */
    }
  }

  function connect(opts) {
    detectTransport().then(function (transport) {
      if (transport === 'http') httpConnect(opts);
      else connectWs(opts);
    });
  }

  function send(msg) {
    if (!S.ws || S.ws.readyState !== 1) return false;
    S.ws.send(JSON.stringify(msg));
    return true;
  }

  function closeSocket() {
    var ws = S.ws;
    S.ws = null;
    if (!ws) return;
    ws.onopen = null;
    ws.onmessage = null;
    ws.onclose = null;
    ws.onerror = null;
    try {
      ws.close();
    } catch (err) {
      /* ignore */
    }
  }

  function leaveOnline(closeOnly) {
    S.leaving = true;
    stopPolling();
    if (!closeOnly) {
      if (S.transport === 'http') httpLeave();
      else send({ type: 'leave' });
    }
    closeSocket();
    S.joined = false;
    S.mode = null;
    S.you = null;
    S.room = null;
    S.state = null;
    S.retries = 0;
    clearTimeout(S.overlayTimer);
    S.overlayTimer = null;
    S.overlayRound = null;
    els.overlay.hidden = true;
    els.overlay.classList.remove('show');
    setRoomUrl(null);
    clearBoardDom();
    setBusy(false);
    homeMsg('');
    showHome();
  }

  function connectWs(opts) {
    var silent = Boolean(opts.silent);
    if (S.ws) {
      // Keep the old handler from reconnecting when we replace the socket.
      S.leaving = true;
      closeSocket();
    }
    S.leaving = false;
    S.mode = 'online';
    S.room = opts.room ? String(opts.room).toUpperCase() : S.room;
    if (!silent) {
      setBusy(true, opts.create ? 'Creating…' : 'Joining…');
      homeMsg(opts.create ? 'Creating a game…' : 'Looking for room ' + (opts.room || '') + '…');
    }

    var proto = location.protocol === 'https:' ? 'wss://' : 'ws://';
    var ws;
    try {
      ws = new WebSocket(proto + location.host + '/ws');
    } catch (err) {
      setBusy(false);
      homeMsg('Cannot reach the game server. Check your internet and try again.');
      showHome();
      return;
    }
    S.ws = ws;

    ws.onopen = function () {
      S.retries = 0;
      if (opts.create) {
        send({ type: 'create' });
      } else {
        send({ type: 'join', room: opts.room, token: opts.token || tokenFor(opts.room) });
      }
    };

    ws.onmessage = function (event) {
      var msg;
      try {
        msg = JSON.parse(event.data);
      } catch (err) {
        return;
      }
      if (msg && typeof msg.type === 'string') onMessage(msg);
    };

    ws.onerror = function () {
      /* onclose does the work */
    };

    ws.onclose = function () {
      if (S.ws !== ws) return;
      S.ws = null;
      if (S.leaving) return;
      if (S.joined) {
        toast('Connection lost. Reconnecting…');
        scheduleReconnect();
        return;
      }
      setBusy(false);
      homeMsg('Cannot reach the game server. Try again.');
      S.mode = null;
      showHome();
    };
  }

  function scheduleReconnect() {
    if (S.leaving || !S.room) return;
    if (S.retries >= 8) {
      toast('Could not reconnect. Go back and join again.');
      return;
    }
    S.retries += 1;
    var wait = Math.min(1200 * S.retries, 5000);
    setTimeout(function () {
      if (S.leaving || S.ws || !S.room || S.mode !== 'online') return;
      connectWs({ room: S.room, token: tokenFor(S.room), silent: true });
    }, wait);
  }

  function applyState(state) {
    S.you = state.you || S.you;
    S.room = state.room;
    S.state = {
      board: state.board.slice(),
      turn: state.turn,
      status: state.status,
      winner: state.winner,
      line: state.line ? state.line.slice() : null,
      startedAt: state.startedAt || null,
    };
    S.timeLeftMs = typeof state.timeLeftMs === 'number' ? state.timeLeftMs : null;
    S.clockBase = Date.now();
    S.oldest = { X: state.oldest.X, O: state.oldest.O };
    S.counts = { X: state.counts.X, O: state.counts.O };
    S.present = { X: state.present.X, O: state.present.O };
    S.ready = { X: state.ready.X, O: state.ready.O };
    if (S.you === 'X') {
      if (S.present.O) S.everPresent.O = true;
    } else if (S.you === 'O') {
      if (S.present.X) S.everPresent.X = true;
    }
  }

  function onMessage(msg) {
    switch (msg.type) {
      case 'joined': {
        S.joined = true;
        S.mode = 'online';
        S.everPresent = { X: false, O: false };
        saveToken(msg.state.room, msg.token);
        applyState(msg.state);
        setBusy(false);
        homeMsg('');
        setRoomUrl(msg.state.room);
        showGame();
        render();
        break;
      }
      case 'state': {
        applyState(msg.state);
        if (!els.game.classList.contains('active')) {
          setBusy(false);
          showGame();
        }
        render();
        break;
      }
      case 'rejected': {
        toast(rejectText(msg.code));
        if (msg.state) {
          applyState(msg.state);
          render();
        }
        break;
      }
      case 'error': {
        setBusy(false);
        var code = msg.code;
        if (code === 'full' || code === 'no-room') {
          S.leaving = true;
          closeSocket();
          S.joined = false;
          S.mode = null;
          S.room = null;
          S.state = null;
          S.you = null;
          clearBoardDom();
          setRoomUrl(null);
          showHome();
          homeMsg(
            code === 'full'
              ? 'This game is full. Two players are already playing.'
              : 'No game with that code. Check the code and use the same link as your friend.'
          );
        } else {
          toast(msg.message || 'Something went wrong.');
        }
        break;
      }
      default:
        break;
    }
  }

  function rejectText(code) {
    if (code === 'not-your-turn') return 'Not your turn yet.';
    if (code === 'cell-taken') return 'That cell is taken.';
    if (code === 'round-over') return 'The round is over.';
    if (code === 'time-up') return 'Time is up for this round.';
    if (code === 'busy') return 'The game is busy. Try again.';
    return 'That move did not work.';
  }

  function onCellTap(index) {
    if (!S.state) return;
    if (S.state.status !== 'playing') return;

    if (S.mode === 'local') {
      var result = core.applyMove(S.state, S.state.turn, index);
      if (!result.ok) {
        if (result.error === 'cell-taken') toast('That cell is taken.');
        return;
      }
      S.state = result.state;
      updateLocalOldest();
      render();
      return;
    }

    if (S.you !== S.state.turn) {
      toast('Wait for ' + S.state.turn + '.');
      return;
    }
    if (S.state.board[index]) return;
    if (S.transport === 'http') {
      httpMove(index);
      return;
    }
    if (!S.ws || S.ws.readyState !== 1) {
      toast('You are offline. Reconnecting…');
      return;
    }
    send({ type: 'move', cell: index });
  }

  /* ---------------------------------------------------------------- */
  /* Buttons                                                           */
  /* ---------------------------------------------------------------- */

  els.create.addEventListener('click', function () {
    if (S.busy) return;
    homeMsg('');
    showHome();
    connect({ create: true });
  });

  els.joinForm.addEventListener('submit', function (event) {
    event.preventDefault();
    if (S.busy) return;
    var code = els.codeInput.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 5);
    els.codeInput.value = code;
    if (code.length !== 5) {
      homeMsg('Enter the five letters of the game code.');
      return;
    }
    homeMsg('');
    connect({ room: code });
  });

  els.codeInput.addEventListener('input', function () {
    var clean = els.codeInput.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 5);
    if (els.codeInput.value !== clean) els.codeInput.value = clean;
  });

  els.local.addEventListener('click', function () {
    if (S.busy) return;
    startLocal();
  });

  els.back.addEventListener('click', function () {
    if (S.mode === 'online' && S.joined) {
      leaveOnline(false);
    } else {
      S.leaving = true;
      closeSocket();
      S.mode = null;
      S.state = null;
      S.you = null;
      S.room = null;
      clearTimeout(S.overlayTimer);
      els.overlay.hidden = true;
      setRoomUrl(null);
      clearBoardDom();
      setBusy(false);
      homeMsg('');
      showHome();
    }
  });

  els.share.addEventListener('click', shareRoom);
  els.bannerShare.addEventListener('click', shareRoom);

  els.roomChip.addEventListener('click', function () {
    if (S.room) copyText(S.room, 'Room code copied');
  });

  els.bannerNew.addEventListener('click', function () {
    leaveOnline(false);
    connect({ create: true });
  });

  els.again.addEventListener('click', function () {
    if (S.mode === 'local') {
      S.state = core.newRound();
      S.oldest = { X: null, O: null };
      S.counts = { X: 0, O: 0 };
      S.overlayRound = null;
      clearTimeout(S.overlayTimer);
      els.overlay.hidden = true;
      els.overlay.classList.remove('show');
      clearBoardDom();
      render();
      return;
    }
    if (S.transport === 'http') {
      els.again.disabled = true;
      els.again.textContent = 'Waiting for your friend…';
      httpRematch();
      return;
    }
    if (send({ type: 'rematch' })) {
      els.again.disabled = true;
      els.again.textContent = 'Waiting for your friend…';
    } else {
      toast('You are offline. Reconnecting…');
    }
  });

  els.leave.addEventListener('click', function () {
    if (S.mode === 'online') {
      leaveOnline(false);
    } else {
      els.overlay.hidden = true;
      els.overlay.classList.remove('show');
      showHome();
      S.mode = null;
      S.state = null;
      clearBoardDom();
    }
  });

  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState !== 'visible') return;
    if (S.mode !== 'online' || !S.room || S.leaving) return;
    if (S.transport === 'http') {
      if (!S.pollTimer) pollState();
      return;
    }
    if (!S.ws) connectWs({ room: S.room, token: tokenFor(S.room), silent: true });
  });

  /* The clock: 5 minutes per round, started by the first mark. */
  function timeLeftMsNow() {
    if (!S.state) return null;
    if (S.mode === 'local') return core.timeLeft(S.state, Date.now());
    if (typeof S.timeLeftMs !== 'number') return null;
    return Math.max(0, S.timeLeftMs - (Date.now() - S.clockBase));
  }

  function renderTimer() {
    var left = timeLeftMsNow();
    if (!S.state || left === null || S.state.status !== 'playing') {
      els.timer.hidden = true;
      return;
    }
    els.timer.hidden = false;
    var secs = Math.max(0, Math.ceil(left / 1000));
    var rest = secs % 60;
    els.timerValue.textContent = Math.floor(secs / 60) + ':' + (rest < 10 ? '0' : '') + rest;
    els.timer.classList.toggle('low', secs <= 30);
  }

  setInterval(function () {
    if (!S.state || S.state.status !== 'playing') return;
    var left = timeLeftMsNow();
    if (left === null) return;
    if (left <= 0) {
      if (S.mode === 'local') {
        S.state = core.expire(S.state, Date.now());
        render();
        return;
      }
      if (S.transport === 'http' && !S.pollTimer && S.mode === 'online' && !S.leaving) pollState();
    }
    renderTimer();
  }, 500);

  window.addEventListener('pagehide', function () {
    if (S.mode === 'online' && S.transport === 'http' && S.room && !S.leaving) httpLeave();
  });

  window.addEventListener('resize', function () {
    if (S.state) renderWinLine();
  });

  window.addEventListener('orientationchange', function () {
    setTimeout(function () {
      if (S.state) renderWinLine();
    }, 220);
  });

  /* ---------------------------------------------------------------- */
  /* Boot                                                              */
  /* ---------------------------------------------------------------- */

  (function boot() {
    var params = new URLSearchParams(location.search);
    var room = (params.get('room') || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 5);
    if (room) {
      els.codeInput.value = room;
      homeMsg('Joining room ' + room + '…');
      connect({ room: room });
      return;
    }
    homeMsg('');
    showHome();
  })();
})();
