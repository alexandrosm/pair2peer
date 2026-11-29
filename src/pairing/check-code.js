// A short code both screens show once connected, e.g. "7KQ-M2D".
//
// It is a hash of both DTLS fingerprints, taken in a fixed order, so both devices compute the same
// value only if each holds the certificate the other one is really using. The QR exchange already
// authenticates the peer (you scanned the screen in front of you); the code is a quick visual
// confirmation that the two phones in your hands are the two ends of this connection.

import { compareBytes } from './roles.js';

const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';   // Crockford base32: no I, L, O, U

export async function checkCode(fpA, fpB) {
  const [lo, hi] = compareBytes(fpA, fpB) <= 0 ? [fpA, fpB] : [fpB, fpA];
  const data = new Uint8Array(lo.length + hi.length);
  data.set(lo);
  data.set(hi, lo.length);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
  let bits = 0n;
  for (let i = 0; i < 4; i++) bits = (bits << 8n) | BigInt(digest[i]);
  let out = '';
  for (let i = 0; i < 6; i++) out += ALPHABET[Number((bits >> BigInt(32 - 5 * (i + 1))) & 31n)];
  return `${out.slice(0, 3)}-${out.slice(3)}`;
}
