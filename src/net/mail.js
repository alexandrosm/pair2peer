// Letters between two devices that know the same secret, such as the password in a code. That is how they find each other
// when neither can call the other one (../pairing/afar.js). They go through public servers that pass on short messages to
// whoever asks for them, for everybody and for free: MQTT brokers and Nostr relays. What a letter says is encrypted, and
// where it goes follows from the secret, too. So such a server learns the addresses of the two, and that they have
// something to say to each other.
//
// Any of these servers may be slow, picky or gone. So a letter goes through several of them, and the first copy counts. If
// one doesn't pass our own letters back to us, the next in the list takes its place.

import { schnorr } from '@noble/secp256k1';

/** The first ones that work are used. In turns of both kinds, near and far, and by different people. */
export const SERVERS = Object.freeze([
  'wss://broker.hivemq.com:8884/mqtt',    // Frankfurt
  'wss://relay.ditto.pub',                // all over the world, as those of primal, nostr.net and soloco
  'wss://broker.emqx.io:8084/mqtt',       // Dublin
  'wss://nostr.hifish.org',               // Zurich
  'wss://relay.primal.net',
  'wss://test.mosquitto.org:8081/mqtt',   // Roubaix
  'wss://bucket.coracle.social',          // Seattle
  'wss://relay.snort.social',             // Dublin
  'wss://relay.nostr.net',
  'wss://nostr.azzamo.net',               // Warsaw
  'wss://relay.nostr.com',                // Toronto
  'wss://soloco.nl',
  'wss://nostrelay.circum.space',         // Frankfurt
]);

const LINES = 4;                 // how many to use at once
const TEST_MS = [1500, 4000];    // ask again after that long, and give up after so much more, if our own letter doesn't come back
const PING_MS = 40000;           // say something that often, or servers and routers hang up
const ANSWER_MS = 6000;          // no word at all for so long after that: the line is dead
const WAKE_MS = 1500;            // the same where that is likely, as the page was asleep. Calling again is quick
const BAD_MS = [3000, 15000, 60000, 600000];   // when to try one again that was no good
const LINGER_MS = 15000;         // when to hang up if nobody needs the lines any more
const SEEN = 600;                // letters to remember, so that each counts once
const SHORT_MS = 5000;           // a line that hangs up this soon isn't worth calling again right away

const utf8 = new TextEncoder(), hex = bytes => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
const toB64 = bytes => btoa(String.fromCharCode(...bytes)), fromB64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
const random = n => crypto.getRandomValues(new Uint8Array(n));

/** Needs https, or a page on this device. */
export const canMail = () => !!globalThis.crypto?.subtle && !!globalThis.WebSocket;

/** What follows from a secret: where the letters go, and the key to them. */
export async function boxOf(secret) {
  const key = await crypto.subtle.importKey('raw', utf8.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const [where, what] = await Promise.all(['place', 'key'].map(async use => new Uint8Array(await crypto.subtle.sign('HMAC', key, utf8.encode(`pair2peer letters: ${use}`)))));
  return { topic: hex(where.slice(0, 16)), key: await crypto.subtle.importKey('raw', what, 'AES-GCM', false, ['encrypt', 'decrypt']) };
}

const IV = 12, ID = 16;          // the first 16 characters of a letter are its random IV, so they tell it from all others
export async function seal(key, letter) {
  const iv = random(IV);
  return toB64(Uint8Array.of(...iv, ...new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, utf8.encode(JSON.stringify(letter))))));
}
/** The letter, or null if it isn't one for us. */
export async function unseal(key, text) {
  try {
    const bytes = fromB64(text), letter = JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.slice(0, IV) }, key, bytes.slice(IV))));
    return letter && typeof letter === 'object' ? letter : null;
  } catch { return null; }
}

// ---------- the two kinds of servers ----------

