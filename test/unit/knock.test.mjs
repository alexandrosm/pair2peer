import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomInt } from './numbers.mjs';
import { chooseCalls } from '../../src/pairing/calls.js';
import { addressToward, encodeKnock, decodeKnock, agreedCreds, vector, Knocker, KnockReader, portToward, goesQuiet, inParts, knockTargets, needsDoor, opensLate, proof, proves, splitDoors, SHORT, LONG } from '../../src/pairing/knock.js';

const rnd = n => new Uint8Array(randomBytes(n));
const b64 = b => Buffer.from(b).toString('base64');
const secret = b64(rnd(18));
const agreed = await agreedCreds(secret);
const long = () => ({ ufrag: b64(rnd(3)), pwd: b64(rnd(18)), sha1: rnd(20) });
const short = () => ({ ...agreed, sha1: rnd(20) });
const callers = (ports, priority = 1) => ports.map(port => ({ port, priority }));
const padded = message => Uint8Array.of(...message, ...rnd(LONG - message.length));

test('a message carries the reply, and leaves out credentials both sides know', async () => {
  for (const [r, length] of [[long(), LONG], [short(), SHORT]]) {
    const message = await encodeKnock(r, agreed);
    assert.equal(message.length, length);
    const back = await decodeKnock([padded(message)], agreed);
    assert.deepEqual([back.ufrag, back.pwd, back.fpAlg, back.fp], [r.ufrag, r.pwd, 'sha-1', r.sha1]);
    message[5] ^= 1;
    assert.equal(await decodeKnock([padded(message)], agreed), null);
  }
  // Who starts the encryption goes along for nothing.
  for (const r of [long(), short()]) for (const waits of [true, false]) assert.equal((await decodeKnock([padded(await encodeKnock({ ...r, waits }, agreed))], agreed)).setup, waits ? 'passive' : undefined);
  assert.equal(await encodeKnock({ ...long(), ufrag: 'deadbeef' }, agreed), null);   // Firefox
  assert.equal(await encodeKnock({ ...long(), sha1: null }, agreed), null);
});

test('the agreed credentials are valid, and different for every offer', async () => {
  assert.match(agreed.ufrag, /^[A-Za-z0-9+/]{4}$/);
  assert.match(agreed.pwd, /^[A-Za-z0-9+/]{24}$/);
  assert.notEqual((await agreedCreds(b64(rnd(18)))).pwd, agreed.pwd);
});

async function knocksFor(message, { spare = 20, from = 32768 } = {}) {
  const ports = new Set();
  while (ports.size < message.length * 8 + spare) ports.add(randomInt(from, from + 14000));
  const list = [...ports];
  const says = chooseCalls(await Promise.all(list.map(vector)), [message]);
  return says && list.filter((_, i) => says[i]);
}

const spelled = (vectors, says, part, length) => vectors.reduce((sum, v, j) => (says[j] >> part & 1 ? sum.map((x, i) => x ^ v[i]) : sum), new Uint8Array(length));

test('few sockets call, whatever the message', () => {
  let most = 0;
  for (let i = 0; i < 20; i++) {
    const vectors = Array.from({ length: 100 }, () => rnd(LONG)), parts = [rnd(11), rnd(11)];
    const says = chooseCalls(vectors, parts);
    parts.forEach((part, p) => assert.deepEqual(spelled(vectors, says, p, 11), part));
    most = Math.max(most, says.filter(Boolean).length);
  }
  assert.ok(most < 60, `${most} calls`);   // three in four, 75, if any choice would do
});

test('it finds a choice wherever there is one', () => {
  // No more sockets than bits, and one of them useless: then it depends on the message.
  const bit = i => Uint8Array.of(...Array.from({ length: 2 }, (_, k) => (k === i >> 3 ? 1 << (i & 7) : 0)));
  const vectors = Array.from({ length: 16 }, (_, i) => (i === 3 ? bit(4) : bit(i)));
  assert.equal(chooseCalls(vectors, [Uint8Array.of(8, 0)]), null);
  assert.deepEqual(spelled(vectors, chooseCalls(vectors, [Uint8Array.of(0b10010, 128)]), 0, 2), Uint8Array.of(0b10010, 128));
  assert.deepEqual(chooseCalls(vectors, [new Uint8Array(2)]).filter(Boolean), []);
  assert.equal(chooseCalls([], [rnd(2)]), null);
});

test('the reply is heard once every knock has arrived, in any order', async () => {
  for (const r of [long(), short()]) {
    const ports = await knocksFor(await encodeKnock(r, agreed));
    const reader = new KnockReader(secret);
    assert.equal(await reader.hear([callers(ports.slice(0, 40))]), null);
    assert.equal(await reader.hear([callers(ports.slice(20, -1).reverse())]), null);
    assert.deepEqual((await reader.hear([callers(ports)])).fp, r.sha1);
    assert.equal(await reader.hear([callers(ports)]), null, 'nothing new');
  }
});

