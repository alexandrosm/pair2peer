// Somebody at a door (door.js), for whatever puts that on a screen. It may be a device that wants to get in here, or this one where it wants to get in, or
// both at once. Or it's somebody at a hub that we're in, which asks everybody who is. To the app these are all the same.

import { Gate } from './gate.js';

export class AtDoor {
  /** The same as long as it's about the same one. */
  key;
  /** The device that we're connected to, or null if it's somebody at a hub. */
  device = null;
  /** That hub, or null. */
  hub = null;
  #at = null;                    // for a hub: { name, away, tries, over, enter, refuse }

  constructor(link) {
    this.key = link?.id;
    this.device = link;
  }

  /** Someone at `hub`. `enter(text)` and `refuse()`: what to do then. */
  static at(hub, { key, ...rest }) {
    const door = new AtDoor(null);
    Object.assign(door, { key, hub });
    door.#at = { tries: 3, over: false, ...rest };
    return door;
  }

  get #asks() { return this.device?.gate?.asks ?? null; }
  get #shows() { return this.device?.gate?.shows ?? null; }

  /** What the other one is called. */
  get name() { return this.#at?.name ?? this.device.name; }
  /** Is it somewhere else, and not in the hub's network? Then it has read its code there, or has an old picture of it. */
  get away() { return !!this.#at?.away; }
  /** Is it up to somebody here? Then ask for the number that it shows, and hand it to enter(). */
  get asks() { return this.#at ? !this.#at.over : !!this.#asks?.asking && this.#asks.outcome === null; }
  /** Are we the one that waits? */
  get waits() { return this.#shows?.outcome === null; }
  /** The number to show then. Somebody types it in there. Null: there's none, or not yet. */
  get number() { return this.waits ? this.#shows.number : null; }
  /** There, an app decides by itself, and takes its time. So there's no number, or not yet. */
  get thinks() { return this.waits && this.#shows.waits; }
  /** How many people a hub has asked whether to let us in. Null: it's whoever holds the other device. */
  get asked() { return this.#shows?.asked ?? null; }
  /** Is it settled? */
  get over() { return this.#at ? this.#at.over : !Gate.atDoor(this.device); }
  set over(is) { this.#at.over = is; }
  /** What has come of it: 'member', 'guest', or false. Null if it's still open, or a hub has settled it. */
  get outcome() {
    const all = [this.#asks, this.#shows].filter(Boolean).map(d => d.outcome);
    return all.includes(false) ? false : all.includes(null) ? null : all.at(-1) ?? null;
  }
  /** If that's false: 'no', somebody has said so. 'number', it was wrong too often. 'closed', nobody new gets in. */
  get why() { return this.#shows?.why ?? this.#asks?.why ?? null; }
  /** How many wrong numbers are left. */
  get tries() { return this.#at?.tries ?? this.#asks?.tries ?? 0; }
  set tries(left) { this.#at.tries = left; }
  /** Has it got our code? If not, it has been here before, or a member has brought it along, or it has only found us in the network. */
  get hasCode() { return this.device?.session?.shown.code ?? false; }
  /** Can it show a number? pair2peer before 4.11 can't. */
  get canShow() { return this.device?.hello?.door === true || !!this.#at; }

  /** Somebody has typed this in. Returns whether that's it. Null: a hub will say so. */
  enter(text) {
    if (this.#at) {
      this.#at.enter(text);
      return null;
    }
    if (!this.asks || !this.#asks.enter(text)) return false;
    this.#asks.letIn('member');
    return true;
  }
  /** Nobody here wants it. */
  refuse() {
    if (this.#at) this.#at.refuse();
    else this.#asks?.turnAway('no');
  }
}