// Nostr (github.com/nostr-protocol/nips, 01). Messages of these kinds are passed on and not kept, at least not for long. Each has to be
// signed. That proves nothing to us, so every page makes up a key for it. Servers turn away what is dated a minute
// ago or more, but not what comes from the near future. So with that a clock may be wrong by five minutes.
const EARLY_S = 300;
const kindOf = topic => 20000 + (parseInt(topic.slice(0, 4), 16) % 10000);
let signer = null;
export async function toEvent(topic, content) {
  signer ??= schnorr.keygen();
  const event = { pubkey: hex(signer.publicKey), created_at: Math.floor(Date.now() / 1000) + EARLY_S, kind: kindOf(topic), tags: [['x', topic]], content };
  const id = new Uint8Array(await crypto.subtle.digest('SHA-256', utf8.encode(JSON.stringify([0, ...Object.values(event)]))));
  return { ...event, id: hex(id), sig: hex(await schnorr.signAsync(id, signer.secretKey)) };
}

class Nostr {
  #send; #on; #topics = [];
  constructor(send, on) { this.#send = send; this.#on = on; }
  start() { this.#on.ready(); }
  listen(topics) {
    this.#topics = topics;
    this.#send(JSON.stringify(topics.length ? ['REQ', 'letters', { kinds: [...new Set(topics.map(kindOf))], '#x': topics }] : ['CLOSE', 'letters']));
  }
  async post(letter) { this.#send(JSON.stringify(['EVENT', await letter.event])); }
  ping() { this.listen(this.#topics); }
  read(data) {
    let message;
    try { message = JSON.parse(data); } catch { return; }
    const [type, , event] = message;
    if (type === 'EVENT') this.#on.letter(event?.tags?.find(t => t[0] === 'x')?.[1], event?.content);
    else if (type === 'CLOSED') this.#on.refused(message[2]);
  }
}

// MQTT 3.1.1 (docs.oasis-open.org/mqtt/mqtt/v3.1.1), and only what it takes to pass on letters.
const field = text => { const bytes = utf8.encode(text); return [bytes.length >> 8, bytes.length & 255, ...bytes]; };
export function packet(type, body) {
  const size = [];
  let n = body.length;
  do { size.push((n & 127) | (n > 127 ? 128 : 0)); n >>= 7; } while (n);
  return Uint8Array.of(type, ...size, ...body);
}
/** The first packet in these bytes as { type, body, rest }, or null if there's more to come. */
export function unpack(bytes) {
  let size = 0, at = 1;
  for (let more = 128; more; at++) {
    if (at >= bytes.length) return null;
    size |= (bytes[at] & 127) << (7 * (at - 1));
    more = bytes[at] & 128;
  }
  return bytes.length < at + size ? null : { type: bytes[0] >> 4, body: bytes.subarray(at, at + size), rest: bytes.subarray(at + size) };
}

class Mqtt {
  #send; #on; #topics = []; #count = 0; #bytes = new Uint8Array(0);
  constructor(send, on) { this.#send = send; this.#on = on; }
  start() { this.#send(packet(0x10, [...field('MQTT'), 4, 2, 0, 120, ...field(`p2p${hex(random(8))}`)])); }
  listen(topics) {
    const [more, less] = [[topics, this.#topics], [this.#topics, topics]].map(([a, b]) => a.filter(t => !b.includes(t))), no = () => { this.#count = (this.#count % 65535) + 1; return [this.#count >> 8, this.#count & 255]; };
    this.#topics = topics;
    if (more.length) this.#send(packet(0x82, [...no(), ...more.flatMap(t => [...field(t), 0])]));
    if (less.length) this.#send(packet(0xa2, [...no(), ...less.flatMap(field)]));
  }
  post({ topic, text }) { this.#send(packet(0x30, [...field(topic), ...utf8.encode(text)])); }
  ping() { this.#send(packet(0xc0, [])); }
  read(data) {
    this.#bytes = Uint8Array.of(...this.#bytes, ...new Uint8Array(data));
    for (let next; (next = unpack(this.#bytes));) {
      const { type, body } = next, read = bytes => new TextDecoder().decode(bytes);
      this.#bytes = next.rest;
      if (type === 2) body[1] ? this.#on.refused(`code ${body[1]}`) : this.#on.ready();
      else if (type === 3) { const end = 2 + (body[0] << 8 | body[1]); this.#on.letter(read(body.subarray(2, end)), read(body.subarray(end))); }
    }
  }
}

// ---------- a line to one of them ----------

class Line {
  #ws; #server; #on; #timers = []; #over = false; #ready = false; #asked = false;
  good = false;                  // it has given us a letter
  lost = false;                  // it has gone silent
  heardAt = -Infinity;
  since = performance.now();

  /** `on`: ready(line), letter(line, topic, text), over(line, why). `topics()`: what to listen to. */
  constructor(url, { Socket, on, topics }) {
    this.url = url;
    this.#on = on;
    const send = data => { if (this.#ws.readyState === 1) this.#ws.send(data); };
    this.#server = new (/\/mqtt$/.test(url) ? Mqtt : Nostr)(send, {
      ready: () => { if (this.#ready) return; this.#ready = true; this.listen(topics()); on.ready(this); },
      letter: (topic, text) => { if (typeof topic === 'string' && typeof text === 'string') on.letter(this, topic, text); },
      refused: why => this.close(`it says no (${String(why).slice(0, 80)})`),
    });
    this.#ws = /\/mqtt$/.test(url) ? new Socket(url, 'mqtt') : new Socket(url);
    this.#ws.binaryType = 'arraybuffer';
    this.#ws.onopen = () => this.#server.start();
    this.#ws.onmessage = ({ data }) => { this.heardAt = performance.now(); this.#server.read(data); };
    this.#ws.onclose = () => this.close(this.#ready ? 'it hung up' : 'no answer');
    this.#ws.onerror = () => {};
    this.#later(() => { if (!this.#ready) this.close('no answer'); }, ANSWER_MS * 1.5);
  }

  get ready() { return this.#ready && !this.#over; }
  listen(topics) { if (this.ready) this.#server.listen(topics); }
  post(letter) {
    if (!this.ready) return;
    this.#server.post(letter);
    // Does it give it back to us? What goes out at the same time as our wish to hear it may get lost. So try twice.
    if (this.good || this.#asked) return;
    this.#asked = true;
    this.#later(() => { if (!this.good) { this.#server.ping(); this.#server.post(letter); } }, TEST_MS[0]);
    this.#later(() => { if (!this.good) this.close('it doesn\'t pass letters on'); }, TEST_MS[0] + TEST_MS[1]);
  }
  /** Is it still there? */
  check(ms = ANSWER_MS) {
    if (!this.ready) return;
    const asked = performance.now();
    this.#server.ping();
    this.#later(() => { if (this.heardAt < asked) { this.lost = true; this.close('it doesn\'t answer any more'); } }, ms);
  }
  close(why = null) {
    if (this.#over) return;
    this.#over = true;
    for (const timer of this.#timers) clearTimeout(timer);
    this.#ws.onmessage = this.#ws.onclose = null;
    // A connection that isn't up yet can't be closed quietly: browsers would log that.
    if (this.#ws.readyState === 0) this.#ws.onopen = () => this.#ws.close();
    else this.#ws.close();
    if (why) this.#on.over(this, why);
  }
  #later(fn, ms) { this.#timers.push(setTimeout(fn, ms)); }
}

// ---------- for others to use ----------

/** Letters for one secret, from and to whoever else knows it. */
class Box {
  #mail; #opened; #key; #onLetter; #greeting; #greeted = null; #closed = false; #seen = new Set();
  me = toB64(random(6));         // who we are in our letters
  topic = null;

  constructor(mail, secret, { greeting, onLetter }) {
    this.#mail = mail;
    this.#onLetter = onLetter;
    this.#greeting = greeting;
    this.#opened = boxOf(secret).then(({ topic, key }) => { this.#key = key; if (!this.#closed) this.topic = topic; });
    this.#opened.then(() => { if (!this.#closed) mail.opened(this); });
  }

  async send(letter) {
    await this.#opened;
    if (!this.#closed) this.#mail.post(this.topic, await this.#seal(letter));
  }
  #seal(letter) { return seal(this.#key, { ...letter, from: this.me }); }
  /** Say what everyone else there should know. `line`: only over that one, which is new. Then it's the same letter as before. */
  async greet(line = null) {
    const letter = this.#greeting?.();
    if (!letter) return;
    await this.#opened;
    const says = JSON.stringify(letter);
    if (!line || this.#greeted?.says !== says) this.#greeted = { says, sealed: this.#seal(letter) };
    const sealed = await this.#greeted.sealed;
    if (!this.#closed) this.#mail.post(this.topic, sealed, line);
  }
  async take(text) {
    const id = text.slice(0, ID);
    if (this.#seen.has(id)) return;
    this.#seen.add(id);
    if (this.#seen.size > SEEN) this.#seen.delete(this.#seen.values().next().value);
    const letter = await unseal(this.#key, text);
    if (!letter || this.#closed || typeof letter.from !== 'string' || letter.from === this.me || (letter.to && letter.to !== this.me)) return;
    this.#onLetter(letter);
  }
  close() {
    this.#closed = true;
    this.#mail.closed(this);
  }
}

/** Fires `change` when `up` or `gaveUp` does. */
export class Mail extends EventTarget {
  #servers; #most; #Socket; #log;
  #lines = new Set();
  #boxes = new Set();
  #bad = new Map();              // url -> { times, until }
  #sent = new Set();
  #timer = null; #linger = null; #ping = null;
  #up = false; #downAt = 0; #gaveUp = false;

  constructor({ servers = SERVERS, lines = LINES, Socket = globalThis.WebSocket, log = console.log } = {}) {
    super();
    this.#servers = servers;
    this.#most = lines;
    this.#Socket = Socket;
    this.#log = log;
    globalThis.addEventListener?.('online', () => { this.#bad.clear(); this.#gaveUp = false; this.wake(); });
    globalThis.document?.addEventListener('visibilitychange', () => { if (!document.hidden) this.wake(); });
  }

  /** Does at least one of them pass on our letters? */
  get up() { return this.#up; }
  /** Is there one that may still turn out to? */
  get trying() { return this.#lines.size > 0; }
  /** Has none of them answered? We go on trying now and then, but there's little hope. */
  get gaveUp() { return this.#gaveUp; }
  /** How long we've been trying in vain, in milliseconds. */
  get silentFor() { return this.#up || !this.#boxes.size ? 0 : performance.now() - this.#downAt; }
  /** Those that do. */
  get through() { return [...this.#lines].filter(l => l.good).map(l => l.url); }

  /**
   * Letters for whoever knows `secret`. `onLetter(letter)`: from someone else there, `from` being who. Those with a `to` get only to that one.
   * `greeting()`: what to say there whenever a line comes up, or null.
   */
  open(secret, { greeting = null, onLetter }) {
    const box = new Box(this, secret, { greeting, onLetter });
    if (!this.#boxes.size && !this.#up) this.#downAt = performance.now();
    this.#boxes.add(box);
    this.#tend();
    return box;
  }

  /** The page is back, or the network. A phone may have put the lines to sleep, and what came meanwhile is lost. */
  wake() {
    if (!this.#boxes.size) return;
    for (const line of this.#lines) line.check(WAKE_MS);
    for (const box of this.#boxes) if (box.topic) box.greet();
    this.#tend();
  }

  close() {
    this.#boxes.clear();
    this.#hangUp();
  }

  // ---------- for Box ----------

  opened(box) {
    this.#listen();
    box.greet();
  }
  closed(box) {
    this.#boxes.delete(box);
    this.#listen();
    this.#tend();
  }
  post(topic, text, only = null) {
    this.#sent.add(text.slice(0, ID));
    if (this.#sent.size > SEEN) this.#sent.delete(this.#sent.values().next().value);
    let event = null;
    const letter = { topic, text, get event() { return event ??= toEvent(topic, text); } };    // signed only if there's need
    for (const line of only ? [only] : this.#lines) line.post(letter);
  }

  // ---------- internals ----------

  #topics() { return [...this.#boxes].map(b => b.topic).filter(Boolean); }
  #listen() { for (const line of this.#lines) line.listen(this.#topics()); }

  // Have as many lines as we want, or none if nobody needs them.
  #tend() {
    clearTimeout(this.#timer);
    clearTimeout(this.#linger);
    if (!this.#boxes.size) {
      this.#linger = setTimeout(() => { if (!this.#boxes.size) this.#hangUp(); }, LINGER_MS);
      return;
    }
    this.#ping ??= setInterval(() => { for (const line of this.#lines) line.check(); }, PING_MS);
    if (globalThis.navigator?.onLine === false) return;                       // 'online' comes back to it
    const now = Date.now(), used = new Set([...this.#lines].map(l => l.url));
    for (const url of this.#servers) {
      if (this.#lines.size >= this.#most) break;
      if (used.has(url) || this.#bad.get(url)?.until > now) continue;
      try {
        this.#lines.add(new Line(url, { Socket: this.#Socket, topics: () => this.#topics(), on: {
          ready: line => { for (const box of this.#boxes) if (box.topic) box.greet(line); },
          letter: (line, topic, text) => this.#deliver(line, topic, text),
          over: (line, why) => this.#lost(line, why),
        } }));
      } catch (err) { this.#mark(url); console.warn('No line to', url, err?.message); }
    }
    if (!this.#lines.size && !this.#gaveUp) {
      this.#gaveUp = true;
      this.dispatchEvent(new Event('change'));
    }
    const next = Math.min(...[...this.#bad.values()].map(b => b.until).filter(at => at > now));
    if (this.#lines.size < this.#most && next < Infinity) this.#timer = setTimeout(() => this.#tend(), next - now + 50);
  }

  #deliver(line, topic, text) {
    const box = [...this.#boxes].find(b => b.topic === topic);
    if (!box) return;
    if (!line.good) {
      line.good = true;
      this.#bad.delete(line.url);
      this.#tell();
    }
    if (!this.#sent.has(text.slice(0, ID))) box.take(text);
  }

  #mark(url) {
    const times = this.#bad.get(url)?.times ?? 0;
    this.#bad.set(url, { times: times + 1, until: Date.now() + BAD_MS[Math.min(times, BAD_MS.length - 1)] });
  }

  #lost(line, why) {
    this.#lines.delete(line);
    // One that was good may have been idle for too long, or the network was gone. Then call it again.
    if (!line.good || (!line.lost && performance.now() - line.since < SHORT_MS)) this.#mark(line.url);
    this.#log(`Mail: ${new URL(line.url).host}: ${why}`);
    this.#tell();
    this.#tend();
  }

  #tell() {
    const up = [...this.#lines].some(l => l.good);
    if (up === this.#up) return;
    this.#up = up;
    if (up) this.#gaveUp = false;
    this.#downAt = performance.now();
    this.dispatchEvent(new Event('change'));
  }

  #hangUp() {
    clearTimeout(this.#timer);
    clearTimeout(this.#linger);
    clearInterval(this.#ping);
    this.#ping = null;
    for (const line of this.#lines) line.close();
    this.#lines.clear();
    this.#tell();
  }
}

/** Which of them pass letters on, for the report: { host, ms }, the quickest first, `ms` being null for those that don't. */
export async function askAll(servers = SERVERS, ms = 8000) {
  const secret = hex(random(16));
  const all = await Promise.all(servers.map(url => new Promise(resolve => {
    const mail = new Mail({ servers: [url] }), since = performance.now();
    const done = found => { clearTimeout(timer); mail.close(); resolve({ host: new URL(url).hostname, ms: found }); };
    const timer = setTimeout(done, ms, null);
    mail.addEventListener('change', () => { if (mail.up) done(Math.round(performance.now() - since)); });
    mail.open(secret, { greeting: () => ({ type: 'try' }), onLetter() {} });
  })));
  return all.sort((a, b) => (a.ms ?? Infinity) - (b.ms ?? Infinity));
}
