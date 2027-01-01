// The hub's own key, and a certificate for it. Everybody who comes knows the hub by that, and nobody else has to vouch for it, so it's the smallest
// one that there can be: X.509, signed by itself, in DER (RFC 5280).

import { generateKeyPairSync, randomBytes, sign } from 'node:crypto';

const YEARS = 20;
const P256_SHA256 = [0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x04, 0x03, 0x02], NAME = [0x06, 0x03, 0x55, 0x04, 0x03];

const der = (tag, ...parts) => {
  const body = Buffer.concat(parts.map(p => Buffer.from(p))), n = body.length;
  return Buffer.concat([Buffer.from(n < 128 ? [tag, n] : n < 256 ? [tag, 0x81, n] : [tag, 0x82, n >> 8, n & 255]), body]);
};
const list = (...parts) => der(0x30, ...parts);
const called = name => list(der(0x31, list(NAME, der(0x0c, name))));
// Two digits for the year up to 2049, and four from then on.
const time = date => { const text = date.toISOString().replace(/[-:T]|\.\d+/g, ''); return date.getUTCFullYear() < 2050 ? der(0x17, text.slice(2)) : der(0x18, text); };
const pem = (kind, bytes) => `-----BEGIN ${kind}-----\n${bytes.toString('base64').match(/.{1,64}/g).join('\n')}\n-----END ${kind}-----\n`;

/** A new key and its certificate, both as PEM. */
export function makeKeys(name = 'pair2peer hub', now = new Date()) {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }), number = randomBytes(16);
  number[0] = (number[0] & 0x7f) | 1;            // above zero, and without a zero in front
  const from = new Date(now.getTime() - 86400000), until = new Date(now);           // (from yesterday on, for devices whose clock is a little late)
  until.setUTCFullYear(until.getUTCFullYear() + YEARS);
  const what = list(der(0x02, number), list(P256_SHA256), called(name), list(time(from), time(until)), called(name), publicKey.export({ type: 'spki', format: 'der' }));
  return {
    key: privateKey.export({ type: 'pkcs8', format: 'pem' }),
    cert: pem('CERTIFICATE', list(what, list(P256_SHA256), der(0x03, [0], sign('sha256', what, privateKey)))),
  };
}
