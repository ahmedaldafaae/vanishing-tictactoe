'use strict';

/*
 * Vanishing Tic Tac Toe - game server.
 *
 * The server is the source of truth. It owns every board, checks every move and
 * sends the full state to both players after each change.
 */

const path = require('path');
const http = require('http');
const crypto = require('crypto');
const express = require('express');
const { WebSocketServer, WebSocket } = require('ws');
const core = require('./public/game-core.js');

const PORT = Number(process.env.PORT) || 3000;
const ROOM_TTL_MS = 30 * 60 * 1000; // an empty room dies after 30 minutes
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no I, O, 0, 1

const rooms = new Map();

const app = express();
app.disable('x-powered-by');
app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'], maxAge: '10m' }));
app.get('/healthz', (_req, res) => {
  res.json({ ok: true, rooms: rooms.size, uptime: Math.round(process.uptime()) });
});

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 8 * 1024 });

/* ------------------------------------------------------------------ */
/* Rooms                                                               */
/* ------------------------------------------------------------------ */

function newCode() {
  let code = '';
  do {
    code = '';
    for (let i = 0; i < 5; i += 1) code += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)];
  } while (rooms.has(code));
  return code;
}

function newToken() {
  return crypto.randomBytes(12).toString('hex');
}

function newRoom(code) {
  return {
    code,
    round: core.newRound(),
    seats: {
      X: { token: null, ws: null },
      O: { token: null, ws: null },
    },
    rematch: { X: false, O: false },
    clock: null,
    createdAt: Date.now(),
    touched: Date.now(),
  };
}

/** End the round when the clock runs out, and tell both players. */
function armClock(room) {
  if (room.clock) {
    clearTimeout(room.clock);
    room.clock = null;
  }
  const round = room.round;
  if (round.status !== 'playing' || !round.startedAt) return;
  const left = core.timeLeft(round, Date.now());
  room.clock = setTimeout(() => {
    room.clock = null;
    if (room.round.status !== 'playing') return;
    room.round = core.expire(room.round, Date.now());
    if (room.round.status === 'timeup') {
      room.rematch = { X: false, O: false };
      broadcast(room);
    }
  }, left + 100);
  if (room.clock.unref) room.clock.unref();
}

/** The state one player sees. */
function stateFor(room, mark) {
  const now = Date.now();
  const round = core.expire(room.round, now);
  const oldest = { X: null, O: null };
  ['X', 'O'].forEach((m) => {
    const queue = round.queues[m];
    if (queue.length >= core.MAX_MARKS) oldest[m] = queue[0];
  });

  return {
    room: room.code,
    you: mark || null,
    board: round.board,
    turn: round.turn,
    status: round.status,
    winner: round.winner,
    line: round.line,
    lastPlaced: round.lastPlaced,
    lastVanished: round.lastVanished,
    startedAt: round.startedAt,
    timeLeftMs: core.timeLeft(round, now),
    roundMs: core.ROUND_MS,
    oldest,
    counts: { X: round.queues.X.length, O: round.queues.O.length },
    present: { X: Boolean(room.seats.X.ws), O: Boolean(room.seats.O.ws) },
    ready: { X: room.rematch.X, O: room.rematch.O },
  };
}

function send(ws, msg) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(msg));
  }
}

function broadcast(room) {
  ['X', 'O'].forEach((mark) => {
    const seat = room.seats[mark];
    if (seat.ws) send(seat.ws, { type: 'state', state: stateFor(room, mark) });
  });
}

function seatFor(room, ws) {
  if (room.seats.X.ws === ws) return 'X';
  if (room.seats.O.ws === ws) return 'O';
  return null;
}

function attach(room, mark, ws, token) {
  room.seats[mark].ws = ws;
  if (token) room.seats[mark].token = token;
  ws.seat = { code: room.code, mark };
  room.touched = Date.now();
}

function detach(ws) {
  if (!ws.seat) return;
  const room = rooms.get(ws.seat.code);
  const mark = ws.seat.mark;
  ws.seat = null;
  if (!room) return;
  if (room.seats[mark].ws !== ws) return;
  room.seats[mark].ws = null;
  room.rematch[mark] = false;
  room.touched = Date.now();
  broadcast(room);
}

/* ------------------------------------------------------------------ */
/* Messages                                                            */
/* ------------------------------------------------------------------ */

function onCreate(ws) {
  detach(ws);
  const code = newCode();
  const room = newRoom(code);
  rooms.set(code, room);
  const token = newToken();
  attach(room, 'X', ws, token);
  send(ws, { type: 'joined', you: 'X', token, state: stateFor(room, 'X') });
}

