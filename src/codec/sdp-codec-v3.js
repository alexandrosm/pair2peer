// sdp-codec-v3.js: packs the parts of a WebRTC offer/answer that matter into a few dozen bytes
// for a binary QR code, and rebuilds an SDP the browser accepts on the other side.
//
//   const bytes = encodeSDP(pc.localDescription.sdp, 'offer');   // Uint8Array, ~58 bytes
//   const info  = decode(bytes);                                 // throws on anything malformed
//   await pc.setRemoteDescription({ type: info.type, sdp: toSDP(info) });
//
// The full specification, with sizes and design history, is in docs/protocol.md.
//
// Bit layout (prefix codes, no byte alignment until the very end):
//   type        1   0 = offer (setup:actpass), 1 = answer (setup:active)
//   creds       0      libwebrtc  (ufrag 4 + pwd 24 chars of [A-Za-z0-9+/], 6 bits each = 168 bits)
//               10     derived    (sender munged ufrag/pwd from its fingerprint; 0 bits)
//               110    hex        (Firefox-style: ufrag 8 + pwd 32 hex chars, 4 bits each = 160 bits)
//               111    generic    (8-bit lengths, 7-bit chars). A ufrag length of 0 is reserved as
//                                 the escape for future formats: 111 00000000 + 4-bit format number.
//   fingerprint 0 + 256 bits sha-256  |  1 + 160 bits sha-1
//   candidates  repeated: 1 + candidate ... terminated by 0
//     kind      0 host | 10 srflx | 11 relay
//     address   00 192.168/16 +16 | 01 10/8 +24 | 100 172.16/12 +20 | 101 IPv4 +32
//               110 mDNS uuid.local +128 | 111 IPv6 +128
//     port      first candidate: 16 bits; later ones: 1 = same as previous, 0 + 16 bits
//   offer id    answers only, since 3.5: 16 bits, the first candidate port of the offer being answered
//               (0 if it had none), so a reply left on a screen isn't taken for one to a newer offer
//   padding     zero bits up to the next byte boundary; nothing after that
//
// Since 4.10 the code on a screen mostly has another format (./compact.js), which decode() reads as well. This one is for whatever
// that one can't say: replies, links that go to someone, addresses elsewhere, and phones that both have to scan.
//
// decode() rejects truncated input, trailing bytes, non-zero padding, port 0, control/whitespace
// characters in generic credentials, and impossible credential lengths, so a random QR code
// (a URL, say) is reported as "not a pair2peer code" instead of turning into a broken connection attempt.

import { B64, BitReader, BitWriter, InvalidCodeError, UnsupportedFormatError, b64, readAddr, selectCandidates, writeAddr } from './fields.js';
import { isCompact, unpack } from './compact.js';

export { InvalidCodeError, UnsupportedFormatError, ipv6ToBig, selectCandidates } from './fields.js';

const HEX = '0123456789abcdef';
const PRINTABLE_TOKEN = /^[\x21-\x7e]+$/;

// ---------- SDP parsing ----------

export function parseSDP(sdp) {
  const get = re => (sdp.match(re) || [])[1];
  const fpLine = sdp.match(/a=fingerprint:(\S+) ([0-9A-Fa-f:]+)/);
  const ufrag = get(/a=ice-ufrag:(\S+)/);
  const pwd = get(/a=ice-pwd:(\S+)/);
  if (!ufrag || !pwd || !fpLine) throw new Error('SDP has no ICE credentials or DTLS fingerprint');
  const cands = [];
  for (const line of sdp.split(/\r?\n/)) {
    if (!line.startsWith('a=candidate:')) continue;
    const p = line.slice(12).split(' ');
    if (p.length < 8 || p[2].toLowerCase() !== 'udp') continue;   // TCP candidates add nothing here
    const port = Number(p[5]);
    if (!Number.isInteger(port) || port < 1 || port > 65535) continue;
    cands.push({ kind: p[7], addr: p[4], port });
  }
  return { ufrag, pwd, fpAlg: fpLine[1].toLowerCase(), fp: hexToBytes(fpLine[2]), cands };
}

