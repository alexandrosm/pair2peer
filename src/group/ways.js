// Which way our links go: directly, as a rule. If one goes through a relay, the two look for a direct way as well, again
// and again, and move there once there is one (goDirect in group.js). When there is none, they tell each other what they
// saw. From both together it's clear where it fails, which neither could tell alone.
//
// Messages: way { ask }     look for one now, it's up to you
//           way { saw }     what this device saw when there was none, see lookAround() in ../net/trouble.js
//
// Events: change { link }: something is different about link.way = { relayed, outside, looking, ours, theirs, moved }

import { compare, lookAround } from '../net/trouble.js';
import { abroad, outsideOf, relayed } from '../net/relay.js';

const LOOK_MS = [300, 1500, 4000];         // the browser may find a better one soon after it's connected
const WATCH_MS = 10000;
const AGAIN_MS = [6000, 12000, 25000, 50000, 120000];
const LOOKING_MS = 15000;                  // it has ended by then, whatever happened
const SOON_MS = 3000;                      // not more often than that, however often the other one asks

const text = (s, most) => (typeof s === 'string' ? s.replace(/[^\w .:-]/g, '').slice(0, most) : null);
const count = n => (Number.isFinite(n) ? n : 0);
const oneOf = (x, list) => (list.includes(x) ? x : null);
/** What another device says it saw, or null. */
export function cleanSaw(saw) {
  if (!Array.isArray(saw?.ours)) return null;
  const { ours, outside, seen, permission, kept, via, there, device } = saw;
  const addresses = list => (Array.isArray(list) ? list.slice(0, 10).map(a => text(a, 60)).filter(Boolean) : []);
  return {
    ours: addresses(ours), outside: addresses(outside),
    seen: seen && { counted: seen.counted === true, sent: count(seen.sent), answered: count(seen.answered), heard: count(seen.heard) },
    permission: oneOf(permission, ['granted', 'denied', 'prompt']), kept: oneOf(kept, [true, false]), there: oneOf(there, [true, false]), via: text(via, 20),
    device: { android: Number.isInteger(device?.android) ? device.android : null, model: text(device?.model, 30), browser: text(device?.browser, 20) ?? 'the browser', version: text(device?.version, 20) },
  };
}

export class Ways extends EventTarget {
  #group;
  #look;
  #timers = new Map();           // link -> when to look for a direct way again
  #watch;

  constructor({ group, look = lookAround }) {
    super();
    this.#group = group;
    this.#look = look;
    group.addEventListener('join', ({ detail: { link } }) => this.#start(link));
    group.addEventListener('leave', ({ detail: { link } }) => this.#stop(link));
    group.addEventListener('moved', ({ detail: { link } }) => {
      console.log(`Connected to ${link.name} directly now`);
      this.#start(link, true);
    });
    group.addEventListener('missed', ({ detail }) => this.#onMissed(detail).catch(err => console.warn('Could not tell why there is no direct way:', err)));
    this.#watch = setInterval(() => { for (const link of group.links) this.#check(link); }, WATCH_MS);
  }

  /** Look for a direct way right away. */
  now(link) {
    const { way } = link;
    if (!way?.relayed || way.looking || !this.#group.links.includes(link)) return;
    this.#stop(link);
    way.looking = true;
    way.at = performance.now();
    this.#emit(link);
    this.#ours(link) ? this.#group.goDirect(link).catch(err => console.warn('Looking for a direct way failed:', err)) : this.#group.send({ type: 'way', ask: true }, [link]);
    this.#timers.set(link, setTimeout(() => this.#later(link), LOOKING_MS));
  }

  /** Someone is back at this device, and may have changed something. */
  nowAll() { for (const link of this.#group.links) this.now(link); }

  /** A message from `link`. Returns whether it was one of ours. */
  receive(link, { type, ask, saw }) {
    if (type !== 'way') return false;
    const { way } = link;
    if (!way) return true;
    if (ask === true && this.#ours(link)) setTimeout(() => this.now(link), Math.max(0, way.at + SOON_MS - performance.now()));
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
  // (Before 4.3 it wouldn't know how to. `relay` is null then, see main.js.)
  #ours(link) { return this.#group.id > link.id || link.relay === null; }

  #start(link, moved = false) {
    link.way = { relayed: null, outside: null, looking: false, ours: null, theirs: null, tries: 0, at: -Infinity, moved };
    for (const ms of LOOK_MS) setTimeout(() => this.#check(link, link.way), ms);
  }

  #stop(link) {
    clearTimeout(this.#timers.get(link));
    this.#timers.delete(link);
  }

  async #check(link, way = link.way) {
    if (!link.pc || !way || way !== link.way || !this.#group.links.includes(link)) return;
    const [is, outside] = await (async () => { const stats = await link.pc.getStats(); return [relayed(stats), abroad(stats)]; })().catch(() => [null, null]);     // it may be closed by now
    if (is === null || way !== link.way || (is === way.relayed && outside === way.outside)) return;
    const same = is === way.relayed;
    Object.assign(way, { relayed: is, outside });
    this.#emit(link);
    this.#group.tell();          // whoever wants to reach that one, too, needs to know
    if (same) return;
    if (!is) this.#stop(link);
    else if (this.#ours(link)) this.now(link);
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
    if (!this.#ours(link) || globalThis.document?.hidden) return;
    this.#timers.set(link, setTimeout(() => this.now(link), AGAIN_MS[Math.min(way.tries++, AGAIN_MS.length - 1)]));
  }

  async #onMissed({ link, session }) {
    const { way } = link, { attempt } = session;
    this.#later(link);
    if (!way || !attempt) return;
    const saw = { ...await this.#look(attempt), outside: outsideOf(link.pc) };
    if (way !== link.way) return;
    way.ours = saw;
    // Before 4.3 it tells us nothing. Then go by where it said it is.
    if (link.relay === null) way.theirs ??= cleanSaw({ ours: attempt.theirs });
    this.#group.send({ type: 'way', saw }, [link]);
    this.#emit(link);
  }
}

/** Why there's no direct way, as compare() says, or null as long as only one side has told. */
export const whyNot = way => (way?.ours && way.theirs ? compare(way.ours, way.theirs) : null);
