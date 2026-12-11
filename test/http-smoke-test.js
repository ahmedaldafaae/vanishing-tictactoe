'use strict';

/*
 * Two-client test for the hosted build (Worker + D1 over HTTP).
 * Start it first:  npx wrangler dev -c worker/wrangler.jsonc
 * Then:            node test/http-smoke-test.js
 * Another host:    URL=https://game.example.com node test/http-smoke-test.js
 */

const BASE = (process.env.URL || 'http://127.0.0.1:8787').replace(/\/$/, '');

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

async function call(path, payload, method) {
  const init = { cache: 'no-store' };
  if (payload) {
    init.method = method || 'POST';
    init.headers = { 'Content-Type': 'application/json' };
    init.body = JSON.stringify(payload);
  } else if (method) {
    init.method = method;
  }
  const res = await fetch(BASE + path, init);
  let json = null;
  try {
    json = await res.json();
  } catch (err) {
    json = null;
  }
  return { status: res.status, body: json };
}

async function create() {
  const res = await call('/api/create', {});
  if (res.status !== 200) throw new Error('create failed: ' + res.status);
  return { code: res.body.state.room, token: res.body.token, you: res.body.you, state: res.body.state };
}

async function join(code, token) {
  return call('/api/join', { room: code, token });
}

async function state(room, token) {
  return call('/api/state?room=' + encodeURIComponent(room) + '&token=' + encodeURIComponent(token), null, 'GET');
}

async function move(seat, cell) {
  return call('/api/move', { room: seat.code, token: seat.token, cell });
}

/** Play and return the new state, or throw with the rejection code. */
async function play(seat, cell) {
  const res = await move(seat, cell);
  if (res.status !== 200) throw new Error('move ' + cell + ' rejected: ' + (res.body && res.body.code));
  seat.state = res.body.state;
  return res.body.state;
}

function count(stateValue, mark) {
  return stateValue.board.reduce((n, cell) => n + (cell === mark ? 1 : 0), 0);
}

