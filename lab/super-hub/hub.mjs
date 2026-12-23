// A super-hub: a member of the group with abilities no browser page can have (see
// src/group/capabilities.js). It runs on a computer that stays on.
//
//   reachable   one code that always works: print it, or let any member show it
//   store       keeps the drawing when everyone has left, and across restarts
//
// Phones need nothing new for this. The hub's code is an ordinary offer that never goes stale, and
// they scan and answer it as they would another phone's, knocking included (docs/protocol.md 1.3).
// What's special is on this side: one UDP port, where any number of phones can arrive at once.
//
//   cd lab/super-hub && npm install
//   node hub.mjs [--address 192.168.1.20] [--port 4434] [--state ./state] [--app https://…/pair2peer/]
//
// How a phone gets in. Its checks reach our port with a valid integrity, so it knows the password in
// our code. From there we need its ICE credentials: either the ones that follow from that password, or
// the ones it knocks. Then it gets a connection of its own (libdatachannel), behind a small relay on
// this machine, since the library can't share one port between phones that all use the same code.
// Its certificate isn't known beforehand, so any is let through DTLS, and the first thing it must send
// is the proof: an HMAC with the code's password over both fingerprints. Nothing counts before that.

import dgram from 'node:dgram';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHmac, randomBytes, timingSafeEqual, X509Certificate } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { generate } from 'lean-qr';
import { PeerConnection } from 'node-datachannel';
import { encodeSDP, hexToBytes } from '../../src/codec/sdp-codec-v3.js';
import { codeToLink } from '../../src/codec/link.js';
import { codeToText } from '../../src/codec/text.js';
import { KnockReader, agreedCreds, isProof, proves } from '../../src/pairing/knock.js';
import { Group, cleanName } from '../../src/group/group.js';
import { EVERYONE } from '../../src/group/capabilities.js';
import { mountStore } from './store.mjs';

const PROOF_MS = 10000;
const ATTEMPT_MS = 1500;         // a pause this long separates one attempt to get in from the next
const IDLE_MS = 60000;           // forget a source that has gone quiet
const MAX_ROUTES = 2000;
const COLON = bytes => [...bytes].map(b => b.toString(16).padStart(2, '0').toUpperCase()).join(':');

export const lanAddress = () => Object.values(os.networkInterfaces()).flat().find(i => i.family === 'IPv4' && !i.internal)?.address;

// ---------- identity: made once, then kept, because printed codes depend on it ----------

function identity(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const [key, cert, secret] = ['key.pem', 'cert.pem', 'code.json'].map(f => path.join(dir, f));
  if (!fs.existsSync(cert)) {
    execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '7300', '-subj', '/CN=pair2peer hub', '-keyout', key, '-out', cert], { stdio: 'pipe' });
    fs.chmodSync(key, 0o600);
  }
  if (!fs.existsSync(secret)) fs.writeFileSync(secret, JSON.stringify({ ufrag: randomBytes(3).toString('base64'), pwd: randomBytes(18).toString('base64') }), { mode: 0o600 });
  const fp = hexToBytes(new X509Certificate(fs.readFileSync(cert)).fingerprint256);
  return { key, cert, fp, ...JSON.parse(fs.readFileSync(secret, 'utf8')) };
}

// ---------- STUN: just enough to see who is knocking ----------

function readCheck(msg, pwd) {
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
      return timingSafeEqual(createHmac('sha1', pwd).update(head).digest(), value) ? { ours, theirs } : null;
    }
    i += 4 + length + ((4 - (length % 4)) % 4);
  }
  return null;
}

// ---------- the hub ----------

