// A group: this device's links to others, and how they grow into links between everyone.
//
// One rule: every member tells its links who else it is linked to, whenever that changes. Two
// devices that hear of each other this way and aren't linked connect directly, passing the usual
// codes through whoever told them; the one with the larger fingerprint starts. Joining, two groups
// becoming one, and repairing a lost link all follow from that. Nobody is in charge, and nobody is
// needed once the links exist.
//
// A hub is the exception that makes it simpler: its code always works, so whoever hears of a hub
// uses its code as if they had scanned it.
//
// Members vouch for those they introduce: a code that arrives through a member must carry the
// fingerprint the member named, but it is that member's word that this device belongs here.
//
// The class doesn't know about browsers. A link is { fp, channel, close() } plus what we learn about
// it; `connect` makes sessions for new links, and a hub that only introduces others leaves it out.
//
// Messages: members { members: [{ fp, name, hub, code }] }, signal { to, from, id, code | gone },
// bye { closing, only }: goodbye, on purpose or only because the page is closing; to you only, or to everyone
//
// Events: join { link }, leave { link, reason, bye }, state { link }, message { link, msg }

import { decode } from '../codec/sdp-codec-v3.js';
import { codeToText, textToCode } from '../codec/text.js';
import { decodeMessage, encodeMessage } from '../net/protocol.js';

export const MAX_MEMBERS = 8;      // everyone links to everyone, so links grow with the square
const CALL_MS = 12000;             // how long an introduction may take
const RETRY_MS = 1500;             // doubled every time
const MAX_TRIES = 5;
const LEFT_MS = 4000;              // someone said goodbye: others may list them a little longer
const BYE_MS = 150;                // for our goodbye to get out before the connection closes
const HELLO_MS = 1000;             // tell others about someone who hasn't said who they are
const MAX_LISTED = 32;

