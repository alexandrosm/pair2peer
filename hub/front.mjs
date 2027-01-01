// How phones get connected to a hub: one UDP port, where any number of them can arrive at once. It takes in whoever says how to reach it, and
// has the certificate that it says. Whether that one gets in is none of its business (hub.mjs).
//
// A phone says how to reach it in one of two ways: as a username for a TURN server, which it takes us for (src/pairing/whisper.js), or in the
// name that it calls us by (src/pairing/nameplate.js). Then it gets a connection of its own (libdatachannel), behind a small relay on this
// machine, since the library can't share one port between phones that all use the same code.

import dgram from 'node:dgram';
import { crc32 } from 'node:zlib';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { PeerConnection } from 'node-datachannel';

const CONNECT_MS = 10000;
const IDLE_MS = 60000;           // forget a source that has gone quiet
const GOODBYE_MS = 200;
const MAX_ROUTES = 2000;
const MOST_AT_ONCE = 30;         // connections in the making. Each takes some work, and anybody in the network can ask for one
const COLON = bytes => [...bytes].map(b => b.toString(16).padStart(2, '0').toUpperCase()).join(':');

/** What a hub says of itself, or what it knows of a phone, for the library. */
export const sdpOf = (type, { ufrag, pwd, fp, setup, candidate }) => ['v=0', 'o=- 1 1 IN IP4 0.0.0.0', 's=-', 't=0 0', 'a=group:BUNDLE 0', 'm=application 9 UDP/DTLS/SCTP webrtc-datachannel', 'c=IN IP4 0.0.0.0',
  'a=mid:0', `a=ice-ufrag:${ufrag}`, `a=ice-pwd:${pwd}`, `a=fingerprint:sha-256 ${COLON(fp)}`, `a=setup:${setup}`, 'a=sctp-port:5000', 'a=max-message-size:262144',
  `a=candidate:1 1 udp 2130706431 ${candidate} typ host`].join('\r\n') + '\r\n';

// ---------- STUN: just enough to see who is knocking ----------

function readCheck(msg, pwds) {
  if (msg.length < 20 || msg[0] > 1 || msg.readUInt16BE(0) !== 0x0001 || msg.readUInt32BE(4) !== 0x2112a442) return null;
  let username = null;
  for (let i = 20; i + 4 <= msg.length;) {
    const [type, length] = [msg.readUInt16BE(i), msg.readUInt16BE(i + 2)];
    if (i + 4 + length > msg.length) return null;
    const value = msg.subarray(i + 4, i + 4 + length);
    if (type === 0x0006) username = value.toString('utf8');
    if (type === 0x0008) {
      if (length !== 20 || !username) return null;
      const head = Buffer.from(msg.subarray(0, i));
      head.writeUInt16BE(i - 20 + 24, 2);   // the length as if this were the last attribute
      const [ours, theirs] = username.split(':');
      const pwd = pwds.find(p => timingSafeEqual(createHmac('sha1', p).update(head).digest(), value));
      return pwd ? { ours, theirs, pwd } : null;
    }
    i += 4 + length + ((4 - (length % 4)) % 4);
  }
  return null;
}

// Answers to checks tell a phone its own address as the hub saw it. Behind our relay the library sees
// the relay's, and Firefox gives up on being told it's at 127.0.0.1. So put in the real one, and sign again.
function correctAnswer(msg, phone, pwd) {
  if (msg.length < 20 || msg.readUInt16BE(0) !== 0x0101 || msg.readUInt32BE(4) !== 0x2112a442) return msg;
  for (let i = 20; i + 4 <= msg.length;) {
    const [type, length] = [msg.readUInt16BE(i), msg.readUInt16BE(i + 2)];
    if (type === 0x0020 && length === 8) {
      msg.writeUInt16BE(phone.port ^ 0x2112, i + 6);
      phone.address.split('.').forEach((n, k) => { msg[i + 8 + k] = Number(n) ^ msg[4 + k]; });
    } else if (type === 0x0008) {
      const signed = Buffer.from(msg.subarray(0, i));
      signed.writeUInt16BE(i - 20 + 24, 2);
      createHmac('sha1', pwd).update(signed).digest().copy(msg, i + 4);
    } else if (type === 0x8028) {
      msg.writeUInt32BE((crc32(msg.subarray(0, i)) ^ 0x5354554e) >>> 0, i + 4);
    }
    i += 4 + length + ((4 - (length % 4)) % 4);
  }
  return msg;
}

