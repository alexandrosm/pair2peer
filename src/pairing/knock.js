// Knocking: sending a reply without a second scan. See docs/protocol.md.
//
// When a phone sends connectivity checks to an offer, the page showing that offer sees the port each
// check came from, even though it hasn't been told who is there. So the phone that scanned opens
// many sockets, gives each port a fixed pseudo-random bit vector, and sends checks from exactly
// those sockets whose vectors XOR to its reply. One scan is then enough.
//
// Every socket either knocks or doesn't, so it carries at most one bit, and a message of n bits takes
// n sockets, opened in advance, and about n/2 knocks. So the message is as short as it can be:
//
//   short, 22 bytes: SHA-1 of the certificate (20), check (2)
//   long,  43 bytes: ICE ufrag (3), ICE password (18), SHA-1 of the certificate (20), check (2)
//
// Short works where a page may choose its own ICE credentials: they then follow from the secret in
// the code, which both sides know. Chrome is going to stop allowing that. Long only reads the
// credentials the browser made up, so it keeps working. (SHA-1 is the shortest hash browsers take.)
//
// Only Chromium lists who checks an offer nobody has answered. Other browsers do list them once the
// connection has some reply. So there the code names a second port, a door: a connection that already
// has a reply, from a companion on the same page, and does nothing but hear knocks. See Door.
//
// Anyone on the network could copy checks they overhear and send them from ports of their choice.
// So the phone that knocked must also prove that it read the code: see proof().

import { bytesToFp, parseSDP, withIceCreds } from '../codec/sdp-codec-v3.js';
import { sameBytes } from './bytes.js';

const FP = 20;
const CREDS = 21;
const CHECK = 2;
export const SHORT = FP + CHECK;
export const LONG = CREDS + FP + CHECK;
const SPARE = 12;               // more sockets than bits: no solution once in 4000 times
const PER_CONNECTION = 24;      // sockets per RTCPeerConnection, one for each media section
// Other browsers: one. At an offer without a door both sides think they lead, and when Firefox loses
// that argument the whole connection goes quiet after its first knock.
const perConnection = () => (needsDoor() ? 1 : PER_CONNECTION);

/**
 * Must sockets wait until there is something to say? In Safari's engine up to 26, connections stop
 * receiving once a dozen or two are opened after them (seen on Linux). So a phone that is only showing
 * its code opens none there, and one that scans opens them before the connection it replies with.
 */
export const opensLate = (nav = navigator) => needsDoor(nav) && !/Firefox/.test(nav.userAgent || '');
const QUIET_MS = 1500;          // a pause this long separates one device's knocks from the next's

const sha = async (bytes, alg = 'SHA-256') => new Uint8Array(await crypto.subtle.digest(alg, bytes));
const fromB64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
const toB64 = bytes => btoa(String.fromCharCode(...bytes));

/** Needs https, or a page on this device. */
export const canKnock = () => !!globalThis.crypto?.subtle;

/** Does this browser need a door to hear knocks? */
export const needsDoor = (nav = navigator) => !/Chrom(e|ium)\/\d/.test(nav.userAgent || '');

// The credentials of every socket that knocks at a door. No secret: Firefox only hears callers whose
// name it expects, and the sockets are opened before there is a code to agree on anything with.
const KNOCKER = { ufrag: 'knck', pwd: 'pair2peerKnocksAtThisDoor' };

/** What a port stands for. A short message uses only the first SHORT bytes. */
export async function vector(port) {
  const half = n => sha(Uint8Array.of(port >> 8, port & 255, n));
  return Uint8Array.of(...await half(0), ...await half(1)).slice(0, LONG);
}

const xorInto = (sum, bytes) => { for (let i = 0; i < sum.length; i++) sum[i] ^= bytes[i]; };

// ---------- the message ----------

const hmacKey = secret => crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
const toCreds = bytes => ({ ufrag: toB64(bytes.slice(0, 3)), pwd: toB64(bytes.slice(3, CREDS)) });

