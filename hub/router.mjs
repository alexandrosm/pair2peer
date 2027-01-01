// A way in from the internet, so that the hub's code is good for a phone that isn't in the hub's network. Many routers at home pass calls on to any program that
// asks for it, without a password. There are three languages for that, and we try them all: PCP (RFC 6887), NAT-PMP (RFC 6886) and UPnP (the Internet Gateway Device of
// the Open Connectivity Foundation).
//
// The way stays open for as long as we go on asking. It leads to the one port that everything comes to (front.mjs), and there nobody gets any further who hasn't read
// a code of ours.

import dgram from 'node:dgram';
import fs from 'node:fs';
import http from 'node:http';
import { randomBytes } from 'node:crypto';

const ASK_MS = [250, 500, 1000];          // how long to wait for an answer before asking again. The last one and then it's no
const LEASE_S = 3600;                     // for how long to ask. Again after half of that
const AGAIN_MS = 10 * 60000;              // when to try again if nobody has answered
const CLOSE_MS = 1000;
const UDP = 17;
const UPNP = { address: '239.255.255.250', port: 1900, ms: 2500, most: 200000 };
const PMP_PORT = 5351;

const inFour = address => address.split('.').map(Number), asMapped = address => [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 255, 255, ...inFour(address)];
const unmapped = bytes => (bytes.subarray(0, 12).equals(Buffer.from(asMapped('0.0.0.0').slice(0, 12))) ? [...bytes.subarray(12, 16)].join('.') : null);

/** Is this one of everybody's internet? A router that is itself behind another one says something else, and then the way leads nowhere. */
export function isPublic(address) {
  const [a, b, ...rest] = inFour(address ?? '');
  return rest.length === 2 && [a, b, ...rest].every(n => n >= 0 && n < 256) && a > 0 && a < 224 && ![10, 127].includes(a)
    && !(a === 100 && b >= 64 && b < 128) && !(a === 169 && b === 254) && !(a === 172 && b >= 16 && b < 32) && !(a === 192 && b === 168);
}

/** Where the router probably is, seen from `ours`, an address of this computer. */
export function gatewaysFor(ours, table = () => fs.readFileSync('/proc/net/route', 'utf8')) {
  const net = ours.split('.').slice(0, 3).join('.'), found = [];
  // Linux says so: lines with the destination and the gateway in hex, back to front.
  try { for (const [, hex] of table().matchAll(/^\S+\s+00000000\s+([0-9A-F]{8})\s/gim)) found.push(hex.match(/../g).reverse().map(x => parseInt(x, 16)).join('.')); } catch { /* another system */ }
  // Mostly it has the first address there, or the last one.
  return [...new Set([...found.filter(a => a !== '0.0.0.0'), `${net}.1`, `${net}.254`])].filter(a => a !== ours);
}

// ---------- PCP and NAT-PMP: two kinds of short messages to the same port of the router ----------

const pmpAddress = () => Buffer.from([0, 0]);
function pmpOpen({ port, outside, seconds }) {
  const msg = Buffer.alloc(12);
  msg[1] = 1;
  msg.writeUInt16BE(port, 4);
  msg.writeUInt16BE(seconds ? outside : 0, 6);
  msg.writeUInt32BE(seconds, 8);
  return msg;
}
function pcpOpen({ port, outside, seconds, ours, nonce }) {
  const msg = Buffer.alloc(60);
  msg[0] = 2;
  msg[1] = 1;
  msg.writeUInt32BE(seconds, 4);
  msg.set(asMapped(ours), 8);
  msg.set(nonce, 24);
  msg[36] = UDP;
  msg.writeUInt16BE(port, 40);
  msg.writeUInt16BE(outside, 42);
  msg.set(asMapped('0.0.0.0'), 44);
  return msg;
}
/** What the router says, as { kind, ok, … }, or null if it's something else. */
export function readAnswer(msg) {
  if (msg.length >= 60 && msg[0] === 2 && msg[1] === 0x81) return { kind: 'pcp', ok: msg[3] === 0, seconds: msg.readUInt32BE(4), nonce: msg.subarray(24, 36), port: msg.readUInt16BE(42), address: unmapped(msg.subarray(44, 60)) };
  if (msg.length >= 4 && msg[0] === 2 && msg[1] & 0x80) return { kind: 'pcp', ok: false };
  if (msg.length >= 4 && msg[0] === 0 && msg[1] & 0x80) {
    const ok = msg.readUInt16BE(2) === 0, what = msg[1] & 0x7f;
    if (what === 0 && (!ok || msg.length >= 12)) return { kind: 'pmp-address', ok, ...(ok && { address: [...msg.subarray(8, 12)].join('.') }) };
    if (what === 1 && (!ok || msg.length >= 16)) return { kind: 'pmp', ok, ...(ok && { port: msg.readUInt16BE(10), seconds: msg.readUInt32BE(12) }) };
  }
  return null;
}

