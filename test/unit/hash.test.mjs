// The hashes for pages that aren't secure give what the browser's do.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac, pbkdf2Sync, randomBytes } from 'node:crypto';
import { hmac, hmac256, pbkdf2, pbkdf256, sha, sha1, sha256, verifies } from '../../src/codec/hash.js';

const hex = bytes => Buffer.from(bytes).toString('hex');

/** As on a page from http: `fn` runs without crypto.subtle. */
async function insecure(fn) {
  Object.defineProperty(globalThis.crypto, 'subtle', { value: undefined, configurable: true });
  try { return await fn(); } finally { delete globalThis.crypto.subtle; }
}

test('known answers', () => {
  assert.equal(hex(sha256('abc')), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  assert.equal(hex(sha1('abc')), 'a9993e364706816aba3e25717850c26c9cd0d89d');
  assert.equal(hex(sha256('')), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  assert.equal(hex(sha1('ä€😀')), createHash('sha1').update('ä€😀').digest('hex'));
});

test('a certificate comes as an ArrayBuffer', async () => {
  const der = Uint8Array.from(randomBytes(300)).buffer;
  assert.deepEqual(await insecure(() => Promise.all([sha(der), sha(der, 'SHA-1')])), await Promise.all([sha(der), sha(der, 'SHA-1')]));
});

test('whatever the length of the text and of the key', () => {
  for (let n = 0; n < 200; n++) {
    const data = randomBytes(n), key = randomBytes(1 + n % 90);
    assert.equal(hex(sha256(data)), createHash('sha256').update(data).digest('hex'), `SHA-256 of ${n} bytes`);
    assert.equal(hex(sha1(data)), createHash('sha1').update(data).digest('hex'), `SHA-1 of ${n} bytes`);
    assert.equal(hex(hmac256(key, data)), createHmac('sha256', key).update(data).digest('hex'), `HMAC of ${n} bytes`);
  }
  for (const rounds of [1, 2, 3, 1000]) for (const n of [1, 8, 64, 65]) {
    const password = randomBytes(n), salt = randomBytes(34);
    assert.equal(hex(pbkdf256(password, salt, rounds)), pbkdf2Sync(password, salt, rounds, 32, 'sha256').toString('hex'), `${rounds} rounds, ${n} bytes`);
  }
});

test('with and without the browser\'s, the same comes out', async () => {
  const [key, data] = [randomBytes(28), randomBytes(500)];
  const all = async () => [await sha(data), await sha(data, 'SHA-1'), await hmac(key, data), await pbkdf2(key, data, 1 << 14, 21)].map(hex);
  const theirs = await all(), ours = await insecure(() => { assert.equal(crypto.subtle, undefined); return all(); });
  assert.deepEqual(ours, theirs);
  assert.deepEqual(theirs.map(h => h.length / 2), [32, 20, 32, 21]);
  assert.ok(crypto.subtle, 'it is back');
});

test('a MAC is right, or it isn\'t', async () => {
  const [key, data] = [randomBytes(28), randomBytes(100)], mac = await hmac(key, data), wrong = mac.slice();
  wrong[31] ^= 1;
  for (const run of [fn => fn(), insecure]) {
    assert.deepEqual(await run(() => Promise.all([mac, wrong, mac.slice(0, 31), new Uint8Array(0)].map(m => verifies(key, data, m)))), [true, false, false, false]);
  }
});
