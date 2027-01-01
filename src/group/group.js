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
// A link may be `apart`: it's still at the door (../access/gate.js), or it's a guest who is here for this device only. Then nobody
// hears of it, and it hears of nobody.
//
// The class doesn't know about browsers. A link is { fp, channel, close() } plus what we learn about
// it; `connect` makes sessions for new links, and a hub that only introduces others leaves it out.
//
// A link can also move to a better connection (goDirect): the two introduce themselves to each other over the one they
// have, and carry on over the new one. Nothing gets lost, and nothing overtakes anything.
//
// Messages: members { members: [{ fp, name, hub, code, far }] }, signal { to, from, id, code | gone, direct },
// moved {}: the last one over this connection, the rest comes over the new one
// bye { closing, only }: goodbye, on purpose or only because the page is closing; to you only, or to everyone
//
// Events: join { link, again, old }: if `again`, it takes the place of `old`, another one to the same device,
// leave { link, reason, bye }, state { link }, message { link, msg }, moved { link },
// looking { link, session }: we're looking for a direct way,
// missed { link, session, reason }: there was none. Look at `session` right then, before it's closed

import { decode } from '../codec/sdp-codec-v3.js';
import { codeToText, textToCode } from '../codec/text.js';
import { decodeMessage, encodeMessage } from '../net/protocol.js';

export const MAX_MEMBERS = 8;      // everyone links to everyone, so links grow with the square
const CALL_MS = 12000;             // how long an introduction may take
const DIRECT_MS = 5000;            // and how long to look for a direct way
const PATIENT_MS = 8000;           // the same for a slow device. Not at first, since somebody wants to know why there's none
const MOVING_MS = 3000;            // when to stop waiting for what may still come the old way
const MOVED_MS = 2000;             // how long our own last words may take
const RETRY_MS = 1500;             // doubled every time
const MAX_TRIES = 5;
const LEFT_MS = 4000;              // someone said goodbye: others may list them a little longer
const BYE_MS = 150;                // for our goodbye to get out before the connection closes
/** Why somebody left, if we've said goodbye to them. */
export const LET_GO = 'you disconnected';
const HELLO_MS = 1000;             // tell others about someone who hasn't said who they are
const MAX_LISTED = 32;

