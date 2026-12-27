// Table games for the devices of a room. Each game (../games/) is an object with
//
//   label, about      what it's called, and a few words
//   seats             how many play. Without it everyone in the room does, and there's nothing to win
//   rules             see ../games/match.js
//   view(o)           returns { node, draw(), says(), close() }: what to show for a match, what to call when something has
//                     changed, optionally what to say instead of whose turn it is, and what to do at the end. `o` has
//                     match, name(player), again(players), tick(strength) for a knock, and changed() if it has news itself
//   prepare(match)    optional: called on every device when something has changed, whether or not anyone looks
//   how, dark         optional: what to do before one starts; it looks like the other phone does
//   players           optional: there's nothing to see for others

import { Match } from '../games/match.js';
import { four } from '../games/four.js';
import { ships } from '../games/ships.js';
import { dice } from '../games/dice.js';
import { hockey } from '../games/hockey.js';
import { wakeSound } from '../parts/sound.js';
import { button, el } from './dom.js';
import { fill, row } from './rows.js';

export const GAMES = Object.freeze({ four, ships, dice, hockey });

// What a room remembers: the last match of each game, and what to call when there's something new.
const gamesOf = room => room.apps.games ??= { matches: {}, draw: new Set() };
const everyoneIn = room => [room.me, ...room.links.filter(l => l.apps?.includes('games')).map(l => l.id)].sort();
const makeId = () => Array.from(crypto.getRandomValues(new Uint8Array(9)), b => b.toString(36).padStart(2, '0')).join('');

function take(room, match) {
  const { matches, draw } = gamesOf(room), game = GAMES[match.game];
  matches[match.game] = match;
  const changed = () => {
    if (matches[match.game] !== match) return;
    game.prepare?.(match);
    for (const fn of draw) fn();
  };
  match.addEventListener('change', changed);
  changed();
  return match;
}

/** Start a match between the devices with these ids. */
function begin(room, game, players) {
  const match = take(room, new Match({
    game, rules: GAMES[game].rules, id: makeId(), round: (gamesOf(room).matches[game]?.round ?? 0) + 1, players, me: room.me, send: msg => room.send(msg),
  }));
  room.send(match.message);
}

// Whoever began the last time comes second now.
const nextPlayers = match => [...match.players.slice(1), match.players[0]];

/** In a few words, how it stands. */
function standing(match, name) {
  const { state, me, turn } = match;
  if (state.over) return state.winner === null ? 'A draw' : state.winner === me ? 'You won!' : `${name(state.winner)} won`;
  if (turn.includes(me)) return 'Your turn';
  return turn.length ? `${name(turn[0])}'s turn` : '';
}

const nameIn = (room, match) => who => (who === match.me ? 'You' : room.nameOf(match.players[who]));

function receive(room, link, msg) {
  if (!/^play(-(move|live|ask))?$/.test(msg.type)) return false;
  const { matches } = gamesOf(room);
  if (msg.type === 'play-ask') { for (const match of Object.values(matches)) room.send(match.message, link); return true; }
  if (typeof msg.game !== 'string' || !Object.hasOwn(GAMES, msg.game)) return true;      // a newer version has more
  const game = GAMES[msg.game], old = matches[msg.game], before = old && [old.ourTurn, old.state.over];
  let match = old;
  if (old?.id === msg.id) {
    if (!old.receive(link.id, msg)) room.send({ type: 'play-ask' }, link);
  } else if (msg.type === 'play') {
    // The one that was started last counts. If two were at the same time, all choose the same one of them.
    if (old && (msg.round < old.round || (msg.round === old.round && msg.id > old.id))) return true;
    match = Match.from(msg, { rules: game.rules, seats: game.seats, me: room.me, known: id => room.links.some(l => l.id === id), send: m => room.send(m) });
    if (!match) return true;
    take(room, match);
  } else room.send({ type: 'play-ask' }, link);
  if (!match || match.me < 0 || !game.seats || msg.type === 'play-live') return true;
  const news = match !== old ? `Wants to play ${game.label}` : !before[1] && match.state.over ? `${game.label}: ${standing(match, nameIn(room, match))}` : !before[0] && match.ourTurn ? `${game.label}: your turn` : null;
  if (news) room.news('games', link, news, msg.game);
  return true;
}

// ---------- the screens ----------

