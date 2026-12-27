// Four in a row: drop a disc in one of seven columns, in turns. Four of one's own next to each other win, in any direction.

import { button, el } from '../apps/dom.js';

export const COLUMNS = 7, ROWS = 6;

// The cells of the four or more that `cells[at]` completes, or null.
function lineThrough(cells, at) {
  const x0 = at % COLUMNS, y0 = Math.floor(at / COLUMNS);
  const line = [];
  for (const [dx, dy] of [[1, 0], [0, 1], [1, 1], [1, -1]]) {
    const found = [at];
    for (const way of [1, -1]) for (let i = 1; ; i++) {
      const x = x0 + dx * i * way, y = y0 + dy * i * way;
      if (x < 0 || x >= COLUMNS || y < 0 || y >= ROWS || cells[y * COLUMNS + x] !== cells[at]) break;
      found.push(y * COLUMNS + x);
    }
    if (found.length >= 4) line.push(...found);
  }
  return line.length ? [...new Set(line)] : null;
}

// A move is a column. Cells count from the top left; each has the number of a player, or null.
export const rules = {
  start: () => ({ cells: Array(COLUMNS * ROWS).fill(null), next: 0, last: null, line: null, over: false, winner: null }),
  play(state, who, column) {
    if (state.over || who !== state.next || !Number.isInteger(column) || column < 0 || column >= COLUMNS) return null;
    let at = (ROWS - 1) * COLUMNS + column;
    while (at >= 0 && state.cells[at] !== null) at -= COLUMNS;
    if (at < 0) return null;
    const cells = state.cells.with(at, who), line = lineThrough(cells, at), over = !!line || !cells.includes(null);
    return { cells, next: 1 - who, last: at, line, over, winner: line ? who : null };
  },
  turn: state => (state.over ? [] : [state.next]),
};

/** See apps/games.js. */
export function view({ match }) {
  const cells = Array.from({ length: COLUMNS * ROWS }, () => el('i'));
  const drops = Array.from({ length: COLUMNS }, (_, column) => button('', () => match.play(column), { 'aria-label': `Column ${column + 1}` }));
  const board = el('div', { className: 'four' }, el('div', { className: 'four-cells' }, ...cells), el('div', { className: 'four-columns' }, ...drops));
  let shown = 0;                 // moves
  return {
    node: board,
    draw() {
      const { state } = match, moves = match.log.length;
      cells.forEach((cell, at) => {
        const who = state.cells[at];
        cell.className = who === null ? '' : `disc player-${who}${state.line?.includes(at) ? ' won' : ''}`;
        // It falls, unless it has been there before.
        if (at === state.last && moves === shown + 1) cell.style.setProperty('--fall', Math.floor(at / COLUMNS) + 1);
        else cell.style.removeProperty('--fall');
      });
      drops.forEach((drop, column) => { drop.disabled = !match.ourTurn || state.cells[column] !== null; });
      shown = moves;
    },
  };
}

export const four = { label: 'Four in a row', about: 'Two play, taking turns', seats: 2, rules, view };
