import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import jsQR from 'jsqr';
import { qrPixels, makeQR, qrVersion } from '../../src/qr/render.js';
import { difference, invert } from '../../src/qr/scanner.js';

const golden = JSON.parse(readFileSync(new URL('../fixtures/v3-golden.json', import.meta.url), 'utf8')).vectors;

function readBack(bytes) {
  const img = qrPixels(bytes);
  const code = jsQR(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' });
  return code ? Uint8Array.from(code.binaryData) : null;
}

test('every golden code survives QR encoding and decoding byte for byte', () => {
  for (const v of golden) {
    const bytes = Uint8Array.from(Buffer.from(v.hex, 'hex'));
    assert.deepEqual(readBack(bytes), bytes, v.name);
  }
});

test('all 256 byte values survive (byte mode, no text re-encoding)', () => {
  const all = Uint8Array.from({ length: 256 }, (_, i) => i);
  for (let off = 0; off < 256; off += 64) {
    const chunk = all.slice(off, off + 64);
    assert.deepEqual(readBack(chunk), chunk);
  }
});

test('a 58-byte offer fits QR version 4 at level L; 21 bytes fit version 2', () => {
  assert.equal(qrVersion(makeQR(new Uint8Array(58))), 4);
  assert.equal(qrVersion(makeQR(new Uint8Array(21))), 2);
});

test('light-on-dark codes (pair2peer 3.0) read after the scanner inverts the frame', () => {
  const bytes = Uint8Array.from(Buffer.from(golden[0].hex, 'hex'));
  const img = qrPixels(bytes);
  invert(img.data);   // now it looks like a 3.0 code: light modules on dark
  assert.equal(jsQR(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' }), null);
  invert(img.data);   // what the scanner does on every other frame
  const code = jsQR(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' });
  assert.deepEqual(Uint8Array.from(code.binaryData), bytes);
});

test('the scanner tells a moving picture from camera noise', () => {
  const picture = (f) => Uint8ClampedArray.from({ length: 32 * 24 * 4 }, (_, i) => (i % 4 === 3 ? 255 : f(i)));
  const wall = picture(() => 120);
  assert.equal(difference(wall, wall), 0);
  assert.ok(difference(wall, picture(i => 120 + (i % 3) - 1)) < 3);
  assert.ok(difference(wall, picture(i => (i % 128 < 64 ? 120 : 220))) > 20);
});
