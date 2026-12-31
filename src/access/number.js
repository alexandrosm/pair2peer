// A number that two connected devices work out together, so that people can tell whether it's really these two that are connected. One
// shows it, and someone at the other one types it in. That's enough whatever the two know about each other: also if one of them has only
// found the other in the network, and somebody else has got in between.
//
// It follows from both keys and from a random value of each. Whoever sits in the middle has another key towards each side, so each side
// gets another number. Could they pick their keys and values until the two are the same? No: the one that asks says the hash of its value
// first, then the other one says its value, and only then comes the first one. So nobody knows the outcome before it's too late to change
// anything, and one try in 10,000 gets lucky. (This is how short codes for calls work, RFC 6189, 4.4.1.1.)

import { sha256 } from '../codec/hash.js';

const text = new TextEncoder(), TAG = text.encode('pair2peer number');
const VALUE = 16;

export const DIGITS = 4;
export const newValue = () => crypto.getRandomValues(new Uint8Array(VALUE));
export const isValue = bytes => bytes?.length === VALUE;

/** What to say about our value before we say it. */
export const promise = value => sha256(Uint8Array.of(...TAG, 1, ...value));

/** The number. `asks` and `shows`: { fp, value } of the two. */
export function numberOf(asks, shows) {
  const hash = sha256(Uint8Array.of(...TAG, 2, ...asks.fp, ...shows.fp, ...asks.value, ...shows.value));
  return String(hash.subarray(0, 6).reduce((n, b) => n * 256 + b, 0) % 10 ** DIGITS).padStart(DIGITS, '0');
}