/** The ICE credentials of a reply to the offer whose password is `secret`, if the page can choose. */
export async function agreedCreds(secret) {
  return toCreds(new Uint8Array(await crypto.subtle.sign('HMAC', await hmacKey(secret), new TextEncoder().encode('pair2peer reply'))));
}

/** Do these credentials fit in a message? Those Firefox makes up don't. */
export const fits = ({ ufrag, pwd }) => /^[A-Za-z0-9+/]{4}$/.test(ufrag) && /^[A-Za-z0-9+/]{24}$/.test(pwd);

const withCheck = async body => Uint8Array.of(...body, ...(await sha(body)).slice(0, CHECK));

/** Resolves to the message; without credentials if they are the `agreed` ones. Null if it can't be one. */
export async function encodeKnock({ ufrag, pwd, sha1 }, agreed) {
  if (sha1?.length !== FP) return null;
  if (ufrag === agreed.ufrag && pwd === agreed.pwd) return withCheck(sha1);
  if (!fits({ ufrag, pwd })) return null;
  return withCheck(Uint8Array.of(...fromB64(ufrag), ...fromB64(pwd), ...sha1));
}

/** The reply in a sum of vectors, in the codec's terms, or null if it holds neither kind of message. */
export async function decodeKnock(sum, agreed) {
  for (const length of [SHORT, LONG]) {
    const body = sum.slice(0, length - CHECK);
    if (!sameBytes(await withCheck(body), sum.slice(0, length))) continue;
    const creds = length === SHORT ? agreed : toCreds(body);
    return { type: 'answer', ufrag: creds.ufrag, pwd: creds.pwd, fpAlg: 'sha-1', fp: body.slice(-FP), cands: [] };
  }
  return null;
}

/** Which of `vectors` XOR to `target`, as indexes; null if no choice does. All are byte arrays. */
export function chooseSubset(vectors, target) {
  // Gaussian elimination. Each row is a vector followed by a bit for every input that went into it.
  const n = target.length;
  const row = (bytes, i) => {
    const r = new Uint8Array(n + Math.ceil(vectors.length / 8));
    r.set(bytes.subarray(0, n));
    if (i >= 0) r[n + (i >> 3)] = 1 << (i & 7);
    return r;
  };
  const pivots = new Array(n * 8);
  // Clear `r` from the left as far as the pivots allow. Returns the first bit without one, or -1.
  const reduce = r => {
    for (let bit = 0; bit < n * 8; bit++) {
      if (!(r[bit >> 3] & (128 >> (bit & 7)))) continue;
      if (!pivots[bit]) return bit;
      xorInto(r, pivots[bit]);
    }
    return -1;
  };
  vectors.forEach((v, i) => {
    const r = row(v, i);
    const bit = reduce(r);
    if (bit >= 0) pivots[bit] = r;
  });
  const rest = row(target, -1);
  if (reduce(rest) >= 0) return null;
  return vectors.map((_, i) => i).filter(i => rest[n + (i >> 3)] & (1 << (i & 7)));
}

// ---------- hearing knocks ----------

/** Collects the ports seen at our offer, and reads the message once all of it has arrived. */
export class KnockReader {
  #ports = new Set();
  #all = new Uint8Array(LONG);
  #burst = new Uint8Array(LONG);   // since the last pause: an earlier attempt's knocks may still be listed
  #last = 0;
  #agreed;

