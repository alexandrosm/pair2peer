import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { compareBytes, sameBytes } from '../../src/pairing/bytes.js';
import { checkCode } from '../../src/pairing/check-code.js';

test('compareBytes orders like the bytes read as a big number', () => {
  assert.ok(compareBytes([1, 2], [1, 3]) < 0);
  assert.ok(compareBytes([2], [1, 255]) > 0);
  assert.equal(compareBytes([7, 7], [7, 7]), 0);
  assert.equal(sameBytes(null, [1]), false);
});

test('check code: same on both devices, 6 unambiguous characters', async () => {
  const a = randomBytes(32), b = randomBytes(32);
  const one = await checkCode(a, b);
  assert.equal(one, await checkCode(b, a));
  assert.match(one, /^[0-9A-HJKMNP-TV-Z]{3}-[0-9A-HJKMNP-TV-Z]{3}$/);
  assert.notEqual(one, await checkCode(a, randomBytes(32)));
});

test('check code is stable across versions', async () => {
  const a = Uint8Array.from({ length: 32 }, (_, i) => i);
  const b = Uint8Array.from({ length: 32 }, (_, i) => 255 - i);
  assert.equal(await checkCode(a, b), 'SF9-TNF');
});
