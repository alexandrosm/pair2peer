// The page that comes up by itself on a phone that has just joined the hub's own Wi-Fi (wifi.mjs), as in a hotel. Every phone looks for one then: it asks for a certain page on the web, and if it gets
// another one, it shows that. Here that's the app, with the hub's code in its address. So a single scan, of the Wi-Fi's code, does it all.
//
// Two servers are behind it. One tells phones where a name is: here. The other one sends whoever wants any page to the app.
//
// If this computer is online, so are the phones, right away: the page holds nothing back. Only the name that a phone has looked for such a page with goes on leading here. Otherwise Android would close the
// page at once, since it needs none. When a member has left the page that's over, and for that phone the Wi-Fi is like any other. Without the internet the page comes up every time.
//
// Android says once that there's such a page, and not again when somebody has closed it, also not if they scan the code once more. Nor does it find out by itself that it's online now. So the hub has the phone
// join once more then, which it does by itself, and it looks again: the page is always one tap away, or not needed any more.

import dgram from 'node:dgram';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import { handOut } from './web.mjs';

const FIRST_MS = 20000;          // that's how long a phone that is new here may take to look for the page
const LATE_MS = 60000;           // and to connect, once it has the page. If it doesn't by then, it can't
const BACK_MS = 5000;            // and to come back after it has lost the connection, before we believe that somebody has closed the page
const GUEST_MS = 60 * 60000;     // a guest that hasn't been here for so long gets the page again
const LOOK_MS = 30000;           // how often to look whether we're online
const ASK_MS = 5000;             // for the answer of somebody who knows a name
const MOST = 500, MOST_NAMES = 20, MOST_ASKED = 1000;
const CHECK = 'http://connectivitycheck.gstatic.com/generate_204';        // what Android does to find out whether it's online
// At the same time it asks another one over https, where nobody can answer in its place, and believes what it hears first. That has to be us, so the way to that one takes a moment longer.
const PROOF = /^(www\.google\.(com|cn)|(www|play)\.googleapis\.(com|cn)|connectivitycheck\.(gstatic\.(com|cn)|android\.com))$/, SLOW_MS = 700;

// ---------- where a name is: DNS (RFC 1035) ----------

/** What somebody wants to know: { name, type, end }, or null if that isn't a question. `type` 1: the IPv4 address. `end`: where the question ends. */
export function readQuestion(msg) {
  if (msg.length < 17 || msg[2] & 0xf8 || msg.readUInt16BE(4) !== 1) return null;
  const parts = [];
  let at = 12;
  for (let n; (n = msg[at]) > 0; at += 1 + n) {
    if (n > 63 || at + 1 + n >= msg.length) return null;
    parts.push(msg.toString('latin1', at + 1, at + 1 + n));
  }
  return at + 5 > msg.length ? null : { name: parts.join('.').toLowerCase(), type: msg.readUInt16BE(at + 1), end: at + 5 };
}

/** The answer: it's at this address, as of now. There's nothing to say about anything else, such as IPv6. */
export function answerWith(msg, { type, end }, address) {
  const head = Buffer.from(msg.subarray(0, end)), yes = type === 1;
  head[2] = 0x84 | (msg[2] & 1);
  head[3] = 0x80;
  head.writeUInt16BE(yes ? 1 : 0, 6);
  head.writeUInt32BE(0, 8);
  return yes ? Buffer.concat([head, Buffer.from([0xc0, 12, 0, 1, 0, 1, 0, 0, 0, 0, 0, 4, ...address.split('.').map(Number)])]) : head;
}

/** The same answer, but it's only good for now: whoever wants to know again has to ask again. */
export function forNow(msg) {
  const question = readQuestion(Buffer.concat([msg.subarray(0, 2), Buffer.from([0, 0]), msg.subarray(4)]));
  if (!question) return msg;
  const out = Buffer.from(msg), skip = at => { while (out[at] && out[at] < 0xc0) at += out[at] + 1; return at + (out[at] ? 2 : 1); };
  for (let n = out.readUInt16BE(6) + out.readUInt16BE(8), at = question.end; n > 0; n--) {
    at = skip(at);
    if (at + 10 > out.length) return msg;
    out.writeUInt32BE(0, at + 4);
    at += 10 + out.readUInt16BE(at + 8);
  }
  return out;
}

// ---------- the two servers ----------

