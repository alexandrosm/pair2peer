// A game between devices of a room (../rooms/rooms.js), with nobody in charge: every device has all the moves, and works
// out the rest from them. Those in the room who don't play can watch.
//
// Messages, all with `game`, its name, and `id`, which match:
//
//   play        { round, players, log }   what is being played here. It starts a match, and brings others up to date
//   play-move   { no, move }              the sender has moved. `no`: how many moves it had made before
//   play-live   { … }                     something that counts only now, such as where the puck is
//   play-ask                              (without either) what is being played here?
//
// The rules are functions, the same ones everywhere:
//
//   start(count)               the state before the first move, for that many players
//   play(state, who, move)     the state after this move by player `who` (0, 1, …), or null if it isn't possible. Moves
//                              that players may make at the same time have to lead to the same state in any order
//   turn(state)                optional: the players it waits for
//   react(state, who, secret)  optional: a move that `who`'s device makes by itself, or null. `secret`: what only it knows
//
// Each device's moves arrive in their order, but those of two others may not. Then the later one waits until it's possible.

const MOST_MOVES = 3000;
const MOST_SIZE = 3000;          // of a move, as JSON
const isId = id => typeof id === 'string' && id.length > 0 && id.length <= 40;
const isMove = move => move !== undefined && JSON.stringify(move).length <= MOST_SIZE;

// What only we know, kept in case the page is loaded again in the middle of a match.
const KEY = 'pair2peer.games', KEPT = 12;
const secrets = {
  all() { try { return JSON.parse(localStorage.getItem(KEY)) ?? []; } catch { return []; } },
  get(id) { return this.all().find(([of]) => of === id)?.[1] ?? null; },
  set(id, secret) { try { localStorage.setItem(KEY, JSON.stringify([...this.all().filter(([of]) => of !== id), [id, secret]].slice(-KEPT))); } catch { /* only until it's closed */ } },
};

/** Events: change: somebody has moved. live { who, … }: a play-live. */
export class Match extends EventTarget {
  /** All moves so far, as [who, move], in an order that is possible. */
  log = [];
  #rules;
  #send;
  #waiting;                      // for each player: moves that aren't possible yet
  #secret;

  /**
   * @param {object} o
   * @param {string[]} o.players  ids of the devices, in the order of their turns
   * @param {string} o.me         ours, whether we play or not
   * @param {(msg) => void} o.send  to all in the room
   */
  constructor({ game, rules, id, round, players, me, send }) {
    super();
    Object.assign(this, { game, id, round, players });
    this.#rules = rules;
    this.#send = send;
    this.#waiting = players.map(() => []);
    this.#secret = secrets.get(id);
    /** Which player we are, or -1. */
    this.me = players.indexOf(me);
    this.state = rules.start(players.length);
  }

  get secret() { return this.#secret; }
  set secret(what) { this.#secret = what; secrets.set(this.id, what); }

  /** Whom it waits for. */
  get turn() { return this.#rules.turn?.(this.state) ?? []; }
  get ourTurn() { return this.turn.includes(this.me); }
  /** What to tell those who don't know of it, or may have missed something. */
  get message() { return { type: 'play', game: this.game, id: this.id, round: this.round, players: this.players, log: this.log }; }

  #count(who) { return this.log.reduce((n, [by]) => n + (by === who), 0) + this.#waiting[who].length; }

  #apply(who, move) {
    const next = this.log.length < MOST_MOVES && isMove(move) ? this.#rules.play(this.state, who, move) : null;
    if (!next) return false;
    this.state = next;
    this.log.push([who, move]);
    return true;
  }

  #settle() {
    for (let going = true; going;) {
      going = false;
      this.#waiting.forEach((moves, who) => { while (moves.length && this.#apply(who, moves[0])) { moves.shift(); going = true; } });
    }
    const move = this.me >= 0 ? this.#rules.react?.(this.state, this.me, this.#secret) ?? null : null;
    if (move !== null && this.play(move)) return;
    this.dispatchEvent(new CustomEvent('change'));
  }

  /** Our move. Returns whether it was possible. */
  play(move) {
    if (this.me < 0) return false;
    const no = this.#count(this.me);
    if (!this.#apply(this.me, move)) return false;
    this.#send({ type: 'play-move', game: this.game, id: this.id, no, move });
    this.#settle();
    return true;
  }

  /** Tell the others something that is gone the next moment. */
  tell(fields) { this.#send({ ...fields, type: 'play-live', game: this.game, id: this.id }); }

  /** A message about this match from the device `from`. Returns false if we have missed something before it. */
  receive(from, { type, no, move, log, ...fields }) {
    const who = this.players.indexOf(from);
    if (type === 'play') this.#merge(log);
    else if (who < 0) return true;
    else if (type === 'play-live') this.dispatchEvent(new CustomEvent('live', { detail: { ...fields, who } }));
    else {
      const have = this.#count(who);
      if (!Number.isInteger(no) || no < have) return true;
      if (no > have) return false;
      this.#waiting[who].push(move);
      this.#settle();
    }
    return true;
  }

  // Someone's log: take what we don't have. Which of us is behind may differ from player to player.
  #merge(log) {
    if (!Array.isArray(log) || log.length > MOST_MOVES) return;
    const theirs = this.players.map((_, who) => log.filter(entry => Array.isArray(entry) && entry[0] === who).map(([, move]) => move));
    let news = false;
    theirs.forEach((moves, who) => { const more = moves.slice(this.#count(who)); this.#waiting[who].push(...more); news ||= more.length > 0; });
    if (news) this.#settle();
  }

  /** From a `play` message, or null if it makes no sense. `known(id)`: is that one of us in the room? */
  static from({ game, id, round, players, log }, { rules, seats, known, me, send }) {
    if (!isId(id) || !Number.isInteger(round) || round < 1 || !Array.isArray(players) || new Set(players).size !== players.length) return null;
    if (players.length < 2 || (seats && players.length !== seats) || !players.every(p => typeof p === 'string') || !players.some(p => p === me || known(p))) return null;
    const match = new Match({ game, rules, id, round, players, me, send });
    match.#merge(log);
    return match;
  }
}
