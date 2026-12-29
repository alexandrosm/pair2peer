// Random numbers that are the same every time. What two devices say by knocks has a check of 16 bits, so of all that isn't a message one in
// 16384 looks like one. In the app that does no harm, since a reply by knocks has to prove itself. But some test would fail every few hundred
// runs. SEED=… gives others.

import { createHash } from 'node:crypto';

let drawn = 0;
const some = () => createHash('sha256').update(`${process.env.SEED ?? 'pair2peer'} ${drawn++}`).digest();

export const randomBytes = n => Buffer.concat(Array.from({ length: Math.ceil(n / 32) }, some)).subarray(0, n);
export const randomInt = (from, to) => from + some().readUInt32BE() % (to - from);
