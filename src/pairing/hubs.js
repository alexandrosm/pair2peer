// Hubs take no scan. One that we know is called as soon as we're here, since it's always there, and its code always works. And we look for others: hubs
// tell anyone in their network that they're here (nameplate.js). Whether they let us in is up to them.
//
// One that we know and that isn't here may still be reached from wherever we are (session.js). But we don't do that by ourselves: whoever is out with friends and opens this may not
// want to have them all at home.
//
// We look as long as our code is on screen, less and less often, and not while somebody is connecting: it takes connections of its own.

import { pageFrom } from '../codec/link.js';
import { decode, encodeInfo } from '../codec/sdp-codec-v3.js';
import { cleanName, toHex } from '../group/group.js';
import { findNearby } from './nearby.js';
import { waitForGathering } from './session.js';

const CALL_MS = 3000;            // a hub answers at once, or it isn't here
const LOOK_MS = [800, 5000, 10000, 20000, 40000];
const KEEP_MS = 90000;           // one that hasn't been heard of for so long is gone

const placesIn = code => { try { return decode(code).cands.map(c => `${c.addr}:${c.port}`).join(); } catch { return ''; } };

export class Hubs {
  #on;
  #calling = null;               // { id, at, heard, close }
  #found = new Map();            // id -> { id, name, code, found, at }
  #looking = null;               // { timer, stop }
  #times = 0;                    // that we've looked
  #home = pageFrom();            // where this page is from, until we've found the hub there

  /**
   * What it needs from whoever is in charge. `session()`: a new PairingSession. `take(session, detail)`: it's connected to a hub. `mayLook()`: is it the
   * time for that? `known()`: hubs that we know and that aren't here, as { id, name, fp, code, away }. `present(id)`: is that one here? `mayWrite()`: can one that isn't in our network be reached?
   * `changed()`. `join(hub)`: join this one of our list, without being told.
   */
  constructor(on) { this.#on = on; }

  /** Those that we could join, as { id, name, code, found }. `found`: what they'd do about us, 'ask' or 'guest'. Or 'away': we know that one, but it isn't in our network. */
  get list() {
    for (const [id, { at }] of this.#found) if (performance.now() - at > KEEP_MS || this.#on.present(id)) this.#found.delete(id);
    const away = this.#times && this.#on.mayWrite() ? this.#on.known().filter(h => h.away && !this.#found.has(h.id)).map(({ id, name, code }) => ({ id, name, code, found: 'away' })) : [];
    return [...this.#found.values(), ...away].filter(({ id }) => id !== this.#calling?.id);
  }
  /** What it called itself when we found it, or null. */
  nameOf(id) { return this.#found.get(id)?.name ?? null; }

  /**
   * Call this one that we know. One call at a time: a hub takes another one for a new start. `heard`: it has just told us that it's there, and where.
   * Otherwise that's where it was the last time.
   */
  call(hub, { heard = false } = {}) {
    const at = placesIn(hub.code);
    if (this.#calling?.heard || (this.#calling?.id === hub.id && this.#calling.at === at)) return;
    this.#calling?.close();
    const s = this.#on.session(), over = () => { clearTimeout(timer); if (this.#calling === mine) this.#calling = null; this.#on.changed(); };
    const mine = this.#calling = { id: hub.id, at, heard, close() { over(); s.close(); } }, timer = setTimeout(mine.close, CALL_MS);
    s.addEventListener('open', e => { over(); this.#on.take(s, e.detail); });
    s.start(hub.code).catch(err => { mine.close(); console.warn('The hub could not be called:', err); });
  }

  /** Look from now on, as often as at first. */
  look() {
    this.#times = 0;
    clearTimeout(this.#looking?.timer);
    this.#looking?.stop?.abort();
    this.#looking = { timer: setTimeout(() => this.#look(), this.#home ? 0 : LOOK_MS[0]), stop: null };
    this.#on.changed();
  }
  /** Somebody is connecting, or has something else in mind. It goes on with the next code. */
  rest() {
    this.#looking?.stop?.abort();
    this.#calling?.close();
  }
  /** Don't look any more. */
  end() {
    this.rest();
    clearTimeout(this.#looking?.timer);
    this.#looking = null;
  }

  async #look() {
    const mine = this.#looking;
    if (this.#on.mayLook()) {
      mine.stop = new AbortController();
      await findNearby({ known: this.#on.known().map(p => p.fp), gathered: waitForGathering, signal: mine.stop.signal, onFound: hub => {
        const id = toHex(hub.fp), name = cleanName(hub.name);
        if (hub.found !== 'no') this.#found.set(id, { id, name, code: hub.code, found: hub.found, at: performance.now() });
        // One that we know is as good as scanned, wherever the router has put it.
        const friend = this.#on.known().find(p => p.id === id);
        if (friend) this.call({ ...friend, code: encodeInfo({ ...decode(friend.code), cands: hub.info.cands }, 'offer') }, { heard: true });
        // And whoever has opened the page of a hub wants in there. Once: it may say no.
        else if (hub.found !== 'no' && hub.serves === this.#home) this.#on.join(this.#found.get(id));
        if (hub.serves === this.#home) this.#home = null;
        this.#on.changed();
      } }).catch(err => console.warn('Could not look for hubs:', err));
    }
    if (mine !== this.#looking) return;
    mine.timer = setTimeout(() => this.#look(), LOOK_MS[Math.min(++this.#times, LOOK_MS.length - 1)]);
    this.#on.changed();
  }
}