test('knocks left over from an earlier attempt do not spoil the next', async () => {
  const [first, second] = [long(), short()];
  const reader = new KnockReader(secret);
  const a = await knocksFor(await encodeKnock(first, agreed));
  const b = await knocksFor(await encodeKnock(second, agreed), { from: 47000 });
  assert.equal(await reader.hear([callers(a.slice(0, 60))], 1000), null);
  assert.deepEqual((await reader.hear([callers([...a.slice(0, 60), ...b])], 9000)).fp, second.sha1);
});

test('three doors take half as many sockets, and each caller chooses one', async () => {
  for (const r of [long(), short()]) {
    const message = await encodeKnock(r, agreed);
    const parts = inParts(message, 2);
    assert.equal(parts[0].length, Math.ceil(message.length / 2));
    const ports = new Set();
    while (ports.size < parts[0].length * 8 + 20) ports.add(randomInt(32768, 60000));
    const list = [...ports];
    const vectors = await Promise.all(list.map(vector));
    const says = chooseCalls(vectors, parts);
    const doors = [1, 2, 3].map(door => callers(list.filter((_, i) => says[i] === door)));
    const reader = new KnockReader(secret, 3);
    assert.equal(await reader.hear([doors[0], doors[1], doors[2].slice(1)]), null);
    assert.deepEqual((await reader.hear(doors)).fp, r.sha1);
  }
});

test('with mobile data on, every socket may call twice, but only one of the calls counts', async () => {
  for (const r of [long(), short()]) {
    const wifi = await knocksFor(await encodeKnock(r, agreed));
    const mobile = Array.from({ length: wifi.length }, () => randomInt(1024, 32768));
    mobile[0] = wifi[3];   // ports are given out for each network by itself
    const reader = new KnockReader(secret);
    const all = [...callers(wifi, 1853824767), ...callers(mobile, 1853758975)].sort(() => randomInt(0, 2) - 0.5);
    assert.equal(await reader.hear([all.slice(0, 50)]), null);
    assert.deepEqual((await reader.hear([all])).fp, r.sha1);
  }
});

test('phones with 3.11 are still heard: they call the first door with all of it', async () => {
  const r = short();
  const reader = new KnockReader(secret, 3);
  const ports = await knocksFor(await encodeKnock(r, agreed));
  assert.deepEqual((await reader.hear([callers(ports), callers(ports.slice(0, 7)), []])).fp, r.sha1);
});

test('too few sockets give no answer rather than a wrong one', async () => {
  assert.equal(await knocksFor(await encodeKnock(long(), agreed), { spare: -150 }), null);
});

test('it knocks from the port the other phone will see', () => {
  const sdp = (...c) => c.map(([prio, addr, port]) => `a=candidate:1 1 udp ${prio} ${addr} ${port} typ host generation 0\r\n`).join('');
  assert.equal(portToward(sdp([9, '10.0.0.4', 1000], [8, '192.168.1.7', 2000]), ['192.168.1.9']), 2000);
  assert.equal(portToward(sdp([9, '192.168.1.7', 1000], [9, '192.168.1.8', 2000]), ['192.168.1.9']), 2000);   // changed networks
  assert.equal(portToward(sdp([9, '10.0.0.4', 1000]), ['192.168.1.9']), 1000);
  assert.equal(portToward(sdp([9, '10.0.0.4', 1000], [8, '172.16.0.7', 2000]), ['192.168.1.9']), null);
  assert.equal(portToward(sdp([9, 'aa.local', 1000], [8, 'bb.local', 2000]), ['192.168.1.9']), 2000);   // IPv6 ranks first
  assert.equal(portToward(sdp([9, 'fd00::1', 1000], [8, '192.168.1.7', 2000]), ['192.168.1.9']), 2000);
});

test('all sockets agree on the network that the other phone is on', () => {
  const sdp = (...c) => c.map(([addr, port]) => `a=candidate:1 1 udp 9 ${addr} ${port} typ host generation 0\r\n`).join('');
  const either = (a, b) => [sdp(a, b), sdp(b, a), sdp(a, b)];
  assert.equal(addressToward(either(['21.255.18.240', 1], ['192.168.1.68', 2]), ['192.168.1.40', '33.113.186.186']), '192.168.1.68');
  assert.equal(addressToward(either(['192.0.0.4', 1], ['192.168.1.68', 2]), ['192.0.0.4', '192.168.1.40']), '192.168.1.68', 'both phones have this one, so it isn\'t shared');
  assert.equal(addressToward(either(['21.255.18.240', 1], ['192.168.1.68', 2]), ['21.255.18.240', '192.168.1.68']), '192.168.1.68', 'calling ourselves');
  assert.equal(addressToward([sdp(['10.0.0.4', 1])], ['192.168.1.40']), null);
  assert.equal(addressToward([sdp(['x.local', 1])], ['192.168.1.40']), null);
});

test('it only knocks at plain addresses on the network', () => {
  const host = { kind: 'host', addr: '192.168.1.9', port: 5 };
  assert.deepEqual(knockTargets({ cands: [host] }), [[host]]);
  assert.deepEqual(knockTargets({ cands: [host, { kind: 'srflx', addr: '1.2.3.4', port: 5 }] }), []);
  assert.deepEqual(knockTargets({ cands: [{ kind: 'host', addr: 'x.local', port: 5 }] }), []);
  assert.deepEqual(knockTargets({ cands: [] }), []);
});

