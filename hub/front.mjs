// How phones get connected to a hub: one UDP port, where any number of them can arrive at once. It takes in whoever says how to reach it, and
// has the certificate that it says. Whether that one gets in is none of its business (hub.mjs).
//
// (It's the same port in both kinds of networks, IPv4 and IPv6. At home and for everything that a code says it's the first. The second is for those that write to us from elsewhere:
// no router changes an address there, and so the two find each other where nothing else would do.)
//
// A phone says how to reach it in one of three ways: as a username for a TURN server, which it takes us for (src/pairing/whisper.js), in the
// name that it calls us by (src/pairing/nameplate.js), or in a letter (src/pairing/afar.js). Then it gets a connection of its own (libdatachannel), behind a small relay on this
// machine, since the library can't share one port between phones that all use the same code.

import dgram from 'node:dgram';
import { randomBytes } from 'node:crypto';
import { PeerConnection } from 'node-datachannel';
import { deriveCreds, parseSDP } from '../src/codec/sdp-codec-v3.js';
import { isPlain } from './address.mjs';
import { askWhere, correctAnswer, readAllocate, readCheck, readWhere, refuse } from './stun.mjs';

const CONNECT_MS = 10000;
const IDLE_MS = 60000;           // forget a source that has gone quiet
const GOODBYE_MS = 200;
const MAX_ROUTES = 2000;
const MOST_AT_ONCE = 30;         // connections in the making. Each takes some work, and anybody in the network can ask for one
const MOST_WAYS = 12;            // to one phone. It says itself which ones there are
const WHERE_MS = 800;
const COLON = bytes => [...bytes].map(b => b.toString(16).padStart(2, '0').toUpperCase()).join(':');

const candidatesIn = text => [...String(text).matchAll(/candidate:\S+ 1 udp \d+ (\S+) (\d+) typ /gi)].map(([, addr, port]) => ({ addr, port: Number(port) }));
const lineOf = ({ address, port, outside = false }, i = 0) => `candidate:${i + 1} 1 udp ${outside ? 1694498815 - i : 2130706431 - i} ${address} ${port} typ ${outside ? 'srflx raddr 0.0.0.0 rport 0' : 'host'}`;
/** What a hub says of itself, or what it knows of a phone. `places`: where that is, as { address, port, outside }. `outside`: as seen from the internet. */
export const sdpOf = ({ ufrag, pwd, fp, setup, places }) => ['v=0', 'o=- 1 1 IN IP4 0.0.0.0', 's=-', 't=0 0', 'a=group:BUNDLE 0', 'm=application 9 UDP/DTLS/SCTP webrtc-datachannel', 'c=IN IP4 0.0.0.0',
  'a=mid:0', `a=ice-ufrag:${ufrag}`, `a=ice-pwd:${pwd}`, `a=fingerprint:sha-256 ${COLON(fp)}`, `a=setup:${setup}`, 'a=sctp-port:5000', 'a=max-message-size:262144',
  ...places.map((place, i) => `a=${lineOf(place, i)}`)].join('\r\n') + '\r\n';

// ---------- the port ----------

/**
 * Listens on `port`. `me`: { fp, cert, key, ufrag }, the last three as files and text. `pwds()`: the ICE passwords that phones may know us by. `hear(text)`: what somebody
 * says as a username or as our name, to { reply, pwd, … }, or null if that isn't for us. `pwd`: the one that it goes by. `onOpen(caller)`:
 * someone is connected, as { reply, pwd, …, from, channel, close(reason) }; what it returns is called once with the reason when that's over. `from`: the addresses that it calls from.
 * `shared`: others on this computer may listen there as well.
 */
