// Hashes, also on pages that aren't secure. Browsers have them all in crypto.subtle, but only for pages from https or from this
// device, not for one that a computer on this network serves over plain http (scripts/serve.mjs). There it's done here
// (FIPS 180-4, RFC 2104, RFC 8018).
//
// Those that return a promise use the browser's where they can. The games want theirs at once, so they take sha256().

const roots = (count, root) => {
  const out = [];
  for (let n = 2; out.length < count; n++) {
    let prime = true;
    for (let d = 2; d * d <= n; d++) if (n % d === 0) prime = false;
    if (prime) out.push((root(n) % 1) * 2 ** 32);       // the first 32 bits after the point
  }
  return Int32Array.from(out, x => x | 0);
};
const K = roots(64, Math.cbrt), START_256 = roots(8, Math.sqrt);
const START_1 = Int32Array.of(0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0);
const w = new Int32Array(80);             // the block to mix in next: the first 16 words of it, and then what follows from those

function mix256(state) {
  for (let i = 16; i < 64; i++) {
    const x = w[i - 15], y = w[i - 2];
    w[i] = w[i - 16] + w[i - 7] + ((x >>> 7 | x << 25) ^ (x >>> 18 | x << 14) ^ x >>> 3) + ((y >>> 17 | y << 15) ^ (y >>> 19 | y << 13) ^ y >>> 10);
  }
  let a = state[0], b = state[1], c = state[2], d = state[3], e = state[4], f = state[5], g = state[6], h = state[7];
  for (let i = 0; i < 64; i++) {
    const t = h + ((e >>> 6 | e << 26) ^ (e >>> 11 | e << 21) ^ (e >>> 25 | e << 7)) + (e & f ^ ~e & g) + K[i] + w[i] | 0;
    const u = ((a >>> 2 | a << 30) ^ (a >>> 13 | a << 19) ^ (a >>> 22 | a << 10)) + (a & b ^ a & c ^ b & c) | 0;
    h = g; g = f; f = e; e = d + t | 0; d = c; c = b; b = a; a = t + u | 0;
  }
  state[0] += a; state[1] += b; state[2] += c; state[3] += d; state[4] += e; state[5] += f; state[6] += g; state[7] += h;
}

function mix1(state) {
  for (let i = 16; i < 80; i++) { const x = w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16]; w[i] = x << 1 | x >>> 31; }
  let [a, b, c, d, e] = state;
  for (let i = 0; i < 80; i++) {
    const f = i < 20 ? (b & c | ~b & d) + 0x5a827999 : i < 40 ? (b ^ c ^ d) + 0x6ed9eba1 : i < 60 ? (b & c | b & d | c & d) + 0x8f1bbcdc : (b ^ c ^ d) + 0xca62c1d6;
    const t = (a << 5 | a >>> 27) + f + e + w[i] | 0;
    e = d; d = c; c = b << 30 | b >>> 2; b = a; a = t;
  }
  state[0] += a; state[1] += b; state[2] += c; state[3] += d; state[4] += e;
}

const bytesOf = words => {
  const out = new DataView(new ArrayBuffer(4 * words.length));
  words.forEach((x, i) => out.setInt32(4 * i, x));
  return new Uint8Array(out.buffer);
};

function hash(mix, start, data) {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data instanceof ArrayBuffer ? new Uint8Array(data) : data;
  const blocks = new DataView(new ArrayBuffer(((bytes.length + 8 >> 6) + 1) * 64)), state = start.slice();
  new Uint8Array(blocks.buffer).set(bytes);
  blocks.setUint8(bytes.length, 0x80);
  blocks.setUint32(blocks.byteLength - 4, bytes.length * 8);
  for (let at = 0; at < blocks.byteLength; at += 64) {
    for (let i = 0; i < 16; i++) w[i] = blocks.getInt32(at + 4 * i);
    mix(state);
  }
  return bytesOf(state);
}

/** The hash of a string or bytes, as bytes. */
export const sha256 = data => hash(mix256, START_256, data);
export const sha1 = data => hash(mix1, START_1, data);

const padded = (key, x) => { const block = new Uint8Array(64).fill(x); (key.length > 64 ? sha256(key) : key).forEach((b, i) => { block[i] ^= b; }); return block; };
export const hmac256 = (key, data) => sha256(Uint8Array.of(...padded(key, 0x5c), ...sha256(Uint8Array.of(...padded(key, 0x36), ...data))));

/** The first block of it, 32 bytes. All those rounds take two hashes of a single block each, if we begin where the key has been mixed in. */
export function pbkdf256(password, salt, rounds) {
  const after = x => { const view = new DataView(padded(password, x).buffer), state = START_256.slice(); for (let i = 0; i < 16; i++) w[i] = view.getInt32(4 * i); mix256(state); return state; };
  const inner = after(0x36), outer = after(0x5c), state = new Int32Array(8);
  const next = (from, words) => {
    w.set(words); w[8] = 0x80000000; w.fill(0, 9, 15); w[15] = 96 * 8;
    state.set(from);
    mix256(state);
  };
  const first = new DataView(hmac256(password, Uint8Array.of(...salt, 0, 0, 0, 1)).buffer), sum = Int32Array.from({ length: 8 }, (_, i) => first.getInt32(4 * i));
  state.set(sum);
  for (let n = 1; n < rounds; n++) {
    next(inner, state);
    next(outer, state);
    for (let i = 0; i < 8; i++) sum[i] ^= state[i];
  }
  return bytesOf(sum);
}

// ---------- the browser's, or else ours ----------

const subtle = () => globalThis.crypto?.subtle;
const HMAC = { name: 'HMAC', hash: 'SHA-256' };

/** SHA-256, or SHA-1 if `alg` says so, of some bytes. */
export const sha = async (bytes, alg = 'SHA-256') => (subtle() ? new Uint8Array(await subtle().digest(alg, bytes)) : alg === 'SHA-1' ? sha1(bytes) : sha256(bytes));

/** HMAC-SHA-256 of some bytes, with bytes as the key. */
export const hmac = async (key, data) => (subtle() ? new Uint8Array(await subtle().sign('HMAC', await subtle().importKey('raw', key, HMAC, false, ['sign']), data)) : hmac256(key, data));

/** Is `mac` the right one? That takes as long whatever is wrong with it. */
export async function verifies(key, data, mac) {
  const right = await hmac(key, data);
  return mac.length === right.length && right.reduce((sum, b, i) => sum | (b ^ mac[i]), 0) === 0;
}

/** The first `length` bytes, 32 at most, of PBKDF2-HMAC-SHA-256. */
export async function pbkdf2(password, salt, rounds, length) {
  if (!subtle()) return pbkdf256(password, salt, rounds).slice(0, length);
  const key = await subtle().importKey('raw', password, 'PBKDF2', false, ['deriveBits']);
  return new Uint8Array(await subtle().deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: rounds }, key, 8 * length));
}
