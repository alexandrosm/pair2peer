import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseSDP } from '../../src/codec/sdp-codec-v3.js';
import { calledAt, callFrom, goOnWith, newSocket, openSocket, sectionsOf } from '../../src/pairing/ports.js';
import { answerCall, callingCreds, reacts } from '../../src/pairing/meet.js';
import { Sockets } from '../../src/pairing/sockets.js';

const sleep = ms => new Promise(r => setTimeout(r, ms));
const fp = n => new Uint8Array(32).fill(n), OURS = { ufrag: 'knck', pwd: 'ourPasswordWhileWeWait00' }, THEIRS = { ufrag: 'AbC1', pwd: 'theirPasswordWhenTheyCall' };

/** As Chrome has it, as far as that matters here: every section has a port of its own, and transports say when somebody calls or answers. */
class Peer extends EventTarget {
  static all = [];
  static port = 40000;
  static onLocal = () => {};
  signalingState = 'stable';
  iceConnectionState = 'new';
  sctp = null;
  heard = [];                    // their descriptions
  #transceivers = [];
  constructor(config = {}) { super(); this.config = config; Peer.all.push(this); }
  #transport() { const x = Object.assign(new EventTarget(), { state: 'new' }); x.iceTransport = Object.assign(new EventTarget(), { state: 'new' }); return x; }
  addTransceiver(kind, { direction }) { const t = { kind, direction, mid: null, sender: { transport: null }, setCodecPreferences(list) { t.codecs = list; } }; this.#transceivers.push(t); return t; }
  getTransceivers() { return this.#transceivers; }
  createDataChannel() { return this.channel = Object.assign(new EventTarget(), { readyState: 'connecting' }); }
  #say(kinds) {
    return ['v=0', 's=-', 't=0 0', `a=group:BUNDLE ${kinds.map((_, i) => i).join(' ')}`, ...kinds.flatMap((kind, i) => [`m=${kind} 9 x`, 'c=IN IP4 0.0.0.0', 'a=ice-ufrag:own', 'a=ice-pwd:ownownownownownownownown', `a=fingerprint:sha-256 ${Array(32).fill('01').join(':')}`, 'a=setup:actpass', `a=mid:${i}`,
      ...(kind === 'application' ? ['a=sctp-port:5000', 'a=max-message-size:262144'] : ['a=inactive', 'a=rtpmap:0 PCMU/8000'])]), ''].join('\r\n');
  }
  async createOffer() { return { type: 'offer', sdp: this.#say([...this.#transceivers.map(t => t.kind), 'application']) }; }
  async createAnswer() { return { type: 'answer', sdp: this.heard.at(-1).sdp }; }
  async setLocalDescription({ type, sdp }) {
    this.localDescription = { type, sdp: sdp.replace(/^(a=mid:\S+)\r\n/gm, (_, line) => `${line}\r\na=candidate:1 1 udp 2122260223 192.168.1.9 ${Peer.port++} typ host\r\n`) };
    if (type === 'answer' && !this.#transceivers.length) for (const { mid, sdp: s } of sectionsOf(sdp)) if (s.startsWith('m=audio')) this.#transceivers.push({ mid, sender: { transport: null } });
    this.#transceivers.forEach((t, i) => { t.mid ??= String(i); t.sender.transport ??= this.#transport(); });
    Peer.onLocal(this);
  }
  async setRemoteDescription(d) { this.heard.push(d); if (d.type !== 'offer') this.sctp ??= { transport: this.#transport() }; }
  dtls(mid) { return this.#transceivers.find(t => t.mid === mid)?.sender.transport ?? this.sctp.transport; }
  /** Somebody calls there. */
  call(mid) {
    if (mid !== null) this.ice(mid, 'checking');
    this.iceConnectionState = 'checking';
    this.dispatchEvent(new Event('iceconnectionstatechange'));
  }
  ice(mid, state) { const x = this.dtls(mid).iceTransport; x.state = state; x.dispatchEvent(new Event('statechange')); }
  encrypted(mid) { const x = this.dtls(mid); x.state = 'connected'; x.dispatchEvent(new Event('statechange')); }
  close() { this.signalingState = 'closed'; }
}
const { RTCPeerConnection: before } = globalThis;
const asChrome = async fn => {
  Object.defineProperty(navigator, 'userAgent', { value: 'Chrome/159.0', configurable: true });
  globalThis.RTCPeerConnection = Peer;
  Object.assign(Peer, { all: [], onLocal: () => {} });
  try { await fn(); } finally { globalThis.RTCPeerConnection = before; delete navigator.userAgent; }
};
const parts = ({ sdp }) => sectionsOf(sdp).map(s => ({ ...s, off: /^m=\w+ 0 /.test(s.sdp), ufrag: parseSDP(s.sdp).ufrag }));

test('a connection waits at many ports, and goes on with the one where somebody has called', () => asChrome(async () => {
  const { pc } = await openSocket({ certificates: [] }, OURS, 4);
  assert.equal(pc.config.bundlePolicy, 'max-compat', 'or they would share a port from the start');
  assert.deepEqual(parts(pc.localDescription).map(p => [p.mid, p.ufrag]), [['0', 'knck'], ['1', 'knck'], ['2', 'knck'], ['3', 'knck']]);
  assert.equal(new Set(parseSDP(pc.localDescription.sdp).cands.map(c => c.port)).size, 4);
  pc.call('1');
  assert.deepEqual(calledAt(pc), ['1']);
  // Not that one
  assert.equal(await goOnWith({ pc }, '1', { names: { ...THEIRS, ufrag: 'Nope' }, fp: fp(1) }, 5), false);
  // Another section must hear nothing: the other side takes the one where the encryption begins.
  setTimeout(() => pc.ice('1', 'connected'));
  assert.equal(await goOnWith({ pc }, '1', { names: THEIRS, fp: fp(2) }, 500), true);
  const [wrong, guess, answer] = pc.heard;
  assert.deepEqual([wrong.type, guess.type, answer.type], ['pranswer', 'pranswer', 'answer']);
  assert.deepEqual(parts(guess).map(p => p.ufrag), ['nobody', 'AbC1', 'nobody', 'nobody']);
  assert.ok(parts(guess).every(p => !p.off));
  assert.deepEqual(parts(answer).map(p => p.off), [true, false, true, false]);
  assert.match(answer.sdp, /^a=group:BUNDLE 1 3\r$/m);
  assert.deepEqual([...new Set(parts(answer).map(p => parseSDP(p.sdp).fp.join()))], [fp(2).join()]);
  assert.ok(!/a=candidate/.test(answer.sdp));
}));

test('the port of the data channel is as good as any other', () => asChrome(async () => {
  const { pc } = await openSocket({}, OURS, 3);
  pc.call(null);                                             // Chrome doesn't say where, in that case
  assert.deepEqual(calledAt(pc), ['2']);
  setTimeout(() => pc.ice('2', 'completed'), 5);
  assert.equal(await goOnWith({ pc }, '2', { names: THEIRS, fp: fp(2) }, 500), true);
  assert.deepEqual(parts(pc.heard.at(-1)).map(p => p.off), [true, true, false]);
  const single = await openSocket({}, OURS);
  single.pc.call(null);
  assert.deepEqual(calledAt(single.pc), ['0']);
  setTimeout(() => single.pc.ice('0', 'connected'), 5);
  assert.equal(await goOnWith(single, '0', { names: THEIRS, fp: fp(2) }, 500), true);
  assert.deepEqual(parts(single.pc.heard.at(-1)).map(p => p.off), [false]);
}));

test('a call goes on where they go on with the encryption, however many ports have answered', () => asChrome(async () => {
  const at = port => ({ kind: 'host', addr: '192.168.1.20', port }), socket = newSocket({}), { pc } = socket;
  let signs = 0;
  await callFrom(socket, [[at(50001), at(50002)], [at(50003)], [at(50004)]], { fp: fp(3), theirs: OURS, ours: THEIRS }, () => signs++);
  assert.deepEqual(parts(pc.heard[0]).map(p => parseSDP(p.sdp).cands.map(c => c.port)), [[50001, 50002], [50003], [50004]]);
  assert.ok(!/BUNDLE/.test(pc.heard[0].sdp));
  assert.deepEqual(parts(pc.localDescription).map(p => p.ufrag), ['AbC1', 'AbC1', 'AbC1']);
  pc.ice('0', 'connected');
  pc.ice('2', 'connected');
  assert.equal(signs, 2);
  assert.equal(pc.heard.length, 1, 'their browser has answered, but they may have picked the other one');
  pc.encrypted('2');
  pc.encrypted('0');
  await sleep(5);
  assert.equal(pc.heard.length, 2);
  assert.deepEqual(parts(pc.heard[1]).map(p => [p.mid, p.off]), [['0', true], ['1', true], ['2', false], ['channel', false]]);
  assert.match(pc.heard[1].sdp, /^a=group:BUNDLE 2 channel\r$/m);
  assert.match(parts(pc.heard[1]).at(-1).sdp, /^m=application [^]*a=sctp-port:5000/);
  // From a single port there's nothing to choose.
  const one = newSocket({});
  await callFrom(one, [[at(50001)]], { fp: fp(3), theirs: OURS, ours: THEIRS });
  assert.match(one.pc.heard[0].sdp, /^m=application/m);
}));

test('a call is held until it turns out who may be calling', () => asChrome(async () => {
  const socket = await openSocket({}, OURS, 3), { pc } = socket, [here, gone] = [4, 5].map(n => ({ fp: fp(n) })), { ufrag } = await callingCreds(gone.fp);
  let list = [];
  pc.call('1');
  const { setRemoteDescription } = pc;
  pc.setRemoteDescription = async d => {
    await setRemoteDescription.call(pc, d);
    if (d.type === 'answer') setTimeout(() => { pc.channel.readyState = 'open'; pc.channel.dispatchEvent(new Event('open')); });
    else if (parts(d)[1].ufrag === ufrag) setTimeout(() => pc.ice('1', 'connected'), 5);
  };
  const who = answerCall(socket, () => list);
  await sleep(100);
  assert.equal(pc.heard.length, 0, 'everyone seems to be here');
  list = [here, gone];                                       // one of them has gone without a goodbye
  assert.equal(await who, gone);
  assert.deepEqual(pc.heard.map(d => d.type), ['pranswer', 'pranswer', 'answer']);
  // Whoever is most likely comes first.
  const next = await openSocket({}, OURS, 3), first = Object.assign(next, { who: fp(5) });
  next.pc.call('0');
  answerCall(first, () => [here, gone]);
  await sleep(30);
  assert.equal(parts(next.pc.heard[0])[0].ufrag, ufrag);
  next.pc.close();
}));

test('whether somebody still reacts takes less than a second to find out', async () => {
  const line = answers => {
    let packets = 100;
    const channel = Object.assign(new EventTarget(), { readyState: 'open', said: [], send(m) { this.said.push(m); if (answers) setTimeout(() => { packets++; }, 30); } });
    return { channel, pc: { getStats: async () => new Map([['T', { type: 'transport', packetsReceived: packets }], ['P', { type: 'candidate-pair', responsesReceived: 7, requestsReceived: 7 }], ['D', { type: 'data-channel', messagesReceived: performance.now() }]]) } };
  };
  const alive = line(true), dead = line(false), t = performance.now();
  assert.equal(await reacts(alive), true);
  assert.ok(performance.now() - t < 300);
  assert.deepEqual(alive.channel.said, ['{"type":"meet"}'], 'that means nothing to anyone once connected, whatever the version');
  assert.equal(await reacts(dead), false);
  dead.channel.readyState = 'closed';
  assert.equal(await reacts(dead), false);
  assert.equal(await reacts({ pc: null, channel: alive.channel }), false);
});

const pool = (o = {}) => new Sockets({ names: OURS, gathered: async () => { await sleep(1); }, ...o });

test('a hundred ports take few connections, and one that has been used is replaced', () => asChrome(async () => {
  const sockets = pool(), called = [];
  sockets.onCall = s => called.push(s);
  await sockets.have(100);
  assert.deepEqual([Peer.all.length, sockets.size, sockets.ready, sockets.list.every(s => s.named)], [10, 100, 100, true]);
  await sockets.have(100);
  assert.equal(Peer.all.length, 10, 'they stay');
  Peer.all[3].call('7');
  assert.deepEqual([called.length, called[0].pc === Peer.all[3], sockets.has(called[0]), sockets.size], [1, true, false, 90]);
  sockets.take(sockets.list[0]);
  await sockets.have(100);
  assert.deepEqual([Peer.all.length, sockets.size], [12, 100]);
  sockets.rest();
  await sleep(20);
  assert.equal(sockets.size, 0);
  assert.deepEqual(Peer.all.map((pc, i) => [i, pc.signalingState]).filter(([, state]) => state !== 'closed').map(([i]) => i), [0, 3], 'those belong to somebody else');
}));

test('if opening them fails, it isn\'t tried for ever, and nothing is left open', () => asChrome(async () => {
  const { setLocalDescription } = Peer.prototype, { warn } = console, said = [];
  let bad = 2;
  Peer.prototype.setLocalDescription = async function (d) { if (bad-- > 0) throw new Error('no certificate'); return setLocalDescription.call(this, d); };
  console.warn = (...x) => said.push(x[0]);
  try {
    const sockets = pool();
    await sockets.have(30);
    assert.deepEqual([sockets.size, Peer.all.length, said.length], [30, 5, 0], 'two of them may fail');
    assert.equal(Peer.all.filter(pc => pc.signalingState === 'closed').length, 2);
    bad = Infinity;
    await sockets.have(100);
    assert.deepEqual([sockets.size, Peer.all.length, said], [30, 8, ['Opening sockets failed:']]);
  } finally { Peer.prototype.setLocalDescription = setLocalDescription; console.warn = warn; }
}));

test('someone who calls before a connection is quite ready isn\'t missed, nor is one while there\'s nobody to answer', () => asChrome(async () => {
  const sockets = pool(), called = [];
  Peer.onLocal = pc => { if (Peer.all.indexOf(pc) === 2) pc.call('4'); };
  await sockets.have(100);
  assert.equal(sockets.size, 100);
  assert.equal(Peer.all.length, 11, 'and it is no longer one to knock with');
  sockets.onCall = s => called.push(s);
  assert.deepEqual(called.map(s => Peer.all.indexOf(s.pc)), [2]);
  sockets.onCall = null;
  Peer.all[5].call('0');
  sockets.rest();
  await sleep(20);
  assert.equal(Peer.all[5].signalingState, 'closed');
}));

test('each device is told other ports, one of every connection, and so we can tell who calls', () => asChrome(async () => {
  const sockets = pool(), called = [];
  sockets.onCall = s => called.push(s);
  await sockets.have(100);
  const [a, b] = [1, 2].map(n => sockets.place(['192.168.1.9', '10.0.0.1'], [41000], fp(n)));
  assert.deepEqual([a.at, a.ports, a.open.map(l => l.length)], [['192.168.1.9', '10.0.0.1'], [32768, 60999], [3, 0]]);
  const connectionOf = port => Peer.all.findIndex(pc => parseSDP(pc.localDescription.sdp).cands.some(c => c.port === port));
  for (const { open: [ports] } of [a, b]) assert.equal(new Set(ports.map(connectionOf)).size, 3);
  assert.equal(new Set([...a.open[0], ...b.open[0]]).size, 6);
  const port = b.open[0][0], pc = Peer.all[connectionOf(port)];
  pc.call(sectionsOf(pc.localDescription.sdp).find(s => parseSDP(s.sdp).cands[0].port === port).mid);
  assert.deepEqual(called[0].who, fp(2));
  assert.equal(sockets.left(b), 2);
  Peer.all[0] === pc ? Peer.all[1].call(null) : Peer.all[0].call(null);
  assert.equal(called.length, 2);
  for (const socket of sockets.list) sockets.take(socket);
  assert.equal(sockets.left(a), 0);
}));

test('opening them waits for whatever is more important', () => asChrome(async () => {
  const sockets = pool();
  let go;
  const all = sockets.have(100, () => (Peer.all.length < 3 ? null : new Promise(r => { go = r; })));
  await sleep(30);
  assert.equal(Peer.all.length, 3);
  sockets.rest();                                            // and now nobody wants them any more
  go();
  await all;
  assert.equal(Peer.all.length, 3);
}));

test('other browsers have a connection for each', async () => {
  globalThis.RTCPeerConnection = Peer;
  Object.assign(Peer, { all: [], onLocal: () => {} });
  try {
    const sockets = pool();
    await sockets.have(30);
    assert.deepEqual([Peer.all.length, sockets.size, Peer.all[0].config.bundlePolicy], [30, 30, undefined]);
    sockets.rest();
  } finally { globalThis.RTCPeerConnection = before; }
});
