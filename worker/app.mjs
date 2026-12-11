/**
 * Vanishing Tic Tac Toe - Cloudflare Worker for Freebuff Sites.
 *
 * Same game as server.js, but the app cannot run a Node server here. Rooms live
 * in D1 and the browser talks to this Worker over small HTTP calls, then polls
 * for the state. The rules are the same as ../public/game-core.js.
 */

const MAX_MARKS = 3;
const ROUND_MS = 5 * 60 * 1000; // a round stops after five minutes
const PRESENT_MS = 12000; // a seat with no poll for this long looks empty
const SEAT_IDLE_MS = 45000; // a silent seat can be taken by a new player
const BEAT_MS = 4000; // one presence write per seat at most this often
const ROOM_TTL_MS = 6 * 60 * 60 * 1000;
const MAX_BODY = 4096;
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no I, O, 0, 1

const LINES = [
  [0, 1, 2],
  [3, 4, 5],
  [6, 7, 8],
  [0, 3, 6],
  [1, 4, 7],
  [2, 5, 8],
  [0, 4, 8],
  [2, 4, 6],
];

function json(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

function failure(code, status, extra) {
  return json(Object.assign({ type: 'error', code }, extra || {}), status);
}

/* ------------------------------------------------------------------ */
/* Rules (mirror of public/game-core.js)                               */
/* ------------------------------------------------------------------ */

function other(mark) {
  return mark === 'X' ? 'O' : 'X';
}

function findWin(board, mark) {
  for (let i = 0; i < LINES.length; i += 1) {
    const line = LINES[i];
    if (board[line[0]] === mark && board[line[1]] === mark && board[line[2]] === mark) {
      return line.slice();
    }
  }
  return null;
}

/** Apply one move. Pure. Returns { ok: true, state } or { ok: false, error }. */
function applyMove(state, mark, cell, now) {
  if (!state || state.status !== 'playing') return { ok: false, error: 'round-over' };
  const at = typeof now === 'number' ? now : Date.now();
  if (state.startedAt && at >= state.startedAt + ROUND_MS) return { ok: false, error: 'time-up' };
  if (state.turn !== mark) return { ok: false, error: 'not-your-turn' };
  if (typeof cell !== 'number' || !Number.isInteger(cell) || cell < 0 || cell > 8) {
    return { ok: false, error: 'bad-cell' };
  }
  if (state.board[cell]) return { ok: false, error: 'cell-taken' };

  const next = {
    board: state.board.slice(),
    queues: { X: state.queues.X.slice(), O: state.queues.O.slice() },
    turn: other(mark),
    status: 'playing',
    winner: null,
    line: null,
    lastPlaced: cell,
    lastVanished: null,
    startedAt: state.startedAt || null,
  };

  // The first mark of the round starts the clock.
  if (!next.startedAt) next.startedAt = at;
  next.board[cell] = mark;
  next.queues[mark].push(cell);

  let line = findWin(next.board, mark);
  if (line) {
    next.status = 'won';
    next.winner = mark;
    next.line = line;
    return { ok: true, state: next };
  }

  if (next.queues[mark].length > MAX_MARKS) {
    const gone = next.queues[mark].shift();
    next.board[gone] = null;
    next.lastVanished = gone;
    line = findWin(next.board, mark);
    if (line) {
      next.status = 'won';
      next.winner = mark;
      next.line = line;
      return { ok: true, state: next };
    }
  }

  if (next.board.every((cellMark) => Boolean(cellMark))) next.status = 'draw';
  return { ok: true, state: next };
}

/* ------------------------------------------------------------------ */
/* Storage                                                            */
/* ------------------------------------------------------------------ */

let schemaReady = false;

async function ensureSchema(env) {
  if (schemaReady) return;
  await env.DB.exec(
    'CREATE TABLE IF NOT EXISTS rooms (' +
      'code TEXT PRIMARY KEY,' +
      'board TEXT NOT NULL,' +
      'qx TEXT NOT NULL,' +
      'qo TEXT NOT NULL,' +
      'turn TEXT NOT NULL,' +
      'status TEXT NOT NULL,' +
      'winner TEXT,' +
      'line TEXT,' +
      'last_placed INTEGER,' +
      'last_vanished INTEGER,' +
      'version INTEGER NOT NULL,' +
      'seatx TEXT,' +
      'seato TEXT,' +
      'seenx INTEGER NOT NULL,' +
      'seeno INTEGER NOT NULL,' +
      'readyx INTEGER NOT NULL,' +
      'readyo INTEGER NOT NULL,' +
      'started_at INTEGER,' +
      'created_at INTEGER NOT NULL,' +
      'updated_at INTEGER NOT NULL)'
  );
  // Rooms made before the clock existed have no started_at column.
  try {
    await env.DB.exec('ALTER TABLE rooms ADD COLUMN started_at INTEGER');
  } catch (err) {
    /* the column is already there */
  }
  schemaReady = true;
}

function randomCode() {
  let code = '';
  for (let i = 0; i < 5; i += 1) code += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)];
  return code;
}

function randomToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function cells(text) {
  return text ? text.split(',').filter(Boolean).map(Number) : [];
}

function roundFromRow(row) {
  return {
    board: row.board.split('').map((c) => (c === 'x' ? 'X' : c === 'o' ? 'O' : null)),
    queues: { X: cells(row.qx), O: cells(row.qo) },
    turn: row.turn,
    status: row.status,
    winner: row.winner || null,
    line: row.line ? row.line.split(',').map(Number) : null,
    lastPlaced: row.last_placed === null ? null : row.last_placed,
    lastVanished: row.last_vanished === null ? null : row.last_vanished,
    startedAt: typeof row.started_at === 'number' ? row.started_at : null,
  };
}

function emptyRound() {
  return {
    board: new Array(9).fill(null),
    queues: { X: [], O: [] },
    turn: 'X',
    status: 'playing',
    winner: null,
    line: null,
    lastPlaced: null,
    lastVanished: null,
    startedAt: null,
  };
}

function stateFor(row, you, now) {
  const round = roundFromRow(row);
  const oldest = { X: null, O: null };
  if (round.queues.X.length >= MAX_MARKS) oldest.X = round.queues.X[0];
  if (round.queues.O.length >= MAX_MARKS) oldest.O = round.queues.O[0];
  const present = (token, seen) => Boolean(token) && now - seen < PRESENT_MS;
  const startedAt = typeof row.started_at === 'number' ? row.started_at : null;
  const timeUp = startedAt !== null && now >= startedAt + ROUND_MS;
  return {
    room: row.code,
    you: you || null,
    board: round.board,
    turn: round.turn,
    status: row.status === 'playing' && timeUp ? 'timeup' : row.status,
    winner: round.winner,
    line: round.line,
    lastPlaced: round.lastPlaced,
    lastVanished: round.lastVanished,
    startedAt,
    timeLeftMs: startedAt === null ? ROUND_MS : Math.max(0, startedAt + ROUND_MS - now),
    roundMs: ROUND_MS,
    oldest,
    counts: { X: round.queues.X.length, O: round.queues.O.length },
    present: { X: present(row.seatx, row.seenx), O: present(row.seato, row.seeno) },
    ready: { X: row.readyx === 1, O: row.readyo === 1 },
  };
}

async function getRoom(env, code) {
  return env.DB.prepare('SELECT * FROM rooms WHERE code = ?').bind(code).first();
}

function seatOf(row, token) {
  if (token && row.seatx === token) return 'X';
  if (token && row.seato === token) return 'O';
  return null;
}

async function body(request) {
  if (!request.body) return {};
  const text = await request.text();
  if (text.length > MAX_BODY) throw new Error('too-large');
  if (!text) return {};
  const value = JSON.parse(text);
  return value && typeof value === 'object' ? value : {};
}

function cleanCode(value) {
  return String(value || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 5);
}

/* ------------------------------------------------------------------ */
/* Endpoints                                                          */
/* ------------------------------------------------------------------ */

async function createRoom(env) {
  const now = Date.now();
  await env.DB.prepare('DELETE FROM rooms WHERE updated_at < ?').bind(now - ROOM_TTL_MS).run();
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const code = randomCode();
    const token = randomToken();
    const round = emptyRound();
    const result = await env.DB.prepare(
      'INSERT INTO rooms (code, board, qx, qo, turn, status, winner, line, last_placed, last_vanished, version, seatx, seato, seenx, seeno, readyx, readyo, created_at, updated_at) ' +
        'VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, NULL, NULL, 1, ?, NULL, ?, 0, 0, 0, ?, ?) ON CONFLICT(code) DO NOTHING'
    )
      .bind(code, '---------', '', '', round.turn, round.status, token, now, now, now)
      .run();
    if (result.meta.changes === 1) {
      const row = await getRoom(env, code);
      return json({ type: 'joined', you: 'X', token, state: stateFor(row, 'X', Date.now()) });
    }
  }
  return failure('busy', 503);
}