export async function openFront({ port, me, pwds, hear, onOpen, shared = false }) {
  const front = dgram.createSocket({ type: 'udp4', reuseAddr: shared }), front6 = shared ? null : dgram.createSocket({ type: 'udp6', ipv6Only: true });
  const send = (msg, { address, port }) => { try { if (!closed) (address.includes(':') ? front6 : front)?.send(msg, port, address, () => {}); } catch { /* it isn't on such a network */ } };
  const heard = new Map();      // what somebody has said -> { reply, pwd, …, at, call }: who has said how to reach it
  const calls = new Set();      // see connect()
  const routes = new Map();     // 'address:port' -> { id, phone, theirs, pwd, call, relay, pending, at }: a way that a phone's packets take. It may have several, at home and around by the router
  const asked = new Map();      // who has been asked where we are -> what to do with the answer
  let making = 0, closed = false;

  // Between a phone and the library, which gets to see each way as an address of its own.
  function link(route, call) {
    route.call = call;
    call.routes.add(route);
    const relay = route.relay = dgram.createSocket('udp4');
    relay.on('message', msg => send(correctAnswer(msg, route.phone, route.pwd), route.phone));
    relay.bind(0, '127.0.0.1', () => { if (route.call === call) { route.bound = relay.address().port; call.ready(route); } });
  }
  function pass(route, msg) {
    if (route.bound && route.call.to) route.relay.send(msg, route.call.to, '127.0.0.1');
    else if (route.pending.length < 20) route.pending.push(msg);
  }

  /**
   * A connection for one phone: { ours, pwd, pc, to, routes, channel, ready(route), end(reason) }, or null if there are too many in the making. `ours`, `pwd`: what the phone calls us by. `begin(pc)`: who starts
   * is told to the library there. `tell(route)`: it has to hear about this way. `to`: the library's port for it. `opened(call)`: it's up; what that returns is called when it's over.
   */
  function connect({ ours, pwd, channelIs, begin, tell, opened }) {
    if (making >= MOST_AT_ONCE) return null;          // it goes on calling
    making++;
    let made = () => { making--; made = () => {}; }, over = null, done = false, dc = null;
    const channel = Object.assign(new EventTarget(), { readyState: 'connecting', send: data => { if (dc?.isOpen()) dc.sendMessage(data); } });
    const call = {
      ours, pwd, pc: null, to: null, routes: new Set(), channel,
      get from() { return [...call.routes].filter(r => r.heard).map(r => r.phone.address); },
      // The library says where it is, and has to hear from us about one way at least.
      ready(route) {
        if (done || !route.bound || !call.to) return;
        tell(call, route);
        for (const msg of route.pending.splice(0)) pass(route, msg);
      },
      end(reason) {
        if (done) return;
        done = true;
        channel.readyState = 'closed';
        made();
        clearTimeout(timer);
        over?.(reason);
        channel.dispatchEvent(new Event('close'));
        for (const route of call.routes) if (routes.get(route.id) === route) routes.delete(route.id);
        calls.delete(call);
        setTimeout(() => shut(call), 50);   // not from within its own callback
      },
    };
    calls.add(call);
    const timer = setTimeout(() => { if (channel.readyState !== 'open') call.end('it took too long'); }, CONNECT_MS);
    const pc = call.pc = new PeerConnection('phone', { iceServers: [], bindAddress: '127.0.0.1', disableAutoNegotiation: true, certificatePemFile: me.cert, keyPemFile: me.key, maxMessageSize: 262144 });
    pc.onLocalCandidate(candidate => {
      const [, at] = / 127\.0\.0\.1 (\d+) typ host/.exec(candidate) ?? [];
      if (!at || call.to || done) return;
      call.to = Number(at);
      for (const route of call.routes) call.ready(route);
    });
    pc.onStateChange(s => { if (['disconnected', 'failed', 'closed'].includes(s)) call.end(`connection ${s}`); });
    dc = pc.createDataChannel('pair2peer', channelIs);
    dc.onOpen(() => {
      channel.readyState = 'open';
      made();
      clearTimeout(timer);
      over = opened(call) ?? null;
      channel.dispatchEvent(new Event('open'));
    });
    dc.onMessage(data => channel.dispatchEvent(Object.assign(new Event('message'), { data })));
    dc.onClosed(() => call.end('the other device disconnected'));
    begin(pc);
    return call;
  }
  function shut({ pc, routes }) {
    pc?.close();
    setTimeout(() => { for (const { relay } of routes) try { relay?.close(); } catch { /* it is */ } }, GOODBYE_MS);        // the library tells the phone
  }
  const inside = route => ({ address: '127.0.0.1', port: route.bound });

  // ---------- those that have our code, and call us by the name that all hubs have ----------

  function answer(them, route) {
    let told = false;
    const call = them.call ?? connect({
      ours: me.ufrag, pwd: them.pwd, channelIs: {},
      begin: pc => pc.setLocalDescription('offer', { iceUfrag: me.ufrag, icePwd: them.pwd }),
      // (It finds out about other ways by itself.)
      tell(call, route) { if (!told) call.pc.setRemoteDescription(sdpOf({ ...them.reply, setup: 'active', places: [inside(route)] }), 'answer'); told = true; },
      opened(call) {
        const over = onOpen({ ...them, get from() { return call.from; }, channel: call.channel, close: call.end });
        return reason => { if (them.call === call) them.call = null; over?.(reason); };
      },
    });
    if (!call) return;
    them.call = call;
    link(route, call);
  }
  /**
   * Who is that? The one that has named this port. Behind a router it's another port, so then the name alone has to do. But a phone may have one that follows from its key, and
   * that's the same each time that it tries. Then we haven't heard from this try yet.
   */
  const whoIs = ({ phone, theirs, pwd }) => {
    const all = [...heard.values()].filter(h => h.reply.ufrag === theirs && h.pwd === pwd).reverse();
    return all.find(h => h.reply.ports.includes(phone.port)) ?? all.find(({ reply }) => deriveCreds(reply.fp).ufrag !== theirs) ?? null;
  };
  // Its checks may have come first, and been left waiting.
  async function onHeard(text) {
    const them = heard.get(text) ?? await hear(text);
    if (!them) return;
    heard.delete(text);
    heard.set(text, Object.assign(them, { at: Date.now() }));           // the last one
    for (const route of routes.values()) if (!route.call && route.theirs === them.reply.ufrag && whoIs(route) === them) answer(them, route);
  }

  // ---------- those that write to us ----------

  /**
   * A connection to somebody who writes to us, as src/pairing/afar.js wants it: like a browser's. It has names of its own. We call them, too: routers let in only what answers somebody
   * inside. `places()`: resolves to where they can call us. `ended(reason)`: for whoever uses it to set.
   */
  function open(places) {
    const pc = Object.assign(new EventTarget(), { signalingState: 'stable', remoteDescription: null, localDescription: null, iceConnectionState: 'new', connectionState: 'new' });
    const channel = new EventTarget(), early = [], names = { ufrag: randomBytes(6).toString('base64'), pwd: randomBytes(18).toString('base64') };
    let call = null, theirs = null;
    const keep = e => early.push(e.data), fail = () => { pc.connectionState = 'failed'; pc.dispatchEvent(new Event('connectionstatechange')); };
    const reach = ({ addr: address, port }) => {
      const id = `${address}:${port}`;
      if (!call || !isPlain(address) || routes.has(id) || call.routes.size >= MOST_WAYS) return;
      const route = { id, phone: { address, port }, theirs: theirs.ufrag, pwd: names.pwd, call: null, relay: null, pending: [], at: Date.now() };
      routes.set(id, route);
      link(route, call);
    };
    Object.assign(pc, {
      async setRemoteDescription({ sdp }) {
        theirs = parseSDP(sdp);
        pc.remoteDescription = { type: 'offer', sdp };
        const where = await places();
        if (pc.signalingState === 'closed') return;
        call = connect({
          ours: names.ufrag, pwd: names.pwd, channelIs: { negotiated: true, id: 0 },
          begin(it) {
            it.setRemoteDescription(sdpOf({ ...theirs, setup: 'actpass', places: [] }), 'offer');
            it.setLocalDescription('answer', { iceUfrag: names.ufrag, icePwd: names.pwd });
          },
          tell: (call, route) => call.pc.addRemoteCandidate(lineOf(inside(route), [...call.routes].indexOf(route)), '0'),
          opened: call => {
            channel.send = data => call.channel.send(data);
            channel.readyState = 'open';
            channel.dispatchEvent(new Event('open'));
            return reason => { channel.readyState = 'closed'; socket.ended?.(reason); channel.dispatchEvent(new Event('close')); fail(); };
          },
        });
        if (!call) throw new Error('there are too many at once');
        call.channel.addEventListener('message', ({ data }) => channel.dispatchEvent(Object.assign(new Event('message'), { data })));
        call.channel.addEventListener('close', () => { if (channel.readyState === 'connecting') fail(); });
        pc.localDescription = { type: 'answer', sdp: sdpOf({ ...names, fp: me.fp, setup: 'active', places: where }) };
        theirs.cands.forEach(reach);
      },
      createAnswer: async () => pc.localDescription,
      async setLocalDescription() {},
      async addIceCandidate({ candidate }) { candidatesIn(candidate).forEach(reach); },
      close() { pc.signalingState = 'closed'; call?.end('it is over'); },
    });
    Object.assign(channel, { readyState: 'connecting', send() {} });
    channel.addEventListener('message', keep);
    const socket = { pc, channel, early, ended: null, listen: () => channel.removeEventListener('message', keep), get from() { return call?.from ?? []; }, close: reason => call?.end(reason) };
    return socket;
  }

  /** Where do our calls come from, as seen by `server`, { host, port }? Resolves to { address, port }, or null. */
  const where = (server, ms = WHERE_MS) => new Promise(resolve => {
    const id = randomBytes(12), key = id.toString('hex'), end = answer => { clearTimeout(timer); asked.delete(key); resolve(answer); }, timer = setTimeout(end, ms, null);
    asked.set(key, end);
    front.send(askWhere(id), server.port, server.host, err => { if (err) end(null); });
  });

  // ---------- everything that arrives ----------

  const pwdsFor = ours => { const call = ours === me.ufrag ? null : [...calls].find(c => c.ours === ours); return call ? [call.pwd] : pwds(); };
  for (const socket of [front, front6]) socket?.on('message', (msg, from) => {
    const username = readAllocate(msg);
    if (username !== null) {
      send(refuse(msg, username ? 403 : 401, username || null), from);
      if (username) onHeard(username);
      return;
    }
    if (asked.size) { const answer = readWhere(msg); if (answer && asked.has(answer.id)) return asked.get(answer.id)(answer); }
    const id = `${from.address}:${from.port}`;
    let route = routes.get(id);
    // Phones try again, and their ports come round again: a new ICE ufrag means a new attempt.
    const check = readCheck(msg, pwdsFor), written = check && check.ours !== me.ufrag ? [...calls].find(c => c.ours === check.ours) : null;
    if (check && check.ours !== me.ufrag && !written) return void onHeard(check.ours);
    if (check && check.theirs !== route?.theirs) {
      route?.call?.end('it started over');
      if (routes.size >= MAX_ROUTES) return;
      routes.set(id, route = { id, phone: { address: from.address, port: from.port }, theirs: check.theirs, pwd: check.pwd, call: null, relay: null, pending: [] });
    }
    if (!route) return;
    route.at = Date.now();
    route.heard = true;
    if (check && !route.call) { const them = written ? null : whoIs(route); if (written) link(route, written); else if (them) answer(them, route); }
    pass(route, msg);
  });

  const sweep = setInterval(() => {
    const old = Date.now() - IDLE_MS;
    for (const [id, r] of routes) if (r.at < old && !r.call) routes.delete(id);
    for (const [text, them] of heard) if (them.at < old && !them.call) heard.delete(text);
  }, 10000);

  await new Promise((resolve, reject) => { front.once('error', reject); front.bind(port, '0.0.0.0', resolve); });
  front6?.on('error', () => {});                 // not every computer has that
  front6?.bind(port, '::');
  return {
    socket: front, open, where,
    /** Has somebody with this certificate said how to reach it here, just now? */
    knows: fp => [...heard.values()].some(h => Buffer.compare(h.reply.fp, fp) === 0),
    close() {
      if (closed) return;
      closed = true;
      clearInterval(sweep);
      front.close();
      try { front6?.close(); } catch { /* there is none */ }
      for (const call of calls) shut(call);
    },
  };
}