  /** `secret`: the ICE password of the offer. */
  constructor(secret) { this.#agreed = agreedCreds(secret); }

  get count() { return this.#ports.size; }
  /** Milliseconds since something new was heard. */
  quiet(now = performance.now()) { return this.count ? now - this.#last : Infinity; }

  /** Resolves to the reply, or null. */
  async hear(ports, now = performance.now()) {
    const fresh = ports.filter(p => p && !this.#ports.has(p));
    if (!fresh.length) return null;
    if (now - this.#last > QUIET_MS) this.#burst.fill(0);
    this.#last = now;
    for (const port of new Set(fresh)) {
      this.#ports.add(port);
      const v = await vector(port);
      xorInto(this.#all, v);
      xorInto(this.#burst, v);
    }
    const agreed = await this.#agreed;
    return await decodeKnock(this.#all, agreed) ?? decodeKnock(this.#burst, agreed);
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

/** Splits the addresses of an offer: those to connect to, and its door, the second port at the same address. */
export function splitDoor(cands) {
  const isDoor = (c, i) => c.kind === 'host' && cands.findIndex(o => o.kind === 'host' && o.addr === c.addr) < i;
  return { main: cands.filter((c, i) => !isDoor(c, i)), door: cands.filter(isDoor) };
}

/** The addresses of an offer to knock at. Empty if knocking can't work there. */
export function knockTargets(info) {
  // With addresses outside the network in play, checks could arrive from ports we don't know.
  if (!info.cands.length || info.cands.some(c => c.kind !== 'host' || !isV4(c.addr))) return [];
  const { main, door } = splitDoor(info.cands);
  return door.length ? door : main;
}

// What the other side would say, written from our own description: always allowed, unlike changing
// our own. They start the encryption, so our knocks stay quiet. Only the `chosen` sections get an
// address to knock at. Doing it all in one go matters: adding addresses one by one makes the browser
// rebuild the description every time, which froze the page for most of a second.
function theirAnswer(own, { ufrag, pwd, fp }, addresses, chosen) {
  const [head, ...sections] = own
    .replace(/^a=(candidate|end-of-candidates|group:BUNDLE).*\r\n/gm, '')
    .replace(/^a=ice-ufrag:.*$/gm, `a=ice-ufrag:${ufrag}`).replace(/^a=ice-pwd:.*$/gm, `a=ice-pwd:${pwd}`)
    .replace(/^a=fingerprint:.*$/gm, `a=fingerprint:sha-256 ${fp}`).replace(/^a=setup:.*$/gm, 'a=setup:active')
    .split(/^(?=m=)/m);
  return head + sections.map((sdp, i) => (chosen.has(i) ? sdp + addresses : sdp)).join('');
}

/** A set of open sockets, good for knocking once. Opening them takes a while, so do it early. */
export class Knocker {
  #pcs = [];
  #ready = [];
  #sockets = 0;
  #closed = false;
  #config;
  #gathered;
  #named = true;  // do our sockets go by the name that doors expect?
  usedFor;        // set by the owner: the connection whose reply it sends
  opened;         // likewise: a promise

  constructor({ certificate = null, gathered }) {
    this.#config = { bundlePolicy: 'max-compat', ...(certificate && { certificates: [certificate] }) };
    this.#gathered = gathered;
  }

  /** Have enough sockets for a message of `length` bytes. */
  async open(length) {
    // Audio sections that neither send nor receive, with a single codec: the cheapest way to a socket.
    const codecs = globalThis.RTCRtpReceiver?.getCapabilities?.('audio')?.codecs.filter(c => /pcmu/i.test(c.mimeType)).slice(0, 1);
    for (const wanted = length * 8 + SPARE; !this.#closed && this.#sockets < wanted;) {
      const pc = new RTCPeerConnection(this.#config);
      this.#pcs.push(pc);
      const each = perConnection();
      if (each === 1) {
        pc.createDataChannel('knock');   // quicker than audio
        this.#sockets++;
      } else for (let i = 0; i < each && this.#sockets < wanted; i++, this.#sockets++) {
        const transceiver = pc.addTransceiver('audio', { direction: 'inactive' });
        if (codecs?.length) transceiver.setCodecPreferences?.(codecs);
      }
      this.#ready.push(this.#start(pc));
    }
    await Promise.all(this.#ready);
  }

  async #start(pc) {
    const offer = await pc.createOffer();
    try {
      await pc.setLocalDescription({ type: 'offer', sdp: withIceCreds(offer.sdp, KNOCKER) });
    } catch {
      await pc.setLocalDescription(offer);
    }
    if (parseSDP(pc.localDescription.sdp).ufrag !== KNOCKER.ufrag) this.#named = false;
    await this.#gathered(pc);
  }

  /**
   * Send `reply` ({ ufrag, pwd, sha1, sdp }: the connection that sent it knocks too) to the offer
   * `info`. Resolves to the number of knocks, or 0 if it can't be done here.
   */
  async knock(info, reply, fpText) {
    const targets = knockTargets(info);
    const near = targets.map(c => c.addr);
    const message = await encodeKnock(reply, await agreedCreds(info.pwd));
    const atDoor = splitDoor(info.cands).door.length > 0;
    const main = atDoor ? null : portToward(reply.sdp, near);   // that one doesn't call at the door
    if (!targets.length || !message || !(main || atDoor)) return 0;
    await this.open(message.length);
    if (this.#closed || (atDoor && !fits(info) && !this.#named)) return 0;
    const doors = this.#pcs.flatMap(pc => pc.localDescription.sdp.split(/^m=/m).slice(1)
      .map((sdp, section) => ({ pc, section, port: portToward(sdp, near) }))).filter(d => d.port);
    const vectors = await Promise.all(doors.map(d => vector(d.port)));
    if (main) xorInto(message, await vector(main));
    const chosen = chooseSubset(vectors, message)?.map(i => doors[i]);
    if (!chosen || this.#closed) return 0;
    const addresses = targets.map(c => `a=candidate:1 1 udp 2130706431 ${c.addr} ${c.port} typ host\r\n`).join('');
    const byConnection = chosen.reduce((m, d) => m.set(d.pc, [...m.get(d.pc) ?? [], d]), new Map());
    await Promise.all([...byConnection].map(([pc, own]) => pc.setRemoteDescription({
      type: 'answer', sdp: theirAnswer(pc.localDescription.sdp, { ufrag: info.ufrag, pwd: info.pwd, fp: fpText }, addresses, new Set(own.map(d => d.section))),
    })));
    return chosen.length + (main ? 1 : 0);
  }

  close() {
    this.#closed = true;
    for (const pc of this.#pcs) pc.close();
    this.#pcs = [];
  }
}

// ---------- doors ----------

/**
 * Hears knocks for `offer`, a connection with a local description, in browsers that wouldn't list them
 * there. It uses the same credentials, because the code has room for one set.
 *
 * It answers a companion, which keeps it open: without anyone Firefox gives up after 5 seconds.
 * Neither starts the encryption, so nothing else happens between them. The door has to be the one
 * answering. Whoever offers leads, as those who knock do, and Firefox goes quiet if it loses that
 * argument.
 */
export class Door {
  #door = new RTCPeerConnection();
  #companion = new RTCPeerConnection();
  #own = new Set();

  async open(offer, gathered) {
    const [door, companion] = [this.#door, this.#companion];
    const creds = parseSDP(offer.localDescription.sdp);
    const waiting = sdp => sdp.replace(/^a=setup:.*$/m, 'a=setup:active');   // both think the other one starts
    companion.createDataChannel('door');
    await companion.setLocalDescription({ type: 'offer', sdp: withIceCreds((await companion.createOffer()).sdp, KNOCKER) });
    await gathered(companion);
    for (const c of parseSDP(companion.localDescription.sdp).cands) this.#own.add(c.port);
    await door.setRemoteDescription({ type: 'offer', sdp: waiting(companion.localDescription.sdp).replace(/^a=candidate:\S+ \d+ tcp .*\r\n/gim, '') });
    await door.setLocalDescription({ type: 'answer', sdp: withIceCreds((await door.createAnswer()).sdp, creds) });
    if (parseSDP(door.localDescription.sdp).pwd !== creds.pwd) throw new Error('this browser chose its own credentials');
    await gathered(door);
    await companion.setRemoteDescription({ type: 'answer', sdp: waiting(door.localDescription.sdp) });
    return this;
  }

  /** Where to knock: those at an address in `cands`, so that they can be told from the offer's own. */
  addresses(cands) {
    return parseSDP(this.#door.localDescription.sdp).cands.filter(c => c.kind === 'host' && isV4(c.addr) && cands.some(o => o.addr === c.addr));
  }

  /** Everyone who has called so far, as in RTCPeerConnection.getStats(). */
  async callers() {
    return [...(await this.#door.getStats()).values()].filter(s => s.type === 'remote-candidate' && s.protocol !== 'tcp' && !this.#own.has(s.port));
  }

  close() {
    this.#door.close();
    this.#companion.close();
  }
}

// ---------- proof ----------

const proofText = (offerFp, replyFp) => Uint8Array.of(...new TextEncoder().encode('pair2peer knock'), ...offerFp, ...replyFp);

/**
 * The first message of whoever knocked. The key is the ICE password in the code, random for every
 * offer and never sent; the text is both SHA-256 fingerprints, so it can't be passed on. The
 * certificate comes along for browsers that don't show it, see provenSha256().
 */
export async function proof(secret, offerFp, replyFp, certificate = null) {
  const mac = await crypto.subtle.sign('HMAC', await hmacKey(secret), proofText(offerFp, replyFp));
  return JSON.stringify({ type: 'knock-proof', mac: toB64(new Uint8Array(mac)), ...(certificate && { cert: toB64(new Uint8Array(certificate)) }) });
}

export const isProof = message => typeof message === 'string' && message.startsWith('{"type":"knock-proof"');

export async function proves(message, secret, offerFp, replyFp) {
  try {
    const { type, mac } = JSON.parse(message);
    return type === 'knock-proof' && await crypto.subtle.verify('HMAC', await hmacKey(secret), fromB64(mac), proofText(offerFp, replyFp));
  } catch {
    return false;
  }
}

// ---------- certificates ----------

const ders = new WeakMap();

/** The bytes of a certificate of ours, which browsers don't tell: show it to ourselves and look. Null if we can't. */
export function ownCertificate(certificate) {
  if (!certificate) return Promise.resolve(null);
  if (!ders.has(certificate)) ders.set(certificate, showAndLook(certificate).catch(() => null));
  return ders.get(certificate);
}

export async function ownSha1(certificate) {
  const der = await ownCertificate(certificate);
  return der && sha(der, 'SHA-1');
}

async function showAndLook(certificate) {
  const [a, b] = [0, 1].map(() => new RTCPeerConnection({ certificates: [certificate] }));
  try {
    a.onicecandidate = e => e.candidate && b.addIceCandidate(e.candidate).catch(() => {});
    b.onicecandidate = e => e.candidate && a.addIceCandidate(e.candidate).catch(() => {});
    a.createDataChannel('x');
    await a.setLocalDescription(await a.createOffer());
    // Chrome and Safari list it right away.
    for (const s of (await a.getStats()).values()) if (s.type === 'certificate' && s.base64Certificate) return fromB64(s.base64Certificate);
    await b.setRemoteDescription(a.localDescription);
    await b.setLocalDescription(await b.createAnswer());
    await a.setRemoteDescription(b.localDescription);
    return await peerCertificate(a);
  } finally {
    a.close();
    b.close();
  }
}

const canSeePeer = pc => !!pc.sctp?.transport?.getRemoteCertificates;

// The channel can open before it's listed.
async function peerCertificate(pc, timeoutMs = 3000) {
  if (pc.sctp && !canSeePeer(pc)) return null;
  for (const end = performance.now() + timeoutMs; performance.now() < end;) {
    const der = pc.sctp?.transport?.getRemoteCertificates?.()[0];
    if (der) return der;
    await new Promise(r => setTimeout(r, 10));
  }
  return null;
}

/**
 * SHA-256 fingerprint of the certificate of whoever sent `message`, their proof, over `pc`. Older
 * Firefoxes don't show it, so there it comes from the message, and counts only if it has the SHA-1
 * that the browser checked when it connected.
 */
export async function provenSha256(pc, message) {
  let der = await peerCertificate(pc);
  if (!der && !canSeePeer(pc)) {
    const { cert } = JSON.parse(message);
    const [, checked] = /^a=fingerprint:sha-1 (\S+)/im.exec(pc.remoteDescription.sdp) ?? [];
    der = cert && fromB64(cert);
    if (!der || !checked || bytesToFp(await sha(der, 'SHA-1')).toLowerCase() !== checked.toLowerCase()) return null;
  }
  return der && sha(der);
}
