// Which way our links go: directly, as a rule. If one goes through a relay, the two look for a direct way as well, again
// and again, and move there once there is one (goDirect in group.js). Meanwhile they tell each other what they see. From both
// together it's clear what's in the way, which neither could tell alone. (What such a link is good for until then: ../access/gate.js.)
//
// Messages: way { relay }   does this device see a relay in between? The other one may see nothing but an address that it doesn't know
//           way { ask }     look for a direct way now, it's up to you
//           way { saw }     what this device can tell about why there is none, see lookAround() in ../net/trouble.js. With `early`:
//                           what it could tell right away, before anyone had tried
//
// Events: change { link }: something is different about link.way = { relayed, outside, looking, ours, theirs, moved }

import { compare, glance, reach } from '../net/trouble.js';
import { abroad, homesOf, knowsNoRelay, outsideOf, relayed } from '../net/relay.js';

const LOOK_MS = [0, 300, 1500, 4000];      // the browser may find a better one soon after it's connected
const SURE_MS = 5000;                      // if it doesn't say by then, it may go through one
const WATCH_MS = 10000;
const AGAIN_MS = [6000, 12000, 25000, 50000, 120000];
const URGENT_MS = 3000, URGENT = 60;       // while someone is waiting for it, and for how many times
const ASK_MS = 10000;                      // likewise, if it's up to the other one, and nothing happens there
const LOOKING_MS = 15000;                  // it has ended by then, whatever happened
const SOON_MS = 3000;                      // not more often than that, however often the other one asks

const text = (s, most) => (typeof s === 'string' ? s.replace(/[^\w .:-]/g, '').slice(0, most) : null);
const count = n => (Number.isFinite(n) ? n : 0);
const oneOf = (x, list) => (list.includes(x) ? x : null);
/** What another device says it saw, or null. */
export function cleanSaw(saw) {
  if (!Array.isArray(saw?.ours)) return null;
  const { ours, outside, seen, permission, kept, via, there, device, early } = saw;
  const addresses = list => (Array.isArray(list) ? list.slice(0, 10).map(a => text(a, 60)).filter(Boolean) : []);
  return {
    ours: addresses(ours), outside: addresses(outside),
    seen: seen && { counted: seen.counted === true, sent: count(seen.sent), answered: count(seen.answered), heard: count(seen.heard) },
    permission: oneOf(permission, ['granted', 'denied', 'prompt']), kept: oneOf(kept, [true, false]), there: oneOf(there, [true, false]), via: text(via, 20),
    device: { android: Number.isInteger(device?.android) ? device.android : null, model: text(device?.model, 30), browser: text(device?.browser, 20) ?? 'the browser', version: text(device?.version, 20) },
    ...(early === true && { early }),
  };
}

export class Ways extends EventTarget {
  #group;
  #look;
  #urgent;
  #timers = new Map();           // link -> when to look for a direct way again
  #watch;