/** A short knock, like wood on wood. `strength`: 0 to 1. */
function tick(strength) {
  const ctx = wakeSound(), t = ctx.currentTime;
  if (ctx.state !== 'running') return;
  const tone = ctx.createOscillator(), out = ctx.createGain();
  tone.frequency.setValueAtTime(900 + 500 * strength, t);
  tone.frequency.exponentialRampToValueAtTime(260, t + 0.05);
  out.gain.setValueAtTime(0.05 + 0.45 * strength, t);
  out.gain.exponentialRampToValueAtTime(0.001, t + 0.07);
  tone.connect(out).connect(ctx.destination);
  tone.start(t);
  tone.stop(t + 0.08);
}

function openGame(room, screens, name) {
  const game = GAMES[name], state = gamesOf(room);
  const status = el('p', { className: 'game-status', role: 'status' }), board = el('div', { className: 'game-board' }), keys = el('div', { className: 'game-keys' });
  const node = el('div', { className: `game game-${name}` }, status, board, keys);
  let match = null, view = null, choosing = false;

  // For everyone in the room there's always one, as long as it's with those who are here.
  const fits = m => !!m && (game.seats ? true : String([...m.players].sort()) === String(everyoneIn(room)));

  const start = players => { choosing = false; wakeSound(); begin(room, name, players); };
  const rivals = () => room.links.filter(l => l.apps?.includes('games'));
  function again() {
    const { me, players, state: { over } } = match ?? { me: -1, players: [], state: {} };
    const here = players.every(id => id === room.me || room.links.some(l => l.id === id));
    if (me >= 0 && here && (over || rivals().length === 1)) return start(nextPlayers(match));
    if (rivals().length === 1) return start([room.me, rivals()[0].id]);
    choosing = true;
    draw();
  }

  function draw() {
    if (!game.seats && !fits(state.matches[name]) && rivals().length) return begin(room, name, everyoneIn(room));   // and draws again
    const now = state.matches[name] ?? null;
    if (now !== match || (choosing && view)) {
      view?.close?.();
      view = null;
      match = now;
      const watching = game.players && match?.me < 0;
      if (match && !choosing && !watching) view = game.view({ match, name: nameIn(room, match), again: start, tick, changed: draw });
      board.replaceChildren(...(view ? [view.node] : []));
    }
    if (!view) {
      status.textContent = rivals().length > 1 ? 'Who plays against you?' : rivals().length ? game.how ?? '' : 'Nobody here can play this.';
      keys.replaceChildren(...rivals().map(l => button(rivals().length > 1 ? l.name : 'Start', () => start([room.me, l.id]), { className: 'wide' })));
      return;
    }
    view.draw();
    const { over } = match.state;
    status.hidden = !game.seats;
    status.textContent = view.says?.() ?? standing(match, nameIn(room, match));
    status.dataset.tone = match.ourTurn ? 'turn' : over && match.state.winner === match.me ? 'ok' : '';
    keys.replaceChildren(...(game.seats && match.log.length ? [button(over ? 'Play again' : 'New game', again, { className: `wide${over ? '' : ' secondary'}` })] : []));
  }

  state.draw.add(draw);
  room.addEventListener('change', draw);
  screens.open({ name, title: game.label, node, dark: game.dark, onClose() {
    state.draw.delete(draw);
    room.removeEventListener('change', draw);
    view?.close?.();
  } });
  draw();
}

/** The app: see index.js for what it consists of. */
export const games = {
  label: 'Games',
  about: Object.values(GAMES).map(g => g.label).join(', '),
  receive,
  catchUp(room, link) { if (!Object.keys(gamesOf(room).matches).length) room.send({ type: 'play-ask' }, link); },
  open(room, { screens }) {
    const list = el('div', { className: 'lines' }), state = gamesOf(room);
    const draw = () => fill(list, Object.entries(GAMES).map(([name, game]) => {
      const match = state.matches[name], going = match && game.seats && (match.log.length > 0 || match.me >= 0);
      return row({ image: name, name: game.label, about: going ? `${match.me < 0 ? `${match.players.map(id => room.nameOf(id)).join(' and ')}: ` : ''}${standing(match, nameIn(room, match)) || 'Started'}` : game.about, 'data-key': name, 'data-game': name, onclick: () => openGame(room, screens, name) });
    }));
    draw();
    state.draw.add(draw);
    return { node: list, close() { state.draw.delete(draw); }, go: name => { if (Object.hasOwn(GAMES, name)) openGame(room, screens, name); } };
  },
};
