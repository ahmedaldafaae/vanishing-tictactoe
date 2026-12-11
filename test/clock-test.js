'use strict';

/* The 5 minute round clock, tested without waiting five minutes. */

const core = require('../public/game-core.js');

let failures = 0;
function ok(condition, label, extra) {
  if (condition) console.log('  ok   ' + label);
  else {
    failures += 1;
    console.log('  FAIL ' + label + (extra === undefined ? '' : '  got: ' + JSON.stringify(extra)));
  }
}
function eq(actual, expected, label) {
  ok(JSON.stringify(actual) === JSON.stringify(expected), label, actual);
}

const T0 = 1_700_000_000_000;
const MIN = 60 * 1000;

console.log('Round clock');

const fresh = core.newRound();
eq(core.ROUND_MS, 5 * MIN, 'a round is five minutes long');
eq(fresh.startedAt, null, 'a new round has no start time');
eq(core.timeLeft(fresh, T0), 5 * MIN, 'a round with no marks shows the full five minutes');
eq(core.expire(fresh, T0 + 60 * MIN).status, 'playing', 'a round with no marks never times out');

const first = core.applyMove(fresh, 'X', 0, T0);
eq(first.ok, true, 'the first mark is allowed');
eq(first.state.startedAt, T0, 'the first mark starts the clock');
eq(core.timeLeft(first.state, T0 + MIN), 4 * MIN, 'one minute later four minutes are left');

const beforeEnd = core.applyMove(first.state, 'O', 4, T0 + 5 * MIN - 1000);
eq(beforeEnd.ok, true, 'a move one second before the end is allowed');
eq(beforeEnd.state.startedAt, T0, 'the clock does not restart');

const tooLate = core.applyMove(beforeEnd.state, 'X', 8, T0 + 5 * MIN);
eq(tooLate.ok, false, 'a move at five minutes is refused');
eq(tooLate.error, 'time-up', 'the refusal says time-up');

const ended = core.expire(beforeEnd.state, T0 + 5 * MIN);
eq(ended.status, 'timeup', 'the round ends when the clock is done');
eq(ended.board, beforeEnd.state.board, 'the board is kept');
eq(core.timeLeft(ended, T0 + 6 * MIN), 0, 'no time is left after the end');
eq(core.expire(ended, T0 + 9 * MIN).status, 'timeup', 'a finished round stays finished');

const earlyWin = core.applyMove(
  core.applyMove(
    core.applyMove(
      core.applyMove(core.applyMove(fresh, 'X', 0, T0).state, 'O', 3, T0 + 1000).state,
      'X',
      1,
      T0 + 2000
    ).state,
    'O',
    4,
    T0 + 3000
  ).state,
  'X',
  2,
  T0 + 4000
);
eq(earlyWin.state.status, 'won', 'a win before five minutes is a win');
eq(earlyWin.state.winner, 'X', 'the winner is X');
eq(core.expire(earlyWin.state, T0 + 10 * MIN).status, 'won', 'the clock does not change a win');

const next = core.newRound();
eq(next.startedAt, null, 'a new round starts with a fresh clock');
eq(core.timeLeft(next, T0 + 60 * MIN), 5 * MIN, 'the new round gets the full five minutes');

console.log('\n' + (failures === 0 ? 'All clock checks passed.' : failures + ' check(s) failed.'));
process.exit(failures === 0 ? 0 : 1);
