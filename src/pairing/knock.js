// Knocking: sending a reply without a second scan. Experiment 'knock'; see docs/protocol.md.
//
// When a phone sends connectivity checks to an offer, the page showing that offer sees the port each
// check came from, even though it hasn't been told who is there. So the phone that scanned opens
// many sockets, gives each port a fixed pseudo-random bit vector, and sends checks from exactly
// those sockets whose vectors XOR to its reply. One scan is then enough. No browser-made
// credentials are changed, only read, so this doesn't depend on browsers allowing that.
//
// Anyone on the network could copy checks they overhear and send them from ports of their choice.
// So the phone that knocked must also prove that it read the code: see proof().
//
// The message, 43 bytes: ICE ufrag (3), ICE password (18), SHA-1 of the certificate (20), check (2).

import { parseSDP } from '../codec/sdp-codec-v3.js';
import { sameBytes } from './bytes.js';

const BODY = 41;
const CHECK = 2;
export const MESSAGE_BYTES = BODY + CHECK;
const BITS = MESSAGE_BYTES * 8;
const SPARE = 20;               // more sockets than bits: no solution once in a million
const PER_CONNECTION = 50;      // sockets per RTCPeerConnection, one for each media section
const QUIET_MS = 1500;          // a pause this long separates one device's knocks from the next's

const sha = async (bytes, alg = 'SHA-256') => new Uint8Array(await crypto.subtle.digest(alg, bytes));
const toBig = bytes => bytes.reduce((n, b) => (n << 8n) | BigInt(b), 0n);
const fromB64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
const toB64 = bytes => btoa(String.fromCharCode(...bytes));

export const canKnock = () => !!globalThis.crypto?.subtle && !!globalThis.RTCPeerConnection;

async function vector(port) {
  const half = n => sha(Uint8Array.of(port >> 8, port & 255, n));
  return toBig([...await half(0), ...await half(1)].slice(0, MESSAGE_BYTES));
}

// ---------- the message ----------

// Browsers make 24-character passwords; ours, derived from a fingerprint, have 23. Which of the two
// it is goes into the check rather than taking up room.
const check = async (body, pwdLength) => (await sha(Uint8Array.of(pwdLength, ...body))).slice(0, CHECK);

/** Resolves to the message, or null if these credentials don't fit in one (Firefox's don't). */
export async function encodeKnock({ ufrag, pwd, sha1 }) {
  if (!/^[A-Za-z0-9+/]{4}$/.test(ufrag) || !/^[A-Za-z0-9+/]{23,24}$/.test(pwd) || sha1?.length !== 20) return null;
  const body = Uint8Array.of(...fromB64(ufrag), ...fromB64(pwd.padEnd(24, 'A')), ...sha1);
  return Uint8Array.of(...body, ...await check(body, pwd.length));
}

/** The reply in a message, in the codec's terms, or null if the check doesn't match. */
export async function decodeKnock(message) {
  const body = message.slice(0, BODY);
  for (const length of [24, 23]) {
    if (!sameBytes(message.slice(BODY), await check(body, length))) continue;
    return { type: 'answer', ufrag: toB64(body.slice(0, 3)), pwd: toB64(body.slice(3, 21)).slice(0, length), fpAlg: 'sha-1', fp: body.slice(21), cands: [] };
  }
  return null;
}

/** Which of `vectors` XOR to `target`, as indexes; null if no choice does. */
export function chooseSubset(vectors, target) {
  const pivots = new Array(BITS).fill(null);
  const top = v => v.toString(2).length - 1;
  vectors.forEach((vec, i) => {
    let v = vec;
    let who = 1n << BigInt(i);
    while (v) {
      const b = top(v);
      if (!pivots[b]) { pivots[b] = [v, who]; break; }
      v ^= pivots[b][0];
      who ^= pivots[b][1];
    }
  });
  let rest = target;
  let subset = 0n;
  while (rest) {
    const pivot = pivots[top(rest)];
    if (!pivot) return null;
    rest ^= pivot[0];
    subset ^= pivot[1];
  }
  return vectors.map((_, i) => i).filter(i => (subset >> BigInt(i)) & 1n);
}

