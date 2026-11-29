// Checks everything this device needs for pairing, without a second device: it encodes a real
// offer, draws it as a QR code and reads it back, then connects to itself using nothing but the
// two encoded codes (the same path a real pairing takes).

import jsQR from 'jsqr';
import { decode, encodeSDP, toSDP } from '../codec/sdp-codec-v3.js';
import { qrPixels } from '../qr/render.js';
import { sameBytes } from '../pairing/roles.js';
import { waitForGathering } from '../pairing/session.js';

export async function runSelfTest({ iceServers = [], timeoutMs = 10000 } = {}) {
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
  return { ok: results.length === 3 && results.every(r => r.ok), results };
}
