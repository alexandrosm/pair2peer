import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { encodeSDP, decode, parseSDP, deriveCreds, bytesToFp } from '../../src/codec/sdp-codec-v3.js';
import { PairingSession, setLocalWithOptionalDerivedCreds } from '../../src/pairing/session.js';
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

    // Offerer (b) scans answerer (a): synthesizes passive answer and enters 'connecting'
    const resB = await b.accept(a.code);
    assert.equal(resB.result, 'connecting');
    assert.match(b.peerConnection.remoteDescription.sdp, /a=setup:passive/);
    assert.deepEqual(publishedB, ['offer']);

    // Simulate ICE connected but DTLS stalled: watchdog must trigger retry and fall back to non-derived 2-QR
    const retried = new Promise(resolve => b.addEventListener('retry', e => resolve(e.detail)));
    b.peerConnection.iceConnectionState = 'connected';
    b.peerConnection.dispatchEvent(new Event('iceconnectionstatechange'));
    const detail = await retried;
    assert.match(detail.reason, /DTLS/);
    await new Promise(r => setTimeout(r, 30));
    assert.equal(decode(b.code).derived, false, 'retry must fall back to fresh random ICE credentials');

    a.close();
    b.close();
  });
});
