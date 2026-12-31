// What a phone says to hubs that it hasn't met, and what a hub makes of it. (All of it with real browsers: lab/super-hub/policies.mjs.)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, X509Certificate } from 'node:crypto';
import { PLATE, cardPwd, decodeCall, encodeCall, isCard } from '../../src/pairing/nameplate.js';
import { decode, encodeSDP, hexToBytes, bytesToFp } from '../../src/codec/sdp-codec-v3.js';
import { findNearby } from '../../src/pairing/nearby.js';
import { HUB_UFRAG } from '../../src/pairing/whisper.js';

const rnd = n => new Uint8Array(randomBytes(n));
const reply = (ufrag = 'Ab+/', pwd = 'abcdefghijklmnopqrstuvwx') => ({ ufrag, pwd, fp: rnd(32), ports: [50000, 443] });

test('a call fits in the name that browsers may call someone by, and says how to reach the phone', () => {
  for (const r of [reply(), reply('deadbeef', '0123456789abcdef0123456789abcdef')]) {
    const said = encodeCall({ ...r, ports: Array(8).fill(65535) }, { known: Array.from({ length: 9 }, () => rnd(32)), except: Array.from({ length: 9 }, () => rnd(32)) });
    assert.match(said, /^[A-Za-z0-9+/]{4,256}$/);
    assert.deepEqual(decodeCall(encodeCall(r)).reply, r);
  }
});

test('who is to answer: any hub that shows itself, those that the phone knows, and none that it has heard of', () => {
  const [mine, other, heard] = [rnd(32), rnd(32), rnd(32)], shown = false, hidden = true;
  const all = decodeCall(encodeCall(reply(), { known: [mine], except: [heard] }));
  assert.deepEqual([all.means(mine, shown), all.means(mine, hidden), all.means(other, shown), all.means(other, hidden), all.means(heard, shown)], [true, true, true, false, false]);
  const one = decodeCall(encodeCall(reply(), { known: [mine], only: true }));
  assert.deepEqual([one.means(mine, hidden), one.means(other, shown)], [true, false]);
  assert.equal(decodeCall(encodeCall(reply(), { known: [mine], except: [mine] })).means(mine, shown), false);
});

test('nobody can tell from it which hub a phone knows, unless they know that hub', () => {
  const hub = rnd(32), marks = Array.from({ length: 20 }, () => encodeCall(reply(), { known: [hub] }).slice(8, 16));
  assert.equal(new Set(marks).size, marks.length, 'it says something else every time');
});

test('anything else is no call', () => {
  const said = encodeCall(reply());
  for (const junk of ['', 'p2n1', 'hub0', 'p2n1!!!!', said.slice(0, 40), `p2p1${said.slice(4)}`, said.slice(0, 20) + (said[20] === 'A' ? 'B' : 'A') + said.slice(21)]) assert.equal(decodeCall(junk), null);
});

test('a card is a hub\'s code without its secret', () => {
  const fp = rnd(32), sdp = pwd => ['v=0', 'o=- 1 1 IN IP4 0.0.0.0', 's=-', 't=0 0', 'm=application 9 UDP/DTLS/SCTP webrtc-datachannel', 'c=IN IP4 0.0.0.0', 'a=mid:0', `a=ice-ufrag:${HUB_UFRAG}`, `a=ice-pwd:${pwd}`,
    `a=fingerprint:sha-256 ${bytesToFp(fp)}`, 'a=setup:actpass', 'a=sctp-port:5000', 'a=candidate:1 1 udp 2130706431 192.168.1.20 4434 typ host'].join('\r\n') + '\r\n';
  assert.match(cardPwd(fp), /^[A-Za-z0-9+/]{24}$/);
  assert.notEqual(cardPwd(fp), cardPwd(rnd(32)));
  assert.deepEqual([cardPwd(fp), 'abcdefghijklmnopqrstuvwx'].map(pwd => isCard(decode(encodeSDP(sdp(pwd), 'offer')))), [true, false]);
});

test('the certificate of all nameplates is the one that phones expect, and its key follows from a phrase', async t => {
  const { plateKeys } = await import('../../lab/super-hub/nameplate.mjs').catch(err => (err.code === 'ERR_MODULE_NOT_FOUND' ? {} : Promise.reject(err)));
  if (!plateKeys) return t.skip('the hub isn\'t installed');
  const { cert, key } = plateKeys(), x = new X509Certificate(cert);
  assert.deepEqual(hexToBytes(x.fingerprint256), PLATE.fp);
  assert.ok(x.checkPrivateKey((await import('node:crypto')).createPrivateKey(key)));
  assert.ok(new Date(x.validTo) > new Date('2100-01-01'));
});

test('a search leaves nothing open, whenever somebody stops it', async () => {
  const sdp = `v=0\r\na=ice-ufrag:abcd\r\na=ice-pwd:${'p'.repeat(24)}\r\na=fingerprint:sha-256 ${bytesToFp(rnd(32))}\r\na=setup:active\r\n`;
  const open = new Map();                              // to when the search was stopped
  let at, calls, opened, stop;
  const call = () => { if (++calls === at) stop.abort(); return new Promise(r => setImmediate(r)); };
  globalThis.RTCPeerConnection = class {
    constructor() { this.works = ++opened > 1; open.set(this, at); call(); }       // (The first one doesn't, as may happen in Chrome.)
    close() { open.delete(this); }
    addEventListener() {}
    createDataChannel() {}
    async setRemoteDescription() { await call(); if (!this.works) throw new Error('no identity available'); }
    async createAnswer() { await call(); }
    async setLocalDescription() { await call(); this.localDescription = { sdp }; }
  };
  try {
    const most = new Set();
    for (at = 1; at === 1 || calls >= at - 1; at++) {
      [calls, opened, stop] = [0, 0, new AbortController()];
      assert.deepEqual(await findNearby({ gathered: call, signal: stop.signal, ms: 400 }), []);
      most.add(opened);
    }
    await new Promise(r => setTimeout(r, 400));
    assert.deepEqual([...open.values()], []);
    assert.deepEqual([...most], [1, 2, 3], 'it has been stopped at each of them');
  } finally {
    delete globalThis.RTCPeerConnection;
  }
});
