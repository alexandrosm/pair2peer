import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { qrPixels, makeQR, qrVersion } from '../../src/qr/render.js';
import { difference } from '../../src/qr/scanner.js';
import { QRReader } from '../../src/qr/reader.js';
import { frame } from '../../lab/scan/frames.mjs';
import { codeToLink, linkToCode } from '../../src/codec/link.js';

const golden = JSON.parse(readFileSync(new URL('../fixtures/v3-golden.json', import.meta.url), 'utf8')).vectors;

const reader = await QRReader.create(readFileSync(new URL('../../src/qr/zxing/qr.wasm', import.meta.url)));
const readBack = bytes => reader.read(qrPixels(bytes));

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

test('light-on-dark codes (pair2peer 3.0) read when the scanner looks for them', () => {
  const bytes = Uint8Array.from(Buffer.from(golden[0].hex, 'hex'));
  const img = qrPixels(bytes);
  for (let i = 0; i < img.data.length; i++) if (i % 4 !== 3) img.data[i] = 255 - img.data[i];
  assert.equal(reader.read(img), null);
  assert.deepEqual(reader.read(img, { inverted: true }), bytes);
  assert.equal(reader.read(qrPixels(bytes), { inverted: true }), null);
});

test('the reader finds nothing in noise, in a picture of nothing, or in half a code', () => {
  const noise = { data: Uint8ClampedArray.from({ length: 320 * 240 * 4 }, (_, i) => (i * 2654435761 >>> 7) & 255), width: 320, height: 240 };
  assert.equal(reader.read(noise), null);
  assert.equal(reader.read({ data: new Uint8ClampedArray(4), width: 1, height: 1 }), null);
  const half = qrPixels(new Uint8Array(58));
  assert.equal(reader.read({ ...half, height: half.height >> 1, data: half.data.slice(0, half.width * (half.height >> 1) * 4) }), null);
  assert.deepEqual(readBack(new Uint8Array(58)), new Uint8Array(58), 'and still works');
});

test('an offer on a phone 40 cm away reads from a camera frame, held at an angle by a shaky hand', () => {
  const code = Uint8Array.from({ length: 72 }, (_, i) => (i * 73 + 5) & 255);
  const link = codeToLink(code, 'https://alexandrosm.github.io/pair2peer/');
  const read = reader.read(frame(link, { cm: 40, tilt: 20, shake: 1, seed: 7 }));
  assert.deepEqual(linkToCode(String.fromCharCode(...read ?? [])), code);
});

test('the scanner tells a moving picture from camera noise', () => {
  const picture = (f) => Uint8ClampedArray.from({ length: 32 * 24 * 4 }, (_, i) => (i % 4 === 3 ? 255 : f(i)));
  const wall = picture(() => 120);
  assert.equal(difference(wall, wall), 0);
  assert.ok(difference(wall, picture(i => 120 + (i % 3) - 1)) < 3);
  assert.ok(difference(wall, picture(i => (i % 128 < 64 ? 120 : 220))) > 20);
});
