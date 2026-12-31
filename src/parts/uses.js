// What connected devices are using of each other. One asks for a part (catalogue.js), someone has to allow it on
// the other, and then orders, readings, sound and pictures go back and forth until either of them ends it.
//
// Messages, all with an `id` that the one who asks makes up:
//
//   use         { part }          may I?
//   use-ok      { can }           yes, it's running. `can`: what is special about this one
//   use-no      { why }           refused, silent, busy, missing, blocked or failed
//   use-do      { … }             an order for the part: light on, buzz, say this (drivers.js)
//   use-data    { … }             a reading from it, or { can }, or { asked }: someone has the question on screen,
//                                 or { away }: that phone is asleep or elsewhere
//   use-file    { no, of, … }     a piece of a file (parcel.js), both ways: an order or a reading of any size
//   use-media   { sdp } | { ice } both ways, to set up sound and picture (media.js)
//   use-end     { why }           both ways
//
// Being allowed lasts until the two disconnect, or until whoever lends it presses Stop.

import { PARTS, isPart } from './catalogue.js';
import { MediaLink } from './media.js';
import { Unpacker, sendParcel } from './parcel.js';

const ASK_MS = 60000;            // how long someone has to answer
const GRACE_MS = 30000;          // and how much longer the other side waits: the browser there may ask, too
const PATIENCE = { refused: 3, asked: 10 };   // after so many in a row nobody is asked again, even if they took some back
const PATIENCE_MS = 60000;       // until there has been peace for so long
const MOST = 20;                 // uses by one device at a time. More than there are parts, so nobody needs them
const WHY = ['refused', 'silent', 'busy', 'missing', 'blocked', 'failed'];

const isId = id => typeof id === 'string' && id.length > 0 && id.length <= 40;
const makeId = () => Array.from(crypto.getRandomValues(new Uint8Array(9)), b => b.toString(36).padStart(2, '0')).join('');

/** Why a browser didn't start something, as the other side should hear it. */
export const reasonFor = err => ({ NotAllowedError: 'blocked', SecurityError: 'blocked', NotFoundError: 'missing', OverconstrainedError: 'missing', NotSupportedError: 'missing' }[err?.name] ?? 'failed');

/** One device using one part of another. Events: change, data { detail }, stream. */
export class Use extends EventTarget {
  state = 'asking';              // then 'live', and in the end 'ended'
  /** Once ended: one of WHY, 'done', 'stopped' by whoever lends it, or 'gone' with the connection. */
  why = null;
  can = {};
  stream = null;                 // what we get to hear or see
  away = false;
  asked = false;                 // someone there has the question on screen
  /** On the device that lends: what its driver gave. */
  driver = null;
  media = null;
  over = new AbortController();
  unpacker = new Unpacker();
  sending = Promise.resolve();
  since = performance.now();
  #uses;

  constructor(uses, { id, link, part, lent }) {
    super();
    this.#uses = uses;
    Object.assign(this, { id, link, part, lent });
  }

