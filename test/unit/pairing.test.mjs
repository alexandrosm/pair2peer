import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { compareBytes, sameBytes, shouldAnswer } from '../../src/pairing/roles.js';
import { checkCode } from '../../src/pairing/check-code.js';

test('exactly one of two devices answers, whoever scans first', () => {
  for (let i = 0; i < 1000; i++) {
    const a = randomBytes(32), b = randomBytes(32);
    if (sameBytes(a, b)) continue;
    assert.notEqual(shouldAnswer(a, b), shouldAnswer(b, a));
  }
});

test('a device never answers its own code', () => {
  const a = randomBytes(32);
  assert.equal(shouldAnswer(a, Uint8Array.from(a)), false);
});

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
