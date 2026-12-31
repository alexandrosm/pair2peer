import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { codeToText, textToCode } from '../../src/codec/text.js';
import { MAX_MESSAGE_BYTES, dataOf, decodeMessage, encodeMessage, messageOf, sizeOf } from '../../src/net/protocol.js';
import { classifyAddress, describePath, dtlsVersionName, formatEndpoint } from '../../src/net/diagnostics.js';
import { PUBLIC_STUN, iceServersFor } from '../../src/net/relay.js';
import { isOlder } from '../../src/build-info.js';

test('code text round trips with or without the prefix and stray whitespace', () => {
  for (let n = 1; n < 90; n += 7) {
    const bytes = Uint8Array.from(randomBytes(n));
    const text = codeToText(bytes);
    assert.match(text, /^pair2peer:[A-Za-z0-9_-]+$/);
    assert.deepEqual(textToCode(text), bytes);
    assert.deepEqual(textToCode(text.slice('pair2peer:'.length)), bytes);
    assert.deepEqual(textToCode(` ${text.slice(0, 15)}\n  ${text.slice(15)} `), bytes);
    assert.deepEqual(textToCode(text.replace('pair2peer:', 'PAIR2PEER:')), bytes);
  }
  assert.throws(() => textToCode('not a code!'), /not a pair2peer code/);
});

test('messages: JSON with a type, plain text as chat, junk ignored', () => {
  assert.deepEqual(decodeMessage(encodeMessage({ type: 'chat', text: 'hi' })), { type: 'chat', text: 'hi' });
  assert.deepEqual(decodeMessage('hello from 3.0'), { type: 'chat', text: 'hello from 3.0' });
  assert.deepEqual(decodeMessage('{"no":"type"}'), { type: 'chat', text: '{"no":"type"}' });
  assert.equal(decodeMessage(new Blob(['x'])), null);
  assert.equal(decodeMessage('x'.repeat(300 * 1024)), null);
});

test('messages: what an app sends arrives as it was, and never as one of ours', () => {
  const over = data => dataOf(decodeMessage(encodeMessage(messageOf(data))));
  for (const data of ['hello', '', 0, null, true, [1, 'a'], {}, { text: 'hi' }, { type: 7 }, { type: 'chat', text: 'hi' }, { type: 'bye', data: 1 }, { type: 'app', data: { type: 'app' } }]) assert.deepEqual(over(data), data);
  assert.equal(over(undefined), undefined);
  // An object with a type of its own needs nothing around it, unless it could be taken for one about the connection.
  assert.deepEqual(messageOf({ type: 'move', to: 'e4' }), { type: 'move', to: 'e4' });
  for (const type of ['hello', 'bye', 'members', 'signal', 'moved', 'way', 'door', 'app']) assert.equal(messageOf({ type }).type, 'app');
  // Bytes.
  const bytes = Uint8Array.of(1, 2, 3), wire = encodeMessage(messageOf(bytes));
  assert.equal(wire, bytes, 'nothing is done to them');
  assert.deepEqual(dataOf(decodeMessage(wire.buffer)), bytes);
  assert.equal(decodeMessage(new ArrayBuffer(MAX_MESSAGE_BYTES + 1)), null);
  assert.deepEqual([bytes, { type: 'x' }, 'é'].map(data => sizeOf(messageOf(data))), [3, 12, 26]);
});

test('address classification', () => {
  const cases = {
    '192.168.1.20': 'private', '10.0.0.5': 'private', '172.16.4.1': 'private', '172.32.0.1': 'public',
    '100.72.1.1': 'carrier NAT', '169.254.3.3': 'link-local', '127.0.0.1': 'loopback', '8.8.8.8': 'public',
    'fe80::1': 'link-local', 'fd12::3': 'private', '2001:db8::1': 'public', '::1': 'loopback',
    '3f8a2c1e-7b4d-4e2a-9c1f-5d6e7f8a9b0c.local': 'mdns', '': 'hidden', 'banana': 'unknown',
  };
  for (const [addr, kind] of Object.entries(cases)) assert.equal(classifyAddress(addr), kind, addr);
});

test('path descriptions', () => {
  const host = a => ({ address: a, port: 1, candidateType: 'host' });
  assert.equal(describePath(host('192.168.1.2'), host('192.168.1.3')), 'Direct, on your local network');
  assert.equal(describePath(host('192.168.1.2'), { address: '', port: 5, candidateType: 'prflx' }), 'Direct, on your local network');
  assert.equal(describePath(host('192.168.1.2'), { address: '203.0.113.5', port: 5, candidateType: 'srflx' }), 'Direct, across networks (found via STUN)');
  assert.equal(describePath({ address: '1.2.3.4', port: 1, candidateType: 'relay' }, host('10.0.0.1')), 'Relayed through a TURN server');
  assert.equal(describePath(null, null), 'Unknown');
  assert.equal(dtlsVersionName('FEFD'), 'DTLS 1.2');
  assert.match(formatEndpoint({ address: '', port: 9, candidateType: 'prflx', protocol: 'udp' }), /address hidden/);
});

test('no ICE servers but for connections over the internet, and none at all if that is switched off', () => {
  assert.deepEqual(iceServersFor({ internet: true }), []);
  assert.deepEqual(iceServersFor({ internet: true }, true).slice(-1), PUBLIC_STUN);
  assert.deepEqual(iceServersFor({ internet: false }, true), []);
});

test('versions: which of two phones is behind', () => {
  for (const [a, b] of [['3.17.4', '3.18.0'], ['3.9.0', '3.18.1'], ['2.40.0', '3.0.0']]) assert.deepEqual([isOlder(a, b), isOlder(b, a)], [true, false], `${a} and ${b}`);
  for (const [a, b] of [['3.18.0', '3.18.7'], ['dev', '3.18.0'], ['unknown', '3.18.0'], [undefined, '3.18.0']]) assert.deepEqual([isOlder(a, b), isOlder(b, a)], [false, false], `${a} and ${b}`);
});
