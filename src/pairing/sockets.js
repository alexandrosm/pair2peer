// Ports that wait: to knock from (knock.js), and for devices that know us to call (meet.js).
//
// Opening a hundred keeps a slow phone busy for more than a second. So they stay open from one code to the next, and only connections that have been used are replaced.
// And as they stay, others can be told a few of their ports. Whoever calls one of those later finds us at once, instead of trying a thousand.

import { parseSDP } from '../codec/sdp-codec-v3.js';
import { breathe, portRange } from './meet.js';
import { KNOCKER, calledAt, openSocket, sectionsOf } from './ports.js';
import { isChrome, roomFor } from './room.js';

// Ports of one connection. Firefox and Safari have one for each: nobody could call them anyway. And at an offer without a door both sides think they lead, and when Firefox loses that
// argument, the whole connection goes quiet after its first knock.
const EACH = 10;
const AT_ONCE = 8;               // that are being opened, or as many as a connection has. If there were more, nothing else would get its turn
const TOLD = 3;                  // ports that a device is told. One would do if we never used any
const TRIES = 3;                 // that may fail before we give up
const HOLD_MS = 6000;            // somebody has called, and there's nobody to answer yet: a new code is on its way

const homes = sdp => parseSDP(sdp).cands.filter(c => c.kind === 'host');
const portsAt = ({ pc }, addr) => homes(pc.localDescription.sdp).filter(c => c.addr === addr).map(c => c.port);

export class Sockets {
  certificate;
  #config;
  #names;
  #gathered;
  #each = isChrome() ? EACH : 1;
  #waiting = new Map();          // { pc, channel, early, listen, named }, a connection -> a promise: it knows its ports
  #opening = new Set();
  #called = [];                  // those that have been called while nobody was there to answer, as { socket, timer }
  #told = new Map();             // a port -> the fingerprint of the device that has been told about it
  #onCall = null;

  /**
   * `names`: the ICE credentials that they go by, or a promise of them, or null: then the browser makes them up, and nobody can call. `gathered(pc)`: resolves once a connection
   * knows its ports.
   */
  constructor({ certificate = null, names = KNOCKER, gathered }) {
    this.certificate = certificate;
    this.#config = certificate ? { certificates: [certificate] } : {};
    this.#names = names;
    this.#gathered = gathered;
  }

  /** The connections that nobody has used, and how many ports they have, with those that are being opened. */
  get list() { return [...this.#waiting.keys()]; }
  has(socket) { return this.#waiting.has(socket); }
  get size() { return (this.#waiting.size + this.#opening.size) * this.#each; }
  /** How many of them are open by now, and which ones. */
  get ready() { return this.list.flatMap(({ pc }) => sectionsOf(pc.localDescription.sdp)).filter(s => /^a=candidate:/m.test(s.sdp)).length; }
  get ports() { return this.list.flatMap(({ pc }) => homes(pc.localDescription.sdp).map(c => c.port)); }

  /** Who gets a connection that a device we know has called. It's not one of ours any more then. If we know who it probably is, `socket.who` is its fingerprint. */
  get onCall() { return this.#onCall; }
  set onCall(fn) {
    this.#onCall = fn;
    if (fn) for (const { socket, timer } of this.#called.splice(0)) { clearTimeout(timer); fn(socket); }
  }

  /** Have `count` ports, if there's room for that. Resolves once they're open. `hold()`: resolves when there's nothing more important. */
  async have(count, hold = breathe) {
    let failed = 0;
    const opening = this.#opening, more = () => opening === this.#opening && this.size < count && failed < TRIES;     // after rest() it's another one
    if (more() && !await roomFor(Math.ceil((count - this.size) / this.#each))) return;
    while (more()) {
      const one = this.#open(opening).catch(err => { if (++failed === TRIES) console.warn('Opening sockets failed:', err); }).finally(() => opening.delete(one));
      opening.add(one);
      if (opening.size * this.#each >= AT_ONCE) await Promise.race(opening);
      await hold();
    }
    await Promise.all(opening);
    await Promise.all(this.#waiting.values());
  }

  // Resolves once it can be called. What takes so long is the browser finding out that there are no more addresses.
  async #open(opening) {
    const names = await this.#names, socket = await openSocket(this.#config, names, this.#each), { pc } = socket;
    if (opening !== this.#opening) return pc.close();
    socket.named = !!names && parseSDP(pc.localDescription.sdp).ufrag === names.ufrag;
    this.#waiting.set(socket, this.#gathered(pc));
    // Only Chrome says that somebody has called: iceConnectionState turns to `checking`, and the browser has answered by then.
    const look = () => { if (pc.iceConnectionState === 'checking' && this.#waiting.delete(socket)) this.#answer(socket); };
    pc.addEventListener('iceconnectionstatechange', look);
    look();                      // it could be called as soon as it had a port
  }
  #answer(socket) {
    const at = calledAt(socket.pc);
    socket.who = sectionsOf(socket.pc.localDescription.sdp).filter(s => at.includes(s.mid)).flatMap(s => homes(s.sdp)).map(c => this.#told.get(c.port)).find(Boolean) ?? null;
    if (this.#onCall) return this.#onCall(socket);
    const call = { socket, timer: setTimeout(() => { this.#called.splice(this.#called.indexOf(call), 1); socket.pc.close(); }, HOLD_MS) };
    this.#called.push(call);
  }

  /** From now on this one belongs to whoever calls this, and what happens on it is their business. */
  take(socket) { this.#waiting.delete(socket); }

  /**
   * Where to call us, for a device that is going to know us by `fp`: { at, ports, open }. `at`: `addresses`, ours in this network. `ports`: the range that ours come from. `open`: for each of
   * these addresses, some that are open right now and stay so for as long as they aren't used.
   */
  place(addresses, ports = [], fp = null) {
    const there = new Set(this.ports);
    for (const port of this.#told.keys()) if (!there.has(port)) this.#told.delete(port);
    // From as many connections as possible, because a call takes all of the ports that a connection has. And those that nobody else knows, so that we can tell who calls.
    const some = addr => {
      const lists = this.list.map(socket => portsAt(socket, addr).sort((a, b) => this.#told.has(a) - this.#told.has(b)));
      return Array.from({ length: this.#each }, (_, i) => lists.map(list => list[i])).flat().filter(Boolean).slice(0, TOLD);
    };
    const told = addresses.map(some);
    if (fp) for (const port of told.flat()) this.#told.set(port, fp);
    return { at: addresses, ports: portRange([...ports, ...there]), open: told };
  }
  /** Of those that somebody has been told with place(), how many are there still? */
  left({ open }) {
    const there = new Set(this.ports);
    return open.flat().filter(port => there.has(port)).length;
  }

  /** Close all of them. have() opens new ones. */
  rest() {
    const sockets = [...this.#waiting.keys(), ...this.#called.map(({ socket, timer }) => { clearTimeout(timer); return socket; })];
    this.#waiting.clear();
    this.#called = [];
    this.#opening = new Set();
    // Closing them takes a while, so other things come first.
    (async () => { for (const { pc } of sockets) { await breathe(); pc.close(); } })();
  }
}