export const hexToBytes = h => Uint8Array.from(h.replace(/:/g, '').match(/../g) || [], x => parseInt(x, 16));
export const bytesToFp = b => Array.from(b, x => x.toString(16).padStart(2, '0').toUpperCase()).join(':');

// ---------- derived ICE credentials (optional, needs local-description munging) ----------

// ufrag = 4 chars from fp[0..3), pwd = 23 chars from fp[3..20). Works for sha-1 (20 bytes) and sha-256.
export function deriveCreds(fpBytes) {
  return { ufrag: b64(fpBytes.slice(0, 3)), pwd: b64(fpBytes.slice(3, 20)) };
}

// Rewrites every ICE ufrag and password in an SDP. Call before setLocalDescription.
export function withIceCreds(sdp, { ufrag, pwd }) {
  return sdp.replace(/a=ice-ufrag:\S+/g, `a=ice-ufrag:${ufrag}`).replace(/a=ice-pwd:\S+/g, `a=ice-pwd:${pwd}`);
}

// Call on the SDP from createOffer()/createAnswer() BEFORE setLocalDescription.
// fpBytes = the fingerprint bytes you will transmit (sha-256 from the SDP, or your cert's sha-1).
export function withDerivedCreds(sdp, fpBytes) {
  return withIceCreds(sdp, deriveCreds(fpBytes));
}

// ---------- encode ----------

export function encodeInfo(info, type, { policy = 'all', includeIPv6 = false, derived = false, sha1 = null, replyTo = null } = {}) {
  const w = new BitWriter();
  w.write(type === 'answer' ? 1 : 0, 1);

  const fpBytes = sha1 || info.fp;
  if (derived) {
    const d = deriveCreds(fpBytes);
    if (d.ufrag !== info.ufrag || d.pwd !== info.pwd) throw new Error('derived=true but the local SDP was not munged with withDerivedCreds()');
    w.write(0b10, 2);
  } else if (info.ufrag.length === 4 && info.pwd.length === 24 && /^[A-Za-z0-9+/]+$/.test(info.ufrag + info.pwd)) {
    w.write(0, 1);
    for (const ch of info.ufrag + info.pwd) w.write(B64.indexOf(ch), 6);
  } else if (/^[0-9a-f]{8}$/.test(info.ufrag) && /^[0-9a-f]{32}$/.test(info.pwd)) {
    w.write(0b110, 3);
    for (const ch of info.ufrag + info.pwd) w.write(HEX.indexOf(ch), 4);
  } else {
    // RFC 8839: ufrag 4-256 chars, pwd 22-256 chars. Length 0 would collide with the escape.
    if (info.ufrag.length < 4 || info.ufrag.length > 255 || info.pwd.length < 22 || info.pwd.length > 255) {
      throw new Error('ICE ufrag/pwd length out of range');
    }
    if (!PRINTABLE_TOKEN.test(info.ufrag) || !PRINTABLE_TOKEN.test(info.pwd)) {
      throw new Error('ICE ufrag/pwd contains invalid characters');
    }
    w.write(0b111, 3);
    w.write(info.ufrag.length, 8); w.write(info.pwd.length, 8);
    for (const ch of info.ufrag + info.pwd) w.write(ch.charCodeAt(0) & 0x7f, 7);
  }

  if (sha1) { w.write(1, 1); sha1.forEach(b => w.write(b, 8)); }
  else {
    if (info.fpAlg !== 'sha-256' || info.fp.length !== 32) throw new Error('expected a sha-256 fingerprint');
    w.write(0, 1); info.fp.forEach(b => w.write(b, 8));
  }

  let prevPort = null;
  for (const c of selectCandidates(info.cands, { policy, includeIPv6 })) {
    w.write(1, 1);
    if (c.kind === 'host') w.write(0, 1); else if (c.kind === 'relay') w.write(0b11, 2); else w.write(0b10, 2);
    writeAddr(w, c.addr);
    if (prevPort === null) w.write(c.port, 16);
    else if (c.port === prevPort) w.write(1, 1);
    else { w.write(0, 1); w.write(c.port, 16); }
    prevPort = c.port;
  }
  w.write(0, 1);
  if (type === 'answer' && replyTo !== null) w.write(replyTo, 16);
  return w.bytes();
}

