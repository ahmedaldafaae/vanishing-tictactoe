/*
 * Vanishing Tic Tac Toe - shared rules.
 *
 * The same file runs on the server (require) and in the browser (window.GameCore),
 * so the server and the "play on this device" mode use one set of rules.
 *
 * Rule: a player keeps at most MAX_MARKS marks on the board. Placing another mark
 * removes that player's oldest mark. A win is checked after the new mark is placed
 * and again after the oldest mark is removed.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.GameCore = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const MAX_MARKS = 3;

  /** A round stops after this long. */
  const ROUND_MS = 5 * 60 * 1000;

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

  /** A fresh round. X always starts. The clock starts on the first mark. */
  function newRound() {
    return {
      board: new Array(9).fill(null),
      // Placed cells per player, oldest first.
      queues: { X: [], O: [], },
      turn: 'X',
      status: 'playing', // 'playing' | 'won' | 'draw' | 'timeup'
      winner: null,
      line: null,
      lastPlaced: null,
      lastVanished: null,
      startedAt: null,
    };
  }

  /** Milliseconds left in this round. A round with no moves has full time. */
  function timeLeft(state, now) {
    const at = typeof now === 'number' ? now : Date.now();
    if (!state || !state.startedAt) return ROUND_MS;
    return Math.max(0, state.startedAt + ROUND_MS - at);
  }

  /** End the round when the clock is done. Returns the same state if it is not. */
  function expire(state, now) {
    if (!state || state.status !== 'playing' || !state.startedAt) return state;
    const at = typeof now === 'number' ? now : Date.now();
    if (at < state.startedAt + ROUND_MS) return state;
    return Object.assign({}, state, {
      board: state.board.slice(),
      queues: { X: state.queues.X.slice(), O: state.queues.O.slice() },
      status: 'timeup',
    });
  }

  function other(mark) {
    return mark === 'X' ? 'O' : 'X';
  }

  /** Return the three cells of a winning line for `mark`, or null. */
  function findWin(board, mark) {
    for (let i = 0; i < LINES.length; i += 1) {
      const line = LINES[i];
      if (board[line[0]] === mark && board[line[1]] === mark && board[line[2]] === mark) {
        return line.slice();
      }
    }
    return null;
  }

  /**
   * Apply one move. Pure: the input state is not changed.
   * Returns { ok: true, state } or { ok: false, error }.
   * error: 'round-over' | 'not-your-turn' | 'bad-cell' | 'cell-taken'
   */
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
      startedAt: state.startedAt,
    };

    // 1. Place the new mark. The first mark of the round starts the clock.
    if (!next.startedAt) next.startedAt = at;
    next.board[cell] = mark;
    next.queues[mark].push(cell);

    // 2. Win check right after the placement.
    let line = findWin(next.board, mark);
    if (line) {
      next.status = 'won';
      next.winner = mark;
      next.line = line;
      return { ok: true, state: next };
    }

    // 3. Vanish the oldest mark when the player is over the limit.
    if (next.queues[mark].length > MAX_MARKS) {
      const gone = next.queues[mark].shift();
      next.board[gone] = null;
      next.lastVanished = gone;

      // 4. Win check again after the removal.
      line = findWin(next.board, mark);
      if (line) {
        next.status = 'won';
        next.winner = mark;
        next.line = line;
        return { ok: true, state: next };
      }
    }

    // 5. A full board with no line is a draw. (Needs 9 marks, so rare.)
    if (next.board.every((cellMark) => Boolean(cellMark))) {
      next.status = 'draw';
    }

    return { ok: true, state: next };
  }

  /** The cell that will vanish on this player's next move, or null. */
  function nextToVanish(state, mark) {
    const queue = state.queues[mark];
    return queue.length >= MAX_MARKS ? queue[0] : null;
  }

  return {
    MAX_MARKS,
    ROUND_MS,
    LINES,
    newRound,
    other,
    findWin,
    applyMove,
    nextToVanish,
    timeLeft,
    expire,
  };
});
