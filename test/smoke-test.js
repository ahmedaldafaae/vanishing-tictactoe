'use strict';

/*
 * Two-client smoke test for Vanishing Tic Tac Toe.
 * Start the server first, then: node test/smoke-test.js
 * Set URL to test another server: URL=https://example.com node test/smoke-test.js
 */

const WebSocket = require('ws');

const HTTP = process.env.URL || 'http://127.0.0.1:3100';
const WS_URL = HTTP.replace(/^http/, 'ws') + '/ws';

let failures = 0;
function ok(condition, label, extra) {
  if (condition) {
    console.log('  ok   ' + label);
  } else {
    failures += 1;
    console.log('  FAIL ' + label + (extra === undefined ? '' : '  got: ' + JSON.stringify(extra)));
  }
}
function eq(actual, expected, label) {
  ok(JSON.stringify(actual) === JSON.stringify(expected), label, actual);
}
function section(name) {
  console.log('\n' + name);
}

function client(name) {
  const ws = new WebSocket(WS_URL);
  const c = { name, ws, last: null, waiters: [] };

  c.opened = new Promise((resolve, reject) => {
    ws.on('open', resolve);
    ws.on('error', reject);
  });

  ws.on('message', (raw) => {
    const msg = JSON.parse(raw.toString());
    if (msg.type === 'state' || msg.type === 'joined') c.last = msg.state;
    c.waiters = c.waiters.filter((waiter) => {
      if (waiter.predicate(msg)) {
        waiter.resolve(msg);
        return false;
      }
      return true;
    });
  });

  c.send = (msg) => ws.send(JSON.stringify(msg));

  c.next = (predicate, label) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('timeout: ' + (label || 'message'))), 5000);
      c.waiters.push({
        predicate,
        resolve: (msg) => {
          clearTimeout(timer);
          resolve(msg);
        },
      });
    });

  c.close = () => ws.close();

  return c;
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 120));

async function create(name) {
  const c = client(name);
  await c.opened;
  const joined = c.next((m) => m.type === 'joined', name + ' joined');
  c.send({ type: 'create' });
  const msg = await joined;
  c.token = msg.token;
  c.you = msg.you;
  c.code = msg.state.room;
  return c;
}

async function join(name, code, token) {
  const c = client(name);
  await c.opened;
  const joined = c.next((m) => m.type === 'joined', name + ' joined');
  c.send({ type: 'join', room: code, token });
  const msg = await joined;
  c.token = msg.token;
  c.you = msg.you;
  c.code = msg.state.room;
  return c;
}

/** Send a move and wait for the state that contains this exact move. */
async function play(c, cell) {
  const reply = c.next(
    (m) => (m.type === 'state' && m.state.lastPlaced === cell) || m.type === 'rejected',
    'move ' + cell
  );
  c.send({ type: 'move', cell });
  const msg = await reply;
  if (msg.type === 'rejected') throw new Error('move ' + cell + ' rejected: ' + msg.code);
  return msg.state;
}

function countMarks(state, mark) {
  return state.board.reduce((n, cell) => n + (cell === mark ? 1 : 0), 0);
}

async function httpCheck(path, expectText) {
  const res = await fetch(HTTP + path);
  const body = res.status === 200 ? await res.text() : '';
  ok(res.status === 200, 'GET ' + path + ' returns 200', res.status);
  if (expectText) ok(body.includes(expectText), 'GET ' + path + ' contains ' + expectText);
}

