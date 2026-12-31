import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import v8 from 'node:v8';
import vm from 'node:vm';
import { callingCreds, placeFrom, placeOf, portRange, somePorts, waitingCreds } from '../../src/pairing/meet.js';
import { openSocket } from '../../src/pairing/ports.js';
import { roomFor } from '../../src/pairing/room.js';

const rnd = n => new Uint8Array(randomBytes(n));

test('who knows a fingerprint knows how to call that device, and nobody else does', async () => {
  const [a, b] = [rnd(32), rnd(32)];
  const [waits, calls] = [await waitingCreds(a), await callingCreds(a)];
  assert.equal(waits.ufrag, 'knck', 'the only name Firefox hears at a door');
  for (const pwd of [waits.pwd, calls.pwd]) assert.match(pwd, /^[A-Za-z0-9+/]{24}$/);
  assert.match(calls.ufrag, /^[A-Za-z0-9+/]{4}$/);
  assert.notEqual(waits.pwd, calls.pwd);
  assert.deepEqual(await waitingCreds(a), waits);
  assert.notEqual((await waitingCreds(b)).pwd, waits.pwd);
  assert.notEqual((await callingCreds(b)).ufrag, calls.ufrag);   // the one called tells callers apart by it
});

test('ports next time come from the range the system uses, not just around those of today', () => {
  assert.deepEqual(portRange([33012, 41007, 60120]), [32768, 60999]);
  assert.deepEqual(portRange([50112, 50113, 61500]), [49152, 65535]);
  assert.deepEqual(portRange([20000, 40000, 50000]), [20000, 60999]);
  const some = somePorts([32768, 60999], 2048);
  assert.equal(new Set(some).size, 2048);
  assert.ok(some.every(p => p >= 32768 && p <= 60999));
  assert.equal(somePorts([50000, 50009], 64).length, 10);
  assert.deepEqual(somePorts([50000, 50009], 64, new Set([50000, 50001, 50002, 50004, 50005, 50006, 50008])).sort(), [50003, 50007, 50009], 'the next round tries others');
});

test('a device is only called where we met it, and next to our own address', () => {
  const theirs = { at: ['10.8.0.2', '192.168.1.20'], ports: [32768, 60999] };
  const home = placeOf(theirs, ['fd00::2', '192.168.1.7']);
  assert.deepEqual(home, { from: '192.168.1.7', at: '192.168.1.20', ports: [32768, 60999], open: [] });
  assert.equal(placeFrom([home], ['100.64.0.1', '192.168.1.7']), home);
  assert.equal(placeFrom([home], ['192.168.1.8']), null, 'the same kind of network, but maybe not the same');
  assert.equal(placeFrom(undefined, ['192.168.1.7']), null);   // remembered by 3.13 or earlier
  // They say where they are, so don't take it at face value: no calls to someone else's address.
  for (const at of [['8.8.8.8'], ['x.local'], '192.168.1.20', [], null, [null, 7]]) assert.equal(placeOf({ at, ports: [1024, 2000] }, ['192.168.1.7']), null);
  // No ports, or none that make sense: it calls us, not we it.
  for (const ports of [undefined, null, [1, 60999], [2000, 1024], '1024-2000']) assert.deepEqual(placeOf({ at: ['192.168.1.20'], ports }, ['192.168.1.7']), { from: '192.168.1.7' });
  // What stays open there, for as long as they do. It may be told by anybody, so it has to look like it.
  const open = list => placeOf({ ...theirs, open: list }, ['192.168.1.7']).open;
  assert.deepEqual(open([[1, 2], [40001, 40002]]), [40001, 40002], 'at that address');
  assert.deepEqual(open([[], [22, 80.5, '40000', 40001, 70000, null]]), [40001]);
  assert.equal(open([[], Array.from({ length: 500 }, (_, i) => 40000 + i)]).length, 3);
  for (const none of [undefined, null, [], [[40001]], 'x', [[], 'x']]) assert.deepEqual(open(none), []);
  assert.equal(placeOf(undefined, ['192.168.1.7']), null);
  assert.equal(placeOf(theirs, []), null);
});

test('if dropping something big does nothing, the next one is bigger, and later ones are as big as it takes', async () => {
  v8.setFlagsFromString('--expose-gc');
  const { counted, roomFor, tidyUp } = await import('../../src/pairing/room.js?afresh'), gc = vm.runInNewContext('gc'), { ArrayBuffer: Real } = globalThis, dropped = [];
  Object.defineProperty(navigator, 'userAgent', { value: 'Chrome/170', configurable: true });
  const fill = n => { for (let i = 0; i < n; i++) counted({ i }); };
  try {
    fill(300);
    globalThis.ArrayBuffer = class { constructor(bytes) { dropped.push(bytes / 2 ** 20); if (bytes >= 512 * 2 ** 20) setTimeout(() => gc()); this.byteLength = bytes; } };
    assert.equal(await roomFor(100), true);
    assert.deepEqual(dropped, [128, 256, 512]);
    fill(300);
    assert.equal(await roomFor(100), true);
    assert.deepEqual(dropped.splice(0), [128, 256, 512, 512]);
    // One that is more than there is.
    globalThis.ArrayBuffer = class { constructor(bytes) { dropped.push(bytes / 2 ** 20); if (bytes > 256 * 2 ** 20) throw new RangeError('Array buffer allocation failed'); this.byteLength = bytes; } };
    for (let i = 0; i < 3; i++) { assert.equal(tidyUp(), true); await new Promise(r => setTimeout(r, 160)); }
    assert.deepEqual(dropped, [512, 256, 512]);
  } finally {
    globalThis.ArrayBuffer = Real;
    delete navigator.userAgent;
  }
});

test('closed connections make room for new ones in time, open ones do not', async () => {
  const before = globalThis.RTCPeerConnection;
  Object.defineProperty(navigator, 'userAgent', { value: 'Chrome/159', configurable: true });   // no other has a limit
  globalThis.RTCPeerConnection = class {
    createDataChannel() { return new EventTarget(); }
    async createOffer() { return { type: 'offer', sdp: 'a=ice-ufrag:x\r\na=ice-pwd:y\r\n' }; }
    async setLocalDescription() {}
  };
  const open = n => Promise.all(Array.from({ length: n }, () => openSocket({}, { ufrag: 'abcd', pwd: 'z' })));
  try {
    assert.equal(await roomFor(100), true);
    await (async () => { await open(340); })();          // and nobody holds on to them
    assert.equal(await roomFor(100), true, 'dropping a big buffer makes V8 tidy up');
    const held = await open(300);
    assert.equal(await roomFor(100), false);
    assert.equal(held.length, 300);
  } finally {
    globalThis.RTCPeerConnection = before;
    delete navigator.userAgent;
  }
});
