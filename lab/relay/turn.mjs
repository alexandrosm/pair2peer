// A small TURN server (RFC 8656): it passes on what two devices send each other that can't reach each other directly.
// For tests, and to try the app's relay at home. UDP and IPv4 only, with a single name and password. For anything
// serious take coturn, or a service. It can also stand in for the free one that the app uses (`open`), which does a few
// things differently.
//
//   node lab/relay/turn.mjs [--address 192.168.1.20] [--port 3478] [--user name] [--password secret] [--open]

import dgram from 'node:dgram';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const COOKIE = 0x2112a442;
const METHOD = { binding: 0x001, allocate: 0x003, refresh: 0x004, send: 0x006, data: 0x007, permit: 0x008, bind: 0x009 };
const INDICATION = 0x010, SUCCESS = 0x100, FAILURE = 0x110;
const ATTR = { user: 0x0006, integrity: 0x0008, error: 0x0009, channel: 0x000c, lifetime: 0x000d, peer: 0x0012, data: 0x0013, realm: 0x0014, nonce: 0x0015, relayed: 0x0016, transport: 0x0019, mapped: 0x0020 };
const WHY = { 400: 'Bad Request', 401: 'Unauthorized', 403: 'Forbidden', 437: 'Allocation Mismatch', 438: 'Stale Nonce', 442: 'Unsupported Transport Protocol', 443: 'Peer Address Family Mismatch', 486: 'Allocation Quota Reached' };
const LASTS = 600, LONGEST = 3600;         // seconds, for an allocation
const PERMISSION_MS = 300000, CHANNEL_MS = 600000;

// ---------- messages ----------

const attribute = (type, value) => {
  const head = Buffer.alloc(4);
  head.writeUInt16BE(type);
  head.writeUInt16BE(value.length, 2);
  return Buffer.concat([head, value, Buffer.alloc(-value.length & 3)]);
};
const uint32 = n => { const b = Buffer.alloc(4); b.writeUInt32BE(n >>> 0); return b; };
// Addresses are XORed with the cookie, and longer ones also with the id of their message. IPv6 is written in full here.
const mask = id => Buffer.concat([uint32(COOKIE), id]);
const v6 = bytes => Array.from({ length: 8 }, (_, i) => bytes.readUInt16BE(2 * i).toString(16)).join(':');
const xorAddress = ({ address, port }, id) => {
  const long = address.includes(':'), head = Buffer.from([0, long ? 2 : 1, 0, 0]), m = mask(id);
  head.writeUInt16BE(port ^ (COOKIE >>> 16), 2);
  const bytes = long ? address.split(':').flatMap(x => [parseInt(x, 16) >> 8, parseInt(x, 16) & 255]) : address.split('.').map(Number);
  return Buffer.concat([head, Buffer.from(bytes.map((x, i) => x ^ m[i]))]);
};
/** An address from a message with this id, as { address, port }, or null. */
export function readAddress(b, id) {
  if (!(b?.length === 8 && b[1] === 1) && !(b?.length === 20 && b[1] === 2)) return null;
  const m = mask(id), bytes = Buffer.from(b.subarray(4).map((x, i) => x ^ m[i]));
  return { address: b[1] === 1 ? bytes.join('.') : v6(bytes), port: b.readUInt16BE(2) ^ (COOKIE >>> 16) };
}

/** A STUN message with these attributes, [type, value] each. `key`: sign it. */
export function build(type, id, attributes, key = null) {
  const body = attributes.map(([t, v]) => attribute(t, v)), size = list => list.reduce((n, b) => n + b.length, 0);
  const head = Buffer.alloc(8);
  head.writeUInt16BE(type);
  head.writeUInt32BE(COOKIE, 4);
  head.writeUInt16BE(size(body) + (key ? 24 : 0), 2);
  if (key) body.push(attribute(ATTR.integrity, createHmac('sha1', key).update(Buffer.concat([head, id, ...body])).digest()));
  return Buffer.concat([head, id, ...body]);
}

/** { method, kind, id, get(type), all(type), signed(key) }, or null if it isn't a STUN message. */
export function parse(msg) {
  if (msg.length < 20 || msg[0] & 0xc0 || msg.readUInt32BE(4) !== COOKIE || msg.length < 20 + msg.readUInt16BE(2)) return null;
  const type = msg.readUInt16BE(0), found = [];
  for (let at = 20, end = 20 + msg.readUInt16BE(2); at + 4 <= end;) {
    const size = msg.readUInt16BE(at + 2);
    if (at + 4 + size > end) return null;
    found.push({ type: msg.readUInt16BE(at), value: msg.subarray(at + 4, at + 4 + size), at });
    at += 4 + size + (-size & 3);
  }
  return {
    method: type & 0x00f | (type & 0x0e0) >> 1 | (type & 0x3e00) >> 2, kind: type & 0x110, id: msg.subarray(8, 20),
    get: t => found.find(a => a.type === t)?.value, all: t => found.filter(a => a.type === t).map(a => a.value),
    signed(key) {
      const sum = found.find(a => a.type === ATTR.integrity);
      if (sum?.value.length !== 20) return false;
      const upTo = Buffer.from(msg.subarray(0, sum.at));
      upTo.writeUInt16BE(sum.at + 24 - 20, 2);
      return timingSafeEqual(createHmac('sha1', key).update(upTo).digest(), sum.value);
    },
  };
}