const listen = (server, ...args) => new Promise((resolve, reject) => {
  server.once('error', reject);
  server[server instanceof dgram.Socket ? 'bind' : 'listen'](...args, () => { server.off('error', reject); resolve(server); });
});

/** Opens what this takes: port 53 and port 80 at this address. Only root may do that, so it's apart from all that needs no root. They answer once there's a Portal. */
export async function openPorts(address, { names = 53, pages = 80 } = {}) {
  const ports = { address, udp: dgram.createSocket('udp4'), tcp: net.createServer(), web: http.createServer() };
  try {
    await listen(ports.udp, names, address);
    await listen(ports.tcp, ports.udp.address().port, address);
    await listen(ports.web, pages, address);
  } catch (err) {
    for (const p of [ports.udp, ports.tcp, ports.web]) try { p.close(); } catch { /* it never opened */ }
    throw err;
  }
  return ports;
}

/** Which device has which address, as the system knows it: a phone keeps the one, and only borrows the other. */
function readNeighbours(file = '/proc/net/arp') {
  try {
    return new Map(fs.readFileSync(file, 'utf8').split('\n').slice(1).map(line => line.split(/\s+/)).filter(([, , , mac]) => mac && !/^[0:]+$/.test(mac)).map(([ip, , , mac]) => [ip, mac]));
  } catch { return new Map(); }
}

export class Portal {
  #o; #socket; #timer; #closed = false;
  #phones = new Map();           // its MAC address, or its IP address if we don't know that -> { since, seen, page, holds, names, here, member, through, timer }
  #waiting = new Map();          // number of a question that we've passed on -> { to, id, timer }
  #last = 0;
  online = false;

