import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomInt } from './numbers.mjs';
import { chooseCalls } from '../../src/pairing/calls.js';
import { deskId, deskOf, splitDoors, vector } from '../../src/pairing/knock.js';
import { Roller, nameOf, portOf, wordFor, wordOf } from '../../src/pairing/names.js';
import { theirAnswer } from '../../src/pairing/ports.js';
import { decode, encodeInfo, offerId, parseSDP } from '../../src/codec/sdp-codec-v3.js';

const host = (port, addr = '192.168.1.20') => ({ kind: 'host', addr, port });

test('names: every port has one, and the other way round', () => {
  for (let port = 32768; port < 65536; port += 7) assert.equal(portOf(nameOf(port)), port);
  assert.deepEqual([nameOf(32768), nameOf(65535)], ['AAAA', 'AH//']);
  for (const name of ['BAAA', 'AIAA', 'AAA', 'AAAAA', 'knck', '']) assert.equal(portOf(name), null, name);
});

test('names: one random name in 512 spells a port', () => {
  let found = 0;
  for (let i = 0; i < 100000; i++) if (portOf(randomBytes(3).toString('base64'))) found++;
  assert.ok(found > 130 && found < 270, `${found} of 100,000`);
});

test('names: the word arrives whole or not at all', async () => {
  for (let i = 0; i < 20; i++) {
    const ports = [...new Set(Array.from({ length: 40 }, () => randomInt(32768, 61000)))];
    const port = randomInt(32768, 61000);
    const says = chooseCalls((await Promise.all(ports.map(vector))).map(v => v.slice(0, 4)), [await wordFor(port)]);
    if (!says) continue;   // once in 256 times
    const calling = ports.filter((_, k) => says[k]);
    assert.equal(await wordOf(calling), port);
    assert.equal(await wordOf(calling.slice(1)), null);
  }
  assert.equal(await wordOf([]), null);
});

test('names: the desk has the ports after those of the doors', () => {
  const cands = [50000, 50001, 50002, 50003, 50004, 50005, 50006].map(p => host(p));
  assert.deepEqual(deskOf({ cands }).flat().map(c => c.port), [50004, 50005, 50006]);
  assert.equal(deskId({ cands }), 50004);
  assert.equal(splitDoors(cands).main.length, 1);
  // On two networks
  const both = cands.flatMap(c => [c, host(c.port + 100, '10.0.0.7')]);
  assert.deepEqual(deskOf({ cands: both }).map(d => d.map(c => c.port)), [[50004, 50104], [50005, 50105], [50006, 50106]]);
  // Without one: today's codes, and those with too few.
  assert.deepEqual([deskOf({ cands: cands.slice(0, 4) }), deskId({ cands: cands.slice(0, 4) })], [[], null]);
  assert.deepEqual(deskOf({ cands: cands.slice(0, 6) }), []);
  // Where a relay takes calls for them has nothing to do with it.
  assert.deepEqual(deskOf({ cands: [...cands, { kind: 'relay', addr: '203.0.113.5', port: 50000 }] }).flat().map(c => c.port), [50004, 50005, 50006]);
});

test('names: a code with a desk is an ordinary one, and its replies say who has been there', () => {
  const info = { type: 'offer', ufrag: '1a2b3c4d', pwd: '0123456789abcdef0123456789abcdef', fpAlg: 'sha-256', fp: new Uint8Array(randomBytes(32)), cands: [50000, 50001, 50002, 50003, 50004, 50005, 50006].map(p => host(p)) };
  const code = encodeInfo(info, 'offer');
  const seen = decode(code);
  assert.deepEqual(seen.cands.map(c => c.port), info.cands.map(c => c.port));
  assert.notEqual(deskId(seen), offerId(seen));
  assert.ok(code.length <= 92, `${code.length} bytes`);
});

test('names: each section can expect someone else', () => {
  const own = ['v=0', 'a=group:BUNDLE 0 1', ...[0, 1].flatMap(mid => [`m=audio 9 UDP/TLS/RTP/SAVPF 0`, 'a=ice-ufrag:mine', 'a=ice-pwd:minemineminemineminemine', 'a=fingerprint:sha-256 AA', 'a=setup:actpass', `a=mid:${mid}`]), ''].join('\r\n');
  const names = answer => [...answer.matchAll(/^a=ice-ufrag:(\S+)/gm)].map(m => m[1]);
  assert.deepEqual(names(theirAnswer(own, { ufrag: ['AAAA', 'AABB'], pwd: 'x', fp: 'BB' }, new Map())), ['AAAA', 'AABB']);
  assert.deepEqual(names(theirAnswer(own, { ufrag: 'knck', pwd: 'x', fp: 'BB' }, new Map())), ['knck', 'knck']);
  const calling = theirAnswer(own, { ufrag: 'knck', pwd: 'x', fp: 'sha-1 BB' }, new Map([[1, 'a=candidate:1 1 udp 1 192.168.1.20 50000 typ host\r\n']]));
  assert.equal(calling.split(/^m=/m)[2].includes('50000'), true);
  assert.equal(calling.split(/^m=/m)[1].includes('candidate'), false);
  assert.equal(parseSDP(calling).setup ?? 'active', 'active');
});

test('names: of two that spell the same port only one is kept, and in the end every connection is closed', async () => {
  const real = [globalThis.RTCPeerConnection, globalThis.RTCRtpReceiver], all = [], sleep = ms => new Promise(r => setTimeout(r, ms));
  let rolled = 0;
  globalThis.RTCRtpReceiver = { getCapabilities: () => ({ codecs: [] }) };
  globalThis.RTCPeerConnection = class extends EventTarget {
    open = true;
    constructor() { super(); all.push(this); }
    getTransceivers() { return []; }
    addTransceiver() { return {}; }
    async setRemoteDescription() { /* fine */ }
    async createAnswer() { await sleep(1); return { type: 'answer', sdp: `a=ice-ufrag:${nameOf(40000 + rolled++ % 5)}\r\n` }; }
    async createOffer() { return { type: 'offer', sdp: '' }; }
    async setLocalDescription() { this.dispatchEvent(Object.assign(new Event('icecandidate'), { candidate: { sdpMLineIndex: 0, protocol: 'udp', candidate: 'candidate:1 1 udp 1 192.168.1.20 40000 typ host' } })); }
    close() { this.open = false; }
  };
  const open = () => all.filter(pc => pc.open).length;
  try {
    const roller = new Roller();
    assert.ok(await roller.open(1));
    while (all.length < 40) await sleep(5);
    assert.ok(open() <= 1 + 5 + 3, `${open()} are open: the first, one for each port, and three that are being rolled`);
    roller.close();
    await sleep(100);
    assert.equal(open(), 0);
    // Closed before it was ready.
    const early = new Roller(), opening = early.open(1);
    early.close();
    await opening;
    await sleep(50);
    assert.equal(open(), 0);
  } finally { [globalThis.RTCPeerConnection, globalThis.RTCRtpReceiver] = real; }
});