export const toHex = bytes => [...bytes].map(b => b.toString(16).padStart(2, '0')).join('');
const isId = s => typeof s === 'string' && /^[0-9a-f]{64}$/.test(s);
export const cleanName = s => [...String(s ?? '').replace(/[^\p{L}\p{M}\p{N}_ .'-]/gu, '').trim()].slice(0, 30).join('') || 'Device';

// May this one be somewhere else? What we know of the way to it is ways.js's business. Then others need an address of it
// that is good from outside, too.
const isFar = link => !!(link.way?.outside || link.way?.relayed);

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
  #max;
  #make;
  #timer = null;
  #closed = false;

  /**
   * @param {object} o
   * @param {Uint8Array} o.fp     our fingerprint
   * @param {boolean} [o.enabled] false: plain links, nobody is told about anybody
   * @param {Iterable<string>} [o.without]  ids of those we don't want to be introduced to
   * @param {(o: { knock: boolean, direct: boolean, far: boolean }) => PairingSession} [o.connect]  `direct`: without a relay.
   *   `far`: to someone who may be somewhere else
   * @param {number} [o.max]      how many there may be, with us
   * @param {(facts: object) => object} [o.make]  what a link is made from these facts, if it's to be more than that
   */
  constructor({ fp, enabled = true, without = [], connect = null, max = MAX_MEMBERS, make = facts => facts }) {
    super();
    this.id = toHex(fp);
    for (const id of without) this.#left.set(id, Infinity);
    this.#enabled = enabled;
    this.#connect = connect;
    this.#max = max;
    this.#make = make;
  }

  get enabled() { return this.#enabled; }
  get links() { return [...this.#links.values()]; }
  get size() { return this.#links.size; }
  get full() { return this.size >= this.#max - 1; }
  /** A hub among us whose code can be shown instead of our own. */
  get hub() { return this.links.find(l => l.hub && l.code) ?? null; }

  /**
   * Take in an open connection. `via`: the member who introduced it; `byCode`: we used a code of
   * its own, so we know its fingerprint first-hand.
   */
  add({ fp, channel, close, pc = null, session = null, early = [], via = null, byCode = false }) {
    const id = toHex(fp);
    const link = this.#make({ id, fp, channel, close, pc, session, via, byCode, name: 'Device', hub: false, can: [], has: [], code: null, members: [], known: false, apart: false });
    const old = this.#links.get(id);
    channel.binaryType = 'arraybuffer';
    this.#links.set(id, link);        // first, so that closing the old one isn't taken for leaving
    old?.close();
    this.#cancel(id, session);
    this.#tries.delete(id);
    this.#left.delete(id);
    channel.addEventListener('message', e => this.#receive(link, e.data));
    this.#emit('join', { link, again: !!old, old });
    this.tell();
    setTimeout(() => { if (!link.known) this.describe(link, {}); }, HELLO_MS);
    queueMicrotask(() => early.forEach(data => this.#receive(link, data)));
    return link;
  }

  /** Add what a PairingSession has connected, and follow it from there. */
  addSession(session, { channel, pc, early }, { via = null } = {}) {
    const byCode = !via && !session.met && session.role === 'answerer';
    const link = this.add({ fp: session.peerFingerprint, channel, pc, session, early, via, byCode, close: () => session.close() });
    this.#follow(link, session);
    return link;
  }

  /**
   * Look for a connection to `link` that needs no relay, instead of a try that's going on. It ends in 'moved' or 'missed'.
   * `patient`: take a little longer over it.
   */
  async goDirect(link, { patient = false } = {}) {
    const { id } = link;
    if (this.#closed || !this.#connect || this.#links.get(id) !== link || (this.#calls.has(id) && !this.#calls.get(id).direct)) return;
    const call = this.#expect(id, link, { direct: true, ms: patient ? PATIENT_MS : DIRECT_MS });
    call.nonce = Math.random().toString(36).slice(2);
    await call.session.start();
    if (this.#calls.get(id) === call) this.send({ type: 'signal', to: id, from: this.id, id: call.nonce, direct: true, code: codeToText(call.session.code) }, [link]);
  }

  /** What we've learnt about a member. Others hear about it from us. */
  describe(link, facts) {
    if (this.#links.get(link.id) !== link) return;
    Object.assign(link, facts, { known: true });
    this.#emit('state', { link });
    this.tell();
  }

  /** Does it belong with the others from now on, or doesn't it any more? */
  setApart(link, is) {
    if (link.apart === is) return;
    link.apart = is;
    if (this.#links.get(link.id) !== link) return;
    this.tell();
    this.#reconcile();
  }

  /** `bye`: did they leave on purpose? */
  remove(link, reason = 'gone', bye = false) {
    if (this.#links.get(link.id) !== link) return;
    this.#links.delete(link.id);
    if (this.#calls.get(link.id)?.direct) this.#cancel(link.id);
    link.close();
    this.#emit('leave', { link, reason, bye });
    this.tell();
    this.#reconcile();
  }

  /** Say goodbye to this one, and stay with the others. `reason`: if it isn't somebody here who wants that. Then others may bring it along again later. */
  drop(link, reason = LET_GO) {
    if (this.#links.get(link.id) !== link) return;
    const only = reason === LET_GO;
    this.send({ type: 'bye', ...(only && { only }) }, [link]);
    this.#left.set(link.id, only ? Infinity : Date.now() + LEFT_MS);
    const { close } = link;
    link.close = () => setTimeout(close, BYE_MS);
    this.remove(link, reason);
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

  /** Say goodbye and close everything. The group is done after this. `closing`: not because somebody wants to, so they may come back. */
  leave({ closing = false } = {}) {
    this.#closed = true;
    clearTimeout(this.#timer);
    this.send({ type: 'bye', ...(closing && { closing }) });
    for (const id of [...this.#calls.keys()]) this.#cancel(id);
    const links = this.links;
    this.#links.clear();
    if (links.length) setTimeout(() => links.forEach(l => l.close()), BYE_MS);
  }

  // ---------- internals ----------

  #emit(type, detail) { this.dispatchEvent(new CustomEvent(type, { detail })); }

  // (It may have moved on to another one.)
  #follow(link, session) {
    session.addEventListener('closed', e => { if (link.session === session) this.remove(link, e.detail.reason); });
    session.addEventListener('phase', () => { if (link.session === session && this.#links.get(link.id) === link) this.#emit('state', { link }); });
  }

  // The other side does the same at about the same time. What it sent the old way comes first, up to its "moved".
  #move(link, session, { channel, pc, early }) {
    this.#cancel(link.id, session);
    const old = { channel: link.channel, close: link.close }, waiting = [...early];
    let here = false;
    const arrive = () => {
      if (here) return;
      here = true;
      clearTimeout(timer);
      Object.assign(link, { arrive: null, last: false });
      for (const data of waiting) this.#receive(link, data);
      setTimeout(old.close, MOVED_MS);
    };
    const timer = setTimeout(arrive, MOVING_MS);
    link.arrive = arrive;
    channel.binaryType = 'arraybuffer';
    channel.addEventListener('message', e => { if (here) this.#receive(link, e.data); else waiting.push(e.data); });
    old.channel.addEventListener('close', arrive);
    this.send({ type: 'moved' }, [link]);
    Object.assign(link, { channel, pc, session, close: () => session.close() });
    this.#follow(link, session);
    this.#emit('moved', { link });
    if (link.last) arrive();       // they were quicker, and have said it already
  }

  /** Tell everyone who is here. */
  tell() {
    if (!this.#enabled || this.#closed) return;
    // Not before they've said hello: whether someone is a hub decides how to reach it. And there are some that can't be
    // introduced to anyone (`joins`).
    const together = this.links.filter(l => !l.apart);
    const about = together.filter(l => l.known && l.joins !== false).map(l => ({ fp: l.id, name: l.name, ...(l.hub && l.code && { hub: true, code: codeToText(l.code) }), ...(isFar(l) && { far: true }) }));
    for (const link of together) this.send({ type: 'members', members: about.filter(m => m.fp !== link.id) }, [link]);
  }

  #receive(link, data) {
    if (this.#closed || this.#links.get(link.id) !== link) return;
    const msg = decodeMessage(data);
    if (!msg) return;
    if (msg.type === 'moved') { link.last = true; link.arrive?.(); }
    else if (this.#enabled && msg.type === 'members') this.#onMembers(link, msg);
    else if (this.#enabled && msg.type === 'signal') this.#onSignal(link, msg).catch(err => console.warn('Introduction failed:', err));
    else if (msg.type === 'bye') {
      this.#left.set(link.id, msg.only === true ? Infinity : Date.now() + LEFT_MS);
      this.remove(link, 'the other device disconnected', msg.closing !== true);
    } else this.#emit('message', { link, msg });
  }

  #onMembers(link, { members }) {
    if (!Array.isArray(members)) return;
    link.members = members.slice(0, MAX_LISTED).filter(m => isId(m?.fp) && m.fp !== this.id && m.fp !== link.id)
      .map(m => ({ id: m.fp, name: cleanName(m.name), code: m.hub === true ? codeOf(m.code, m.fp) : null, far: m.far === true }));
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
    for (const link of this.links) if (!link.apart) for (const m of link.members) heard.set(m.id, [...heard.get(m.id) ?? [], { link, code: m.code, far: m.far || isFar(link) }]);
    for (const [id, { direct }] of this.#calls) if (!direct && !heard.has(id)) this.#cancel(id);
    for (const [id, from] of heard) {
      if (this.#links.has(id) || this.#calls.has(id) || this.full) continue;
      const { count = 0, after = 0 } = this.#tries.get(id) ?? {};
      const wait = Math.max(after, this.#left.get(id) ?? 0);
      if (wait > now) { next = Math.min(next, wait); continue; }
      const { link, code, far } = from[count % from.length];   // another introducer every time
      if (count >= MAX_TRIES || (!code && this.id < id)) continue;
      this.#tries.set(id, { count: count + 1, after: now + RETRY_MS * 2 ** count });
      this.#call(id, link, code, far).catch(err => { console.warn('Could not reach a member:', err); this.#cancel(id); this.#later(); });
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

  // A session for a link to `id`, kept until it connects or time is up. `direct`: we have a link, but one through a relay.
  // `far`: it may be somewhere else (isFar).
  #expect(id, via, { knock = false, direct = false, far = false, ms = CALL_MS } = {}) {
    this.#cancel(id);
    const session = this.#connect({ knock, direct, far });
    const call = { session, direct, nonce: null, timer: setTimeout(() => call.failed('it took too long'), ms) };
    call.failed = reason => {
      if (this.#calls.get(id) !== call) return;
      console.log(direct ? `No direct way: ${reason}` : `No link to a member yet: ${reason}`);
      const link = this.#links.get(id);
      if (direct && link) {
        this.send({ type: 'signal', to: id, from: this.id, id: call.nonce, direct, gone: true }, [link]);
        this.#emit('missed', { link, session, reason });
      }
      this.#cancel(id);
      if (!direct) this.#later();
    };
    this.#calls.set(id, call);
    if (direct) this.#emit('looking', { link: this.#links.get(id), session });
    session.addEventListener('retry', e => call.failed(e.detail.reason));
    session.addEventListener('open', e => {
      if (this.#calls.get(id) !== call || toHex(session.peerFingerprint) !== id) return session.close();
      const link = direct && this.#links.get(id);
      if (link) this.#move(link, session, e.detail);
      else this.addSession(session, e.detail, { via });
    });
    return call;
  }

  async #call(id, via, code, far) {
    if (code) {   // a hub: its code always works
      const { session } = this.#expect(id, null, { knock: true });
      const { result, error } = await session.start(code);
      if (result !== 'answered') throw error ?? new Error(result);
      return;
    }
    const call = this.#expect(id, via, { far });
    call.nonce = Math.random().toString(36).slice(2);
    await call.session.start();
    if (this.#calls.get(id) === call) this.send({ type: 'signal', to: id, from: this.id, id: call.nonce, code: codeToText(call.session.code) }, [via]);
  }

  async #onSignal(link, { to, from, id: nonce, code, gone, direct }) {
    if (!isId(to) || !isId(from) || typeof nonce !== 'string' || nonce.length > 40) return;
    if (link.apart && !(direct === true && to === this.id && from === link.id)) return;        // it may only look for a better way to us
    if (to !== this.id) {
      // Pass it on, but only for the one who sent it.
      if (from !== link.id) return;
      const target = this.#links.get(to);
      if (target && !target.apart) this.send({ type: 'signal', to, from, id: nonce, code, gone }, [target]);
      else this.send({ type: 'signal', to: from, from: to, id: nonce, gone: true }, [link]);
      return;
    }
    const call = this.#calls.get(from);
    direct = direct === true && from === link.id;
    if (gone) {
      if (call?.nonce !== nonce) return;
      if (direct) return call.failed('they found none');
      this.#cancel(from);
      return this.#later();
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
    const mine = this.#expect(from, link, { direct, far: isFar(link) });
    if (direct) mine.nonce = nonce;
    const { result } = await mine.session.start(bytes);
    if (result === 'answered' && this.#calls.get(from) === mine) {
      this.send({ type: 'signal', to: from, from: this.id, id: nonce, code: codeToText(mine.session.code), ...(direct && { direct }) }, [link]);
    }
  }
}
