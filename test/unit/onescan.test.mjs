import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { hkdfSync } from 'node:crypto';
import { encodeSDP, decode, parseSDP, deriveCreds, bytesToFp } from '../../src/codec/sdp-codec-v3.js';
import {
  PairingSession, setLocalWithOptionalDerivedCreds, oneScanAnswerCreds, ONE_SCAN_ANSWER_INFO,
} from '../../src/pairing/session.js';
import { makeQR, qrVersion } from '../../src/qr/render.js';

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
      this.signalingState = desc.type === 'offer' ? 'have-remote-offer' : 'stable';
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

test('setLocalWithOptionalDerivedCreds shrinks LAN offer to 38 B (QR v3) and supports passive setup', async () => {
  const offerSdp = sdpOf('chrome offer');
  const expected = deriveCreds(parseSDP(offerSdp).fp);
  const pc = { localDescription: null, async setLocalDescription(d) { this.localDescription = d; } };
  const res = await setLocalWithOptionalDerivedCreds(pc, { type: 'offer', sdp: offerSdp });
  assert.equal(res.derived, true);
  assert.equal(parseSDP(pc.localDescription.sdp).ufrag, expected.ufrag);
  const bytes = encodeSDP(pc.localDescription.sdp, 'offer', { derived: true });
  assert.equal(bytes.length, 38);
  assert.equal(qrVersion(makeQR(bytes)), 3);
  assert.equal(decode(bytes).derived, true);

  // Passive setup munging for 1-scan answerer
  const ansPc = { localDescription: null, async setLocalDescription(d) { this.localDescription = d; } };
  const ansRes = await setLocalWithOptionalDerivedCreds(ansPc, { type: 'answer', sdp: offerSdp }, { setup: 'passive' });
  assert.equal(ansRes.derived, true);
  assert.equal(ansRes.setupMatched, true);
  assert.match(ansPc.localDescription.sdp, /a=setup:passive/);
});

test('one-scan answer credentials are HKDF-SHA-256 of the fingerprint (frozen test vector)', async () => {
  // Both phones compute these on their own, so once one-scan ships this vector can't change
  // without a new code format.
  const fp = Uint8Array.from({ length: 32 }, (_, i) => i);
  const creds = await oneScanAnswerCreds(fp);
  assert.deepEqual(creds, { ufrag: '2UcX', pwd: 'EKvGMXLCf8VVKx5nNkhQjEQ' });

  // The same thing computed independently with Node's HKDF: empty salt, 20 bytes out.
  assert.equal(ONE_SCAN_ANSWER_INFO, 'pair2peer v3 one-scan answer');
  const okm = new Uint8Array(hkdfSync('sha256', fp, new Uint8Array(0), ONE_SCAN_ANSWER_INFO, 20));
  assert.equal(Buffer.from(okm).toString('hex'), 'd9471710abc63172c27fc5552b1e673648508c44');
  assert.deepEqual(creds, deriveCreds(okm));

  // They must differ from the offer's credentials, or the answerer's old offer connection
  // would answer the offerer's checks.
  assert.notDeepEqual(creds, deriveCreds(fp));
  assert.notEqual(creds.ufrag, deriveCreds(fp).ufrag);
});

test('1-scan LAN pairing uses passive DTLS on answerer, stays in waiting until scanned, and retries to 2-QR on DTLS stall', async () => {
  await withMockWebRTC(async () => {
    const a = new PairingSession({ certificate: { fp256: Uint8Array.from({ length: 32 }, () => 0x10) }, dtlsWatchdogMs: 40 });
    const b = new PairingSession({ certificate: { fp256: Uint8Array.from({ length: 32 }, () => 0x90) }, dtlsWatchdogMs: 40 });
    const publishedA = [];
    const publishedB = [];
    a.addEventListener('code', e => publishedA.push(e.detail.kind));
    b.addEventListener('code', e => publishedB.push(e.detail.kind));
    await Promise.all([a.start(), b.start()]);
    assert.equal(a.code.length, 38);
    assert.equal(b.code.length, 38);

    // Answerer (a) scans offerer (b) first: stays in 'waiting' (not premature 'connecting') with a=setup:passive
    const resA = await a.accept(b.code);
    assert.equal(resA.result, 'waiting');
    assert.equal(a.phase, 'waiting');
    assert.match(a.peerConnection.localDescription.sdp, /a=setup:passive/);
    assert.deepEqual(publishedA, ['offer']);

    // The answerer's ICE can connect before the offerer has scanned it (the offer connection
    // answers checks on its own), so that must not start the DTLS watchdog: still 'waiting', no retry.
    let answererRetried = false;
    a.addEventListener('retry', () => { answererRetried = true; });
    a.peerConnection.iceConnectionState = 'connected';
    a.peerConnection.dispatchEvent(new Event('iceconnectionstatechange'));
    assert.equal(a.phase, 'waiting');
    await new Promise(r => setTimeout(r, 80));
    assert.equal(answererRetried, false, 'answerer must not time out while the offerer has not scanned it');
    assert.equal(a.phase, 'waiting');

    // Offerer (b) scans answerer (a): synthesizes the passive answer, but keeps saying 'waiting'
    // until ICE shows the other phone has scanned it too
    const resB = await b.accept(a.code);
    assert.equal(resB.result, 'waiting');
    assert.equal(b.phase, 'waiting');
    assert.match(b.peerConnection.remoteDescription.sdp, /a=setup:passive/);
    assert.deepEqual(publishedB, ['offer']);

    // Before the other phone scans, the browser gives up on the unanswered checks. That isn't
    // final (the other phone's checks bring ICE back), so keep waiting without changing our code.
    const codeBefore = b.code;
    let offererRetried = false;
    const noteRetry = () => { offererRetried = true; };
    b.addEventListener('retry', noteRetry);
    b.peerConnection.iceConnectionState = 'failed';
    b.peerConnection.dispatchEvent(new Event('iceconnectionstatechange'));
    b.peerConnection.connectionState = 'failed';
    b.peerConnection.dispatchEvent(new Event('connectionstatechange'));
    await new Promise(r => setTimeout(r, 20));
    assert.equal(offererRetried, false, 'an offerer waiting to be scanned must ride out ICE failure');
    assert.equal(b.phase, 'waiting');
    assert.equal(b.code, codeBefore);
    b.removeEventListener('retry', noteRetry);
    b.peerConnection.connectionState = 'connecting';

    // ICE connects: now 'connecting'. DTLS stalls: the watchdog retries with the two-code flow
    const retried = new Promise(resolve => b.addEventListener('retry', e => resolve(e.detail)));
    b.peerConnection.iceConnectionState = 'connected';
    b.peerConnection.dispatchEvent(new Event('iceconnectionstatechange'));
    assert.equal(b.phase, 'connecting');
    const detail = await retried;
    assert.match(detail.reason, /DTLS/);
    await new Promise(r => setTimeout(r, 30));
    assert.equal(decode(b.code).derived, false, 'retry must fall back to fresh random ICE credentials');

    a.close();
    b.close();
  });
});