/** Says `msg` to `to` until something comes back that `means` it. Resolves to that, or null. */
function ask(msg, to, means, port = PMP_PORT) {
  return new Promise(resolve => {
    const socket = dgram.createSocket('udp4'), timers = [];
    const end = answer => { timers.forEach(clearTimeout); try { socket.close(); } catch { /* it never opened */ } resolve(answer); };
    socket.on('error', () => end(null));
    socket.on('message', (data, from) => { const answer = from.address === to ? means(data) : null; if (answer) end(answer); });
    let at = 0;
    for (const ms of [0, ...ASK_MS]) timers.push(setTimeout(ms === ASK_MS.at(-1) ? () => end(null) : () => socket.send(msg, port, to, () => {}), at += ms));
  });
}

async function byPcp({ ours, port, outside, seconds, nonce }, router, at) {
  const said = await ask(pcpOpen({ port, outside, seconds, ours, nonce }), router, data => { const a = readAnswer(data); return a?.kind === 'pcp' && a.nonce && !a.nonce.equals(nonce) ? null : a; }, at);
  return said?.kind === 'pcp' && said.ok ? { address: said.address, port: said.port, seconds: said.seconds } : null;
}
async function byPmp({ port, outside, seconds }, router, at) {
  const [where, said] = await Promise.all([[pmpAddress(), 'pmp-address'], [pmpOpen({ port, outside, seconds }), 'pmp']].map(([msg, kind]) => ask(msg, router, data => { const a = readAnswer(data); return a?.kind === kind || a?.ok === false ? a : null; }, at)));
  return where?.ok && said?.ok && said.kind === 'pmp' ? { address: where.address, port: said.port, seconds: said.seconds } : null;
}

// ---------- UPnP ----------

const get = (url, { method = 'GET', headers = {}, body = '' } = {}) => new Promise((resolve, reject) => {
  // (Routers write http of all kinds.)
  const request = http.request(url, { method, headers: { ...headers, Connection: 'close', ...(body && { 'Content-Length': Buffer.byteLength(body) }) }, insecureHTTPParser: true, timeout: UPNP.ms, agent: false }, answer => {
    let text = '';
    answer.on('data', data => { text += data; if (text.length > UPNP.most) request.destroy(new Error('too much')); }).on('end', () => resolve({ ok: answer.statusCode === 200, text })).on('error', reject);
  });
  request.on('timeout', () => request.destroy(new Error('no answer'))).on('error', reject).end(body);
});
const tag = (xml, name) => new RegExp(`<(?:\\w+:)?${name}(?:\\s[^>]*)?>\\s*([^<]*?)\\s*<`, 'i').exec(xml)?.[1] ?? null;
const safe = text => String(text).replace(/[<>&"]/g, c => `&#${c.charCodeAt(0)};`);

/** Of what a router says about itself (`xml`, which it has at `url`): { type, control }, the service that opens ports, and where. The one for a dialled connection only if there's no other. */
export function serviceIn(xml, url) {
  const all = [...xml.matchAll(/<service>([\s\S]*?)<\/service>/gi)].map(([, it]) => ({ type: tag(it, 'serviceType'), control: tag(it, 'controlURL') }));
  const one = ['WANIPConnection', 'WANPPPConnection'].flatMap(name => all.filter(s => s.type?.includes(`:${name}:`) && s.control))[0];
  if (!one) return null;
  const control = new URL(one.control, tag(xml, 'URLBase') || url);
  // It has to be the one that we've asked, or we could be sent anywhere.
  return control.protocol === 'http:' && control.hostname === new URL(url).hostname ? { type: one.type, control: control.href } : null;
}

// Resolves to the addresses where routers on this network say what they can do.
const findRouters = ours => new Promise(resolve => {
  const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true }), found = new Set(), timers = [];
  const end = () => { timers.forEach(clearTimeout); try { socket.close(); } catch { /* it never opened */ } resolve([...found]); };
  socket.on('error', end);
  socket.on('message', (data, from) => {
    const at = /^location:\s*(\S+)/im.exec(data.toString('latin1'))?.[1];
    // Only what the router says about itself.
    try { if (new URL(at).hostname !== from.address) return; } catch { return; }
    if (!found.size) timers.push(setTimeout(end, 300));
    found.add(at);
  });
  socket.bind(0, ours, () => {
    try { socket.setMulticastInterface(ours); socket.setMulticastTTL(2); } catch { return end(); }
    const call = () => { for (const n of [1, 2]) socket.send(`M-SEARCH * HTTP/1.1\r\nHOST: ${UPNP.address}:${UPNP.port}\r\nMAN: "ssdp:discover"\r\nMX: 1\r\nST: urn:schemas-upnp-org:device:InternetGatewayDevice:${n}\r\n\r\n`, UPNP.port, UPNP.address, () => {}); };
    call();
    timers.push(setTimeout(call, 600), setTimeout(end, UPNP.ms));
  });
});