// ---------- hearing knocks ----------

/** Collects the ports seen at our offer, and reads the message once all of it has arrived. */
export class KnockReader {
  #ports = new Set();
  #all = 0n;
  #burst = 0n;       // since the last pause: an earlier attempt's knocks may still be listed
  #last = 0;

  get count() { return this.#ports.size; }
  /** Milliseconds since something new was heard. */
  quiet(now = performance.now()) { return this.count ? now - this.#last : Infinity; }

  /** Resolves to the reply, or null. */
  async hear(ports, now = performance.now()) {
    const fresh = ports.filter(p => p && !this.#ports.has(p));
    if (!fresh.length) return null;
    if (now - this.#last > QUIET_MS) this.#burst = 0n;
    this.#last = now;
    for (const port of new Set(fresh)) {
      this.#ports.add(port);
      const v = await vector(port);
      this.#all ^= v;
      this.#burst ^= v;
    }
    return await this.#read(this.#all) ?? (this.#burst === this.#all ? null : this.#read(this.#burst));
  }

  #read(value) {
    return decodeKnock(Uint8Array.from(value.toString(16).padStart(MESSAGE_BYTES * 2, '0').match(/../g), h => parseInt(h, 16)));
  }
}

// ---------- knocking ----------

const subnet = address => address.split('.').slice(0, 3).join('.');
const isV4 = address => /^\d+(\.\d+){3}$/.test(address);

/** The port that checks from this part of an SDP will come from, as `targets` see it; null if unclear. */
export function portToward(sdp, targets) {
  const hosts = [...sdp.matchAll(/^a=candidate:\S+ 1 udp (\d+) (\S+) (\d+) typ host/gim)]
    .map(([, priority, address, port]) => ({ priority: Number(priority), address, port: Number(port) }))
    .filter(c => !c.address.includes(':'));
  const near = hosts.filter(c => targets.some(t => subnet(t) === subnet(c.address)));
  if (near.length) return near.at(-1).port;   // the last: after a network change the old one is still listed
  if (hosts.length === 1) return hosts[0].port;
  // Without camera permission addresses are hidden, and there may be one for IPv6, which ranks first.
  if (hosts.length === 2 && hosts.every(c => !isV4(c.address))) return hosts.sort((a, b) => a.priority - b.priority)[0].port;
  return null;
}

/** The addresses of an offer to knock at. Empty if knocking can't work there. */
export function knockTargets(info) {
  // With addresses outside the network in play, checks could arrive from ports we don't know.
  if (!info.cands.length || info.cands.some(c => c.kind !== 'host' || !isV4(c.addr))) return [];
  return info.cands;
}

// What the other side would say, written from our own description: always allowed, unlike changing
// our own. `active`: they start the encryption, so our knocks stay quiet.
const theirAnswer = (own, { ufrag, pwd, fp }) => own
  .replace(/^a=(candidate|end-of-candidates|group:BUNDLE).*\r\n/gm, '')
  .replace(/^a=ice-ufrag:.*$/gm, `a=ice-ufrag:${ufrag}`).replace(/^a=ice-pwd:.*$/gm, `a=ice-pwd:${pwd}`)
  .replace(/^a=fingerprint:.*$/gm, `a=fingerprint:sha-256 ${fp}`).replace(/^a=setup:.*$/gm, 'a=setup:active');

/** A set of open sockets, good for knocking once. Opening them takes a while, so do it early. */
export class Knocker {
  #pcs = [];
  #ready;
  #closed = false;
  usedFor;        // set by the owner: the connection whose reply it sends

  constructor({ certificate = null, gathered }) {
    this.#ready = this.#open(certificate, gathered);
    this.#ready.catch(() => {});
  }

  get ready() { return this.#ready; }

  async #open(certificate, gathered) {
    for (let left = BITS + SPARE; left > 0; left -= PER_CONNECTION) {
      const pc = new RTCPeerConnection({ bundlePolicy: 'max-compat', ...(certificate && { certificates: [certificate] }) });
      this.#pcs.push(pc);
      for (let i = 0; i < Math.min(left, PER_CONNECTION); i++) pc.addTransceiver('audio');
    }
    await Promise.all(this.#pcs.map(async pc => { await pc.setLocalDescription(); await gathered(pc); }));
  }

  /**
   * Send `reply` ({ ufrag, pwd, sha1, sdp }: the connection that sent it knocks too) to the offer
   * `info`. Resolves to the number of knocks, or 0 if it can't be done here.
   */
  async knock(info, reply, fpText) {
    await this.#ready;
    const targets = knockTargets(info);
    const addresses = targets.map(c => c.addr);
    const message = await encodeKnock(reply);
    const main = portToward(reply.sdp, addresses);
    if (this.#closed || !targets.length || !message || !main) return 0;
    const doors = [];
    for (const pc of this.#pcs) {
      const sections = pc.localDescription.sdp.split(/^m=/m).slice(1);
      sections.forEach((sdp, index) => {
        const port = portToward(sdp, addresses);
        if (port) doors.push({ pc, index, port, mid: /^a=mid:(\S+)/m.exec(sdp)[1] });
      });
    }
    const vectors = await Promise.all(doors.map(d => vector(d.port)));
    const chosen = chooseSubset(vectors, toBig(message) ^ await vector(main));
    if (!chosen || this.#closed) return 0;
    await Promise.all(this.#pcs.map(pc => pc.setRemoteDescription({ type: 'answer', sdp: theirAnswer(pc.localDescription.sdp, { ufrag: info.ufrag, pwd: info.pwd, fp: fpText }) })));
    for (const { pc, mid, index } of chosen.map(i => doors[i])) {
      for (const c of targets) pc.addIceCandidate({ candidate: `candidate:1 1 udp 2130706431 ${c.addr} ${c.port} typ host`, sdpMid: mid, sdpMLineIndex: index }).catch(() => {});
    }
    return chosen.length + 1;
  }

  close() {
    this.#closed = true;
    for (const pc of this.#pcs) pc.close();
    this.#pcs = [];
  }
}

// ---------- proof ----------

const proofKey = secret => crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
const proofText = (offerFp, replyFp) => Uint8Array.of(...new TextEncoder().encode('pair2peer knock'), ...offerFp, ...replyFp);

/**
 * The first message of whoever knocked. The key is the ICE password in the code, random for every
 * offer and never sent; the text is both SHA-256 fingerprints, so it can't be passed on.
 */
export async function proof(secret, offerFp, replyFp) {
  const mac = await crypto.subtle.sign('HMAC', await proofKey(secret), proofText(offerFp, replyFp));
  return JSON.stringify({ type: 'knock-proof', mac: toB64(new Uint8Array(mac)) });
}

export const isProof = message => typeof message === 'string' && message.startsWith('{"type":"knock-proof"');

export async function proves(message, secret, offerFp, replyFp) {
  try {
    const { type, mac } = JSON.parse(message);
    return type === 'knock-proof' && await crypto.subtle.verify('HMAC', await proofKey(secret), fromB64(mac), proofText(offerFp, replyFp));
  } catch {
    return false;
  }
}

// ---------- certificates ----------

/** SHA-1 fingerprint of the certificate `pc` uses, which isn't in its SDP. */
export async function ownSha1(pc) {
  const { fp } = parseSDP(pc.localDescription.sdp);
  for (const s of (await pc.getStats()).values()) {
    if (s.type !== 'certificate' || !s.base64Certificate) continue;
    const der = fromB64(s.base64Certificate);
    if (sameBytes(await sha(der), fp)) return sha(der, 'SHA-1');
  }
  return null;
}

/** SHA-256 fingerprint of the other side's certificate. The channel can open before it's listed. */
export async function peerSha256(pc, timeoutMs = 3000) {
  for (const end = performance.now() + timeoutMs; performance.now() < end;) {
    const der = pc.sctp?.transport?.getRemoteCertificates?.()[0];
    if (der) return sha(der);
    await new Promise(r => setTimeout(r, 10));
  }
  return null;
}