function onJoin(ws, msg) {
  const code = String(msg.room || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 5);
  const room = rooms.get(code);
  if (!code || !room) {
    send(ws, { type: 'error', code: 'no-room', message: 'No game with that code.' });
    return;
  }

  const token = typeof msg.token === 'string' ? msg.token : '';
  detach(ws);
  room.touched = Date.now();

  // 1. Reconnect to a seat that this browser used before.
  if (token) {
    const mark = ['X', 'O'].find((m) => room.seats[m].token && room.seats[m].token === token);
    if (mark) {
      attach(room, mark, ws, null);
      send(ws, { type: 'joined', you: mark, token, state: stateFor(room, mark) });
      broadcast(room);
      return;
    }
  }

  // 2. Take a free seat (the friend joining, or a player who lost their token).
  const freeMark = ['O', 'X'].find((m) => room.seats[m].ws === null);
  if (!freeMark) {
    send(ws, {
      type: 'error',
      code: 'full',
      message: 'This game is full. Two players are already here.',
    });
    return;
  }

  const newSeatToken = newToken();
  attach(room, freeMark, ws, newSeatToken);
  send(ws, { type: 'joined', you: freeMark, token: newSeatToken, state: stateFor(room, freeMark) });
  broadcast(room);
}

function onMove(ws, msg) {
  if (!ws.seat) {
    send(ws, { type: 'error', code: 'no-seat', message: 'Join a game first.' });
    return;
  }
  const room = rooms.get(ws.seat.code);
  if (!room) {
    send(ws, { type: 'error', code: 'no-room', message: 'That game is gone.' });
    return;
  }
  if (room.seats[ws.seat.mark].ws !== ws) {
    send(ws, { type: 'error', code: 'no-seat', message: 'This seat is not yours.' });
    return;
  }

  const mark = ws.seat.mark;
  const result = core.applyMove(room.round, mark, msg.cell);
  if (!result.ok) {
    send(ws, {
      type: 'rejected',
      code: result.error,
      cell: msg.cell,
      state: stateFor(room, mark),
    });
    return;
  }

  room.round = result.state;
  room.touched = Date.now();
  if (room.round.status !== 'playing') {
    room.rematch.X = false;
    room.rematch.O = false;
  }
  armClock(room);
  broadcast(room);
}

function onRematch(ws) {
  if (!ws.seat) return;
  const room = rooms.get(ws.seat.code);
  if (!room) return;
  const mark = ws.seat.mark;
  if (room.round.status === 'playing') return;

  room.rematch[mark] = true;
  room.touched = Date.now();
  if (room.rematch.X && room.rematch.O) {
    room.round = core.newRound();
    room.rematch = { X: false, O: false };
    armClock(room);
  }
  broadcast(room);
}

function onLeave(ws) {
  detach(ws);
}

function handle(ws, raw) {
  let msg;
  try {
    msg = JSON.parse(raw.toString());
  } catch (err) {
    return;
  }
  if (!msg || typeof msg.type !== 'string') return;

  switch (msg.type) {
    case 'create':
      return onCreate(ws);
    case 'join':
      return onJoin(ws, msg);
    case 'move':
      return onMove(ws, msg);
    case 'rematch':
      return onRematch(ws);
    case 'leave':
      return onLeave(ws);
    case 'ping':
      return send(ws, { type: 'pong' });
    default:
      return undefined;
  }
}

wss.on('connection', (ws) => {
  ws.isAlive = true;
  ws.seat = null;
  ws.on('pong', () => {
    ws.isAlive = true;
  });
  ws.on('message', (raw) => {
    try {
      handle(ws, raw);
    } catch (err) {
      console.error('message error', err);
      send(ws, { type: 'error', code: 'server', message: 'Something went wrong.' });
    }
  });
  ws.on('close', () => detach(ws));
  ws.on('error', () => detach(ws));
});

/* Keep-alive so dead phones are noticed. */
const heartbeat = setInterval(() => {
  wss.clients.forEach((ws) => {
    if (ws.isAlive === false) {
      ws.terminate();
      return;
    }
    ws.isAlive = false;
    ws.ping();
  });
}, 30000);
heartbeat.unref();

/* Drop old empty rooms. */
const sweeper = setInterval(() => {
  const now = Date.now();
  rooms.forEach((room, code) => {
    const occupied = room.seats.X.ws || room.seats.O.ws;
    if (!occupied && now - room.touched > ROOM_TTL_MS) {
      if (room.clock) clearTimeout(room.clock);
      rooms.delete(code);
    }
  });
}, 60 * 1000);
sweeper.unref();

server.listen(PORT, () => {
  console.log(`Vanishing Tic Tac Toe on http://localhost:${PORT}`);
});

module.exports = { app, server, rooms };
