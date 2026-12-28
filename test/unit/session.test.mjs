import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { encodeSDP, encodeInfo, decode, parseSDP, toSDP, deriveCreds, bytesToFp } from '../../src/codec/sdp-codec-v3.js';
import { PairingSession, setLocalDerived, expectedReply, placesToCall } from '../../src/pairing/session.js';

const golden = JSON.parse(readFileSync(new URL('../fixtures/v3-golden.json', import.meta.url), 'utf8')).vectors;
const sdpOf = name => golden.find(v => v.name.startsWith(name)).sdp;

function withMockWebRTC(fn) {
  const prevRTC = globalThis.RTCPeerConnection;
  const prevCustomEvent = globalThis.CustomEvent;
  if (!globalThis.CustomEvent) {
    globalThis.CustomEvent = class CustomEvent extends Event {
      constructor(type, init = {}) { super(type); this.detail = init.detail; }
    };
  }
  let portSeq = 52000;
  class MockPeerConnection extends EventTarget {
    constructor(cfg = {}) {
      super();
      this.cert = cfg.certificates?.[0] || { fp256: Uint8Array.from({ length: 32 }, (_, i) => i + 1) };
      this.iceGatheringState = 'complete';
      this.iceConnectionState = 'new';
      this.signalingState = 'stable';
      this.localDescription = null;
      this.remoteDescription = null;
    }
    createDataChannel() { return new EventTarget(); }
    async createOffer() {
      const port = portSeq++;
      const fp = bytesToFp(this.cert.fp256);
      return {
        type: 'offer',
        sdp: `v=0\r\na=ice-ufrag:TIcR\r\na=ice-pwd:n8rkDYXwaKZDIfwboX43SJsC\r\na=fingerprint:sha-256 ${fp}\r\na=setup:actpass\r\na=candidate:0 1 udp 2122260223 192.168.1.10 ${port} typ host generation 0\r\n`,
      };
    }
    async createAnswer() {
      const port = portSeq++;
      const fp = bytesToFp(this.cert.fp256);
      return {
        type: 'answer',
        sdp: `v=0\r\na=ice-ufrag:TIcR\r\na=ice-pwd:n8rkDYXwaKZDIfwboX43SJsC\r\na=fingerprint:sha-256 ${fp}\r\na=setup:active\r\na=candidate:0 1 udp 2122260223 192.168.1.20 ${port} typ host generation 0\r\n`,
      };
    }
    async setLocalDescription(desc) {
      this.localDescription = desc;
      this.signalingState = desc.type === 'offer' ? 'have-local-offer' : 'stable';
    }
    async setRemoteDescription(desc) {
      this.remoteDescription = desc;
      this.signalingState = { offer: 'have-remote-offer', pranswer: 'have-remote-pranswer', answer: 'stable' }[desc.type];
    }
    close() { this.signalingState = 'closed'; }
  }
  globalThis.RTCPeerConnection = MockPeerConnection;
  return Promise.resolve().then(fn).finally(() => {
    globalThis.RTCPeerConnection = prevRTC;
    if (prevCustomEvent) globalThis.CustomEvent = prevCustomEvent;
    else delete globalThis.CustomEvent;
  });
}

test('derived credentials are used if the browser takes them, and make a LAN offer 38 bytes', async () => {
  const offerSdp = sdpOf('chrome offer');
  const pc = { async setLocalDescription(d) { this.localDescription = d; } };
  assert.equal(await setLocalDerived(pc, { type: 'offer', sdp: offerSdp }), true);
  const bytes = encodeSDP(pc.localDescription.sdp, 'offer', { derived: true });
  assert.equal(bytes.length, 38);
  assert.equal(decode(bytes).derived, true);

  const strict = { async setLocalDescription(d) { if (d.sdp !== offerSdp) throw new Error('modified'); this.localDescription = d; } };
  assert.equal(await setLocalDerived(strict, { type: 'offer', sdp: offerSdp }), false);
  assert.equal(strict.localDescription.sdp, offerSdp);
});