async function say({ type, control }, action, fields = {}) {
  const body = `<?xml version="1.0"?>\r\n<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"><s:Body><u:${action} xmlns:u="${type}">${
    Object.entries(fields).map(([name, value]) => `<${name}>${safe(value)}</${name}>`).join('')}</u:${action}></s:Body></s:Envelope>\r\n`;
  const { ok, text } = await get(control, { method: 'POST', headers: { 'Content-Type': 'text/xml; charset="utf-8"', SOAPAction: `"${type}#${action}"` }, body });
  return { ok, text, error: ok ? null : Number(tag(text, 'errorCode')) };
}

const CONFLICT = 718, ONLY_FOREVER = 725, WRONG = [402, 501, 716, 727];
async function byUpnp({ ours, port, outside, seconds }) {
  for (const at of await findRouters(ours)) {
    try {
      const { ok, text } = await get(at), service = ok && serviceIn(text, at);
      if (!service) continue;
      const where = { NewRemoteHost: '', NewExternalPort: outside, NewProtocol: 'UDP' };
      if (!seconds) return void await say(service, 'DeletePortMapping', where);
      // Somebody else may have that port. And some routers open one for good or not at all.
      for (let tries = 0, lease = seconds, now = outside; tries < 6; tries++) {
        const said = await say(service, 'AddPortMapping', { ...where, NewExternalPort: now, NewInternalPort: port, NewInternalClient: ours, NewEnabled: 1, NewPortMappingDescription: 'pair2peer hub', NewLeaseDuration: lease });
        if (said.ok) return { address: tag((await say(service, 'GetExternalIPAddress')).text, 'NewExternalIPAddress'), port: now, seconds: lease || seconds };
        if (said.error === CONFLICT) now = 20000 + Math.floor(Math.random() * 40000);
        else if (lease && (said.error === ONLY_FOREVER || WRONG.includes(said.error))) lease = 0;
        else break;
      }
    } catch { /* this one doesn't understand us */ }
  }
  return null;
}

// ---------- the way in ----------

const WAYS = { PCP: byPcp, 'NAT-PMP': byPmp, UPnP: byUpnp };

/**
 * Keeps a way in open to UDP `port` of this computer. `ours()`: its address in the network at home, or null. `changed()`: `at` is another one now. `ways`: only these.
 */
export class WayIn {
  #port; #ours; #changed; #log; #ways; #routers; #pmp;
  #timer = null; #closed = false; #going = null; #nonce = randomBytes(12);
  /** Where the hub can be reached from anywhere, as { address, port, by }. Null if the router doesn't do that, or if we don't know yet. */
  at = null;

  constructor({ port, ours, changed = () => {}, log = () => {}, ways = Object.keys(WAYS), routers = gatewaysFor, pmpPort = PMP_PORT }) {
    this.#port = port;
    this.#ours = ours;
    this.#changed = changed;
    this.#log = log;
    this.#ways = ways;
    this.#routers = routers;
    this.#pmp = pmpPort;
  }

  /** Ask now: at the start, or when this computer has got another address. Resolves once we know. */
  look() {
    clearTimeout(this.#timer);
    return this.#going ??= this.#look().finally(() => { this.#going = null; });
  }
  async #look() {
    const ours = this.#ours(), found = ours && await this.#ask(ours, LEASE_S);
    if (this.#closed) return void (found && this.#ask(ours, 0, [found.by]));
    const at = found && isPublic(found.address) ? { address: found.address, port: found.port, by: found.by } : null, was = this.at;
    this.at = at;
    if (at?.address !== was?.address || at?.port !== was?.port) {
      if (at) this.#log(`The router passes calls from outside on to us (${at.by}), at ${at.address}:${at.port}`);
      this.#changed();
    }
    this.#timer = setTimeout(() => this.look(), found ? Math.max(60, Math.min(found.seconds, LEASE_S) / 2) * 1000 : AGAIN_MS);
    this.#timer.unref?.();
  }
  // All of them at once. It's the first one that says yes, in this order.
  async #ask(ours, seconds, ways = this.#ways, port = this.at?.port ?? this.#port) {
    const what = { ours, port: this.#port, outside: port, seconds, nonce: this.#nonce }, routers = this.#routers(ours);
    const all = ways.flatMap(by => (by === 'UPnP' ? [null] : routers).map(router => WAYS[by](what, router, this.#pmp).then(a => a && { ...a, by }, () => null)));
    for (const one of all) { const a = await one; if (a && (!seconds || (a.address && a.port))) return a; }
    return null;
  }

  /** Close it again. Resolves when that's done, or nobody has listened. */
  async close() {
    this.#closed = true;
    clearTimeout(this.#timer);
    const ours = this.#ours(), { at } = this;
    this.at = null;
    if (at && ours) await Promise.race([this.#ask(ours, 0, [at.by], at.port), new Promise(resolve => setTimeout(resolve, CLOSE_MS))]);
  }
}
