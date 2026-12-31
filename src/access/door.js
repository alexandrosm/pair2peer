// The door: where someone waits who is connected, but not in yet. The policy (policy.js) wants somebody to make sure first. So the one that
// has come shows a number, and somebody where it wants to go types it in (number.js).
//
// It takes no part in the connection, and doesn't care how that came about.
//
// Messages, all of type `door`:
//   from the one that asks      { promise }             wait. This is about my value
//                               { value }               this is my value, so now you know the number
//                               { asked: n }            so many people have been asked
//                               { in: 'member' | 'guest' }
//                               { in: false, why }      'no': somebody said so. 'number': it was wrong too often. 'closed': there's no asking
//   from the one that has come  { mine }                my value

import { isValue, newValue, numberOf, promise } from './number.js';

const TRIES = 3;

const toText = bytes => btoa(String.fromCharCode(...bytes));
function toBytes(text) {
  try { return Uint8Array.from(atob(text), c => c.charCodeAt(0)); } catch { return null; }
}
const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

export class Door {
  #send; #ours; #theirs; #changed;
  #value = newValue();
  #promised = null;

  /** Once both of us know it. */
  number = null;
  /** How many wrong ones are left. */
  tries = TRIES;
  /** null as long as it's open what comes of it, then 'member', 'guest' or false. */
  outcome = null;
  why = null;
  /** For the one that has come: how many people have been asked. Null: it's whoever holds the other device. */
  asked = null;

  /**
   * `asks`: we're the one whose policy it is. `ours`, `theirs`: the fingerprints of our two certificates, SHA-256. `send(msg)`: over our
   * connection. `changed()`: any of the above is different now.
   */
  constructor({ asks, ours, theirs, send, changed = () => {} }) {
    this.asks = asks;
    this.#ours = ours;
    this.#theirs = theirs;
    this.#send = msg => send({ type: 'door', ...msg });
    this.#changed = changed;
    if (asks) this.#send({ promise: toText(promise(this.#value)) });
  }

  /** A `door` message from the other one. */
  receive(msg) {
    if (this.outcome !== null) return;
    if (this.asks) {
      const theirs = typeof msg.mine === 'string' ? toBytes(msg.mine) : null;
      if (this.number || !isValue(theirs)) return;             // only the first one counts, or they could try
      this.number = numberOf({ fp: this.#ours, value: this.#value }, { fp: this.#theirs, value: theirs });
      this.#send({ value: toText(this.#value) });
      return this.#changed();
    }
    if (typeof msg.promise === 'string' && !this.#promised) {
      this.#promised = toBytes(msg.promise);
      if (this.#promised) this.#send({ mine: toText(this.#value) });
    } else if (typeof msg.value === 'string' && this.#promised && !this.number) {
      const value = toBytes(msg.value);
      if (!isValue(value) || !same(promise(value), this.#promised)) return this.#end(false, 'number');       // they've changed their mind meanwhile
      this.number = numberOf({ fp: this.#theirs, value }, { fp: this.#ours, value: this.#value });
      this.#changed();
    } else if (Number.isInteger(msg.asked)) {
      this.asked = msg.asked;
      this.#changed();
    } else if (msg.in === 'member' || msg.in === 'guest') this.#end(msg.in);
    else if (msg.in === false) this.#end(false, ['no', 'number', 'closed'].includes(msg.why) ? msg.why : 'no');
  }

  /** Somebody has typed this in. Is that it? */
  enter(text) {
    if (!this.asks || !this.number || this.outcome !== null) return false;
    if (String(text).trim() === this.number) return true;
    if (--this.tries <= 0) this.turnAway('number');
    else this.#changed();
    return false;
  }

  /** So many people know that someone is waiting. */
  tell(asked) { this.#send({ asked }); }

  /** They're in. */
  letIn(as) {
    if (this.outcome !== null) return;
    this.#send({ in: as });
    this.#end(as);
  }

  turnAway(why = 'no') {
    if (this.outcome !== null) return;
    this.#send({ in: false, why });
    this.#end(false, why);
  }

  #end(outcome, why = null) {
    Object.assign(this, { outcome, why });
    this.#changed();
  }
}