test('the reply written for a remembered device is the one that device sends', () => {
  const { fp } = parseSDP(sdpOf('chrome offer'));
  const sent = decode(encodeInfo({ ...deriveCreds(fp), fpAlg: 'sha-256', fp, cands: [] }, 'answer', { derived: true }));
  const { ufrag, pwd } = expectedReply(fp);
  assert.deepEqual([ufrag, pwd], [sent.ufrag, sent.pwd]);
  assert.match(toSDP(expectedReply(fp)), /a=setup:active/);
});

test('whoever scans an offer replies, whatever the fingerprints; our own offer stays open', async () => {
  await withMockWebRTC(async () => {
    const make = fill => new PairingSession({ certificate: { fp256: new Uint8Array(32).fill(fill) } });
    for (const [x, y] of [[0x10, 0x90], [0x90, 0x10]]) {
      const a = make(x);
      const b = make(y);
      await Promise.all([a.start(), b.start()]);
      const offer = a.code;
      assert.equal((await b.accept(offer)).result, 'answered');
      assert.equal((await b.accept(offer)).result, 'duplicate');
      assert.equal(decode(b.code).type, 'answer');
      assert.equal((await a.accept(b.code)).result, 'connecting');
      assert.equal((await a.accept(b.code)).result, 'duplicate');
      assert.equal(a.phase, 'connecting');
      assert.deepEqual(a.code, offer, 'the code on screen has not changed');
      assert.equal((await a.accept(offer)).result, 'own-code');
      a.close();
      b.close();
    }
  });
});

const fail = pc => {
  pc.iceConnectionState = pc.connectionState = 'failed';
  pc.dispatchEvent(new Event('iceconnectionstatechange'));
  pc.dispatchEvent(new Event('connectionstatechange'));
};

test('a reply that nobody scanned in time stays on screen, made anew; roles do not flip', async () => {
  await withMockWebRTC(async () => {
    const a = new PairingSession({ certificate: { fp256: new Uint8Array(32).fill(1) } });
    const b = new PairingSession({ certificate: { fp256: new Uint8Array(32).fill(2) } });
    await Promise.all([a.start(), b.start()]);
    await b.accept(a.code);
    const seen = [];
    for (const type of ['retry', 'phase']) b.addEventListener(type, () => seen.push(type));
    const pc = b.peerConnection;
    fail(pc);
    assert.equal((await b.accept(b.code)).result, 'own-code');   // queued after the renewal
    assert.deepEqual(seen, []);
    assert.equal(b.phase, 'answered');
    assert.equal(decode(b.code).type, 'answer');
    assert.notEqual(b.peerConnection, pc);
    a.close();
    b.close();
  });
});

test('after a few minutes a reply gives way to our offer, with the browser\'s own credentials next time', async () => {
  await withMockWebRTC(async () => {
    const a = new PairingSession({ certificate: { fp256: new Uint8Array(32).fill(1) } });
    const b = new PairingSession({ certificate: { fp256: new Uint8Array(32).fill(2) } });
    await Promise.all([a.start(), b.start()]);
    const offer = b.code;
    await b.accept(a.code);
    const retries = [];
    b.addEventListener('retry', e => retries.push(e.detail.failures));
    const now = performance.now;
    performance.now = () => now.call(performance) + 200000;
    try { fail(b.peerConnection); } finally { performance.now = now; }
    assert.deepEqual(retries, [1], 'reported once');
    assert.deepEqual(b.code, offer, 'the same offer, still open');
    assert.equal(b.phase, 'offering');
    await b.accept(a.code);
    assert.equal(decode(b.code).derived, false);
    a.close();
    b.close();
  });
});