test('a one-scan offerer that is never scanned starts over with two codes when its patience runs out', async () => {
  // Riding out ICE failure while waiting to be scanned must end: if the other phone's checks never
  // get through (say, it computes different answer credentials), both phones would wait forever.
  await withMockWebRTC(async () => {
    const a = new PairingSession({ certificate: { fp256: Uint8Array.from({ length: 32 }, () => 0x10) }, oneScanPatienceMs: 50 });
    const b = new PairingSession({ certificate: { fp256: Uint8Array.from({ length: 32 }, () => 0x90) }, oneScanPatienceMs: 50 });
    await Promise.all([a.start(), b.start()]);
    const retried = new Promise(resolve => b.addEventListener('retry', e => resolve(e.detail)));
    assert.equal((await b.accept(a.code)).result, 'waiting');   // b has the larger fingerprint and scans first
    b.peerConnection.iceConnectionState = 'failed';
    b.peerConnection.dispatchEvent(new Event('iceconnectionstatechange'));
    assert.equal(b.phase, 'waiting');
    const detail = await retried;
    assert.match(detail.reason, /not scanned within/);
    await new Promise(r => setTimeout(r, 30));
    assert.equal(decode(b.code).derived, false, 'the fresh code is for the two-code flow');
    a.close();
    b.close();
  });
});

test('without crypto.subtle (plain http:// on a LAN address) a device offers full credentials, so pairing uses two codes', async () => {
  const realCrypto = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
  await withMockWebRTC(async () => {
    const plain = new PairingSession({ certificate: { fp256: Uint8Array.from({ length: 32 }, () => 0x10) } });
    Object.defineProperty(globalThis, 'crypto', { value: { getRandomValues: a => a }, configurable: true, writable: true });
    let insecure;
    try {
      insecure = new PairingSession({ certificate: { fp256: Uint8Array.from({ length: 32 }, () => 0x90) } });
    } finally {
      Object.defineProperty(globalThis, 'crypto', realCrypto);
    }
    await Promise.all([plain.start(), insecure.start()]);
    assert.equal(decode(plain.code).derived, true);
    assert.equal(decode(insecure.code).derived, false, 'no derived offer: it would invite a one-scan answer we can not compute');
    // The secure device has the smaller fingerprint, so it answers, with an answer code to show.
    assert.equal((await plain.accept(insecure.code)).result, 'answered');
    assert.equal((await insecure.accept(plain.code)).result, 'connecting');
    plain.close();
    insecure.close();
  });
});

test('a one-scan answerer does not wait for ICE gathering, which could outlast the connection', async () => {
  await withMockWebRTC(async () => {
    const a = new PairingSession({ certificate: { fp256: Uint8Array.from({ length: 32 }, () => 0x10) } });
    const b = new PairingSession({ certificate: { fp256: Uint8Array.from({ length: 32 }, () => 0x90) } });
    await Promise.all([a.start(), b.start()]);
    // From here on, gathering never completes (waitForGathering would hold out its full 2.5 s).
    const Base = globalThis.RTCPeerConnection;
    globalThis.RTCPeerConnection = class extends Base {
      constructor(cfg) { super(cfg); this.iceGatheringState = 'gathering'; }
    };
    const t0 = Date.now();
    const res = await a.accept(b.code);   // a has the smaller fingerprint: it answers, one-scan
    assert.equal(res.result, 'waiting');
    assert.equal(a.phase, 'waiting');
    assert.ok(Date.now() - t0 < 1000, `accept took ${Date.now() - t0} ms`);
    a.close();
    b.close();
  });
});

test('a new address found while the offer is on screen updates the code, keeping its credentials', async () => {
  await withMockWebRTC(async () => {
    const s = new PairingSession({ certificate: { fp256: new Uint8Array(32).fill(7) } });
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