async function joinRoom(env, payload) {
  const code = cleanCode(payload.room);
  const token = typeof payload.token === 'string' ? payload.token : '';
  if (!code) return failure('no-room', 404);
  const now = Date.now();
  const row = await getRoom(env, code);
  if (!row) return failure('no-room', 404);

  const mine = seatOf(row, token);
  if (mine) {
    await env.DB.prepare(mine === 'X' ? 'UPDATE rooms SET seenx = ? WHERE code = ?' : 'UPDATE rooms SET seeno = ? WHERE code = ?')
      .bind(now, code)
      .run();
    const fresh = await getRoom(env, code);
    return json({ type: 'joined', you: mine, token, state: stateFor(fresh, mine, Date.now()) });
  }

  let seat = null;
  let newToken = null;
  if (!row.seato || now - row.seeno > SEAT_IDLE_MS) seat = 'O';
  else if (!row.seatx || now - row.seenx > SEAT_IDLE_MS) seat = 'X';
  if (!seat) return failure('full', 409, { message: 'This game is full.' });

  newToken = randomToken();
  const sql =
    seat === 'O'
      ? 'UPDATE rooms SET seato = ?, seeno = ?, readyo = 0 WHERE code = ?'
      : 'UPDATE rooms SET seatx = ?, seenx = ?, readyx = 0 WHERE code = ?';
  await env.DB.prepare(sql).bind(newToken, now, code).run();
  const fresh = await getRoom(env, code);
  return json({ type: 'joined', you: seat, token: newToken, state: stateFor(fresh, seat, Date.now()) });
}

async function readState(env, url) {
  const code = cleanCode(url.searchParams.get('room'));
  const token = url.searchParams.get('token') || '';
  if (!code) return failure('no-room', 404);
  const row = await getRoom(env, code);
  if (!row) return failure('no-room', 404);
  const you = seatOf(row, token);
  if (!you) return failure('no-seat', 403);

  const now = Date.now();
  if (row.status === 'playing' && row.started_at && now >= row.started_at + ROUND_MS) {
    await env.DB.prepare('UPDATE rooms SET status = ?, readyx = 0, readyo = 0, updated_at = ? WHERE code = ?')
      .bind('timeup', now, code)
      .run();
    row.status = 'timeup';
    row.readyx = 0;
    row.readyo = 0;
  }
  const seen = you === 'X' ? row.seenx : row.seeno;
  if (now - seen > BEAT_MS) {
    await env.DB.prepare(you === 'X' ? 'UPDATE rooms SET seenx = ? WHERE code = ?' : 'UPDATE rooms SET seeno = ? WHERE code = ?')
      .bind(now, code)
      .run();
    if (you === 'X') row.seenx = now;
    else row.seeno = now;
  }
  return json({ type: 'state', state: stateFor(row, you, now) });
}

