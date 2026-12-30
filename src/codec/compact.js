// The code on screen since 4.10: whatever is of use to the other phone, as long as it fits into the picture.
//
// A QR code grows in steps of four squares, and only then gets harder to read. So what fits below the next step is free. A
// code starts with what can't be left out. Then comes a list of extras, the most useful first, and we go down that list until
// the picture is full. How large the picture may be is up to the screen (../qr/room.js).
//
//   own        1    0: a random number that the ICE credentials follow from | 1: the credentials, where the browser insists on its own
//   doors      2    0 none | 1 one | 2 three | 3 three and a desk (../pairing/knock.js, names.js)
//   quiet      1    1: don't call us before we have called you (Firefox)
//   extras     2    how far down the list: 1 as far as the time | 2 and a name. 0 and 3 are for later versions
//   random     64, or 168 bits if `own`: ufrag 4 + pwd 24 characters
//   SHA-1      160  of the certificate: what the browser there checks
//   made       11   when: five minutes each, over and over again after a week
//   addresses  each of them: the address (fields.js) and a port for the offer, for every door and for the desk, 16 bits each.
//                   Then 1 another one | 0 no more
//   name       4 bits for its length, less one, and 6 for each letter. What to call this device
//   SHA-256    of the certificate: as much of its start as there's room for. We check that ourselves once connected, so nobody can
//                   pass for this device by finding another certificate with the same SHA-1
//
// After all of it a QR code may have room for more error correction, and then uses that by itself.
//
// Versions that know only ./sdp-codec-v3.js take it for a code from a newer version, because in here it starts with the two bytes
// that are reserved there for that. In a link the letter k says the same (link.js).

import { B64, BitReader, BitWriter, InvalidCodeError, UnsupportedFormatError, b64, readAddr, selectCandidates, writeAddr } from './fields.js';
import { pbkdf2 } from './hash.js';

const FORMAT = 1;
export const HEAD = Uint8Array.of(0x70, FORMAT);
const PORTS = [1, 2, 4, 7];                       // of each address, by `doors`
const USUAL = 1, NAMED = 2;
const HEADER = 6, SHA1 = 20, SHA256 = 256, MOST_PLACES = 16;
export const SEED = 8;
const LETTERS = ` ${B64.slice(0, 62)}-`, LONGEST = 16;
const LEAST_CHECK = 64;                           // bits of the SHA-256: a name isn't worth more than those

export const isCompact = bytes => bytes.length > HEAD.length && bytes[0] === HEAD[0] && bytes[1] === HEAD[1];

// ---------- when ----------

const MADE = 11, STEP_MS = 5 * 60 * 1000, STEPS = 1 << MADE, A_DAY = 24 * 12;

export const madeNow = (now = Date.now()) => Math.floor(now / STEP_MS) % STEPS;

/** How many minutes ago that was, at least. */
export function minutesSince(made, now = Date.now()) {
  const steps = (madeNow(now) - made + STEPS) % STEPS;
  return steps > STEPS - A_DAY ? 0 : Math.max(0, steps - 1) * STEP_MS / 60000;       // their clock is ahead of ours
}

// ---------- the password ----------

const ROUNDS = 1 << 14;

/**
 * The ICE credentials that belong to the random number in a code. Working them out takes a phone some milliseconds, and as long for
 * everyone who tries to guess it from what they overhear: 2^79 steps for each certificate.
 */
export async function credsOf(seed, sha1) {
  const bytes = await pbkdf2(seed, Uint8Array.of(...new TextEncoder().encode('pair2peer code'), ...sha1), ROUNDS, 21);
  return { ufrag: b64(bytes.slice(0, 3)), pwd: b64(bytes.slice(3)) };
}

/** What decode() says, with the ICE credentials if the code says only what they follow from. */
export const withCreds = async info => (info.seed ? { ...info, ...await credsOf(info.seed, info.fp) } : info);

// ---------- the name ----------

/** As much of a name as can be said, or ''. */
export const sayable = name => String(name ?? '').normalize('NFKD').replace(/[^A-Za-z0-9 -]+/g, ' ').replace(/ +/g, ' ').trim().slice(0, LONGEST).trim();

// ---------- the start of the SHA-256 ----------

const bitOf = (bytes, i) => (bytes[i >> 3] >> (7 - (i & 7))) & 1;

/** Is this the SHA-256 that a code says the start of? */
export const startsAs = (fp, { bits, bytes }) => Array.from({ length: bits }, (_, i) => bitOf(fp, i) === bitOf(bytes, i)).every(Boolean);

// ---------- pack ----------

