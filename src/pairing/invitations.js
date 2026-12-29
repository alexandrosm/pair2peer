// Links that we've sent to someone. What is in one is a code like the one on screen, but without an address: whoever opens
// it writes to us (afar.js), from wherever they are. So such a link is good on any network, and also after this page has
// been closed and opened again. It lets in one device, as often as that one comes back, and is good for a week.
//
// Two more secrets are good in the same way: that of a code that was on screen a moment ago, and the one with which a device
// that we're connected to comes back when the connection is lost.

import { decode, encodeInfo } from '../codec/sdp-codec-v3.js';
import { freshCreds } from './knock.js';

const KEY = 'pair2peer.invitations', LATE_KEY = 'pair2peer.expected';
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const MOST = 5;                  // the newest ones count
const LATE_MS = 20000;
const DAY_MS = 24 * 60 * 60 * 1000;
const hex = bytes => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');

const codeOf = (fp, creds) => encodeInfo({ type: 'offer', ...creds, fpAlg: 'sha-256', fp, cands: [] }, 'offer');
/** Is this code from such a link? It says who made it, but not where that one is. */
export const isInvitation = info => info.type === 'offer' && info.cands.length === 0;

export class Invitations {
  #list = [];                    // [{ secret, until, by }], `by` being who has used it, in hex
  #late = [];                    // likewise, for codes that were on screen, and for devices that we expect back
  #store;
  #tab;

  /** `store`: where to keep them, such as localStorage. Without one they are gone with the page. `tab`: likewise for the other two. */
  constructor(store = null, tab = null) {
    this.#store = store;
    this.#tab = tab;
    const saved = (where, key) => { try { return JSON.parse(where?.getItem(key) ?? '[]').filter(i => typeof i?.secret === 'string'); } catch { return []; } };
    this.#list = saved(store, KEY);
    this.#late = saved(tab, LATE_KEY);
  }

  /** Those that are still good. */
  get list() { return [...this.#sent, ...this.#late.filter(i => i.until > Date.now())]; }
  get #sent() { return this.#list.filter(i => i.until > Date.now()); }

  /**
   * Someone has got in with the code that was on screen until now. Others may have scanned it at the same time, all those around a table, say.
   * They should get in, too. So it's good for a moment longer.
   */
  linger(secret) { this.#keepLate([...this.#late.filter(i => i.secret !== secret), { secret, until: Date.now() + LATE_MS, late: true }]); }

  /**
   * We're connected to the one with the fingerprint `by`, and that will be interrupted if one of us changes to another network. Returns a code
   * with which it can come back to us, the one with `fp`, as long as this page is there. Nobody else can use it. If it has one already, the
   * secret in it stays the same, so there's never a moment when it has none that is good.
   */
  expect(by, fp) {
    const had = this.#late.find(i => i.by === hex(by) && i.until > Date.now()), { pwd, ufrag } = freshCreds(), secret = had?.secret ?? pwd;
    this.#keepLate([...this.#late.filter(i => i.by !== hex(by)), { secret, until: Date.now() + DAY_MS, by: hex(by), late: true }]);
    return codeOf(fp, { ufrag, pwd: secret });
  }
  /** We don't expect it any more. */
  unexpect(by) { this.#keepLate(this.#late.filter(i => i.by !== hex(by))); }

  /** A new one, from the device with this fingerprint. Returns the code for its link. */
  make(fp) {
    const creds = freshCreds();
    this.#save([{ secret: creds.pwd, until: Date.now() + WEEK_MS, by: null }, ...this.#sent].slice(0, MOST));
    return codeOf(fp, creds);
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
  clear() { this.#keepLate([]); this.#save([]); }

  #keepLate(list) {
    this.#late = list.filter(i => i.until > Date.now());
    try { this.#tab?.setItem(LATE_KEY, JSON.stringify(this.#late)); } catch { /* this page only */ }
  }
  #save(list) {
    this.#list = list;
    try { this.#store?.setItem(KEY, JSON.stringify(list)); } catch { /* this page only */ }
  }
}
