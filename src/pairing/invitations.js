// Links that we've sent to someone. What is in one is a code like the one on screen, but without an address: whoever opens
// it writes to us (afar.js), from wherever they are. So such a link is good on any network, and also after this page has
// been closed and opened again. It lets in one device, as often as that one comes back, and is good for a week.

import { decode, encodeInfo } from '../codec/sdp-codec-v3.js';
import { freshCreds } from './knock.js';

const KEY = 'pair2peer.invitations';
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const MOST = 5;                  // the newest ones count
const LATE_MS = 20000;
const hex = bytes => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');

/** Is this code from such a link? It says who made it, but not where that one is. */
export const isInvitation = info => info.type === 'offer' && info.cands.length === 0;

export class Invitations {
  #list = [];                    // [{ secret, until, by }], `by` being who has used it, in hex
  #late = [];                    // likewise, for codes that were on screen
  #store;

  /** `store`: where to keep them, such as localStorage. Without one they are gone with the page. */
  constructor(store = null) {
    this.#store = store;
    try { this.#list = JSON.parse(store?.getItem(KEY) ?? '[]').filter(i => typeof i?.secret === 'string'); } catch { /* there are none */ }
  }

  /** Those that are still good. */
  get list() { return [...this.#sent, ...this.#late.filter(i => i.until > Date.now())]; }
  get #sent() { return this.#list.filter(i => i.until > Date.now()); }

  /**
   * Someone has got in with the code that was on screen until now. Others may have scanned it at the same time, all those around a table, say.
   * They should get in, too. So it's good for a moment longer.
   */
  linger(secret) { this.#late = [...this.#late.filter(i => i.until > Date.now() && i.secret !== secret), { secret, until: Date.now() + LATE_MS, late: true }]; }

  /** A new one, from the device with this fingerprint. Returns the code for its link. */
  make(fp) {
    const creds = freshCreds();
    this.#save([{ secret: creds.pwd, until: Date.now() + WEEK_MS, by: null }, ...this.#sent].slice(0, MOST));
    return encodeInfo({ type: 'offer', ...creds, fpAlg: 'sha-256', fp, cands: [] }, 'offer');
  }

  /** May the one with this fingerprint use it? */
  admits(secret, fp) {
    const found = this.list.find(i => i.secret === secret);
    return !!found && (!found.by || found.by === hex(fp));
  }
  /** It has. From now on nobody else may. */
  used(secret, fp) {
    this.#save(this.#sent.map(i => (i.secret === secret ? { ...i, by: hex(fp) } : i)));
  }
  /** Nobody has got it. */
  drop(code) {
    const { pwd } = decode(code);
    this.#save(this.#sent.filter(i => i.secret !== pwd));
  }
  clear() { this.#late = []; this.#save([]); }

  #save(list) {
    this.#list = list;
    try { this.#store?.setItem(KEY, JSON.stringify(list)); } catch { /* this page only */ }
  }
}
