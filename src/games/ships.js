// Sea battle: each has five ships in a sea of its own that the other one can't see, and in turns they shoot at each other's.
// Whoever hits goes on. Ships don't touch, not even with their corners.
//
// Where a phone's ships are never leaves it before the end. So that nobody can move them meanwhile, each first sends a
// seal of the place they are in (sha256.js), and opens it when it's over.

import { button, el } from '../apps/dom.js';
import { seal, secret as newSalt } from './sha256.js';

export const SIZE = 8, FLEET = [4, 3, 3, 2, 2];
const CELLS = SIZE * SIZE;
const isCell = at => Number.isInteger(at) && at >= 0 && at < CELLS;
const around = at => {
  const x = at % SIZE, y = Math.floor(at / SIZE), out = [];
  for (let i = Math.max(0, y - 1); i <= Math.min(SIZE - 1, y + 1); i++) for (let j = Math.max(0, x - 1); j <= Math.min(SIZE - 1, x + 1); j++) out.push(i * SIZE + j);
  return out;
};
// In one line, one after the other?
function isLine(ship) {
  const cells = [...ship].sort((a, b) => a - b), step = cells[1] - cells[0];
  return new Set(cells).size === cells.length && [1, SIZE].includes(step) && cells.every((at, i) => !i || at - cells[i - 1] === step)
    && (step !== 1 || Math.floor(cells[0] / SIZE) === Math.floor(cells.at(-1) / SIZE));
}

/** Are these the ships of a fleet, in places where they may be? */
export function isFleet(ships) {
  if (!Array.isArray(ships) || ships.length !== FLEET.length) return false;
  if (!ships.every(ship => Array.isArray(ship) && ship.every(isCell) && ship.length > 1 && isLine(ship))) return false;
  if (String(ships.map(s => s.length).sort()) !== String([...FLEET].sort())) return false;
  return ships.every((ship, i) => ship.every(at => around(at).every(near => ships.every((other, j) => i === j || !other.includes(near)))));
}

/** A fleet in places that nobody has chosen. */
export function place(random = n => Math.floor(Math.random() * n)) {
  for (;;) {
    const taken = new Set(), ships = [];
    for (const length of FLEET) for (let tries = 0; tries < 100; tries++) {
      const step = random(2) ? SIZE : 1, from = random(CELLS), ship = Array.from({ length }, (_, i) => from + i * step);
      if (!ship.every(isCell) || !isLine(ship) || ship.some(at => taken.has(at))) continue;
      ship.flatMap(around).forEach(at => taken.add(at));
      ships.push(ship);
      break;
    }
    if (ships.length === FLEET.length) return ships;
  }
}

const sealOf = ({ ships, salt }) => seal(JSON.stringify([ships, salt]));
const emptySea = () => ({ sealed: null, marks: Array(CELLS).fill(null), sunk: 0, opened: null });
const afloat = sea => sea.sunk < FLEET.length;

// Moves: { ready: seal }, { shot: cell }, { says: 'water' | 'hit' | 'sunk', ship } from the one who was shot at, with all
// cells of a ship that sank, and at the end { open: { ships, salt } } from both.
export const rules = {
  start: () => ({ seas: [emptySea(), emptySea()], next: null, shot: null, last: null, over: false, winner: null }),
  play(state, who, move) {
    const { ready, shot, says, ship, open } = move ?? {}, other = 1 - who;
    const change = (whose, sea, rest = {}) => ({ ...state, seas: state.seas.with(whose, { ...state.seas[whose], ...sea }), ...rest });
    if (ready !== undefined) {
      if (state.seas[who].sealed || !/^[0-9a-f]{64}$/.test(ready)) return null;
      return change(who, { sealed: ready }, { next: state.seas[other].sealed ? 0 : null });
    }
    if (open !== undefined) {
      if (!state.over || state.seas[who].opened) return null;
      return change(who, { opened: { ships: open?.ships ?? null, salt: open?.salt ?? null } });
    }
    if (shot !== undefined) {
      if (state.next !== who || state.shot !== null || !isCell(shot) || state.seas[other].marks[shot]) return null;
      return { ...state, shot };
    }
    if (state.shot === null || state.next !== other) return null;
    const at = state.shot, sea = state.seas[who];
    if (says === 'water' || says === 'hit') return change(who, { marks: sea.marks.with(at, says) }, { shot: null, last: [who, at], next: says === 'water' ? who : other });
    // All of it was hit, and it's one that was still there.
    if (says !== 'sunk' || !Array.isArray(ship) || ship.length < 2 || !ship.every(isCell) || !isLine(ship) || !ship.every(c => c === at || sea.marks[c] === 'hit') || !ship.includes(at)) return null;
    const marks = sea.marks.map((mark, c) => (ship.includes(c) ? 'sunk' : mark ?? (ship.some(s => around(s).includes(c)) ? 'water' : null)));
    const after = change(who, { marks, sunk: sea.sunk + 1 }, { shot: null, last: [who, at] });
    const over = !afloat(after.seas[who]);
    return { ...after, over, winner: over ? other : null, next: over ? null : other };
  },
  turn: state => (state.over ? [] : state.next === null ? [0, 1].filter(who => !state.seas[who].sealed) : [state.next]),
  react(state, who, secret) {
    if (!secret) return null;
    if (state.over) return state.seas[who].opened ? null : { open: { ships: secret.ships, salt: secret.salt } };
    if (state.shot === null || state.next !== 1 - who) return null;
    const ship = secret.ships.find(s => s.includes(state.shot));
    if (!ship) return { says: 'water' };
    return ship.every(at => at === state.shot || state.seas[who].marks[at] === 'hit') ? { says: 'sunk', ship } : { says: 'hit' };
  },
};

