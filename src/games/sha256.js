// What the games need of hashes: something nobody can guess, and a seal of it that shows nothing.

import { sha256 } from '../codec/hash.js';

export { sha256 };
export const hex = bytes => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
/** Something nobody can guess, as text. */
export const secret = (bytes = 16) => hex(crypto.getRandomValues(new Uint8Array(bytes)));
/** What to show first of something that stays secret for now: it can't be changed any more, and gives nothing away. */
export const seal = text => hex(sha256(text));