  /**
   * `ports`: from openPorts(). `files`: the app, see web.mjs. `page()`: where it is, with the code. `ask`: who knows where names really are, as { address, port }.
   * `internet`: false if phones shouldn't get there. `known`: devices that needn't see the page any more, and `remember(all)` keeps them. `again(mac)`: have that one join once more. `neighbours()`, `check`,
   * `log()`.
   */
  constructor({ ports, files, page, ask = { address: ports.address, port: 5300 }, internet = true, known = [], remember = () => {}, again = () => {}, neighbours = readNeighbours, check = CHECK, log = () => {} }) {
    this.#o = { ports, files, page, ask, internet, remember, again, neighbours, check, log };
    for (const key of known) this.#phones.set(key, this.#newPhone({ member: true, through: true }));
    ports.udp.on('message', (msg, { address, port }) => this.#onQuestion(msg, address, port)).on('error', err => log(`names: ${err.message}`));
    // What doesn't fit into one packet, and that's never one of our answers.
    ports.tcp.on('connection', socket => {
      socket.on('error', () => {});
      if (!this.online) return socket.destroy();
      socket.pipe(net.connect(ask.port, ask.address).on('error', () => socket.destroy())).pipe(socket);
    });
    ports.web.on('request', (req, res) => this.#onRequest(req, res));
    this.#socket = dgram.createSocket('udp4').on('message', msg => this.#onAnswer(msg)).on('error', () => {});
  }

  /** Are we online? Look now, and from now on. */
  async look() {
    const { internet, check, log } = this.#o;
    clearTimeout(this.#timer);
    const now = !!internet && await fetch(check, { redirect: 'manual', signal: AbortSignal.timeout(ASK_MS) }).then(r => r.status === 204, () => false);
    if (this.#closed) return;
    if (now !== this.online) log(now ? 'phones in this Wi-Fi are online, too' : 'no internet for phones in this Wi-Fi');
    this.online = now;
    this.#timer = setTimeout(() => this.look(), LOOK_MS).unref();
  }

  // ---------- who is here ----------

  #newPhone = (more = {}) => ({ since: Date.now(), seen: Date.now(), page: null, holds: false, names: new Set(), here: 0, member: false, through: false, timer: null, ...more });

  #phoneAt(address) {
    const mac = this.#o.neighbours().get(address), now = Date.now();
    let phone = this.#phones.get(mac ?? address);
    if (!phone && mac && (phone = this.#phones.get(address))) this.#phones.delete(address);
    if (!phone || (!phone.member && !phone.here && now - phone.seen > GUEST_MS)) phone = this.#newPhone();
    Object.assign(phone, { seen: now, mac: mac ?? null });
    this.#phones.delete(mac ?? address);
    this.#phones.set(mac ?? address, phone);             // the last one to be seen is the last one on the list
    if (this.#phones.size > MOST) this.#phones.delete(this.#phones.keys().next().value);
    return phone;
  }

  /** There's a connection to somebody at this address, who may have to wait until they're let in. */
  opened(address) {
    const phone = this.#phoneAt(address);
    clearTimeout(phone.timer);
    phone.here++;
  }
  /** They're in, as a 'member' or a 'guest'. */
  arrived(address, as) {
    const phone = this.#phoneAt(address);
    phone.member ||= as === 'member';
    if (!phone.holds) this.#letThrough(phone);
  }
  /** The connection is gone. */
  closed(address) {
    const phone = this.#phoneAt(address);
    phone.here = Math.max(0, phone.here - 1);
    if (phone.here) return;
    clearTimeout(phone.timer);
    phone.timer = setTimeout(() => {
      if (phone.member) this.#letThrough(phone);
      if (phone.holds && phone.mac) this.#o.again(phone.mac);
    }, BACK_MS).unref();
  }
  #letThrough(phone) {
    clearTimeout(phone.timer);
    if (phone.through) return;
    phone.through = true;
    if (phone.member) this.#o.remember([...this.#phones].filter(([key, p]) => p.member && p.through && key.includes(':')).map(([key]) => key));
  }

  // ---------- names ----------

  #leadsHere(phone, name) {
    if (!this.online) return true;
    if (phone.through) return false;
    return phone.names.has(name) || (!phone.page && Date.now() - phone.since < FIRST_MS);
  }

  #onQuestion(msg, address, port) {
    const question = readQuestion(msg), { ports, ask } = this.#o;
    if (!question) return;
    const phone = this.#phoneAt(address), slow = !phone.through && PROOF.test(question.name);
    if (this.#leadsHere(phone, question.name)) return void ports.udp.send(answerWith(msg, question, ports.address), port, address);
    if (this.#waiting.size >= MOST_ASKED) return;
    do this.#last = (this.#last + 1) & 0xffff; while (this.#waiting.has(this.#last));
    const number = this.#last, on = Buffer.from(msg);
    on.writeUInt16BE(number, 0);
    this.#waiting.set(number, { to: [port, address], id: msg.readUInt16BE(0), slow, timer: setTimeout(() => this.#waiting.delete(number), ASK_MS).unref() });
    setTimeout(() => this.#closed || this.#socket.send(on, ask.port, ask.address), slow ? SLOW_MS : 0);
  }
  #onAnswer(msg) {
    const asked = msg.length > 12 && this.#waiting.get(msg.readUInt16BE(0));
    if (!asked) return;
    this.#waiting.delete(msg.readUInt16BE(0));
    clearTimeout(asked.timer);
    msg.writeUInt16BE(asked.id, 0);
    this.#o.ports.udp.send(asked.slow ? forNow(msg) : msg, ...asked.to);
  }

  // ---------- pages ----------

  #onRequest(req, res) {
    const phone = this.#phoneAt(req.socket.remoteAddress), { ports, files, page } = this.#o, host = String(req.headers.host).toLowerCase().replace(/:\d+$/, '');
    if (host !== ports.address) {
      if (phone.names.size < MOST_NAMES) phone.names.add(host);
      const at = page();
      return void res.writeHead(302, { Location: at, 'Cache-Control': 'no-store', 'Content-Type': 'text/html' }).end(`<a href="${at}">Go on</a>`);
    }
    if (/^\/(index\.html)?([?#]|$)/.test(req.url)) {
      phone.page ??= Date.now();
      // Android's own window for such pages. It closes as soon as Android finds the internet. iPhones let the page stay then, and elsewhere it's in the browser.
      phone.holds = /; wv\)/.test(req.headers['user-agent']);
      if (!phone.here) { clearTimeout(phone.timer); phone.timer = setTimeout(() => this.#letThrough(phone), LATE_MS).unref(); }
    }
    handOut(files, req, res);
  }

  close() {
    this.#closed = true;
    clearTimeout(this.#timer);
    for (const { timer } of [...this.#phones.values(), ...this.#waiting.values()]) clearTimeout(timer);
    const { udp, tcp, web } = this.#o.ports;
    for (const one of [udp, tcp, web, this.#socket]) one.close();
    web.closeAllConnections();
  }
}
