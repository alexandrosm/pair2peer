// Checks everything this device needs for pairing, without a second device: it encodes a real
// offer, draws it as a QR code and reads it back, then connects to itself using nothing but the
// two encoded codes (the same path a real pairing takes).
//
// Then it checks whether the denser code on screen works here (../codec/compact.js), and the three things that
// recognising a remembered device relies on and the WebRTC spec doesn't promise, by recognising itself. These
// are reported as optional: if one is missing, pairing works the same, only the code is larger, or a device we
// know may need the second scan too.

import { SEED, credsOf, pack, startsAs, withCreds } from '../codec/compact.js';
import { decode, encodeSDP, parseSDP, toSDP } from '../codec/sdp-codec-v3.js';
import { qrPixels } from '../qr/render.js';
import { qrReader } from '../qr/wasm.js';
import { sameBytes } from '../pairing/bytes.js';
import { ownSha1, whoIsThere } from '../pairing/knock.js';
import { counted } from '../pairing/room.js';
import { waitForGathering, makeCertificate, setLocalDerived, expectedReply } from '../pairing/session.js';
import { collectDiagnostics } from '../net/diagnostics.js';

const withTimeout = (promise, ms, what) => {
  let timer;
  const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${what} within ${ms / 1000} s`)), ms); });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
};

export async function runSelfTest({ iceServers = [], timeoutMs = 10000 } = {}) {
  const results = [];
  let step = 'Offer code';
  const pass = detail => { results.push({ name: step, ok: true, detail }); };
  const a = counted(new RTCPeerConnection({ iceServers }));
  const b = counted(new RTCPeerConnection({ iceServers }));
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
    if (!sameBytes((await qrReader()).read(img), offer)) throw new Error('the QR code did not read back intact');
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
    const ms = Math.round(performance.now() - t0);
    const dtls = (await collectDiagnostics(a).catch(() => null))?.dtls?.version;
    pass(`answer ${answer.length} bytes; data flowed after ${ms} ms${dtls ? `; ${dtls}` : ''}`);
  } catch (err) {
    results.push({ name: step, ok: false, detail: err.message || String(err) });
  } finally {
    a.close();
    b.close();
  }
  const ok = results.length === 3 && results.every(r => r.ok);
  results.push(await compactCheck({ timeoutMs }), ...await recognitionChecks({ timeoutMs }));
  return { ok, results };
}

// A code that says only the SHA-1 of the certificate, and a number that the password follows from.
async function compactCheck({ timeoutMs }) {
  const out = (ok, detail) => ({ name: 'Denser code on screen', ok, detail, optional: true });
  const certificate = await makeCertificate(), a = counted(new RTCPeerConnection(certificate ? { certificates: [certificate] } : {})), b = counted(new RTCPeerConnection());
  try {
    const sha1 = await ownSha1(certificate);
    if (!sha1) throw new Error("it doesn't show its certificate");
    const channel = a.createDataChannel('compact'), seed = crypto.getRandomValues(new Uint8Array(SEED)), t0 = performance.now();
    channel.onopen = () => channel.send('ping');
    const got = new Promise(resolve => { b.ondatachannel = e => { e.channel.onmessage = m => resolve(m.data); }; });
    const chosen = await setLocalDerived(a, await a.createOffer(), await credsOf(seed, sha1));
    await waitForGathering(a);
    const local = parseSDP(a.localDescription.sdp), [first] = local.cands.filter(c => c.kind === 'host' && !c.addr.includes(':'));
    const code = first && pack({ ...local, cands: [first], sha1, seed: chosen ? seed : null }, [42, 70, 97]);
    if (!code) throw new Error('it has no address here, or a password of another form');
    const info = await withCreds(decode(code));
    await b.setRemoteDescription({ type: 'offer', sdp: toSDP(info) });
    await b.setLocalDescription(await b.createAnswer());
    await waitForGathering(b);
    await a.setRemoteDescription({ type: 'answer', sdp: toSDP(parseSDPAnswer(b)) });
    if ((await withTimeout(got, timeoutMs, 'no connection')) !== 'ping') throw new Error('wrong data received');
    const who = await whoIsThere(b);
    if (who && !startsAs(who.fp, info.more)) throw new Error('it shows another certificate');
    return out(true, `${code.length} bytes, ${chosen ? 'with a password that follows from it' : 'with the browser\'s own password'}; data flowed after ${Math.round(performance.now() - t0)} ms${who ? '' : '; the other certificate stays hidden'}`);
  } catch (err) {
    return out(false, `${err.message || err}, so the code is larger here`);
  } finally {
    a.close();
    b.close();
  }
}
const parseSDPAnswer = pc => ({ type: 'answer', ...parseSDP(pc.localDescription.sdp) });

// Recognising a remembered device, between two connections on this device, the way session.js does
// it: one side never scans the reply, it notices the other connecting and writes the reply itself.
async function recognitionChecks({ timeoutMs }) {
  const out = [];
  const names = ['Recognising: rewritten ICE credentials', 'Recognising: noticing a connection', 'Recognising: connection without scanning the reply'];
  const add = (ok, detail) => out.push({ name: names[out.length], ok, detail, optional: true });
  const offerer = counted(new RTCPeerConnection());
  const answerer = counted(new RTCPeerConnection());
  try {
    const channel = offerer.createDataChannel('recognise');
    channel.onopen = () => channel.send('ping');
    const got = new Promise(resolve => { answerer.ondatachannel = e => { e.channel.onmessage = m => resolve(m.data); }; });
    const offerDerived = await setLocalDerived(offerer, await offerer.createOffer());
    await waitForGathering(offerer);
    const offer = encodeSDP(offerer.localDescription.sdp, 'offer', { derived: offerDerived });
    const t0 = performance.now();
    await answerer.setRemoteDescription({ type: 'offer', sdp: toSDP(decode(offer)) });
    const replyDerived = await setLocalDerived(answerer, await answerer.createAnswer());
    if (!offerDerived || !replyDerived) throw new Error('refused');
    add(true, `accepted; offer code ${offer.length} bytes`);

    let noticed = false;
    while (!noticed) {
      if (performance.now() - t0 > timeoutMs) throw new Error('the browser does not show it');
      await new Promise(r => setTimeout(r, 25));
      for (const s of (await offerer.getStats()).values()) if (s.type === 'remote-candidate') noticed = true;
    }
    add(true, `after ${Math.round(performance.now() - t0)} ms`);

    // A wrong guess first, to be sure it can be replaced.
    const right = expectedReply(parseSDP(answerer.localDescription.sdp).fp);
    const wrong = expectedReply(Uint8Array.from({ length: 32 }, (_, i) => i));
    await offerer.setRemoteDescription({ type: 'pranswer', sdp: toSDP(wrong) });
    await offerer.setRemoteDescription({ type: 'pranswer', sdp: toSDP(right) });
    if ((await withTimeout(got, timeoutMs, 'no connection')) !== 'ping') throw new Error('wrong data received');
    await offerer.setRemoteDescription({ type: 'answer', sdp: toSDP(right) });
    const ms = Math.round(performance.now() - t0);
    const dtls = (await collectDiagnostics(offerer).catch(() => null))?.dtls?.version;
    add(true, `data flowed after ${ms} ms${dtls ? `; ${dtls}` : ''}`);
  } catch (err) {
    add(false, `${err.message || err}, so a device we know may need the second scan too`);
  } finally {
    offerer.close();
    answerer.close();
  }
  return out;
}