(async () => {
  console.log('Testing ' + BASE);

  section('Static files and probe');
  const home = await fetch(BASE + '/');
  ok(home.status === 200, 'GET / returns 200', home.status);
  const html = await home.text();
  ok(html.includes('Vanishing Tic Tac Toe'), 'GET / serves the game page');
  ok(html.includes('manifest.webmanifest'), 'the page links the manifest');
  ok((await fetch(BASE + '/app.js')).status === 200, 'GET /app.js returns 200');
  ok((await fetch(BASE + '/icon.svg')).status === 200, 'GET /icon.svg returns 200');
  const ping = await call('/api/ping');
  eq(ping.body.transport, 'http', 'the page can detect the HTTP transport');

  section('Create and join');
  const a = await create();
  ok(/^[A-HJ-NP-Z2-9]{5}$/.test(a.code), 'room code is 5 easy-to-read characters', a.code);
  eq(a.you, 'X', 'the creator plays X');
  eq(a.state.turn, 'X', 'X starts');
  eq(a.state.present, { X: true, O: false }, 'the creator is alone in the room');

  const joined = await join(a.code.toLowerCase());
  eq(joined.status, 200, 'a friend can join with a lowercase code');
  const b = { code: a.code, token: joined.body.token, you: joined.body.you, state: joined.body.state };
  eq(b.you, 'O', 'the friend plays O');
  eq(b.state.present, { X: true, O: true }, 'both players are present');
  const aSees = await state(a.code, a.token);
  eq(aSees.body.state.present.O, true, 'the creator sees the friend join');

  section('Room limit');
  const third = await join(a.code);
  eq(third.status, 409, 'a third player is refused');
  eq(third.body.code, 'full', 'the third player gets "full"');

  section('Turn and cell checks');
  eq((await move(b, 4)).body.code, 'not-your-turn', 'O cannot move on X turn');
  eq((await move(a, -2)).body.code, 'bad-cell', 'a cell outside the board is rejected');
  eq((await move(a, 99)).body.code, 'bad-cell', 'a huge cell is rejected');
  const first = await play(a, 0);
  eq(first.board[0], 'X', 'X placed a mark in cell 0');
  eq(first.turn, 'O', 'turn moved to O');
  eq((await move(b, 0)).body.code, 'cell-taken', 'a taken cell is rejected');
  const bSees = await state(a.code, b.token);
  eq(bSees.body.state.board, first.board, 'both players see the same board');

  section('Vanishing rule');
  await play(b, 3);
  const twoMarks = await play(a, 1);
  eq(twoMarks.oldest.X, null, 'no vanish hint with two marks');
  await play(b, 5);
  await play(a, 6);
  const threeMarks = await play(b, 7);
  eq(count(threeMarks, 'X'), 3, 'X has three marks before the fourth');
  eq(threeMarks.oldest.X, 0, 'the oldest X mark is marked when X has three marks');
  eq(threeMarks.status, 'playing', 'no win yet');

  const fourth = await play(a, 8);
  eq(count(fourth, 'X'), 3, 'X still has three marks after the fourth move');
  eq(fourth.board[0], null, 'the oldest X mark vanished from cell 0');
  eq(fourth.board[8], 'X', 'the new X mark is in cell 8');
  eq(fourth.lastVanished, 0, 'the server reports cell 0 vanished');
  eq(fourth.oldest.X, 1, 'cell 1 is now the next X mark to vanish');

  const oFourth = await play(b, 0);
  eq(oFourth.board[3], null, 'the oldest O mark vanished from cell 3');
  eq(count(oFourth, 'O'), 3, 'O still has three marks');
  eq(oFourth.oldest.O, 5, 'cell 5 is now the next O mark to vanish');

  const reuse = await play(a, 3);
  eq(reuse.board[3], 'X', 'a vanished cell can be played again');
  eq(reuse.board[1], null, 'X lost its oldest mark again (cell 1)');
  eq(reuse.oldest.X, 6, 'cell 6 is now the next X mark to vanish');
  eq(reuse.board[0], 'O', 'the other player mark is not touched');

  section('Win detection');
  const d = await create();
  const e = { code: d.code, token: (await join(d.code)).body.token, you: 'O', state: null };
  await play(d, 0);
  await play(e, 3);
  await play(d, 1);
  await play(e, 4);
  const win = await play(d, 2);
  eq(win.status, 'won', 'three in a row ends the round');
  eq(win.winner, 'X', 'X wins');
  eq(win.line, [0, 1, 2], 'the winning line is row 0');
  const eSees = await state(d.code, e.token);
  eq(eSees.body.state.status, 'won', 'the other player sees the result');
  eq(eSees.body.state.line, [0, 1, 2], 'the other player sees the winning line');
  eq((await move(e, 5)).body.code, 'round-over', 'no moves after a win');

  section('Rematch');
  const one = await call('/api/rematch', { room: d.code, token: d.token });
  eq(one.body.state.status, 'won', 'one player alone cannot start the new round');
  eq(one.body.state.ready, { X: true, O: false }, 'the server records who wants a rematch');
  const both = await call('/api/rematch', { room: d.code, token: e.token });
  eq(both.body.state.status, 'playing', 'both players started a new round');
  eq(both.body.state.board, [null, null, null, null, null, null, null, null, null], 'the board is empty');
  eq(both.body.state.turn, 'X', 'X starts the new round');
  eq(both.body.state.ready, { X: false, O: false }, 'both players can play again');

  section('Fourth mark that completes a line');
  const f = await create();
  const g = { code: f.code, token: (await join(f.code)).body.token, you: 'O', state: null };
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
  const h = await create();
  const guest = { code: h.code, token: (await join(h.code)).body.token, you: 'O', state: null };
  await play(h, 4);
  await call('/api/leave', { room: h.code, token: guest.token });
  const afterLeave = await state(h.code, h.token);
  eq(afterLeave.body.state.present.O, false, 'the other player sees that the opponent left');
  eq(afterLeave.body.state.board[4], 'X', 'the board is kept for a reconnect');
  const again = await join(h.code, guest.token);
  eq(again.body.you, 'O', 'the returning player gets the same seat');
  eq(again.body.state.board[4], 'X', 'the returning player sees the same board');
  const hostSees = await state(h.code, h.token);
  eq(hostSees.body.state.present.O, true, 'the other player sees the reconnect');

  section('Bad requests');
  eq((await join('ZZZZZ')).body.code, 'no-room', 'a wrong code gives a clear error');
  eq((await state('ZZZZZ', 'nope')).body.code, 'no-room', 'a wrong code in the state call also fails');
  eq((await state(h.code, 'wrong-token')).body.code, 'no-seat', 'a bad token is refused');
  eq((await call('/api/move', { room: h.code, token: 'wrong-token', cell: 0 })).status, 403, 'a bad token cannot move');

  console.log('\n' + (failures === 0 ? 'All checks passed.' : failures + ' check(s) failed.'));
  process.exit(failures === 0 ? 0 : 1);
})().catch((err) => {
  console.error('\nTEST ERROR:', err.message);
  process.exit(1);
});