// ---------- the server ----------

const MOST_CHANNELS = 4, OPEN_NET = '2001:db8:0:1:2:3:0:';   // where the open one relays from

/**
 * Starts one. `address`: where it can be reached, also what it relays from. `most`: allocations at a time. `ports`: to
 * relay from, as [first, last]; any if left out. `seen`: what to tell those who ask for their own address, for tests with no
 * router in between. `open`: do as the free one does that the app uses (src/net/relay.js, https://github.com/evan-brass/swbrd).
 * That one takes any name, relays from IPv6 addresses only, and lets in whoever calls there. Here only its own clients can,
 * so this computer needs no IPv6 for it. `delay`: how far away it is, in milliseconds each way. Resolves to { address, port, user,
 * password, url, counts, close() }.
 */
export async function startRelay({ address = '127.0.0.1', port = 0, open = false, user = open ? 'user' : 'pair', password = open ? 'password' : randomBytes(9).toString('base64url'), realm = open ? 'none' : 'pair2peer', most = 200, ports = null, seen = from => from, delay = 0 } = {}) {
  const keyOf = name => createHash('md5').update(`${name}:${realm}:${password}`).digest(), secret = randomBytes(16);
  const clients = new Map();               // 'address:port' -> allocation
  const counts = { allocations: 0, passedOn: 0, kept: 0 };
  const main = dgram.createSocket('udp4');
  const nonceOf = who => createHmac('sha1', secret).update(who).digest('hex').slice(0, 16);
  let last = 0;

  const listen = () => new Promise((resolve, reject) => {
    const tries = ports ? 50 : 1;
    (function next(left) {
      const socket = dgram.createSocket('udp4');
      socket.once('error', err => { socket.close(); if (left > 1) next(left - 1); else reject(err); });
      socket.bind(ports ? ports[0] + Math.floor(Math.random() * (ports[1] - ports[0] + 1)) : 0, address, () => resolve(socket));
    })(tries);
  });

  // To the one that has this place.
  function deliver(a, data, from) {
    const { client } = a, number = a.numbers.get(`${from.address}:${from.port}`), id = randomBytes(12);
    counts.passedOn++;
    if (!number) return main.send(build(METHOD.data | INDICATION, id, [[ATTR.peer, xorAddress(from, id)], [ATTR.data, data]]), client.port, client.address);
    const head = Buffer.alloc(4);
    head.writeUInt16BE(number);
    head.writeUInt16BE(data.length, 2);
    main.send(Buffer.concat([head, data]), client.port, client.address);
  }
  async function allocate(who, client, lasts) {
    const socket = open ? null : await listen();
    const a = { client, socket, address: open ? OPEN_NET + (++last).toString(16) : address, port: open ? client.port : socket.address().port, permitted: new Map(), channels: new Map(), numbers: new Map(), timer: null };
    socket?.on('error', () => {});
    socket?.on('message', (data, from) => { if (a.permitted.get(from.address) > Date.now()) deliver(a, data, from); else counts.kept++; });
    clients.set(who, a);
    counts.allocations++;
    renew(who, a, lasts);
    return a;
  }
  function renew(who, a, seconds) {
    clearTimeout(a.timer);
    if (seconds) return void (a.timer = setTimeout(renew, seconds * 1000, who, a, 0).unref());
    clients.delete(who);
    a.socket?.close();
  }
  const permit = (a, peer) => a.permitted.set(peer.address, Date.now() + PERMISSION_MS);
  const passOn = (a, data, peer) => {
    if (open) {
      const to = [...clients.values()].find(c => c.address === peer.address && c.port === peer.port);
      return void (to ? deliver(to, data, a) : counts.kept++);
    }
    if (!(a.permitted.get(peer.address) > Date.now())) return void counts.kept++;
    counts.passedOn++;
    a.socket.send(data, peer.port, peer.address, () => {});
  };

  async function answer(m, client) {
    const who = `${client.address}:${client.port}`, a = clients.get(who), name = m.get(ATTR.user)?.toString(), key = keyOf(name);
    const reply = attributes => main.send(build(m.method | SUCCESS, m.id, attributes, m.method === METHOD.binding ? null : key), client.port, client.address);
    const refuse = (code, attributes = []) => main.send(build(m.method | FAILURE, m.id, [[ATTR.error, Buffer.from([0, 0, code / 100 | 0, code % 100, ...Buffer.from(WHY[code])])], ...attributes]), client.port, client.address);
    if (m.method === METHOD.binding) return reply([[ATTR.mapped, xorAddress(seen(client), m.id)]]);
    const ask = code => refuse(code, [[ATTR.realm, Buffer.from(realm)], [ATTR.nonce, Buffer.from(nonceOf(who))]]);
    if (!m.get(ATTR.integrity)) return ask(401);
    if (m.get(ATTR.nonce)?.toString() !== nonceOf(who)) return ask(438);
    if (!(open ? name : name === user) || !m.signed(key)) return ask(401);
    const seconds = Math.min(LONGEST, m.get(ATTR.lifetime)?.readUInt32BE() ?? LASTS);
    if (m.method === METHOD.allocate) {
      const again = a?.asked === m.id.toString('hex');      // our answer got lost
      if (a && !again) return refuse(437);
      if (m.get(ATTR.transport)?.[0] !== 17) return refuse(442);
      if (!a && clients.size >= most) return refuse(486);
      const lasts = Math.max(LASTS, seconds), made = a ?? await allocate(who, client, lasts);
      made.asked = m.id.toString('hex');
      return reply([[ATTR.relayed, xorAddress(made, m.id)], [ATTR.mapped, xorAddress(client, m.id)], [ATTR.lifetime, uint32(lasts)]]);
    }
    if (!a) return refuse(437);
    if (m.method === METHOD.refresh) {
      renew(who, a, seconds && Math.max(LASTS, seconds));
      return reply([[ATTR.lifetime, uint32(seconds && Math.max(LASTS, seconds))]]);
    }
    const peers = m.all(ATTR.peer).map(b => readAddress(b, m.id));
    if (!peers.length || !peers.every(Boolean)) return refuse(400);
    if (!peers.every(p => p.address.includes(':') === open)) return refuse(443);
    if (m.method === METHOD.permit) {
      for (const peer of peers) permit(a, peer);
      return reply([]);
    }
    if (m.method === METHOD.bind) {
      const number = m.get(ATTR.channel)?.readUInt16BE(), peer = `${peers[0].address}:${peers[0].port}`;
      // Without a new nonce, so that Chrome goes on without channels.
      if (open && !a.channels.has(number) && a.channels.size >= MOST_CHANNELS) return refuse(438);
      if (!(number >= 0x4000 && number < 0x5000) || (a.channels.get(number)?.key ?? peer) !== peer || (a.numbers.get(peer) ?? number) !== number) return refuse(400);
      clearTimeout(a.channels.get(number)?.timer);
      a.channels.set(number, { ...peers[0], key: peer, timer: setTimeout(() => { a.channels.delete(number); a.numbers.delete(peer); }, CHANNEL_MS).unref() });
      a.numbers.set(peer, number);
      permit(a, peers[0]);
      return reply([]);
    }
  }

  // From far away everything takes a while, there and back.
  if (delay) {
    const send = main.send.bind(main);
    main.send = (...args) => { setTimeout(() => { try { send(...args); } catch { /* closed meanwhile */ } }, delay); };
  }
  const far = then => (msg, client) => { if (delay) setTimeout(then, delay, Buffer.from(msg), client); else then(msg, client); };
  main.on('message', far((msg, client) => {
    const a = clients.get(`${client.address}:${client.port}`);
    if ((msg[0] & 0xc0) === 0x40) {        // on a channel
      const to = msg.length >= 4 && a?.channels.get(msg.readUInt16BE());
      if (to) passOn(a, msg.subarray(4, 4 + msg.readUInt16BE(2)), to);
      return;
    }
    const m = parse(msg);
    if (m?.kind === INDICATION && m.method === METHOD.send) {
      const peer = readAddress(m.get(ATTR.peer), m.id), data = m.get(ATTR.data);
      if (a && peer && data) passOn(a, data, peer);
    } else if (m?.kind === 0) answer(m, client).catch(err => console.warn('TURN:', err.message));
  }));
  await new Promise((resolve, reject) => { main.once('error', reject); main.bind(port, address, resolve); });
  main.on('error', () => {});

  return {
    address, port: main.address().port, user, password, counts,
    get url() { return `turn:${address}:${main.address().port}`; },
    get allocations() { return clients.size; },
    close() {
      for (const [who, a] of [...clients]) renew(who, a, 0);
      main.close();
    },
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const option = name => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : undefined; };
  const here = Object.values(os.networkInterfaces()).flat().find(i => i.family === 'IPv4' && !i.internal)?.address;
  const relay = await startRelay({ address: option('address') ?? here, port: Number(option('port') ?? 3478), open: process.argv.includes('--open'), ...(option('user') && { user: option('user') }), ...(option('password') && { password: option('password') }) });
  console.log(`Relay for this network. In pair2peer, open Settings → Relay and enter:\n\n  Server     ${relay.url}\n  Name       ${relay.user}\n  Password   ${relay.password}\n`);
}