export function encodeSDP(sdp, type, opts) {
  return encodeInfo(parseSDP(sdp), type, opts);
}

// ---------- decode ----------

export function decode(input) {
  const bytes = input instanceof Uint8Array ? input : Uint8Array.from(input);
  if (isCompact(bytes)) return unpack(bytes);
  const r = new BitReader(bytes);
  const type = r.read(1) ? 'answer' : 'offer';
  let ufrag = '', pwd = '', derived = false;
  if (r.read(1) === 0) {
    for (let i = 0; i < 28; i++) { const ch = B64[r.read(6)]; if (i < 4) ufrag += ch; else pwd += ch; }
  } else if (r.read(1) === 0) {
    derived = true;
  } else if (r.read(1) === 0) {
    for (let i = 0; i < 40; i++) { const ch = HEX[r.read(4)]; if (i < 8) ufrag += ch; else pwd += ch; }
  } else {
    const ul = r.read(8);
    if (ul === 0) throw new UnsupportedFormatError(r.read(4));
    const pl = r.read(8);
    if (ul < 4 || pl < 22) throw new InvalidCodeError('ICE credentials too short');
    for (let i = 0; i < ul + pl; i++) {
      const code = r.read(7);
      if (code < 0x21 || code > 0x7e) throw new InvalidCodeError('invalid character in ICE credentials');
      const ch = String.fromCharCode(code);
      if (i < ul) ufrag += ch; else pwd += ch;
    }
  }
  const fpAlg = r.read(1) ? 'sha-1' : 'sha-256';
  const fp = new Uint8Array(fpAlg === 'sha-1' ? 20 : 32).map(() => r.read(8));
  if (derived) ({ ufrag, pwd } = deriveCreds(fp));

  const cands = [];
  let prevPort = null;
  while (r.read(1)) {
    const kind = r.read(1) === 0 ? 'host' : (r.read(1) ? 'relay' : 'srflx');
    const addr = readAddr(r);
    const port = prevPort === null ? r.read(16) : (r.read(1) ? prevPort : r.read(16));
    if (port === 0) throw new InvalidCodeError('candidate port 0');
    cands.push({ kind, addr, port });
    prevPort = port;
  }
  // Answers from 3.4 and earlier end here.
  const replyTo = type === 'answer' && Math.ceil(r.pos / 8) < bytes.length ? r.read(16) : null;
  r.finish();
  return { type, ufrag, pwd, derived, fpAlg, fp, cands, replyTo };
}

/** What an answer to this offer (decoded) carries as its offer id. */
export const offerId = info => info.cands[0]?.port ?? 0;

// ---------- rebuild SDP (a minimal data-channel template browsers accept) ----------

const PRIORITY = { host: 2122260223, srflx: 1686052607, relay: 41885439 };
/** An address from a code as browsers write it, the `i`th of them. */
export const candidateLine = (c, i = 0) =>
  `candidate:${i + 1} 1 udp ${c.prio ?? PRIORITY[c.kind] - i} ${c.addr} ${c.port} typ ${c.kind}${c.kind === 'host' ? '' : ' raddr 0.0.0.0 rport 0'} generation 0`;

export function toSDP({ type, ufrag, pwd, fpAlg, fp, cands, setup }) {
  const lines = [
    'v=0', `o=- ${Date.now()} 2 IN IP4 127.0.0.1`, 's=-', 't=0 0',
    'a=group:BUNDLE 0', 'a=extmap-allow-mixed', 'a=msid-semantic: WMS',
    'm=application 9 UDP/DTLS/SCTP webrtc-datachannel', 'c=IN IP4 0.0.0.0',
    `a=ice-ufrag:${ufrag}`, `a=ice-pwd:${pwd}`, 'a=ice-options:trickle',
    `a=fingerprint:${fpAlg} ${bytesToFp(fp)}`,
    `a=setup:${setup || (type === 'answer' ? 'active' : 'actpass')}`,
    'a=mid:0', 'a=sctp-port:5000', 'a=max-message-size:262144',
  ];
  lines.push(...cands.map((c, i) => `a=${candidateLine(c, i)}`));
  return lines.join('\r\n') + '\r\n';
}

export const decodeToSDP = bytes => toSDP(decode(bytes));