async function makeMove(env, payload) {
  const code = cleanCode(payload.room);
  const token = typeof payload.token === 'string' ? payload.token : '';
  const cell = Number(payload.cell);

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const row = await getRoom(env, code);
    if (!row) return failure('no-room', 404);
    const you = seatOf(row, token);
    if (!you) return failure('no-seat', 403);

    const at = Date.now();
    if (row.status === 'playing' && row.started_at && at >= row.started_at + ROUND_MS) {
      await env.DB.prepare('UPDATE rooms SET status = ?, readyx = 0, readyo = 0, updated_at = ? WHERE code = ?')
        .bind('timeup', at, code)
        .run();
      const ended = await getRoom(env, code);
      return json({ type: 'rejected', code: 'time-up', state: stateFor(ended, you, Date.now()) }, 409);
    }

    const round = roundFromRow(row);
    const result = applyMove(round, you, cell);
    if (!result.ok) {
      return json({ type: 'rejected', code: result.error, state: stateFor(row, you, Date.now()) }, 409);
    }

    const next = result.state;
    const now = Date.now();
    const update = await env.DB.prepare(
      'UPDATE rooms SET board = ?, qx = ?, qo = ?, turn = ?, status = ?, winner = ?, line = ?, last_placed = ?, last_vanished = ?, started_at = ?, version = version + 1, updated_at = ?, readyx = 0, readyo = 0, seenx = ?, seeno = ? WHERE code = ? AND version = ?'
    )
      .bind(
        next.board.map((c) => (c === 'X' ? 'x' : c === 'O' ? 'o' : '-')).join(''),
        next.queues.X.join(','),
        next.queues.O.join(','),
        next.turn,
        next.status,
        next.winner,
        next.line ? next.line.join(',') : null,
        next.lastPlaced,
        next.lastVanished,
        next.startedAt,
        now,
        you === 'X' ? now : row.seenx,
        you === 'O' ? now : row.seeno,
        code,
        row.version
      )
      .run();

    if (update.meta.changes === 1) {
      const fresh = await getRoom(env, code);
      return json({ type: 'state', state: stateFor(fresh, you, Date.now()) });
    }
  }
  return failure('busy', 409);
}

async function rematch(env, payload) {
  const code = cleanCode(payload.room);
  const token = typeof payload.token === 'string' ? payload.token : '';
  const row = await getRoom(env, code);
  if (!row) return failure('no-room', 404);
  const you = seatOf(row, token);
  if (!you) return failure('no-seat', 403);
  if (row.status === 'playing') return json({ type: 'state', state: stateFor(row, you, Date.now()) });

  const readyx = you === 'X' ? 1 : row.readyx;
  const readyo = you === 'O' ? 1 : row.readyo;
  const now = Date.now();

  if (readyx === 1 && readyo === 1) {
    await env.DB.prepare(
      'UPDATE rooms SET board = ?, qx = ?, qo = ?, turn = ?, status = ?, winner = NULL, line = NULL, last_placed = NULL, last_vanished = NULL, started_at = NULL, version = version + 1, readyx = 0, readyo = 0, updated_at = ? WHERE code = ?'
    )
      .bind('---------', '', '', 'X', 'playing', now, code)
      .run();
  } else {
    await env.DB.prepare(
      'UPDATE rooms SET readyx = ?, readyo = ?, updated_at = ? WHERE code = ?'
    )
      .bind(readyx, readyo, now, code)
      .run();
  }

  const fresh = await getRoom(env, code);
  return json({ type: 'state', state: stateFor(fresh, you, Date.now()) });
}

async function leaveRoom(env, payload) {
  const code = cleanCode(payload.room);
  const token = typeof payload.token === 'string' ? payload.token : '';
  const row = await getRoom(env, code);
  if (!row) return json({ ok: true });
  const you = seatOf(row, token);
  if (!you) return json({ ok: true });
  await env.DB.prepare(
    you === 'X'
      ? 'UPDATE rooms SET seatx = NULL, readyx = 0, updated_at = ? WHERE code = ?'
      : 'UPDATE rooms SET seato = NULL, readyo = 0, updated_at = ? WHERE code = ?'
  )
    .bind(Date.now(), code)
    .run();
  return json({ ok: true });
}

async function handleApi(request, env, url) {
  await ensureSchema(env);
  const path = url.pathname;
  const method = request.method;

  if (path === '/api/ping') {
    return json({ ok: true, transport: 'http', game: 'vanishing-tictactoe' });
  }

  let payload = {};
  if (method === 'POST') {
    try {
      payload = await body(request);
    } catch (err) {
      return failure('bad-body', 400);
    }
  }

  if (path === '/api/create' && method === 'POST') return createRoom(env);
  if (path === '/api/join' && method === 'POST') return joinRoom(env, payload);
  if (path === '/api/state' && method === 'GET') return readState(env, url);
  if (path === '/api/move' && method === 'POST') return makeMove(env, payload);
  if (path === '/api/rematch' && method === 'POST') return rematch(env, payload);
  if (path === '/api/leave' && method === 'POST') return leaveRoom(env, payload);

  return failure('not-found', 404);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/')) {
      try {
        return await handleApi(request, env, url);
      } catch (err) {
        return failure('server', 500, { message: String(err && err.message ? err.message : err) });
      }
    }
    return env.ASSETS.fetch(request);
  },
};