// ---------- TURN: just enough to be whispered to (src/pairing/whisper.js) ----------

const attribute = (type, value) => {
  const v = Buffer.from(value);
  const head = Buffer.alloc(4);
  head.writeUInt16BE(type, 0);
  head.writeUInt16BE(v.length, 2);
  return Buffer.concat([head, v, Buffer.alloc((4 - (v.length % 4)) % 4)]);
};

/** The username of an Allocate request, '' if it has none yet, or null if this is something else. */
function readAllocate(msg) {
  if (msg.length < 20 || msg.readUInt16BE(0) !== 0x0003 || msg.readUInt32BE(4) !== 0x2112a442) return null;
  for (let i = 20; i + 4 <= msg.length;) {
    const [type, length] = [msg.readUInt16BE(i), msg.readUInt16BE(i + 2)];
    if (type === 0x0006 && i + 4 + length <= msg.length) return msg.toString('utf8', i + 4, i + 4 + length);
    i += 4 + length + ((4 - (length % 4)) % 4);
  }
  return '';
}

/** Turn an Allocate down: 401 asks for the username, 403 says we've had it and that's all. */
function refuse(msg, code, username = null) {
  const list = [attribute(0x0009, [0, 0, Math.floor(code / 100), code % 100]), ...(username === null ? [attribute(0x0014, 'pair2peer'), attribute(0x0015, 'n')] : [])];
  const body = Buffer.concat(list);
  const head = Buffer.from(msg.subarray(0, 20));
  head.writeUInt16BE(0x0113, 0);
  head.writeUInt16BE(body.length + (username === null ? 0 : 24), 2);
  const all = Buffer.concat([head, body]);
  if (username === null) return all;
  const key = createHash('md5').update(`${username}:pair2peer:pair2peer`).digest();
  return Buffer.concat([all, attribute(0x0008, createHmac('sha1', key).update(all).digest())]);
}

// ---------- the port ----------

/**
 * Listens on `port`. `me`: { fp, cert, key, ufrag }, the last three as files and text. `pwds`: the ICE passwords that phones may know us by. `hear(text)`: what somebody
 * says as a username or as our name, to { reply, pwd, … }, or null if that isn't for us. `pwd`: the one that it goes by. `onOpen(caller)`:
 * someone is connected, as { reply, pwd, …, phone: { address, port }, channel, close(reason) }; what it returns is called once with the reason when that's over.
 * `shared`: others on this computer may listen there as well.
 */