test('a new address found while the offer is on screen updates the code, keeping its credentials', async () => {
  await withMockWebRTC(async () => {
    const s = new PairingSession({ knock: false, certificate: { fp256: new Uint8Array(32).fill(7) } });
    const codes = [];
    s.addEventListener('code', e => codes.push(e.detail));
    await s.start();
    const pc = s.peerConnection;
    const found = line => {
      if (line) pc.localDescription = { ...pc.localDescription, sdp: `${pc.localDescription.sdp}${line}\r\n` };
      pc.dispatchEvent(Object.assign(new Event('icecandidate'), { candidate: line ? { candidate: line } : null }));
    };
    found(null);                                                                             // end of gathering
    found('a=candidate:1 1 tcp 1518280447 10.0.0.5 9 typ host tcptype active generation 0'); // never encoded
    assert.equal(codes.length, 1);
    found('a=candidate:2 1 udp 2122260223 10.0.0.5 40000 typ host generation 0');
    assert.equal(codes.length, 2);
    const [before, after] = codes.map(c => decode(c.bytes));
    assert.equal(after.type, 'offer');
    assert.deepEqual([after.ufrag, after.pwd, after.derived], [before.ufrag, before.pwd, true]);
    assert.deepEqual(after.cands.map(c => c.addr), ['192.168.1.10', '10.0.0.5']);
    s.close();
    found('a=candidate:3 1 udp 2122260223 10.0.0.6 40001 typ host generation 0');
    assert.equal(codes.length, 2);
  });
});

test('where a relay lets in whoever calls, whoever replies leaves the start of the encryption to the other side', async () => {
  await withMockWebRTC(async () => {
    const [a, b, c] = [1, 2, 3].map(n => new PairingSession({ knock: false, certificate: { fp256: new Uint8Array(32).fill(n) } }));
    await a.start();
    const early = a.code, { pc: offer } = { pc: a.peerConnection };
    offer.localDescription = { ...offer.localDescription, sdp: `${offer.localDescription.sdp}a=candidate:2 1 udp 58665471 2001:db8:0:1:2:3:0:1f 41000 typ relay raddr 0.0.0.0 rport 0 generation 0\r\n` };
    offer.dispatchEvent(Object.assign(new Event('icecandidate'), { candidate: { candidate: 'x' } }));
    assert.deepEqual(decode(a.code).cands.map(c => c.kind), ['host', 'relay']);
    const { port } = decode(a.code).cands[0], startsAt = pc => /a=setup:(\w+)/.exec(pc.remoteDescription.sdp)[1];
    await b.accept(a.code);
    assert.equal(startsAt(b.peerConnection), 'active');
    assert.equal(decode(b.code).replyTo, port ^ 0xffff);
    // Someone who has the code from before the relay answered knows nothing of that.
    await c.accept(early);
    assert.equal(startsAt(c.peerConnection), 'actpass');
    assert.equal(decode(c.code).replyTo, port);
    // It may be answered from anywhere, more than once. So the credentials are those of that connection, and not of the device.
    assert.deepEqual([decode(b.code).derived, decode(c.code).derived], [false, true]);
    const wrong = decode(b.code);
    assert.equal((await a.accept(encodeInfo(wrong, 'answer', { derived: wrong.derived, replyTo: port ^ 0x00ff }))).result, 'stale');
    assert.equal((await a.accept(b.code)).result, 'connecting');
    assert.equal(startsAt(offer), 'passive');
    for (const s of [a, b, c]) s.close();
  });
});

test('where to call us: IPv6 only for someone who may be anywhere, and then as an address seen from outside', () => {
  const at = (kind, addr, port) => ({ kind, addr, port });
  const wifi = at('host', '192.168.1.20', 50000), out = at('srflx', '203.0.113.7', 50000), relay = at('relay', '198.51.100.7', 60000);
  const v6 = [at('host', 'fe80::1', 50001), at('host', 'fd12:3456::20', 50002), at('host', '2001:db8:a::20', 50003), at('srflx', '2001:db8:a::20', 50003), at('host', '2a01:79c::5', 50004), at('host', '2600:1:2::9', 50005)];
  assert.deepEqual(placesToCall([wifi, ...v6], false), [wifi]);
  assert.deepEqual(placesToCall([wifi, v6[2]], true), [wifi], 'no server has answered yet');
  assert.deepEqual(placesToCall([wifi, ...v6, out, relay], true), [wifi, out, relay, at('srflx', '2001:db8:a::20', 50003), at('srflx', '2a01:79c::5', 50004)], 'two at most, each once');
  const relay6 = at('relay', '2001:db8:f::1', 60000);
  assert.deepEqual(placesToCall([wifi, out, relay6, v6[2]], true), [wifi, out, relay6, at('srflx', '2001:db8:a::20', 50003)], 'a relay may take calls at such an address only');
});
