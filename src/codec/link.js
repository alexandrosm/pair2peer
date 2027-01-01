// A pairing code as a web link, so a phone's ordinary camera can open the app with the code in it:
//
//   HTTPS://ALEXANDROSM.GITHUB.IO/pair2peer/#<digits>
//
// The digits are the code's bytes as one big decimal number, padded to a length that depends only
// on the byte count (so leading zeros survive). QR codes store digits at 3.33 bits each, close to
// the raw bytes; base64 would take a third more. The scheme and host are in capitals, which QR
// codes also store more tightly, and which mean the same thing. Everything after # stays in the
// browser: it is never sent to the server.
//
// Before 4.7 the app can't use a code that names a relay at an IPv6 address. Such a link has an r before the digits, which
// means nothing to those versions. So a phone that still has one of them leaves the link alone, updates itself within
// seconds, and then takes it.
//
// Since 4.10 most codes have a format of their own (compact.js), and then there is a k before the digits. That says as much as the two bytes such a
// code starts with otherwise, so they're left out. Older versions leave those links alone, too.
//
// A link that goes to someone as text (../pairing/invitations.js) needn't fit into a QR code, and should look like any other:
//
//   https://alexandrosm.github.io/pair2peer/#i<the bytes in base64url>
//
// Versions before 4.8 leave it alone, too.

import { InvalidCodeError, decode } from './sdp-codec-v3.js';
import { HEAD, isCompact } from './compact.js';
import { answersEarly } from '../net/relay.js';

const MAX_BYTES = 300;
export const digitsFor = byteCount => Math.ceil(byteCount * 8 * Math.log10(2));
const byteCounts = new Map(Array.from({ length: MAX_BYTES }, (_, i) => [digitsFor(i + 1), i + 1]));

export function bytesToDigits(bytes) {
  let n = 0n;
  for (const b of bytes) n = (n << 8n) | BigInt(b);
  return n.toString().padStart(digitsFor(bytes.length), '0');
}

export function digitsToBytes(digits) {
  const count = byteCounts.get(digits.length);
  if (!count || !/^\d+$/.test(digits)) throw new InvalidCodeError('not a pair2peer link');
  let n = BigInt(digits);
  const out = new Uint8Array(count);
  for (let i = count - 1; i >= 0; i--) { out[i] = Number(n & 255n); n >>= 8n; }
  if (n) throw new InvalidCodeError('not a pair2peer link');
  return out;
}

function takesNew(bytes) {
  try {
    const { type, cands } = decode(bytes);
    return type === 'offer' && answersEarly(cands);
  } catch { return false; }
}

const place = base => {
  const { origin, pathname } = new URL(base);
  return `${origin.toUpperCase()}${pathname}#`;
};
/** What comes before the digits of a code in that format. */
export const linkHead = base => `${place(base)}k`;

export const codeToLink = (bytes, base) => (isCompact(bytes) ? linkHead(base) + bytesToDigits(bytes.subarray(HEAD.length)) : `${place(base)}${takesNew(bytes) ? 'r' : ''}${bytesToDigits(bytes)}`);

/** An invitation as a link. It ends in a letter: some apps take a - or _ there for something that isn't part of it. */
export const invitationToLink = (bytes, base) => `${new URL(base).href}#i${btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}`;

/** The code in a link or a location.hash, or null if there is none. */
export function linkToCode(text) {
  const [, compact, digits, letters] = /^(?:https?:\/\/[^\s#]+)?#(?:(?:(k)|r)?(\d+)|i([\w-]{40,}))$/i.exec(String(text).trim()) ?? [];
  try { return digits ? Uint8Array.of(...compact ? HEAD : [], ...digitsToBytes(digits)) : letters ? Uint8Array.from(atob(letters.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0)) : null; } catch { return null; }
}

/** What a camera read, as code bytes: a link's code if it is one, otherwise the bytes themselves. */
export function scanToCode(bytes) {
  // Codes shown as raw bytes (answers, and everything from 3.3 and earlier) can't look like this:
  // it takes "http", a # and dozens of digits.
  return linkToCode(scanToText(bytes)) ?? bytes;
}

export const scanToText = bytes => (bytes.length <= 2000 ? String.fromCharCode(...bytes) : '');

/** The name of a Wi-Fi, if this is the code for joining it, or null. Every phone's camera app knows what to do with one. Only a page can't do anything about it. */
export function wifiIn(text) {
  const name = /^WIFI:(?:(?:\\.|[^\\])*?;)?S:((?:\\.|[^\\;])+);/is.exec(typeof text === 'string' ? text.trim() : new TextDecoder().decode(text))?.[1];
  return name?.replace(/\\(.)/gs, '$1') ?? null;
}

// ---------- a computer on the same network that hands out the app, such as a hub ----------

// Only IPv4 addresses that lead nowhere on the internet, the private ones and 198.18.0.0/15: a link must not be able to point our codes at some website.
const LAN_HOST = /^(?:10(?:\.\d{1,3}){3}|192\.168(?:\.\d{1,3}){2}|172\.(?:1[6-9]|2\d|3[01])(?:\.\d{1,3}){2}|198\.1[89](?:\.\d{1,3}){2})(?::\d{1,5})?$/;

/** "192.168.1.20:8080" as a base for links, or null if it isn't an address on a home network. */
export function lanBase(host) {
  if (!LAN_HOST.test(host || '')) return null;
  try { return new URL(`http://${host}/`).href; } catch { return null; }
}
/** Where this page is from, if a computer in this network has handed it out, or null. */
export const pageFrom = (at = globalThis.location) => { try { return lanBase(at.host); } catch { return null; } };
