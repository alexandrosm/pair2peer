// Checks everything this device needs for pairing, without a second device: it encodes a real
// offer, draws it as a QR code and reads it back, then connects to itself using nothing but the
// two encoded codes (the same path a real pairing takes).
//
// Then it checks the three things one-scan pairing relies on that the WebRTC spec doesn't promise,
// by running a one-scan pairing with itself. These are reported as optional: if one is missing,
// pairing still works, with two codes instead of one scan each. One tap on an iPhone or in
// Firefox shows which path that browser will take.

import jsQR from 'jsqr';
import { decode, encodeSDP, toSDP } from '../codec/sdp-codec-v3.js';
import { qrPixels } from '../qr/render.js';
import { sameBytes } from '../pairing/roles.js';
import { waitForGathering, setLocalWithOptionalDerivedCreds, oneScanAnswerCreds } from '../pairing/session.js';

const withTimeout = (promise, ms, what) => Promise.race([
  promise,
  new Promise((_, reject) => setTimeout(() => reject(new Error(`${what} within ${ms / 1000} s`)), ms)),
]);

export async function runSelfTest({ iceServers = [], timeoutMs = 10000, oneScan = true } = {}) {
  const results = [];
  let step = 'Offer code';
  const pass = detail => { results.push({ name: step, ok: true, detail }); };
  const a = new RTCPeerConnection({ iceServers });
  const b = new RTCPeerConnection({ iceServers });
  try {
    const channel = a.createDataChannel('selftest');
    await a.setLocalDescription(await a.createOffer());
    await waitForGathering(a);
    const offer = encodeSDP(a.localDescription.sdp, 'offer');
    const info = decode(offer);
    const where = info.cands.map(c => `${c.kind} ${c.addr}`).join(', ') || 'no network address';
    pass(`${offer.length} bytes; ${where}`);

    step = 'QR code';
    const img = qrPixels(offer);
    const read = jsQR(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' });
    if (!read || !sameBytes(Uint8Array.from(read.binaryData), offer)) throw new Error('the QR code did not read back intact');
    pass(`version ${img.version}, reads back intact`);

    step = 'Connection to itself';
    const received = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('no connection within 10 s')), timeoutMs);
      b.ondatachannel = e => { e.channel.onmessage = m => { clearTimeout(timer); resolve(m.data); }; };
      channel.onopen = () => channel.send('ping');
    });
    const t0 = performance.now();
    await b.setRemoteDescription({ type: 'offer', sdp: toSDP(info) });
    await b.setLocalDescription(await b.createAnswer());
    await waitForGathering(b);
    const answer = encodeSDP(b.localDescription.sdp, 'answer');
    await a.setRemoteDescription({ type: 'answer', sdp: toSDP(decode(answer)) });
    if ((await received) !== 'ping') throw new Error('wrong data received');
    pass(`answer ${answer.length} bytes; data flowed after ${Math.round(performance.now() - t0)} ms`);
  } catch (err) {
    results.push({ name: step, ok: false, detail: err.message || String(err) });
  } finally {
    a.close();
    b.close();
  }
  const ok = results.length === 3 && results.every(r => r.ok);
  if (oneScan) results.push(...await oneScanChecks({ timeoutMs }));
  return { ok, results };
}

// A one-scan pairing between two connections on this device, the way session.js does it.
async function oneScanChecks({ timeoutMs }) {
  if (!globalThis.crypto?.subtle) {
    return [{ name: 'One-scan', ok: false, optional: true, detail: 'needs https (no crypto.subtle on this page), so pairing will use two codes' }];
  }
  const out = [];
  const add = (name, ok, detail) => out.push({ name, ok, detail, optional: true });
  const fallback = 'refused, so pairing will use two codes';
  let offerer = null;
  let oldOffer = null;   // the answerer's own offer connection, closed when it answers (as in real use)
  let answerer = null;
  try {
    // The answerer's two connections share one certificate, as a pairing session's connections do.
    const cert = await RTCPeerConnection.generateCertificate({ name: 'ECDSA', namedCurve: 'P-256' });
    offerer = new RTCPeerConnection();
    oldOffer = new RTCPeerConnection({ certificates: [cert] });

    // 1. Rewritten ICE credentials: both offers carry credentials derived from the fingerprint.
    const channel = offerer.createDataChannel('one-scan');
    channel.onopen = () => channel.send('ping');
    let gotMessage;
    const got = new Promise(resolve => { gotMessage = resolve; });
    oldOffer.createDataChannel('one-scan');
    const [ra, rb] = [
      await setLocalWithOptionalDerivedCreds(offerer, await offerer.createOffer()),
      await setLocalWithOptionalDerivedCreds(oldOffer, await oldOffer.createOffer()),
    ];
    if (!(ra.derived && rb.derived)) {
      add('One-scan: rewritten ICE credentials', false, fallback);
      return out;
    }
    await Promise.all([waitForGathering(offerer), waitForGathering(oldOffer)]);
    const bytesA = encodeSDP(offerer.localDescription.sdp, 'offer', { derived: true });
    const codeA = decode(bytesA);
    const codeB = decode(encodeSDP(oldOffer.localDescription.sdp, 'offer', { derived: true }));
    add('One-scan: rewritten ICE credentials', true, `accepted; offer code ${bytesA.length} bytes`);

    // 2. Passive DTLS answer: the offerer builds the answer from B's code; B answers from A's code.
    const creds = await oneScanAnswerCreds(codeB.fp);
    await offerer.setRemoteDescription({ type: 'answer', sdp: toSDP({ ...codeB, ...creds, type: 'answer', setup: 'passive' }) });
    oldOffer.close();
    oldOffer = null;
    answerer = new RTCPeerConnection({ certificates: [cert] });
    answerer.ondatachannel = e => { e.channel.onmessage = m => gotMessage(m.data); };
    const t0 = performance.now();
    await answerer.setRemoteDescription({ type: 'offer', sdp: toSDP(codeA) });
    const r = await setLocalWithOptionalDerivedCreds(answerer, await answerer.createAnswer(), { setup: 'passive', creds });
    const passiveOk = r.derived && r.setupMatched;
    add('One-scan: passive DTLS answer', passiveOk, passiveOk ? 'accepted' : fallback);
    if (!passiveOk) return out;

    // 3. No answer code: the offerer only knows the answerer's old (closed) address, so it has to
    //    find the new connection as a peer-reflexive candidate.
    if ((await withTimeout(got, timeoutMs, 'no connection')) !== 'ping') throw new Error('wrong data received');
    const ms = Math.round(performance.now() - t0);
    const remote = await selectedRemoteType(offerer);
    add('One-scan: connection without an answer code', true, `data flowed after ${ms} ms${remote ? ` (other side found as ${remote})` : ''}`);
  } catch (err) {
    add(`One-scan: ${out.length === 0 ? 'rewritten ICE credentials' : out.length === 1 ? 'passive DTLS answer' : 'connection without an answer code'}`,
      false, `${err.message || err}, so pairing will use two codes`);
  } finally {
    offerer?.close();
    oldOffer?.close();
    answerer?.close();
  }
  return out;
}

async function selectedRemoteType(pc) {
  try {
    const stats = [...(await pc.getStats()).values()];
    const transport = stats.find(s => s.type === 'transport');
    const pair = stats.find(s => s.id === transport?.selectedCandidatePairId) || stats.find(s => s.type === 'candidate-pair' && s.nominated && s.state === 'succeeded');
    return stats.find(s => s.id === pair?.remoteCandidateId)?.candidateType || null;
  } catch {
    return null;
  }
}