  /** `look`: glance() and reach() from ../net/trouble.js. `urgent(link)`: is someone waiting for a direct way to this one? */
  constructor({ group, look = { glance, reach }, urgent = () => false }) {
    super();
    this.#group = group;
    this.#look = look;
    this.#urgent = urgent;
    group.addEventListener('join', ({ detail: { link } }) => this.#start(link));
    group.addEventListener('leave', ({ detail: { link } }) => this.#stop(link));
    group.addEventListener('moved', ({ detail: { link } }) => {
      console.log(`Connected to ${link.name} directly now`);
      this.#start(link, true);
    });
    group.addEventListener('looking', ({ detail: { link } }) => this.#onLooking(link));
    group.addEventListener('missed', ({ detail }) => this.#onMissed(detail).catch(err => console.warn('Could not tell why there is no direct way:', err)));
    this.#watch = setInterval(() => { for (const link of group.links) this.#check(link); }, WATCH_MS);
  }

  /** Look for a direct way right away. Something may have changed since the try that's going on began, so if that isn't new, it's over. */
  now(link) {
    const { way } = link, now = performance.now();
    if (!way?.relayed || !this.#group.links.includes(link)) return;
    if (way.looking && now - way.since < SOON_MS) return void (way.again = true);
    way.at = now;
    this.#looking(link);
    if (!this.#mine(link)) return void this.#group.send({ type: 'way', ask: true }, [link]);
    this.#group.goDirect(link, { patient: way.missed }).catch(err => {
      console.warn('Looking for a direct way failed:', err);
      this.#later(link);
    });
  }

  /** Someone is back at this device, and may have changed something. Or the network has. */
  nowAll() { for (const link of this.#group.links) this.now(link); }

  /** A message from `link`. Returns whether it was one of ours. */
  receive(link, { type, relay, ask, saw }) {
    if (type !== 'way') return false;
    const { way } = link;
    if (!way) return true;
    if (typeof relay === 'boolean') {
      way.told = relay;
      const is = relay || way.seen;
      if (is !== null && !way.moved) this.#set(link, is, way.outside);
    }
    if (ask === true && this.#mine(link)) setTimeout(() => { if (way === link.way) this.now(link); }, Math.max(0, way.at + SOON_MS - performance.now()));
    const clean = saw && cleanSaw(saw);
    if (clean) {
      way.theirs = clean;
      this.#emit(link);
    }
    return true;
  }

  close() {
    clearInterval(this.#watch);
    for (const link of [...this.#timers.keys()]) this.#stop(link);
  }

  // ---------- internals ----------

  #emit(link) { this.dispatchEvent(new CustomEvent('change', { detail: { link } })); }
  // One of the two looks for it, or they'd be in each other's way. The other one only asks when someone there wants it.
  // (Before 4.3 it wouldn't know how to. `relay` is null then, see ../pair2peer.js.)
  #mine(link) { return this.#group.id > link.id || link.relay === null; }

  // `moved`: to a connection that was made without any relay on either side.
  #start(link, moved = false) {
    this.#stop(link);
    const way = link.way = {
      relayed: moved || (link.pc && knowsNoRelay(link.pc)) ? false : null, outside: null, looking: false, ours: null, theirs: null, moved,
      seen: null, told: false, again: false, checks: null, tries: 0, urgent: 0, missed: false, at: -Infinity, since: -Infinity, began: performance.now(),
    };
    for (const ms of LOOK_MS) setTimeout(() => this.#check(link, way), ms);
    setTimeout(() => { if (way === link.way && way.relayed === null && this.#group.links.includes(link)) this.#set(link, true, null); }, SURE_MS);
    if (moved) this.#emit(link);
  }

  #stop(link) {
    clearTimeout(this.#timers.get(link));
    this.#timers.delete(link);
  }

  async #check(link, way = link.way) {
    if (!link.pc || !way || way !== link.way || !this.#group.links.includes(link)) return;
    const [is, outside] = await (async () => { const stats = await link.pc.getStats(); return [relayed(stats), abroad(stats)]; })().catch(() => [null, null]);     // it may be closed by now
    if (is === null || way !== link.way) return;
    if (is !== way.seen) {
      if (is || way.seen) this.#group.send({ type: 'way', relay: is }, [link]);
      way.seen = is;
    }
    this.#set(link, is || (way.told && !way.moved), outside);
  }

  #set(link, is, outside) {
    const { way } = link, same = is === way.relayed;
    if (same && outside === way.outside) return;
    Object.assign(way, { relayed: is, outside });
    this.#emit(link);
    this.#group.tell();          // whoever wants to reach that one, too, needs to know
    if (same) return;
    if (!is) this.#stop(link);
    else if (this.#mine(link)) this.now(link);
  }

  #looking(link) {
    const { way } = link;
    this.#stop(link);
    this.#timers.set(link, setTimeout(() => this.#later(link), LOOKING_MS));
    way.again = false;
    way.since = performance.now();
    if (way.looking) return;
    way.looking = true;
    this.#emit(link);
  }

  // One of the two has begun. What takes a while to find out can be looked into meanwhile, and some of it says enough already.
  #onLooking(link) {
    const { way } = link;
    if (!way) return;
    this.#looking(link);
    const [first, all] = this.#checks(link);
    way.checks = all;
    if (!way.ours) first.then(saw => this.#share(link, way, { ...saw, early: true }), () => {});
  }

  #checks({ pc }) {
    const places = homesOf(pc), first = this.#look.glance(places), all = Promise.all([first, this.#look.reach(places)]).then(([saw, there]) => ({ ...saw, there }));
    all.catch(() => {});         // whoever waits for it gets to know
    return [first, all];
  }

  // Only while someone may be looking at it. nowAll() goes on after that.
  #later(link) {
    const { way } = link;
    this.#stop(link);
    if (!way?.relayed) return;
    if (way.looking) {
      way.looking = false;
      this.#emit(link);
    }
    if (way.again) return this.now(link);
    const urgent = this.#urgent(link) && way.urgent < URGENT, mine = this.#mine(link);
    if (globalThis.document?.hidden || !(mine || urgent)) return;
    const ms = !mine ? ASK_MS : urgent ? URGENT_MS : AGAIN_MS[Math.min(way.tries, AGAIN_MS.length - 1)];
    way[urgent ? 'urgent' : 'tries']++;
    this.#timers.set(link, setTimeout(() => this.now(link), ms));
  }

  async #onMissed({ link, session }) {
    const { way } = link, { attempt } = session;
    this.#later(link);
    if (!way) return;
    way.missed = true;
    // (Without an attempt, the two didn't get as far as calling each other: one of them was too slow, or gives no address. What this
    // one knows still counts, or the other one would wait for it in vain.)
    const saw = { ...await (way.checks ?? this.#checks(link)[1]), seen: way.ours?.seen ?? null, ...attempt };
    // Before 4.3 it tells us nothing. Then go by where it said it is.
    if (link.relay === null) way.theirs ??= cleanSaw({ ours: saw.theirs });
    this.#share(link, way, saw);
  }

  #share(link, way, saw) {
    if (way !== link.way || (saw.early && way.ours && !way.ours.early)) return;
    way.ours = { ...saw, outside: outsideOf(link.pc) };
    this.#group.send({ type: 'way', saw: way.ours }, [link]);
    this.#emit(link);
  }
}

// These need no try.
const CLEAR = ['android', 'blocked', 'mobile', 'networks'];
/** Why there's no direct way, as compare() says, or null as long as only one side has told, or there's no telling yet. */
export function whyNot(way) {
  if (!way?.ours || !way.theirs) return null;
  const found = compare(way.ours, way.theirs);
  return (way.ours.early || way.theirs.early) && !CLEAR.includes(found.kind) ? null : found;
}
