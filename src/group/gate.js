// The app is for private connections: those that go straight from one device to the other. When two get through to each other
// only by a relay, that connection is there to find out what's in the way (ways.js), and for nothing else, unless someone on
// each of the two says to use it all the same.
//
// What the other one sends for the app before that waits here. It may know a moment earlier than we do that we're connected
// directly, and before 4.9 it never asked anyone.
//
// Messages: way { use }   true: someone here wants to use it as it is. false: not any more
//
// Events, all { link }: open: the app may use it from now on. shut: it may not any more. change: anything else about it

const MOST = 200;                // messages that wait for one of them

export class Gate extends EventTarget {
  #group;
  #yes;

  /**
   * Make it after `ways`, and after whoever else listens to `group`, as it goes by what they find out. `yes`: ids of the devices that
   * someone here uses through a relay. It outlasts the group, so that nobody is asked again if the connection is lost for a moment.
   */
  constructor({ group, ways, yes = new Set() }) {
    super();
    this.#group = group;
    this.#yes = yes;
    const on = (what, type, fn) => what.addEventListener(type, ({ detail: { link } }) => fn(link));
    on(group, 'join', link => {
      link.gate = { open: false, ours: yes.has(link.id), theirs: false, told: false, waiting: [] };
      this.#settle(link);
    });
    on(group, 'state', link => this.#settle(link));
    on(ways, 'change', link => this.#settle(link));
  }

  /** Those that the app may use. */
  get open() { return this.#group.links.filter(l => l.gate?.open); }
  /** And those with only a relay in between, which isn't to be used, or not yet. */
  get shut() { return this.#group.links.filter(l => l.gate && !l.gate.open && l.way?.relayed); }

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

  /** Is `msg` from `link` for an app that it can't use yet? Then it waits here. */
  holds(link, msg) {
    const { gate } = link;
    if (!gate || gate.open) return false;
    if (gate.waiting.length < MOST) gate.waiting.push(msg);
    return true;
  }
  /** What has been waiting. */
  release(link) { return link.gate.waiting.splice(0); }

  /** Is it up to the other one now? */
  static waits = ({ gate, way }) => !!(gate?.ours && !gate.open && way?.relayed);

  #settle(link, changed = false) {
    const { gate, way } = link, relayed = way?.relayed ?? null;
    if (!gate || relayed === null || !this.#group.links.includes(link)) return;
    // It's direct, so there's nothing to agree to. If it doesn't stay that way, someone has to say so again.
    if (!relayed && gate.ours) {
      gate.ours = false;
      this.#yes.delete(link.id);
    }
    if (gate.ours !== gate.told) {
      gate.told = gate.ours;
      this.#group.send({ type: 'way', use: gate.ours }, [link]);
    }
    // An older version, or a hub, doesn't ask anyone.
    const open = !relayed || (gate.ours && (gate.theirs || (link.known && link.asks !== true)));
    if (open !== gate.open) {
      gate.open = open;
      this.#emit(open ? 'open' : 'shut', link);
    } else if (changed) this.#emit('change', link);
  }

  #emit(type, link) { this.dispatchEvent(new CustomEvent(type, { detail: { link } })); }
}