  /** Tell the part to do something. */
  act(order) { return this.state === 'live' && this.#uses.tell(this, 'use-do', order); }
  /** The same with a file, a Blob. Resolves to whether it went out. */
  hand(file, order = {}) { return this.#uses.sendFile(this, file, order); }
  /** Have them hear or see this MediaStream. Once: what it holds can change, not which one it is. */
  play(stream) { if (this.state === 'live') this.#uses.mediaFor(this).send(stream); }
  end(why) { this.#uses.end(this, why); }
  emit(type, detail) { this.dispatchEvent(new CustomEvent(type, { detail })); }
}

/** Events: change. */
export class Uses extends EventTarget {
  #o;
  #all = new Map();              // link id and use id -> Use
  #allowed = new Set();          // link id and part
  #trusted = new Map();          // link id -> link, for those who may use everything
  #tried = new Map();            // link id -> { refused, asked, at } since the last time they were allowed something
  #question = Promise.resolve(); // one at a time
  #away = false;

  /**
   * @param {object} o
   * @param {(msg, link) => boolean} o.send
   * @param {(o: { link, part, start, signal }) => Promise<string | null>} o.confirm  asks the person here.
   *   Resolves to 'part', 'everything' or null for no. It has to call start() right in the tap that allows it,
   *   since browsers want a tap for some things. When `signal` aborts, nobody needs the answer any more.
   * @param {Record<string, Function>} o.drivers  the parts this device can lend (drivers.js)
   * @param {(link) => object} [o.media]  options for sound and picture with that device (media.js)
   */
  constructor({ send, confirm, drivers, media = () => ({}) }) {
    super();
    this.#o = { send, confirm, drivers, media };
  }

  /** What others are using here. */
  get lent() { return [...this.#all.values()].filter(u => u.lent && u.state === 'live'); }
  /** Who may use everything here without asking. */
  get trusted() { return [...this.#trusted.values()]; }

  /** Ask `link` for one of its parts. */
  ask(link, part) {
    const use = this.#add({ id: makeId(), link, part, lent: false });
    use.timer = setTimeout(() => this.end(use, 'silent'), ASK_MS + GRACE_MS);
    if (!this.tell(use, 'use', { part })) queueMicrotask(() => this.#finish(use, 'gone'));
    return use;
  }

  /** Is this message about a report? That may go over a connection that is good for nothing else (../access/gate.js). */
  isReport(link, { type, id, part }) {
    return type === 'use' ? part === 'report' : /^use-/.test(type) && this.#all.get(`${link.id} ${id}`)?.part === 'report';
  }

  /** A message from `link`. Returns whether it was one of ours. */
  receive(link, msg) {
    if (!/^use(-(ok|no|do|data|file|media|end))?$/.test(msg.type)) return false;
    const { type, id, ...rest } = msg;
    if (!isId(id)) return true;
    const use = this.#all.get(`${link.id} ${id}`);
    if (type === 'use') {
      if (!use) this.#onAsk(link, id, rest.part).catch(err => console.warn('Lending failed:', err));
    } else if (!use) { /* it's over */
    } else if (type === 'use-end') this.#finish(use, use.lent ? 'done' : WHY.includes(rest.why) ? rest.why : 'stopped');
    else if (type === 'use-media') {
      if (use.state === 'live') this.mediaFor(use).receive(rest);
    } else if (type === 'use-do') {
      if (use.lent && use.state === 'live') this.#act(use, rest);
    } else if (type === 'use-file') {
      const { about, file } = (use.state === 'live' && use.unpacker.add(rest)) || {};
      if (file && use.lent) this.#act(use, { ...about, file });
      else if (file) use.emit('data', { ...about, file });
    } else if (!use.lent) this.#onAnswer(use, type, rest);
    return true;
  }

  /** One after another, or the pieces would get mixed up. */
  sendFile(use, file, about) {
    return use.sending = use.sending.then(() => sendParcel(file, about, {
      send: piece => use.state === 'live' && this.tell(use, 'use-file', piece),
      queued: () => use.link.channel?.bufferedAmount ?? 0,
    })).catch(err => { console.warn(`${use.part}: the file didn't go out:`, err?.message); return false; });
  }

  tell(use, type, fields = {}) { return this.#o.send({ ...fields, type, id: use.id }, use.link); }

  mediaFor(use) {
    return use.media ??= new MediaLink({
      ...this.#o.media(use.link),
      signal: fields => this.tell(use, 'use-media', fields),
      onStream: stream => {
        use.stream = stream;
        use.driver?.hear?.(stream);
        use.emit('stream');
      },
      onState: state => {
        if (state !== 'failed') return;
        console.warn(`${use.part}: sound and picture don't get through`);
        this.end(use, 'failed');
      },
    });
  }

  /** End it, here and there. 'stopped': whoever lends it wants that, so from now on they are asked again. */
  end(use, why = 'done') {
    if (use.state === 'ended') return;
    if (why === 'stopped') {
      this.#allowed.delete(`${use.link.id} ${use.part}`);
      this.distrust(use.link.id);
    }
    this.tell(use, 'use-end', WHY.includes(why) ? { why } : {});
    this.#finish(use, why);
  }

  /** It has to ask for everything again. */
  distrust(id) {
    if (this.#trusted.delete(id)) this.dispatchEvent(new CustomEvent('change'));
  }

  /** The device with this id is gone. */
  drop(id) {
    this.distrust(id);
    for (const use of [...this.#all.values()]) if (use.link.id === id) this.#finish(use, 'gone');
    for (const key of [...this.#allowed]) if (key.startsWith(`${id} `)) this.#allowed.delete(key);
    this.#tried.delete(id);
  }

  /** This page went to the back or came to the front. On phones, cameras and readings stop in between. */
  setAway(away) {
    this.#away = away;
    for (const use of this.#all.values()) {
      if (!use.lent) continue;
      this.tell(use, 'use-data', { away });
      if (!away) Promise.resolve(use.driver?.back?.()).catch(err => this.end(use, reasonFor(err)));
    }
  }

  // ---------- internals ----------

  #add(o) {
    const use = new Use(this, o);
    this.#all.set(`${use.link.id} ${use.id}`, use);
    return use;
  }

  #change(use, state = use.state) {
    use.state = state;
    use.emit('change');
    this.dispatchEvent(new CustomEvent('change'));
  }

  #finish(use, why) {
    if (use.state === 'ended') return;
    if (use.state === 'live' || !use.lent) console.log(`${use.lent ? 'No longer lending' : 'No longer using'} the ${use.part} (${why}), after ${((performance.now() - use.since) / 1000).toFixed(1)} s`);
    clearTimeout(use.timer);
    use.why = why;
    use.media?.close();
    try { use.driver?.stop?.(); } catch (err) { console.warn(`${use.part} did not stop:`, err); }
    this.#all.delete(`${use.link.id} ${use.id}`);
    this.#change(use, 'ended');
    use.over.abort();
  }

  #onAnswer(use, type, { can, why, away, asked, ...reading }) {
    if (type === 'use-no') return this.#finish(use, WHY.includes(why) ? why : 'failed');
    if (can && typeof can === 'object') use.can = can;
    if (type === 'use-ok' && use.state === 'asking') {
      clearTimeout(use.timer);
      console.log(`Using the ${use.part} of ${use.link.name}, ${((performance.now() - use.since) / 1000).toFixed(1)} s after asking`);
      this.#change(use, 'live');
    } else if (type === 'use-data') {
      if (typeof away === 'boolean') use.away = away;
      if (asked === true) use.asked = true;
      if (can || asked || typeof away === 'boolean') this.#change(use);
      else if (use.state === 'live') use.emit('data', reading);
    }
  }

  async #act(use, order) {
    try { await use.driver.act?.(order); } catch (err) { console.warn(`${use.part}:`, err?.name, err?.message); }
  }

  /** What is in use of the hardware that this part needs, if only one can use that. */
  #rivals(part) {
    const { takes } = PARTS[part];
    return takes ? this.lent.filter(u => PARTS[u.part].takes === takes) : [];
  }

  async #onAsk(link, id, part) {
    const no = why => this.#o.send({ type: 'use-no', id, why }, link);
    if (!isPart(part) || !this.#o.drivers[part]) return no('missing');
    if ([...this.#all.values()].filter(u => u.link.id === link.id).length >= MOST) return no('busy');
    const use = this.#add({ id, link, part, lent: true });
    const refuse = why => { if (use.state !== 'ended') { no(why); this.#finish(use, why); } };

    if (this.#rivals(part).some(u => u.link.id !== link.id)) return refuse('busy');
    if (this.#trusted.has(link.id) || this.#allowed.has(`${link.id} ${part}`)) {
      // The browser may want a tap for this one. Then someone has to be asked after all.
      const why = await this.#start(use);
      if (why !== 'blocked' || use.state === 'ended') return why && refuse(why);
    }
    let tried = this.#tried.get(link.id);
    if (!tried || Date.now() - tried.at > PATIENCE_MS) this.#tried.set(link.id, tried = { refused: 0, asked: 0 });
    if (tried.refused >= PATIENCE.refused || tried.asked >= PATIENCE.asked) return refuse('refused');
    tried.asked++;
    tried.at = Date.now();

    this.tell(use, 'use-data', { asked: true, ...(this.#away && { away: true }) });
    use.timer = setTimeout(() => refuse('silent'), ASK_MS);
    const start = () => this.#start(use).then(why => why && refuse(why));
    const asked = this.#question.then(() => use.state !== 'ended' && this.#o.confirm({ link, part, start, signal: use.over.signal }));
    this.#question = asked.catch(() => {});
    const answer = await asked;
    if (answer) {
      this.#tried.delete(link.id);
      if (answer === 'everything') {
        this.#trusted.set(link.id, link);
        this.dispatchEvent(new CustomEvent('change'));
      } else this.#allowed.add(`${link.id} ${part}`);
    } else if (use.state !== 'ended') {
      tried.refused++;
      tried.at = Date.now();
      refuse('refused');
    }
  }

  // Runs in the tap that allows it, so the driver has to start before anything is waited for. Resolves to why it
  // didn't, if so.
  async #start(use) {
    const { link, part } = use, since = performance.now();
    for (const other of this.#rivals(part)) {
      if (other.link.id !== link.id) return 'busy';
      this.end(other);           // they have gone on to something else
    }
    clearTimeout(use.timer);
    try {
      const driver = await this.#o.drivers[part]({
        data: reading => { if (use.state === 'live') this.tell(use, 'use-data', reading); },
        hand: (file, reading) => this.sendFile(use, file, reading),
        replace: track => use.media?.replace(track),
        stop: why => this.end(use, why),
      });
      if (use.state === 'ended') return void driver.stop?.();
      use.driver = driver;
      this.tell(use, 'use-ok', { can: driver.can ?? {} });
      console.log(`Lending the ${part} to ${link.name}. It took ${Math.round(performance.now() - since)} ms to start`);
      this.#change(use, 'live');
      if (driver.stream) this.mediaFor(use).send(driver.stream);
    } catch (err) {
      console.warn(`This device's ${part} did not start:`, err?.name, err?.message);
      return reasonFor(err);
    }
  }
}
