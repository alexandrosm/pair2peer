// What all formats of a code have in common: bits, addresses, and which addresses go in.

export const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** Bytes as ICE characters, six bits each. */
export function b64(bytes) {
  let bits = 0, acc = 0, out = '';
  for (const b of bytes) { acc = (acc << 8) | b; bits += 8; while (bits >= 6) { bits -= 6; out += B64[(acc >> bits) & 63]; } }
  if (bits) out += B64[(acc << (6 - bits)) & 63];
  return out;
}

/** The bytes are not a pair2peer code (or are damaged). */
export class InvalidCodeError extends Error {
  constructor(message) { super(message); this.name = 'InvalidCodeError'; }
}

/** The bytes use the reserved escape: a format from a newer pair2peer than this one. */
export class UnsupportedFormatError extends Error {
  constructor(format) {
    super(`This code uses format ${format}, which needs a newer version of pair2peer.`);
    this.name = 'UnsupportedFormatError';
    this.format = format;
  }
}

export class BitWriter {
  constructor() { this.bits = []; }
  write(value, n) { for (let i = n - 1; i >= 0; i--) this.bits.push(Number((BigInt(value) >> BigInt(i)) & 1n)); }
  bytes() {
    const out = new Uint8Array(Math.ceil(this.bits.length / 8));
    this.bits.forEach((b, i) => { if (b) out[i >> 3] |= 0x80 >> (i & 7); });
    return out;
  }
}

export class BitReader {
  constructor(bytes) { this.bytes = bytes; this.pos = 0; }
  get left() { return this.bytes.length * 8 - this.pos; }
  read(n) {
    let v = 0n;
    for (let i = 0; i < n; i++, this.pos++) {
      if ((this.pos >> 3) >= this.bytes.length) throw new InvalidCodeError('code is truncated');
      v = (v << 1n) | BigInt((this.bytes[this.pos >> 3] >> (7 - (this.pos & 7))) & 1);
    }
    return n <= 32 ? Number(v) : v;
  }
  // Everything after the last field must be zero padding inside the final byte.
  finish() {
    if (Math.ceil(this.pos / 8) !== this.bytes.length) throw new InvalidCodeError('unexpected data after the code');
    while (this.pos & 7) if (this.read(1)) throw new InvalidCodeError('non-zero padding');
  }
}

// ---------- addresses ----------
//
//   00 192.168/16 +16 | 01 10/8 +24 | 100 172.16/12 +20 | 101 IPv4 +32
//   110 mDNS uuid.local +128 | 111 IPv6 +128

export const isMdns = a => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.local$/i.test(a);
export const isV4 = a => {
  if (!/^\d+\.\d+\.\d+\.\d+$/.test(a)) return false;
  return a.split('.').every(o => Number(o) >= 0 && Number(o) <= 255);
};
export const isV6 = a => ipv6ToBig(a) !== null;

/** An IPv6 address as a number, or null if it isn't one. */
export function ipv6ToBig(raw) {
  if (typeof raw !== 'string' || !raw.includes(':')) return null;
  const a = raw.split('%')[0];   // strip optional zone index (e.g. fe80::1%eth0)
  const parts = a.split('::');
  if (parts.length > 2) return null;
  const h = parts[0] ? parts[0].split(':') : [];
  const t = parts[1] ? parts[1].split(':') : [];
  const groups = parts.length === 2
    ? (h.length + t.length <= 8 ? [...h, ...Array(8 - h.length - t.length).fill('0'), ...t] : null)
    : (h.length === 8 ? h : null);
  if (!groups || !groups.every(g => /^[0-9a-fA-F]{1,4}$/.test(g))) return null;
  return groups.reduce((acc, g) => (acc << 16n) | BigInt(parseInt(g, 16)), 0n);
}

export function writeAddr(w, addr) {
  if (isV4(addr)) {
    const [a, b, c, d] = addr.split('.').map(Number);
    const n = ((a << 24) >>> 0) + (b << 16) + (c << 8) + d;
    if (a === 192 && b === 168) { w.write(0b00, 2); w.write(n & 0xffff, 16); }
    else if (a === 10) { w.write(0b01, 2); w.write(n & 0xffffff, 24); }
    else if (a === 172 && b >= 16 && b < 32) { w.write(0b100, 3); w.write(n & 0xfffff, 20); }
    else { w.write(0b101, 3); w.write(n, 32); }
  } else if (isMdns(addr)) {
    w.write(0b110, 3); w.write(BigInt('0x' + addr.slice(0, 36).replace(/-/g, '')), 128);
  } else {
    const v6 = ipv6ToBig(addr);
    if (v6 === null) throw new Error(`invalid IPv6 address: ${addr}`);
    w.write(0b111, 3); w.write(v6, 128);
  }
}

export function readAddr(r) {
  const v4 = n => [n >>> 24, (n >> 16) & 255, (n >> 8) & 255, n & 255].join('.');
  if (r.read(1) === 0) {
    return r.read(1) === 0 ? v4(((192 << 24) >>> 0) + (168 << 16) + r.read(16)) : v4(((10 << 24) >>> 0) + r.read(24));
  }
  const tag = r.read(2);
  if (tag === 0) return v4(((172 << 24) >>> 0) + (16 << 16) + r.read(20));
  if (tag === 1) return v4(r.read(32));
  const hex = r.read(128).toString(16).padStart(32, '0');
  if (tag === 2) return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}.local`;
  return hex.match(/..../g).join(':');
}

// ---------- which of them ----------

const CAND_RANK = { host: 0, srflx: 1, prflx: 1, relay: 2 };

// policy: 'all'  host + srflx + relay (IPv6 only with includeIPv6)
//         'lan'  host candidates only
//         'none' no candidates; the peer reaches us as peer-reflexive. Only valid when the
//                OTHER side sends candidates and both are on the same network.
export function selectCandidates(cands, { policy = 'all', includeIPv6 = false } = {}) {
  if (policy === 'none') return [];
  let out = cands.filter(c =>
    c && Object.hasOwn(CAND_RANK, c.kind) && Number.isInteger(c.port) && c.port >= 1 && c.port <= 65535 &&
    (isV4(c.addr) || isMdns(c.addr) || (includeIPv6 && isV6(c.addr))));
  if (policy === 'lan') out = out.filter(c => c.kind === 'host');
  // An mDNS name costs 128 bits; skip it when a real IPv4 host candidate exists.
  if (out.some(c => c.kind === 'host' && isV4(c.addr))) out = out.filter(c => !isMdns(c.addr));
  // Deduplicate identical candidates so we never waste QR capacity on repeats.
  const seen = new Set();
  out = out.filter(c => {
    const key = `${c.kind}|${c.addr.toLowerCase()}|${c.port}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return out.sort((a, b) => CAND_RANK[a.kind] - CAND_RANK[b.kind]);
}
