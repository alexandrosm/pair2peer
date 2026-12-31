// How much fits into a QR code of a given size, as a link, and which size suits the screen. See ../codec/compact.js.

import { mode } from 'lean-qr';
import { digitsFor, linkHead } from '../codec/link.js';

const CAPACITY = { 25: 272, 29: 440, 33: 640, 37: 864, 41: 1088, 45: 1248, 49: 1552, 53: 1856, 57: 2192 };     // modules a side: bits, at level L
/**
 * How much white to draw around a code. The standard asks for 4 modules, but readers do as well with 2 (lab/scan), and
 * then the modules are a tenth bigger in the same space. With none at all hardly any reader finds the code.
 */
export const MARGIN = 2;
export const SMALLEST = 33;      // below that there isn't enough room for what a code has to say

const bitsOf = (text, version) => {
  let n = 0;
  mode.auto(text)({ push: (_, bits) => { n += bits; } }, version);
  return n;
};

/** The bytes of a code that fit into `modules` modules a side, in a link to the app at `base`. */
export function roomIn(modules, base) {
  const version = (modules - 17) / 4, head = linkHead(base), fits = bytes => bitsOf(head + '9'.repeat(digitsFor(bytes)), version) <= CAPACITY[modules];
  let bytes = Math.max(0, Math.floor((CAPACITY[modules] - bitsOf(head, version)) / 8));
  while (bytes > 0 && !fits(bytes)) bytes--;
  return bytes;
}

/**
 * On a phone the fewest modules, so that it can be read from as far away as possible. Where the code is drawn larger, on a tablet or a
 * computer, there may be more in it: up to 41, as long as each module is at least that big.
 */
const COMFORTABLE = 11.5, LARGEST = 41;      // CSS pixels; 33 modules on a phone 390 pixels wide have 10.5
export const modulesFor = width => Math.max(SMALLEST, ...[37, LARGEST].filter(m => width / (m + 2 * MARGIN) >= COMFORTABLE));

/** What there's room for in a code drawn `width` CSS pixels wide, and in each of the next larger sizes, should that not be enough. */
export const roomsFor = (width, base) => Object.keys(CAPACITY).map(Number).filter(m => m >= modulesFor(width)).map(m => roomIn(m, base));
