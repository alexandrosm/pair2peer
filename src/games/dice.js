// Dice for everyone at the table, and nobody can cheat, not even with a changed app: every phone adds something random to
// each roll. First all send a seal of it (sha256.js), and only when all have, what's in it. So whoever sends last knows no
// more than the first, and as long as one of them is random, so is the roll.

import { button, el } from '../apps/dom.js';
import { seal, secret as newSecret, sha256 } from './sha256.js';

export const MOST_DICE = 6;
const SLOW_MS = 4000;            // whoever hasn't answered by then is asleep
const ROLL_MS = 700;

// `count` numbers from 0 to below `sides`, from what everybody has added.
function draw(added, sides, count) {
  const out = [];
  for (let block = 0; out.length < count; block++) {
    for (const byte of sha256(`${added.join()} ${block}`)) {
      if (byte < 256 - (256 % sides) && out.length < count) out.push(byte % sides);   // or the low ones came more often
    }
  }
  return out;
}

const fresh = { sealed: {}, opened: {}, what: null, by: null };

// Moves: { roll, sealed } to roll that many dice, or one of the players for 0; { sealed } by the others; then { opened } by
// all. If two roll at the same time it's the same one, with the larger number of dice.
export const rules = {
  start: count => ({ count, ...fresh, no: 0, last: null }),
  play(state, who, { roll, sealed, opened } = {}) {
    const all = Object.keys(state.sealed).length === state.count;
    if (opened !== undefined) {
      if (!all || who in state.opened || typeof opened !== 'string' || seal(opened) !== state.sealed[who]) return null;
      const now = { ...state.opened, [who]: opened };
      if (Object.keys(now).length < state.count) return { ...state, opened: now };
      const added = Array.from({ length: state.count }, (_, i) => now[i]);
      const last = { what: state.what, by: state.by, result: state.what ? draw(added, 6, state.what).map(n => n + 1) : draw(added, state.count, 1) };
      return { ...state, ...fresh, no: state.no + 1, last };
    }
    if (all || who in state.sealed || !/^[0-9a-f]{64}$/.test(sealed)) return null;
    if (roll === undefined) return state.by === null ? null : { ...state, sealed: { ...state.sealed, [who]: sealed } };
    if (!Number.isInteger(roll) || roll < 0 || roll > MOST_DICE) return null;
    return { ...state, sealed: { ...state.sealed, [who]: sealed }, what: Math.max(roll, state.what ?? 0), by: Math.min(who, state.by ?? who) };
  },
  react(state, who, secret) {
    if (state.by === null) return null;
    if (!(who in state.sealed)) return secret?.no === state.no ? { sealed: seal(secret.text) } : null;
    return Object.keys(state.sealed).length === state.count && !(who in state.opened) && secret?.no === state.no ? { opened: secret.text } : null;
  },
};

/** Have something to add to the next roll. Every device of a match does this whenever a roll is over. */
export function prepare(match) {
  if (match.me >= 0 && match.secret?.no !== match.state.no) match.secret = { no: match.state.no, text: newSecret() };
}
export const roll = (match, what) => { prepare(match); return match.play({ roll: what, sealed: seal(match.secret.text) }); };
/** Who hasn't answered yet. */
const missing = ({ sealed, opened, by, count }) => (by === null ? [] : Array.from({ length: count }, (_, i) => i).filter(i => !(i in sealed) || (Object.keys(sealed).length === count && !(i in opened))));

const DOTS = { 1: [5], 2: [1, 9], 3: [1, 5, 9], 4: [1, 3, 7, 9], 5: [1, 3, 5, 7, 9], 6: [1, 3, 4, 6, 7, 9] };
const die = n => el('span', { className: 'die', role: 'img', 'aria-label': String(n) }, ...Array.from({ length: 9 }, (_, i) => el('i', { className: DOTS[n].includes(i + 1) ? 'on' : '' })));

/** See apps/games.js. */
export function view({ match, name, again }) {
  const table = el('div', { className: 'dice-table', role: 'status' }), hint = el('p', { className: 'hint' }), past = el('ol', { className: 'dice-past' });
  const count = el('strong', { textContent: 2 });
  const more = by => button(by > 0 ? '+' : '−', () => { count.textContent = Math.min(MOST_DICE, Math.max(1, Number(count.textContent) + by)); }, { className: 'secondary', 'aria-label': by > 0 ? 'More dice' : 'Fewer dice' });
  const go = button('Roll', () => { roll(match, Number(count.textContent)); }, { className: 'wide' });
  const pick = button('Pick one of us', () => { roll(match, 0); }, { className: 'secondary wide' });
  const without = button('', () => again(match.players.filter((_, i) => !missing(match.state).includes(i))), { className: 'secondary', hidden: true });
  const node = el('div', { className: 'dice' }, table, hint, without, past, el('div', { className: 'keys' }, more(-1), count, more(1)), go, pick);
  let shown = match.state.no, slow = null, rolling = null, landing = null;

  const words = ({ what, by, result }) => (what ? `${name(by)} rolled ${result.join(', ')}${result.length > 1 ? `: ${result.reduce((a, b) => a + b)}` : ''}` : `${name(by)} let the phones choose: ${name(result[0])}`);
  // Dice, or the name of one of us.
  const show = (what, result) => table.replaceChildren(...(what ? result.map(die) : [el('strong', { className: 'chosen', textContent: name(result[0]) })]));
  const any = n => Math.floor(Math.random() * n);

  function startRolling(what) {
    if (rolling) return;
    const tumble = () => show(what, what ? Array.from({ length: what }, () => 1 + any(6)) : [any(match.players.length)]);
    table.dataset.rolling = '';
    tumble();
    rolling = setInterval(tumble, 90);
  }
  function land(last) {
    clearInterval(rolling);
    rolling = landing = null;
    delete table.dataset.rolling;
    show(last.what, last.result);
    hint.textContent = words(last);
    if (past.firstElementChild?.dataset.no === String(shown)) return;
    past.prepend(el('li', { textContent: words(last), 'data-no': shown }));
    while (past.childElementCount > 20) past.lastElementChild.remove();
  }

  return {
    node,
    draw() {
      const { state } = match, busy = state.by !== null;
      go.disabled = pick.disabled = match.me < 0 || busy;
      clearTimeout(slow);
      without.hidden = true;
      if (busy) {
        // They tumble until everyone has added something.
        startRolling(state.what);
        hint.textContent = '';
        slow = setTimeout(() => {
          const names = missing(match.state).map(name).join(' and ');
          hint.textContent = `${names} doesn't answer.`;
          without.textContent = 'Go on without';
          without.hidden = match.players.length - missing(match.state).length < 2;
        }, SLOW_MS);
        return;
      }
      if (!state.last) { hint.textContent = `Every phone adds something random to each roll, so nobody can cheat.`; return; }
      if (state.no === shown) return void (landing || land(state.last));
      shown = state.no;
      startRolling(state.last.what);   // often all have answered before the first picture
      clearTimeout(landing);
      landing = setTimeout(land, ROLL_MS, state.last);
      if (navigator.userActivation?.hasBeenActive) navigator.vibrate?.(state.last.what || state.last.result[0] === match.me ? 40 : 0);
    },
    close() { clearTimeout(slow); clearTimeout(landing); clearInterval(rolling); },
  };
}

export const dice = { label: 'Dice', about: 'For any table game, and nobody can cheat', rules, view, prepare };