/** Did this player tell the truth about its ships? null: not known yet. */
export function honest(state, who) {
  const { sealed, opened, marks } = state.seas[who];
  if (!opened) return null;
  if (!isFleet(opened.ships) || sealOf(opened) !== sealed) return false;
  const cells = opened.ships.flat();
  return marks.every((mark, at) => !mark || (mark === 'water') !== cells.includes(at));
}

/** See apps/games.js. */
export function view({ match, name }) {
  let ships = match.secret?.ships ?? place();
  const cellsOf = tap => Array.from({ length: CELLS }, (_, at) => (tap ? button('', () => match.play({ shot: at }), { 'aria-label': `${'ABCDEFGH'[at % SIZE]}${Math.floor(at / SIZE) + 1}` }) : el('i')));
  const sea = (cells, title) => el('figure', { className: 'sea' }, el('figcaption', { textContent: title }), el('div', {}, ...cells));
  const playing = match.me >= 0, [mine, theirs] = playing ? [match.me, 1 - match.me] : [0, 1];
  const ourCells = cellsOf(false), theirCells = cellsOf(playing);
  const theirSea = sea(theirCells, playing ? 'Their sea' : `${name(1)}'s sea`), ourSea = sea(ourCells, playing ? 'Yours' : `${name(0)}'s sea`);
  const ready = el('div', { className: 'keys' },
    button('Somewhere else', () => { ships = place(); draw(); }, { className: 'secondary' }),
    button('Ready', () => { match.secret = { ships, salt: newSalt() }; match.play({ ready: sealOf(match.secret) }); }));
  const node = el('div', { className: 'ships' }, theirSea, ourSea, ready);

  function draw() {
    const { state } = match, placing = playing && !state.seas[mine].sealed;
    node.toggleAttribute('data-placing', placing);
    theirSea.hidden = placing;
    if (playing) theirSea.firstChild.textContent = match.ourTurn && state.next !== null ? 'Their sea: tap where to shoot' : 'Their sea';
    ready.hidden = !placing;
    const show = (cells, whose, known) => cells.forEach((cell, at) => {
      const mark = state.seas[whose].marks[at];
      cell.className = [mark ?? '', known?.some(s => s.includes(at)) ? 'ship' : '', state.last?.[0] === whose && state.last[1] === at ? 'last' : '', state.shot === at && state.next === 1 - whose ? 'coming' : ''].filter(Boolean).join(' ');
      if (cell.localName === 'button') cell.disabled = !match.ourTurn || state.next === null || !!mark || state.shot !== null;
    });
    const opened = whose => (isFleet(state.seas[whose].opened?.ships) ? state.seas[whose].opened.ships : null);
    show(ourCells, mine, playing ? ships : opened(mine));
    show(theirCells, theirs, opened(theirs));
  }
  return { node, draw, says };

  // When "Your turn" isn't enough.
  function says() {
    const { state, me } = match, bad = [0, 1].filter(who => honest(state, who) === false);
    if (bad.length) return `${bad.map(name).join(' and ')} did not tell the truth about the ships.`;
    if (state.over || me < 0) return null;
    if (state.seas[me].sealed && !match.secret) return 'This phone has forgotten where your ships were. Start a new one.';
    if (!state.seas[me].sealed) return 'Where should your ships be? Nobody else sees this.';
    if (state.next === null) return `${name(1 - me)} is still placing the ships`;
    return null;
  }
}

export const ships = { label: 'Sea battle', about: 'Two play. Where your ships are, only your phone knows', seats: 2, rules, view };