// The ports of each address, in the order of the connections that they belong to. Null if this isn't a code for here: then it has other
// addresses than those on this network, or none at all, or ones that not every door can be reached at.
function placesOf(cands) {
  const places = new Map();
  for (const { kind, addr, port } of cands) {
    if (kind !== 'host') return null;
    places.set(addr, [...places.get(addr) ?? [], port]);
  }
  const each = [...places.values()][0]?.length;
  return PORTS.includes(each) && places.size <= MOST_PLACES && [...places.values()].every(ports => ports.length === each) ? places : null;
}

/**
 * The code for an offer. `cands`: its addresses, then those of each door, as in ./sdp-codec-v3.js. `seed`: the random number its credentials follow
 * from, or null if they are the browser's own. `sha1`, `fp`: the SHA-1 and SHA-256 of our certificate. `rooms`: how many bytes there's room for
 * in a picture of the size we want, and in the next larger ones. Null if this format can't say it.
 */
export function pack({ cands, seed = null, ufrag, pwd, sha1, fp, quiet = false, made = madeNow(), name = '' }, rooms = []) {
  const places = placesOf(selectCandidates(cands, { includeIPv6: true }));
  if (!places || sha1?.length !== SHA1 || !(seed ? seed.length === SEED : /^[A-Za-z0-9+/]{28}$/.test(ufrag + pwd) && ufrag.length === 4)) return null;
  const body = new BitWriter();
  if (seed) for (const b of seed) body.write(b, 8); else for (const c of ufrag + pwd) body.write(B64.indexOf(c), 6);
  for (const b of sha1) body.write(b, 8);
  body.write(made, MADE);
  [...places].forEach(([addr, ports], i) => {
    writeAddr(body, addr);
    for (const port of ports) body.write(port, 16);
    body.write(i < places.size - 1 ? 1 : 0, 1);
  });

  const least = HEADER + body.bits.length, room = 8 * (rooms.find(n => 8 * n >= least) ?? Math.ceil(least / 8));
  const letters = sayable(name), named = !!letters && room - least >= 4 + 6 * letters.length + LEAST_CHECK;
  const w = new BitWriter();
  w.write(seed ? 0 : 1, 1);
  w.write(PORTS.indexOf([...places.values()][0].length), 2);
  w.write(quiet ? 1 : 0, 1);
  w.write(named ? NAMED : USUAL, 2);
  w.bits.push(...body.bits);
  if (named) {
    w.write(letters.length - 1, 4);
    for (const c of letters) w.write(LETTERS.indexOf(c), 6);
  }
  for (let i = 0, n = Math.min(room - w.bits.length, SHA256); i < n; i++) w.write(bitOf(fp, i), 1);
  return Uint8Array.of(...HEAD, ...w.bytes());
}

// ---------- unpack ----------

/** What such a code says, as decode() in ./sdp-codec-v3.js does. The credentials are missing if they have to be worked out: see withCreds(). */
export function unpack(bytes) {
  const r = new BitReader(bytes.subarray(HEAD.length));
  const own = r.read(1) === 1, each = PORTS[r.read(2)], quiet = r.read(1) === 1, extras = r.read(2);
  if (extras !== USUAL && extras !== NAMED) throw new UnsupportedFormatError(`${FORMAT}.${extras}`);
  const text = n => Array.from({ length: n }, () => B64[r.read(6)]).join(''), some = n => new Uint8Array(n).map(() => r.read(8));
  const creds = own ? { seed: null, ufrag: text(4), pwd: text(24) } : { seed: some(SEED), ufrag: null, pwd: null };
  const fp = some(SHA1), made = r.read(MADE), places = [];
  do {
    const addr = readAddr(r), ports = Array.from({ length: each }, () => r.read(16));
    if (ports.includes(0)) throw new InvalidCodeError('port 0');
    places.push({ addr, ports });
    if (places.length > MOST_PLACES) throw new InvalidCodeError('too many addresses');
  } while (r.read(1));
  const cands = Array.from({ length: each }, (_, i) => places.map(({ addr, ports }) => ({ kind: 'host', addr, port: ports[i] }))).flat();
  const name = extras === NAMED ? Array.from({ length: r.read(4) + 1 }, () => LETTERS[r.read(6)]).join('') : '';
  const bits = Math.min(r.left, SHA256), start = new Uint8Array(Math.ceil(bits / 8));
  for (let i = 0; i < bits; i++) if (r.read(1)) start[i >> 3] |= 0x80 >> (i & 7);
  r.finish();
  return { type: 'offer', compact: true, ...creds, derived: false, fpAlg: 'sha-1', fp, more: { bits, bytes: start }, cands, replyTo: null, quiet, made, name };
}