export async function openFront({ port, me, pwds, hear, onOpen, shared = false }) {
  const front = dgram.createSocket({ type: 'udp4', reuseAddr: shared });
  const routes = new Map();     // 'address:port' -> { at, theirs, pwd, relay, to, pending }
  const expected = new Map();   // 'port:ufrag' -> { heard, at }: who has said how to reach it. Phones can share a ufrag
  let making = 0, closed = false;

  function shut(route) {
    const { pc, relay } = route;
    route.closed = true;
    route.pc = route.relay = null;
    pc?.close();
    setTimeout(() => relay?.close(), GOODBYE_MS);        // the library tells the phone
  }

  // A connection for one phone, reached through a relay socket of its own.
  function connect(route, heard, phone) {
    if (making >= MOST_AT_ONCE) return;          // it goes on calling
    const { reply, pwd } = heard;
    making++;
    let made = () => { making--; made = () => {}; };
    route.relay = dgram.createSocket('udp4');
    route.relay.bind(0, '127.0.0.1', () => {
      if (route.closed) return made();
      const pc = new PeerConnection('phone', { iceServers: [], bindAddress: '127.0.0.1', disableAutoNegotiation: true, certificatePemFile: me.cert, keyPemFile: me.key, maxMessageSize: 262144 });
      route.pc = pc;
      const channel = Object.assign(new EventTarget(), { readyState: 'connecting', send: data => { if (dc.isOpen()) dc.sendMessage(data); } });
      let over = null;
      const end = reason => {
        if (route.closed) return;
        route.closed = true;
        channel.readyState = 'closed';
        made();
        clearTimeout(timer);
        over?.(reason);
        setTimeout(() => shut(route), 50);   // not from within its own callback
        if (routes.get(route.id) === route) routes.delete(route.id);
      };
      route.end = end;
      const timer = setTimeout(() => { if (channel.readyState !== 'open') end('it took too long'); }, CONNECT_MS);
      pc.onLocalCandidate(candidate => {
        const [, host, p] = / (127\.0\.0\.1) (\d+) typ host/.exec(candidate) ?? [];
        if (!host || route.to || route.closed) return;
        route.to = Number(p);
        pc.setRemoteDescription(sdpOf('answer', { ...reply, setup: 'active', candidate: `127.0.0.1 ${route.relay.address().port}` }), 'answer');
        for (const msg of route.pending.splice(0)) route.relay.send(msg, route.to, '127.0.0.1');
      });
      pc.onStateChange(s => { if (['disconnected', 'failed', 'closed'].includes(s)) end(`connection ${s}`); });
      const dc = pc.createDataChannel('pair2peer');
      dc.onOpen(() => {
        channel.readyState = 'open';
        made();
        clearTimeout(timer);
        over = onOpen({ ...heard, phone, channel, close: end });
      });
      dc.onMessage(data => channel.dispatchEvent(Object.assign(new Event('message'), { data })));
      dc.onClosed(() => end('the other device disconnected'));
      route.relay.on('message', msg => { if (!closed) front.send(correctAnswer(msg, phone, pwd), phone.port, phone.address); });
      pc.setLocalDescription('offer', { iceUfrag: me.ufrag, icePwd: pwd });
    });
  }

  front.on('message', (msg, from) => {
    const username = readAllocate(msg);
    if (username !== null) {
      front.send(refuse(msg, username ? 403 : 401, username || null), from.port, from.address);
      if (username) onHeard(username);
      return;
    }
    const id = `${from.address}:${from.port}`;
    let route = routes.get(id);
    // Phones try again, and their ports come round again: a new ICE ufrag means a new attempt.
    const check = readCheck(msg, pwds);
    if (check && check.ours !== me.ufrag) return void onHeard(check.ours);
    if (check && check.theirs !== route?.theirs) {
      route?.end?.('it started over');
      if (routes.size >= MAX_ROUTES) return;
      routes.set(id, route = { id, theirs: check.theirs, pwd: check.pwd, relay: null, to: null, pending: [], closed: false });
    }
    if (check && !route.relay && !route.closed) {
      const known = expected.get(`${from.port}:${check.theirs}`);
      if (known?.heard.pwd === check.pwd) connect(route, known.heard, from);
    }
    if (!route) return;
    route.at = Date.now();
    if (route.to) route.relay?.send(msg, route.to, '127.0.0.1');
    else if (route.relay && route.pending.length < 20) route.pending.push(msg);
  });

  // Its checks may have come first, and been left waiting.
  async function onHeard(text) {
    const heard = await hear(text);
    if (!heard) return;
    const { reply, pwd } = heard;
    for (const p of reply.ports) expected.set(`${p}:${reply.ufrag}`, { heard, at: Date.now() });
    for (const r of routes.values()) {
      const [host, p] = r.id.split(':');
      if (r.theirs === reply.ufrag && r.pwd === pwd && reply.ports.includes(Number(p)) && !r.relay && !r.closed) connect(r, heard, { address: host, port: Number(p) });
    }
  }

  const sweep = setInterval(() => {
    const old = Date.now() - IDLE_MS;
    for (const [id, r] of routes) if (r.at < old && !r.pc) routes.delete(id);
    for (const [key, e] of expected) if (e.at < old) expected.delete(key);
  }, 10000);

  await new Promise((resolve, reject) => { front.once('error', reject); front.bind(port, '0.0.0.0', resolve); });
  return {
    socket: front,
    close() { closed = true; clearInterval(sweep); front.close(); for (const r of routes.values()) shut(r); },
  };
}
