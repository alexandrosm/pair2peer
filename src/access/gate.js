// Between "connected" and "in use". Two questions have to be settled before the app uses a connection:
//
//   Who is it?       If the policy (policy.js) wants somebody to make sure, here or there, it takes a number first (door.js).
//   Is it private?   The app is for connections that go straight from one device to the other. When two get through to each other only by
//                    a relay, that connection is there to find out what's in the way (../group/ways.js), and for nothing else, unless someone
//                    on each of the two says to use it all the same.
//
// What the other one sends for the app before that waits here. It may know a moment earlier than we do that all is well, and before 4.9 it
// never asked anyone.
//
// Messages: way { use }   true: someone here wants to use it as it is. false: not any more
//           door { … }    see door.js
//
// Events, all { link }: open: the app may use it from now on. shut: it may not any more. change: anything else about it. door: it's waiting at
// the door, here or there, and something about that is different

import { Door } from './door.js';

const MOST = 200;                // messages that wait for one of them

/** Is it waiting to be let in, here (`asks`) or there (`shows`)? */
const waitsIn = door => !!door && !door.outcome;

export class Gate extends EventTarget {
  #group;
  #yes;
  #ours;

  /**
   * Make it after `ways`, as it goes by what they find out. `yes`: ids of the devices that someone here uses through a relay. It outlasts the
   * group, so that nobody is asked again if the connection is lost for a moment. `ours`: the fingerprint of our certificate, SHA-256.
   */
  constructor({ group, ways, yes = new Set(), ours = null }) {
    super();
    this.#group = group;
    this.#yes = yes;
    this.#ours = ours;
    const on = (what, type) => what.addEventListener(type, ({ detail: { link } }) => this.#settle(link));
    on(group, 'state');
    on(ways, 'change');
  }

  /** Those that the app may use. */
  get open() { return this.#group.links.filter(l => l.gate?.open); }
  /** Those that it can't use yet: they are at a door, or there's only a relay in between. */
  get shut() { return this.#group.links.filter(l => l.gate && !l.gate.open && (Gate.atDoor(l) || l.way?.relayed)); }

  /** Is it waiting to be let in, or are we? */
  static atDoor = ({ gate }) => waitsIn(gate?.asks) || waitsIn(gate?.shows);
  /** Is it up to the other one now, whether to use a relay? */
  static waits = ({ gate, way }) => !!(gate?.ours && !gate.open && way?.relayed);

  /**
   * Someone has just connected, and the policy says 'member', 'guest' or 'ask'. Or 'wait', if it takes a while to say so: then it's up to
   * `link.gate.asks`. Call this before anything else is said to them, or they might take it that they're in. `apart`: guests are here for us, not for
   * each other.
   */
  admit(link, as, { apart = false } = {}) {
    const waits = as === 'ask' || as === 'wait';
    link.gate = { open: false, ours: this.#yes.has(link.id), theirs: false, told: false, waiting: [], as: waits ? null : as, apart, asks: null, shows: null };
    if (waits) link.gate.asks = this.#door(link, true, as === 'wait');
    this.#settle(link);
  }

  /** Someone here wants to use this one as it is. Or not any more. */
  use(link, is = true) {
    if (!link.gate) return;
    if (is) this.#yes.add(link.id); else this.#yes.delete(link.id);
    link.gate.ours = is;
    this.#settle(link, true);
  }

  /** A `way` message from `link`. */
  receive(link, { use }) {
    if (typeof use !== 'boolean' || !link.gate) return;
    link.gate.theirs = use;
    this.#settle(link, true);
  }

  /** A `door` message from `link`: we have to wait there, or it does here. */
  receiveDoor(link, msg) {
    const { gate } = link;
    if (!gate) return;
    if (msg.mine !== undefined) return void gate.asks?.receive(msg);
    gate.shows ??= this.#door(link, false);
    gate.shows.receive(msg);
    this.#settle(link);
  }

  /** Is `msg` from `link` for an app that it can't use yet? Then it waits here. */
  holds(link, msg) {
    const { gate } = link;
    if (!gate || gate.open) return false;
    if (gate.waiting.length < MOST) gate.waiting.push(msg);
    return true;
  }
  /** What has been waiting. */
  release(link) { return link.gate.waiting.splice(0); }

  #door(link, asks, wait = false) {
    return new Door({
      asks, wait, ours: this.#ours, theirs: link.fp, send: msg => this.#group.send(msg, [link]),
      changed: () => {
        if (!this.#group.links.includes(link)) return;
        if (asks && link.gate.asks.outcome) link.gate.as = link.gate.asks.outcome;
        this.#emit('door', link);
        this.#settle(link);
      },
    });
  }

  #settle(link, changed = false) {
    const { gate, way } = link, relayed = way?.relayed ?? null;
    if (!gate || !this.#group.links.includes(link)) return;
    this.#group.setApart?.(link, Gate.atDoor(link) || (gate.apart && gate.as === 'guest'));
    if (relayed === null) return;
    // It's direct, so there's nothing to agree to. If it doesn't stay that way, someone has to say so again.
    if (!relayed && gate.ours) {
      gate.ours = false;
      this.#yes.delete(link.id);
    }
    if (gate.ours !== gate.told) {
      gate.told = gate.ours;
      this.#group.send({ type: 'way', use: gate.ours }, [link]);
    }
    // An older version, or a hub, doesn't ask anyone about a relay. And whoever has a door says so before it says hello: that's when we're `known`.
    const open = link.known && !Gate.atDoor(link) && (!relayed || (gate.ours && (gate.theirs || link.asks !== true)));
    if (open !== gate.open) {
      gate.open = open;
      this.#emit(open ? 'open' : 'shut', link);
    } else if (changed) this.#emit('change', link);
  }

  #emit(type, link) { this.dispatchEvent(new CustomEvent(type, { detail: { link } })); }
}