(async () => {
  console.log('Testing ' + HTTP);

  section('Static files');
  await httpCheck('/', 'Vanishing Tic Tac Toe');
  await httpCheck('/manifest.webmanifest', '"name"');
  await httpCheck('/icon.svg', '<svg');
  await httpCheck('/healthz', '"ok"');

  section('Create and join');
  const a = await create('A');
  ok(/^[A-HJ-NP-Z2-9]{5}$/.test(a.code), 'room code is 5 easy-to-read characters', a.code);
  eq(a.you, 'X', 'the creator plays X');
  eq(a.last.status, 'playing', 'round is playing');
  eq(a.last.turn, 'X', 'X starts');
  eq(a.last.present, { X: true, O: false }, 'creator is alone in the room');

  const b = await join('B', a.code.toLowerCase());
  eq(b.you, 'O', 'the friend plays O');
  eq(b.last.present, { X: true, O: true }, 'both players are present');
  const creatorSeesFriend = await a.next(
    (m) => m.type === 'state' && m.state.present.O === true,
    'creator sees the friend'
  );
  eq(creatorSeesFriend.state.turn, 'X', 'the creator sees the friend join');

  section('Room limit');
  const c = client('C');
  await c.opened;
  const full = c.next((m) => m.type === 'error', 'full error');
  c.send({ type: 'join', room: a.code });
  eq((await full).code, 'full', 'a third player gets "game is full"');
  c.close();

  section('Turn and cell checks');
  b.send({ type: 'move', cell: 4 });
  const wrongTurn = await b.next((m) => m.type === 'rejected', 'wrong turn');
  eq(wrongTurn.code, 'not-your-turn', 'O cannot move on X turn');

  a.send({ type: 'move', cell: -2 });
  const badCell = await a.next((m) => m.type === 'rejected', 'bad cell');
  eq(badCell.code, 'bad-cell', 'the server rejects a cell outside the board');

  a.send({ type: 'move', cell: 99 });
  eq((await a.next((m) => m.type === 'rejected', 'bad cell 2')).code, 'bad-cell', 'a huge cell is rejected');

  const firstX = await play(a, 0);
  eq(firstX.board[0], 'X', 'X placed a mark in cell 0');
  eq(firstX.turn, 'O', 'turn moved to O');

  b.send({ type: 'move', cell: 0 });
  const taken = await b.next((m) => m.type === 'rejected', 'taken cell');
  eq(taken.code, 'cell-taken', 'a taken cell is rejected');

  await settle();
  eq(a.last.board, firstX.board, 'both players see the same board');

  section('Vanishing rule');
  await play(b, 3); // O first mark
  const third = await play(a, 1); // X second mark
  await play(b, 5); // O second mark
  await play(a, 6); // X third mark
  const lastO = await play(b, 7); // O third mark
  eq(countMarks(lastO, 'X'), 3, 'X has three marks before the fourth');
  eq(lastO.oldest.X, 0, 'the oldest X mark is marked when X has three marks');
  eq(lastO.status, 'playing', 'no win yet');
  eq(third.oldest.X, null, 'no vanish hint with two marks');

  const fourth = await play(a, 8);
  eq(countMarks(fourth, 'X'), 3, 'X still has three marks after the fourth move');
  eq(fourth.board[0], null, 'the oldest X mark vanished from cell 0');
  eq(fourth.board[8], 'X', 'the new X mark is in cell 8');
  eq(fourth.lastVanished, 0, 'the server reports cell 0 vanished');
  eq(fourth.oldest.X, 1, 'cell 1 is now the next X mark to vanish');

  const oFourth = await play(b, 0);
  eq(oFourth.board[3], null, 'the oldest O mark vanished from cell 3');
  eq(countMarks(oFourth, 'O'), 3, 'O still has three marks');
  eq(oFourth.oldest.O, 5, 'cell 5 is now the next O mark to vanish');

  const reuse = await play(a, 3);
  eq(reuse.board[3], 'X', 'a vanished cell can be played again');
  eq(reuse.board[1], null, 'X lost its oldest mark again (cell 1)');
  eq(reuse.oldest.X, 6, 'cell 6 is now the next X mark to vanish');
  eq(reuse.board[0], 'O', 'the other player mark is not touched');

  section('Win detection');
  const d = await create('D');
  const e = await join('E', d.code);
  await play(d, 0);
  await play(e, 3);
  await play(d, 1);
  await play(e, 4);
  const opponentSeesWin = e.next((m) => m.type === 'state' && m.state.status === 'won', 'O sees the win');
  const win = await play(d, 2);
  eq(win.status, 'won', 'three in a row ends the round');
  eq(win.winner, 'X', 'X wins');
  eq(win.line, [0, 1, 2], 'the winning line is row 0');
  eq((await opponentSeesWin).state.line, [0, 1, 2], 'the other player sees the same winning line');

  e.send({ type: 'move', cell: 5 });
  const over = await e.next((m) => m.type === 'rejected', 'round over');
  eq(over.code, 'round-over', 'no moves after a win');

  section('Rematch');
  const rematchA = d.next((m) => m.type === 'state' && m.state.status === 'playing', 'new round');
  d.send({ type: 'rematch' });
  await settle();
  eq(d.last.status, 'won', 'one player alone cannot start the new round');
  eq(d.last.ready, { X: true, O: false }, 'the server records who wants a rematch');
  e.send({ type: 'rematch' });
  const fresh = await rematchA;
  eq(fresh.state.board, [null, null, null, null, null, null, null, null, null], 'both players started a new round');
  eq(fresh.state.turn, 'X', 'X starts the new round');
  eq(fresh.state.ready, { X: false, O: false }, 'both players can play again');

  section('Fourth mark that completes a line');
  const f = await create('F');
  const g = await join('G', f.code);
  await play(f, 0);
  await play(g, 8);
  await play(f, 1);
  await play(g, 7);
  await play(f, 6);
  await play(g, 5);
  const fourthWin = await play(f, 2);
  eq(fourthWin.status, 'won', 'a fourth mark that makes a line wins');
  eq(fourthWin.board[0], 'X', 'the oldest mark stays when the placement wins');
  eq(fourthWin.line, [0, 1, 2], 'the line is reported');

  section('Leave and reconnect');
  const h = await create('H');
  const guest = await join('I', h.code);
  await play(h, 4);
  const leftNotice = h.next((m) => m.type === 'state' && m.state.present.O === false, 'opponent left');
  guest.close();
  const left = await leftNotice;
  eq(left.state.present.O, false, 'the other player sees that the opponent left');
  eq(left.state.board[4], 'X', 'the board is kept for a reconnect');

  const backAgain = await join('I again', h.code, guest.token);
  eq(backAgain.you, 'O', 'the returning player gets the same seat');
  eq(backAgain.last.board[4], 'X', 'the returning player sees the same board');
  const restored = await h.next((m) => m.type === 'state' && m.state.present.O === true, 'opponent back');
  eq(restored.state.present.O, true, 'the other player sees the reconnect');

  section('Bad room code');
  const bad = client('bad');
  await bad.opened;
  const noRoom = bad.next((m) => m.type === 'error', 'no room');
  bad.send({ type: 'join', room: 'ZZZZZ' });
  eq((await noRoom).code, 'no-room', 'a wrong code gives a clear error');

  [a, b, d, e, f, g, h, backAgain, bad].forEach((item) => item.close());

  console.log('\n' + (failures === 0 ? 'All checks passed.' : failures + ' check(s) failed.'));
  process.exit(failures === 0 ? 0 : 1);
})().catch((err) => {
  console.error('\nTEST ERROR:', err.message);
  process.exit(1);
});