test('the proof fits one code and one pair of devices', async () => {
  const [a, b, c] = [rnd(32), rnd(32), rnd(32)];
  const p = await proof('secret', a, b);
  assert.equal(await proves(p, 'secret', a, b), true);
  assert.equal(await proves(p, 'other', a, b), false);
  assert.equal(await proves(p, 'secret', a, c), false);
  assert.equal(await proves(p, 'secret', c, b), false);
  for (const junk of ['', '{}', 'null', '{"type":"knock-proof"}', '{"type":"hello"}', undefined]) assert.equal(await proves(junk, 'secret', a, b), false);
});

test('more ports at the same address are doors: knock there, connect to the first', () => {
  const c = (addr, port, kind = 'host') => ({ kind, addr, port });
  const [wifi, cable] = [c('192.168.1.9', 5), c('10.0.0.2', 6)];
  const doors = [7, 9, 11].map(p => [c('192.168.1.9', p), c('10.0.0.2', p + 1)]);
  const cands = [wifi, cable, ...doors.flat()];
  assert.deepEqual(splitDoors(cands), { main: [wifi, cable], doors });
  assert.deepEqual(knockTargets({ cands }), doors);
  assert.deepEqual(knockTargets({ cands: cands.slice(0, 4) }), [doors[0]]);   // 3.11
  assert.deepEqual(splitDoors([wifi, cable]), { main: [wifi, cable], doors: [] });
  assert.deepEqual(splitDoors([c('1.2.3.4', 5, 'srflx'), c('1.2.3.4', 6, 'srflx')]).doors, []);
});

test('it tells engines apart by more than the name on the box', () => {
  const kind = userAgent => [needsDoor({ userAgent }), opensLate({ userAgent })];
  const ios = 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko)';
  const android = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko)';
  const [chromium, gecko, safari] = [[false, false], [true, false], [true, true]];
  assert.deepEqual(kind(`${android} Chrome/159.0.0.0 Mobile Safari/537.36`), chromium);
  assert.deepEqual(kind(`${android} SamsungBrowser/29.0 Chrome/140.0.0.0 Mobile Safari/537.36`), chromium);
  assert.deepEqual(kind(`${android} Chrome/159.0.0.0 Mobile Safari/537.36 EdgA/159.0.0.0`), chromium);
  assert.deepEqual(kind('Mozilla/5.0 (Android 16; Mobile; rv:150.0) Gecko/150.0 Firefox/150.0'), gecko);
  assert.deepEqual(kind(`${ios} Version/26.0 Mobile/15E148 Safari/604.1`), safari);
  assert.deepEqual(kind(`${ios} CriOS/159.0.0.0 Mobile/15E148 Safari/604.1`), safari);
  const quiet = version => goesQuiet({ userAgent: `${ios} ${version} Mobile/15E148 Safari/604.1` });
  assert.deepEqual(['Version/18.6', 'Version/26.0', 'Version/27.1', 'CriOS/159.0.0.0'].map(quiet), [true, true, false, true]);
  assert.equal(goesQuiet({ userAgent: `${android} Chrome/159.0.0.0 Mobile Safari/537.36` }), false);
  assert.deepEqual(kind(`${ios} FxiOS/150.0 Mobile/15E148 Safari/605.1.15`), safari);
});

test('someone who calls a socket before we are done opening it isn\'t missed', async () => {
  // As browsers do it: a socket has a port, and answers whoever knows its password, before the page hears that it's ready.
  const real = globalThis.RTCPeerConnection;
  let open = 0;
  globalThis.RTCPeerConnection = class extends EventTarget {
    iceConnectionState = 'new';
    signalingState = 'stable';
    createDataChannel() { return new EventTarget(); }
    async createOffer() { return { type: 'offer', sdp: 'a=ice-ufrag:abcd\r\na=ice-pwd:abcdefghijklmnopqrstuvwx\r\n' }; }
    async setLocalDescription(d) {
      this.localDescription = { ...d, sdp: `v=0\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n${d.sdp}a=fingerprint:sha-256 ${Array(32).fill('AB').join(':')}\r\na=setup:actpass\r\na=sctp-port:5000\r\na=candidate:1 1 udp 2122260223 192.168.1.9 ${40000 + open} typ host\r\n` };
      if (open++ !== 3) return;
      this.iceConnectionState = 'checking';                    // the fourth one is called right away
      this.dispatchEvent(new Event('iceconnectionstatechange'));
    }
    close() { this.signalingState = 'closed'; }
  };
  try {
    const called = [], knocker = new Knocker({ gathered: async () => { await new Promise(r => setTimeout(r, 5)); }, onCall: socket => called.push(socket) });
    knocker.names = { ufrag: 'abcd', pwd: 'abcdefghijklmnopqrstuvwx' };
    await knocker.open(SHORT);
    assert.equal(called.length, 1);
    assert.equal(knocker.size, open - 1, 'and it is no longer one to knock with');
    knocker.close();
  } finally { globalThis.RTCPeerConnection = real; }
});