export async function startHub({ address = lanAddress(), port = 4434, state = './state', app = 'https://alexandrosm.github.io/pair2peer/', name = `Hub ${os.hostname()}`, log = console.log } = {}) {
  const me = identity(state);
  const sdpOf = (type, { ufrag, pwd, fp, setup, candidate }) => ['v=0', 'o=- 1 1 IN IP4 0.0.0.0', 's=-', 't=0 0', 'a=group:BUNDLE 0', 'm=application 9 UDP/DTLS/SCTP webrtc-datachannel', 'c=IN IP4 0.0.0.0',
    'a=mid:0', `a=ice-ufrag:${ufrag}`, `a=ice-pwd:${pwd}`, `a=fingerprint:sha-256 ${COLON(fp)}`, `a=setup:${setup}`, 'a=sctp-port:5000', 'a=max-message-size:262144',
    `a=candidate:1 1 udp 2130706431 ${candidate} typ host`].join('\r\n') + '\r\n';
  const code = encodeSDP(sdpOf('offer', { ...me, setup: 'actpass', candidate: `${address} ${port}` }), 'offer');
  const agreed = await agreedCreds(me.pwd);
  const group = new Group({ fp: me.fp });
  const store = mountStore(path.join(state, 'drawing.json'));

  const front = dgram.createSocket('udp4');
  const routes = new Map();     // 'address:port' -> { at, theirs, relay, to, pending }
  const readers = new Map();    // address -> { reader, at }: knocks, by device
  const found = new Map();      // ICE ufrag -> credentials learnt from knocks

  function shut(route) {
    route.closed = true;
    route.pc?.close();
    route.relay?.close();
    route.pc = route.relay = null;
  }

  // A connection for one phone, reached through a relay socket of its own.
  function admit(route, creds, phone) {
    route.relay = dgram.createSocket('udp4');
    route.relay.bind(0, '127.0.0.1', () => {
      if (route.closed) return;
      const pc = new PeerConnection('phone', { iceServers: [], bindAddress: '127.0.0.1', disableAutoNegotiation: true, disableFingerprintVerification: true, certificatePemFile: me.cert, keyPemFile: me.key, maxMessageSize: 262144 });
      route.pc = pc;
      const channel = Object.assign(new EventTarget(), { readyState: 'connecting', send: data => { if (dc.isOpen()) dc.sendMessage(data); } });
      const early = [];
      let link = null;
      const end = reason => {
        if (route.closed) return;
        route.closed = true;
        channel.readyState = 'closed';
        clearTimeout(timer);
        if (link) group.remove(link, reason);
        setTimeout(() => shut(route), 50);   // not from within its own callback
        if (routes.get(route.id) === route) routes.delete(route.id);
      };
      route.end = end;
      const timer = setTimeout(() => { if (!link) end('no proof'); }, PROOF_MS);
      pc.onLocalCandidate(candidate => {
        const [, host, p] = / (127\.0\.0\.1) (\d+) typ host/.exec(candidate) ?? [];
        if (!host || route.to) return;
        route.to = Number(p);
        pc.setRemoteDescription(sdpOf('answer', { ...creds, fp: new Uint8Array(32), setup: 'active', candidate: `127.0.0.1 ${route.relay.address().port}` }), 'answer');
        for (const msg of route.pending.splice(0)) route.relay.send(msg, route.to, '127.0.0.1');
      });
      pc.onStateChange(s => { if (['disconnected', 'failed', 'closed'].includes(s)) end(`connection ${s}`); });
      const dc = pc.createDataChannel('pair2peer');
      dc.onMessage(data => {
        if (link) return void channel.dispatchEvent(Object.assign(new Event('message'), { data }));
        early.push(data);
        if (!isProof(data) || route.checking) return;
        route.checking = true;
        const fp = hexToBytes(pc.remoteFingerprint().value);
        proves(data, me.pwd, me.fp, fp).then(ok => {
          if (!ok || route.closed) return end('a wrong proof');
          channel.readyState = 'open';
          clearTimeout(timer);
          link = group.add({ fp, channel, close: () => end('replaced'), early: early.filter(m => !isProof(m)) });
        });
      });
      dc.onClosed(() => end('the other device disconnected'));
      route.relay.on('message', msg => front.send(msg, phone.port, phone.address));
      pc.setLocalDescription('offer', { iceUfrag: me.ufrag, icePwd: me.pwd });
    });
  }

  front.on('message', (msg, from) => {
    const id = `${from.address}:${from.port}`;
    let route = routes.get(id);
    // Phones try again, and their ports come round again: a new ICE ufrag means a new attempt.
    const check = readCheck(msg, me.pwd);
    if (check?.ours === me.ufrag && check.theirs !== route?.theirs) {
      route?.end?.('it started over');
      if (routes.size >= MAX_ROUTES) return;
      routes.set(id, route = { id, theirs: check.theirs, relay: null, to: null, pending: [], closed: false });
      const known = check.theirs === agreed.ufrag ? agreed : found.get(check.theirs);
      if (known) admit(route, known, from);
      else listen(from);
    }
    if (!route) return;
    route.at = Date.now();
    if (route.to) route.relay?.send(msg, route.to, '127.0.0.1');
    else if (route.relay && route.pending.length < 20) route.pending.push(msg);
  });

  // A port we haven't heard from: part of a message, or the connection the message is about.
  function listen({ address, port: from }) {
    const now = Date.now();
    let heard = readers.get(address);
    if (!heard || now - heard.at > ATTEMPT_MS) readers.set(address, heard = { reader: new KnockReader(me.pwd), queue: Promise.resolve() });
    heard.at = now;
    heard.queue = heard.queue.then(async () => {
      const reply = await heard.reader.hear([from]);
      if (!reply) return;
      if (readers.get(address) === heard) readers.delete(address);   // whatever comes next is a new attempt
      found.set(reply.ufrag, reply);
      for (const r of routes.values()) {
        const [host, p] = r.id.split(':');
        if (r.theirs === reply.ufrag && !r.relay && !r.closed) admit(r, reply, { address: host, port: Number(p) });
      }
    });
  }
  const sweep = setInterval(() => {
    const old = Date.now() - IDLE_MS;
    for (const [id, r] of routes) if (r.at < old && !r.pc) routes.delete(id);
    for (const [a, h] of readers) if (h.at < old) { readers.delete(a); found.clear(); }
  }, 10000);

  group.addEventListener('join', ({ detail: { link } }) => {
    group.send({ type: 'hello', app: 'pair2peer', version: 'hub', device: name, keeps: true, kind: 'hub', can: [...Object.keys(EVERYONE), 'reachable', 'store'], code: codeToText(code) }, [link]);
    log(`Joined: ${COLON(link.fp).slice(0, 11)}… (${group.size} here)`);
  });
  group.addEventListener('leave', ({ detail: { link, reason } }) => log(`Left: ${link.name}, ${reason} (${group.size} here)`));
  group.addEventListener('message', ({ detail: { link, msg } }) => {
    if (msg.type === 'hello') group.describe(link, { name: cleanName(msg.device) });
    else store.receive(msg, answer => group.send(answer, [link]));
  });

  await new Promise((resolve, reject) => { front.once('error', reject); front.bind(port, '0.0.0.0', resolve); });
  return {
    code, link: codeToLink(code, app), group, store,
    close() { clearInterval(sweep); group.leave(); setTimeout(() => { front.close(); for (const r of routes.values()) shut(r); }, 200); },
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const arg = n => { const i = process.argv.indexOf(`--${n}`); return i < 0 ? undefined : process.argv[i + 1]; };
  const options = { address: arg('address'), port: arg('port') && Number(arg('port')), state: arg('state') ?? fileURLToPath(new URL('./state', import.meta.url)), app: arg('app') };
  const hub = await startHub(Object.fromEntries(Object.entries(options).filter(([, v]) => v !== undefined)));
  const qr = generate(hub.link);
  console.log(`\n${qr.toString({ on: '  ', off: '██', padX: 4, padY: 2 })}\n\nScan this with a phone's camera, or in the app. The code always works, so it can be printed:\n${hub.link}\n\nKeep the state folder: printed codes depend on it. Anyone who sees the code and is on this\nnetwork can join. Turn on Groups in the app (Experiments) to be linked to everyone else here.\n`);
}