export const toHex = bytes => [...bytes].map(b => b.toString(16).padStart(2, '0')).join('');
const isId = s => typeof s === 'string' && /^[0-9a-f]{64}$/.test(s);
export const cleanName = s => String(s ?? '').replace(/[^\w .'-]/g, '').trim().slice(0, 30) || 'Device';

/** A code as text whose fingerprint is `id`, or null. */
export function codeOf(text, id) {
  try {
    const code = textToCode(text);
    return toHex(decode(code).fp) === id ? code : null;
  } catch {
    return null;
  }
}

export class Group extends EventTarget {
  #links = new Map();      // id (fingerprint as hex) -> link
  #calls = new Map();      // id -> { session, nonce, timer }
  #tries = new Map();      // id -> { count, after }
  #left = new Map();       // id -> until when to ignore others mentioning it. Infinity: until one scans the other again
  #connect;
  #enabled;
  #timer = null;
  #closed = false;

  /**
   * @param {object} o
   * @param {Uint8Array} o.fp     our fingerprint
   * @param {boolean} [o.enabled] false: plain links, nobody is told about anybody
   * @param {Iterable<string>} [o.without]  ids of those we don't want to be introduced to
   * @param {(o: { knock: boolean }) => PairingSession} [o.connect]
   */
  constructor({ fp, enabled = true, without = [], connect = null }) {
    super();
    this.id = toHex(fp);
    for (const id of without) this.#left.set(id, Infinity);
    this.#enabled = enabled;
    this.#connect = connect;
  }

  get enabled() { return this.#enabled; }
  get links() { return [...this.#links.values()]; }
  get size() { return this.#links.size; }
  get full() { return this.size >= MAX_MEMBERS - 1; }
  /** A hub among us whose code can be shown instead of our own. */
  get hub() { return this.links.find(l => l.hub && l.code) ?? null; }

  /**
   * Take in an open connection. `via`: the member who introduced it; `byCode`: we used a code of
   * its own, so we know its fingerprint first-hand.
   */
  add({ fp, channel, close, pc = null, session = null, early = [], via = null, byCode = false }) {
    const id = toHex(fp);
    const link = { id, fp, channel, close, pc, session, via, byCode, name: 'Device', hub: false, can: [], has: [], code: null, members: [], known: false };
    const old = this.#links.get(id);
    this.#links.set(id, link);        // first, so that closing the old one isn't taken for leaving
    old?.close();
    this.#cancel(id, session);
    this.#tries.delete(id);
    this.#left.delete(id);
    channel.addEventListener('message', e => this.#receive(link, e.data));
    this.#emit('join', { link, again: !!old });
    this.#tell();
    setTimeout(() => { if (!link.known) this.describe(link, {}); }, HELLO_MS);
    queueMicrotask(() => early.forEach(data => this.#receive(link, data)));
    return link;
  }

  /** Add what a PairingSession has connected, and follow it from there. */
  addSession(session, { channel, pc, early }, { via = null } = {}) {
    const byCode = !via && !session.met && session.role === 'answerer';
    const link = this.add({ fp: session.peerFingerprint, channel, pc, session, early, via, byCode, close: () => session.close() });
    session.addEventListener('closed', e => this.remove(link, e.detail.reason));
    session.addEventListener('phase', () => { if (this.#links.get(link.id) === link) this.#emit('state', { link }); });
    return link;
  }

  /** What we've learnt about a member. Others hear about it from us. */
  describe(link, facts) {
    if (this.#links.get(link.id) !== link) return;
    Object.assign(link, facts, { known: true });
    this.#emit('state', { link });
    this.#tell();
  }

  /** `bye`: did they leave on purpose? */
  remove(link, reason = 'gone', bye = false) {
    if (this.#links.get(link.id) !== link) return;
    this.#links.delete(link.id);
    link.close();
    this.#emit('leave', { link, reason, bye });
    this.#tell();
    this.#reconcile();
  }

  /** Say goodbye to this one, and stay with the others. */
  drop(link) {
    if (this.#links.get(link.id) !== link) return;
    this.send({ type: 'bye', only: true }, [link]);
    this.#left.set(link.id, Infinity);
    const { close } = link;
    link.close = () => setTimeout(close, BYE_MS);
    this.remove(link, 'you disconnected');
  }

  send(msg, to = this.links) {
    const data = encodeMessage(msg);
    let sent = 0;
    for (const { channel } of to) {
      if (channel.readyState !== 'open') continue;
      try { channel.send(data); sent++; } catch (err) { console.warn('Failed to send message:', err); }
    }
    return sent;
  }

  /** Say goodbye and close everything. The group is done after this. */
  leave() {
    this.#closed = true;
    clearTimeout(this.#timer);
    this.send({ type: 'bye' });
    for (const id of [...this.#calls.keys()]) this.#cancel(id);
    const links = this.links;
    this.#links.clear();
    if (links.length) setTimeout(() => links.forEach(l => l.close()), BYE_MS);
  }

  // ---------- internals ----------

  #emit(type, detail) { this.dispatchEvent(new CustomEvent(type, { detail })); }

  #tell() {
    if (!this.#enabled || this.#closed) return;
    // Not before they've said hello: whether someone is a hub decides how to reach it. And there are some that can't be
    // introduced to anyone (`joins`).
    const about = this.links.filter(l => l.known && l.joins !== false).map(l => ({ fp: l.id, name: l.name, ...(l.hub && l.code && { hub: true, code: codeToText(l.code) }) }));
    for (const link of this.links) this.send({ type: 'members', members: about.filter(m => m.fp !== link.id) }, [link]);
  }

  #receive(link, data) {
    if (this.#closed || this.#links.get(link.id) !== link) return;
    const msg = decodeMessage(data);
    if (!msg) return;
    if (this.#enabled && msg.type === 'members') this.#onMembers(link, msg);
    else if (this.#enabled && msg.type === 'signal') this.#onSignal(link, msg).catch(err => console.warn('Introduction failed:', err));
    else if (msg.type === 'bye') {
      this.#left.set(link.id, msg.only === true ? Infinity : Date.now() + LEFT_MS);
      this.remove(link, 'the other device disconnected', msg.closing !== true);
    } else this.#emit('message', { link, msg });
  }

  #onMembers(link, { members }) {
    if (!Array.isArray(members)) return;
    link.members = members.slice(0, MAX_LISTED).filter(m => isId(m?.fp) && m.fp !== this.id && m.fp !== link.id)
      .map(m => ({ id: m.fp, name: cleanName(m.name), code: m.hub === true ? codeOf(m.code, m.fp) : null }));
    this.#emit('state', { link });
    this.#reconcile();
  }

  // Connect to whoever we've heard of and aren't linked to, if it's up to us.
  #reconcile() {
    if (!this.#enabled || this.#closed || !this.#connect) return;
    clearTimeout(this.#timer);
    const now = Date.now();
    let next = Infinity;
    const heard = new Map();
    for (const link of this.links) for (const m of link.members) heard.set(m.id, [...heard.get(m.id) ?? [], { link, code: m.code }]);
    for (const id of this.#calls.keys()) if (!heard.has(id)) this.#cancel(id);
    for (const [id, from] of heard) {
      if (this.#links.has(id) || this.#calls.has(id) || this.full) continue;
      const { count = 0, after = 0 } = this.#tries.get(id) ?? {};
      const wait = Math.max(after, this.#left.get(id) ?? 0);
      if (wait > now) { next = Math.min(next, wait); continue; }
      const { link, code } = from[count % from.length];   // another introducer every time
      if (count >= MAX_TRIES || (!code && this.id < id)) continue;
      this.#tries.set(id, { count: count + 1, after: now + RETRY_MS * 2 ** count });
      this.#call(id, link, code).catch(err => { console.warn('Could not reach a member:', err); this.#cancel(id); this.#later(); });
    }
    if (next < Infinity) this.#timer = setTimeout(() => this.#reconcile(), next - now + 20);
  }

  #later() { clearTimeout(this.#timer); this.#timer = setTimeout(() => this.#reconcile(), RETRY_MS); }

  #cancel(id, except = null) {
    const call = this.#calls.get(id);
    if (!call) return;
    this.#calls.delete(id);
    clearTimeout(call.timer);
    if (call.session !== except) call.session.close();
  }

  // A session for a link to `id`, kept until it connects or time is up.
  #expect(id, via, knock) {
    this.#cancel(id);
    const session = this.#connect({ knock });
    const call = { session, nonce: null, timer: setTimeout(() => failed('it took too long'), CALL_MS) };
    const failed = reason => {
      if (this.#calls.get(id) !== call) return;
      console.log(`No link to a member yet: ${reason}`);
      this.#cancel(id);
      this.#later();
    };
    this.#calls.set(id, call);
    session.addEventListener('retry', e => failed(e.detail.reason));
    session.addEventListener('open', e => {
      if (this.#calls.get(id) !== call || toHex(session.peerFingerprint) !== id) return session.close();
      this.addSession(session, e.detail, { via });
    });
    return call;
  }

  async #call(id, via, code) {
    if (code) {   // a hub: its code always works
      const { session } = this.#expect(id, null, true);
      const { result, error } = await session.start(code);
      if (result !== 'answered') throw error ?? new Error(result);
      return;
    }
    const call = this.#expect(id, via, false);
    call.nonce = Math.random().toString(36).slice(2);
    await call.session.start();
    if (this.#calls.get(id) === call) this.send({ type: 'signal', to: id, from: this.id, id: call.nonce, code: codeToText(call.session.code) }, [via]);
  }

  async #onSignal(link, { to, from, id: nonce, code, gone }) {
    if (!isId(to) || !isId(from) || typeof nonce !== 'string' || nonce.length > 40) return;
    if (to !== this.id) {
      // Pass it on, but only for the one who sent it.
      if (from !== link.id) return;
      const target = this.#links.get(to);
      if (target) this.send({ type: 'signal', to, from, id: nonce, code, gone }, [target]);
      else this.send({ type: 'signal', to: from, from: to, id: nonce, gone: true }, [link]);
      return;
    }
    const call = this.#calls.get(from);
    if (gone) {
      if (call?.nonce === nonce) { this.#cancel(from); this.#later(); }
      return;
    }
    const bytes = codeOf(code, from);
    if (!bytes) return;
    const refuse = () => this.send({ type: 'signal', to: from, from: this.id, id: nonce, gone: true }, [link]);
    if (!this.#connect || this.#left.get(from) === Infinity) return refuse();
    if (decode(bytes).type === 'answer') {
      if (call?.nonce === nonce) await call.session.accept(bytes);
      return;
    }
    // They call only if they have no link to us. If we think we have one, it's a dead one.
    if (this.full && !this.#links.has(from)) return refuse();
    const mine = this.#expect(from, link, false);
    const { result } = await mine.session.start(bytes);
    if (result === 'answered' && this.#calls.get(from) === mine) {
      this.send({ type: 'signal', to: from, from: this.id, id: nonce, code: codeToText(mine.session.code) }, [link]);
    }
  }
}
