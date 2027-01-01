import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { QRReader } from '../../src/qr/reader.js';
import { codeToLink, linkToCode, scanToCode, bytesToDigits, digitsToBytes, lanBase, pageFrom } from '../../src/codec/link.js';
import { textToCode, codeToText } from '../../src/codec/text.js';
import { encodeInfo } from '../../src/codec/sdp-codec-v3.js';
import { qrPixels, makeQR, qrVersion } from '../../src/qr/render.js';
import { deviceName, canDerive } from '../../src/pairing/identity.js';

const golden = JSON.parse(readFileSync(new URL('../fixtures/v3-golden.json', import.meta.url), 'utf8')).vectors;
const BASE = 'https://alexandrosm.github.io/pair2peer/';
const reader = await QRReader.create(readFileSync(new URL('../../src/qr/zxing/qr.wasm', import.meta.url)));
const ascii = s => new TextEncoder().encode(s);

test('digits carry any bytes, leading zeros included, and reject anything else', () => {
  for (let n = 1; n <= 300; n++) {
    for (const fill of [0, 255, 1]) {
      const bytes = new Uint8Array(n).fill(fill);
      assert.deepEqual(digitsToBytes(bytesToDigits(bytes)), bytes);
    }
  }
  assert.throws(() => digitsToBytes('999'), /not a pair2peer link/);   // three digits hold one byte
  assert.throws(() => digitsToBytes('1234'), /not a pair2peer link/);  // no byte count has four
});

test('every golden code survives as a link in a QR code, read back by the scanner', () => {
  for (const v of golden) {
    const bytes = Uint8Array.from(Buffer.from(v.hex, 'hex'));
    const link = codeToLink(bytes, BASE);
    assert.ok(link.startsWith('HTTPS://ALEXANDROSM.GITHUB.IO/pair2peer/#'));
    assert.equal(new URL(link).href.split('#')[0], BASE, 'same address to a browser');
    assert.deepEqual(scanToCode(reader.read(qrPixels(link))), bytes, v.name);
    assert.deepEqual(textToCode(link), bytes, 'pasted link');
    assert.deepEqual(textToCode(codeToText(bytes)), bytes, 'pasted text');
  }
});

test('a link costs one QR version over the bare bytes', () => {
  const random = n => crypto.getRandomValues(new Uint8Array(n));
  assert.equal(qrVersion(makeQR(random(40))), 3);
  assert.equal(qrVersion(makeQR(codeToLink(random(40), BASE))), 4);
  assert.equal(qrVersion(makeQR(codeToLink(random(61), BASE))), 5);
});

test('raw codes and other QR codes are not mistaken for links', () => {
  for (const v of golden) {
    const bytes = Uint8Array.from(Buffer.from(v.hex, 'hex'));
    assert.equal(scanToCode(bytes), bytes);
  }
  for (const s of ['https://example.com/menu', 'https://example.com/#top', '#', '']) assert.equal(linkToCode(s), null);
});

test('a link that older versions can\'t use says nothing to them, and they leave it alone', () => {
  const before47 = text => /^(?:https?:\/\/[^\s#]+)?#(\d+)$/i.test(text);     // what they take for one
  const code = (type, addr) => encodeInfo({ ufrag: 'abcd', pwd: 'A'.repeat(24), fpAlg: 'sha-256', fp: new Uint8Array(32).fill(5),
    cands: [{ kind: 'host', addr: '192.168.1.20', port: 50000 }, { kind: 'relay', addr, port: 61000 }] }, type, { includeIPv6: true, ...(type === 'answer' && { replyTo: 1 }) });
  for (const [type, addr, older] of [['offer', '198.51.100.7', true], ['offer', '2001:db8::7', false], ['answer', '2001:db8::7', true]]) {
    const bytes = code(type, addr), link = codeToLink(bytes, BASE);
    assert.equal(before47(link), older, `${type} ${addr}`);
    assert.deepEqual([linkToCode(link), linkToCode(new URL(link).hash), scanToCode(ascii(link)), textToCode(link)], [bytes, bytes, bytes, bytes]);
  }
});

test('only an address in this network counts as a computer at home', () => {
  for (const ok of ['192.168.1.20:8080', '10.0.0.5:80', '172.20.1.1', '198.18.0.1']) assert.ok(lanBase(ok), ok);
  for (const bad of ['example.com', '8.8.8.8:80', '172.32.0.1', '192.168.1.20:8080/x', '192.168.1.20@evil.com', '192.168.1.999', '192.168.1.2:99999', '198.20.0.1', '', null]) {
    assert.equal(lanBase(bad), null, String(bad));
  }
  assert.equal(pageFrom({ host: '192.168.1.20:8080' }), 'http://192.168.1.20:8080/');
  assert.equal(pageFrom({ host: 'alexandrosm.github.io' }), null);
  assert.equal(pageFrom(null), null);
});

test('derived credentials only in Chromium; iPhone browsers are all WebKit', () => {
  const android = { userAgent: 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/153.0.0.0 Mobile Safari/537.36' };
  const iosChrome = { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/153.0 Mobile/15E148 Safari/604.1' };
  assert.equal(canDerive(android), true);
  assert.equal(canDerive(iosChrome), false);
  assert.equal(deviceName(android), 'Android phone');
  assert.equal(deviceName(iosChrome), 'iPhone');
});
