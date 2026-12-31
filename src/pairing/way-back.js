// Back after changing to another network. Two that are connected only through a relay may be told to change to another Wi-Fi, and that ends the
// connection. So one of them gets a code for that, like the one in a link (invitations.js), and with it they find each other again. It goes on trying
// for minutes, and if its page is loaded again meanwhile, that one goes on.
//
// (It takes a moment to find out whether there's a relay in between, and we may lose them before that.)
//
// Messages: way { back }: a code to come back with

import { decode } from '../codec/sdp-codec-v3.js';
import { codeToText, textToCode } from '../codec/text.js';
import { cleanName, toHex } from '../group/group.js';
import { isInvitation } from './invitations.js';

const KEY = 'back';
const TRY_MS = 10 * 60 * 1000, LOST_MS = 1500, AGAIN_MS = 5000;

export const isInterrupted = link => link.session?.phase === 'interrupted';

export class WayBack {
  #on;
  #tab;
  #now = null;                   // { id, session, timer } while we're on our way

  /**
   * `tab`: what this tab keeps (../storage.js). And what it needs from whoever is in charge: `mail()`: can we write to each other? `rest()`: does nobody want that now?
   * `links()`: who is here. `me()`: our id. `expect(link)`: a code with which that one can come back to us, or null. `unexpect(link)`. `send(msg, link)`. `session()`: a new
   * PairingSession, without a camera. `take(session, detail)`: we're there.
   */
  constructor({ tab, ...on }) {
    this.#tab = tab;
    this.#on = on;
  }

  /** To whom we're on our way, by id. */
  get to() { return this.#now?.id ?? null; }
  /** Whom we should go back to, as long as it's worth trying: { id, name, back, until } or null. */
  get saved() {
    const { id, name, back, until } = this.#tab.read(KEY) ?? {};
    try { return until > Date.now() ? { id, name: cleanName(name), back: textToCode(back), until } : null; } catch { return null; }
  }
  /** If we lose this one, does one of us know how to come back? */
  has(link) { return link.way?.relayed !== false && this.#on.mail() && !!(link.back || link.arranged); }

  #save(link) { this.#tab.write(KEY, link && { id: link.id, name: link.name, back: codeToText(link.back), until: Date.now() + TRY_MS }); }
  #present(id) { return this.#on.links().some(l => l.id === id && !isInterrupted(l)); }

  /** This page is going away, or somewhere where it may be thrown away: the minutes begin now. */
  keep() {
    const link = this.#on.links().find(l => l.back && this.has(l));
    if (link) this.#save(link);
  }
  /** We were on our way back to someone, or connected to them, when something else came first. */
  goOn() {
    const to = this.saved;
    if (to && !this.#present(to.id)) this.go(to, to.until);
  }

  /** There's only a relay in between. One of the two gives the other one a code. (Before 4.9 it wouldn't know what that is.) */
  arrange(link) {
    if (link.arranged || !link.asks || !this.#on.mail() || this.#on.me() < link.id) return;
    const code = this.#on.expect(link);
    if (!code) return;
    link.arranged = true;
    this.#on.send({ type: 'way', back: codeToText(code) }, link);
  }
  receive(link, text) {
    try {
      const code = textToCode(text), info = decode(code);
      if (!isInvitation(info) || toHex(info.fp) !== link.id) return;
      link.back = code;
      if (this.has(link)) this.#save(link);
    } catch { /* it isn't one */ }
  }
  /** A new connection to `link`, which may be the one we've been after. What we know is still good. */
  joined(link) {
    const { id, back } = this.saved ?? {};
    link.back = id === link.id ? back : null;
    if (this.to === link.id) this.stop();        // we've met in another way
  }
  /** There's a direct way now, and from here on they know each other. Or it's over. */
  end(link) {
    if (link.arranged) this.#on.unexpect(link);
    if (this.saved?.id === link.id) this.#save(null);
    Object.assign(link, { arranged: false, back: null });
  }
  /** We don't go anywhere any more. */
  forget() {
    this.#save(null);
    this.stop();
  }

  /** It's gone. Returns whether one of us comes back. */
  lost(link) {
    if (!this.has(link)) return false;
    if (link.back) {
      this.#save(link);
      this.go(link);
    }
    return true;
  }
  /** Something about its connection has changed. If it's interrupted, that may be a moment's silence only. */
  look(link) {
    if (!link.back || !this.has(link) || !isInterrupted(link)) return void (this.to === link.id && !isInterrupted(link) && this.stop());
    setTimeout(() => { if (this.#on.links().includes(link) && isInterrupted(link)) this.go(link); }, LOST_MS);
  }

  stop(close = true) {
    if (!this.#now) return;
    clearTimeout(this.#now.timer);
    if (close) this.#now.session.close();
    this.#now = null;
  }
  go({ id, name, back }, until = Date.now() + TRY_MS) {
    if (!back || !this.#on.mail() || this.#on.rest() || this.to === id || Date.now() > until) return;
    this.stop();
    console.log(`On our way back to ${name}`);
    const s = this.#on.session(), mine = fn => e => { if (this.#now?.session === s) fn(e); };
    this.#now = { id, session: s, timer: setTimeout(() => this.stop(), until - Date.now()) };
    s.addEventListener('open', mine(e => { this.stop(false); this.#on.take(s, e.detail); }));
    s.addEventListener('gone', mine(() => { this.stop(); this.#save(null); }));
    s.addEventListener('trouble', mine(() => { this.stop(); setTimeout(() => { if (!this.#present(id)) this.go({ id, name, back }, until); }, AGAIN_MS); }));
    s.start(back).catch(err => console.warn('No way back:', err));
  }
}
