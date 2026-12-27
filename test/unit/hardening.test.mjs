import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  encodeInfo, decode, parseSDP, selectCandidates, InvalidCodeError,
} from '../../src/codec/sdp-codec-v3.js';
import { decodeMessage, encodeMessage, MAX_MESSAGE_BYTES, utf8ByteLength } from '../../src/net/protocol.js';
import { Board, fitStrokesForSync } from '../../src/apps/canvas.js';
import { waitForGathering } from '../../src/pairing/session.js';
import { Scanner } from '../../src/qr/scanner.js';

const golden = JSON.parse(readFileSync(new URL('../fixtures/v3-golden.json', import.meta.url), 'utf8')).vectors;
const sdpOf = name => golden.find(v => v.name.startsWith(name)).sdp;

test('rejects CRLF / whitespace / control chars in generic ICE credentials (SDP injection)', () => {
  const base = parseSDP(sdpOf('chrome offer'));
  assert.throws(
    () => encodeInfo({ ...base, ufrag: 'ab\rcd', pwd: 'x'.repeat(24) }, 'offer'),
    /invalid characters/,
  );

  // Hand-craft a v3 payload with generic creds containing '\r\n' (0x0d, 0x0a)
  const bits = [];
  const write = (v, n) => { for (let i = n - 1; i >= 0; i--) bits.push((v >> i) & 1); };
  write(0, 1);        // offer
  write(0b111, 3);    // generic creds
  const ufrag = 'ab\r\n';
  const pwd = 'a'.repeat(22);
  write(ufrag.length, 8);
  write(pwd.length, 8);
  for (const ch of ufrag + pwd) write(ch.charCodeAt(0) & 0x7f, 7);
  write(0, 1);        // sha-256
  for (const b of base.fp) write(b, 8);
  write(0, 1);        // no candidates
  const bytes = new Uint8Array(Math.ceil(bits.length / 8));
  bits.forEach((b, i) => { if (b) bytes[i >> 3] |= 0x80 >> (i & 7); });
  assert.throws(() => decode(bytes), InvalidCodeError);
});

test('selectCandidates filters invalid IPv4 octets, invalid ports, prototype keys, malformed IPv6, and duplicates', () => {
  const cands = [
    { kind: 'host', addr: '999.0.0.1', port: 5000 },
    { kind: 'host', addr: '192.168.1.5', port: 0 },
    { kind: 'host', addr: '192.168.1.5', port: 70000 },
    { kind: 'toString', addr: '192.168.1.5', port: 5000 },
    { kind: 'weird', addr: '192.168.1.5', port: 5000 },
    { kind: 'host', addr: '192.168.1.5', port: 5000 },
    { kind: 'host', addr: '192.168.1.5', port: 5000 },
    { kind: 'host', addr: '2001:db8::1::2', port: 5001 },
    { kind: 'host', addr: 'fe80::1%eth0', port: 5002 },
  ];
  const kept = selectCandidates(cands, { includeIPv6: true });
  assert.deepEqual(kept, [
    { kind: 'host', addr: '192.168.1.5', port: 5000 },
    { kind: 'host', addr: 'fe80::1%eth0', port: 5002 },
  ]);
  const base = parseSDP(sdpOf('no candidates'));
  const encoded = encodeInfo({ ...base, cands: kept }, 'offer', { includeIPv6: true });
  const decoded = decode(encoded);
  assert.equal(decoded.cands.length, 2);
  assert.equal(decoded.cands[1].addr, 'fe80:0000:0000:0000:0000:0000:0000:0001');
});

test('decodeMessage enforces MAX_MESSAGE_BYTES in UTF-8 bytes, not just UTF-16 length', () => {
  // 100,000 3-byte UTF-8 chars = 300,000 bytes (> 256 KiB) even though .length is 100,000 (< 256 KiB)
  const bigUtf8 = '€'.repeat(100000);
  assert.ok(bigUtf8.length < MAX_MESSAGE_BYTES);
  assert.ok(utf8ByteLength(bigUtf8) > MAX_MESSAGE_BYTES);
  assert.equal(decodeMessage(bigUtf8), null);
});

test('fitStrokesForSync keeps the newest strokes under the byte limit', () => {
  const strokes = Array.from({ length: 50 }, (_, i) => ({
    color: '#000000',
    points: Array.from({ length: 20 }, (_, j) => ({ x: i + j, y: j })),
  }));
  const fitted = fitStrokesForSync(strokes, 1024);
  assert.ok(fitted.length > 0 && fitted.length < strokes.length);
  const payload = encodeMessage({ type: 'state-sync', state: { canvas: { strokes: fitted } } });
  assert.ok(utf8ByteLength(payload) <= 1024);
  assert.deepEqual(fitted[fitted.length - 1], strokes[strokes.length - 1]);
});

test('a board: strokes end with the finger or without, others draw too, and it goes on when nobody looks', () => {
  const listeners = new Map(), lines = [];
  const canvas = {
    width: 0,
    height: 0,
    getContext: () => ({ scale() {}, fillRect() {}, beginPath() {}, moveTo() {}, lineTo: (x, y) => lines.push([x, y]), stroke() {} }),
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 400, height: 540 }),
    addEventListener: (t, fn) => listeners.set(t, fn),
    setPointerCapture() {},
  };
  const sent = [];
  const board = new Board(msg => sent.push(msg));
  const close = board.mount({ canvas, palette: { querySelectorAll: () => [] }, clearButton: { addEventListener() {} } });
  listeners.get('pointerdown')({ pointerId: 1, clientX: 10, clientY: 10, preventDefault() {} });
  listeners.get('lostpointercapture')({ pointerId: 1 });
  assert.equal(board.strokeCount, 1);
  // A subsequent stroke with a new pointer must not be locked out
  listeners.get('pointerdown')({ pointerId: 2, clientX: 20, clientY: 20, preventDefault() {} });
  listeners.get('pointerup')({ pointerId: 2 });
  assert.equal(board.strokeCount, 2);
  assert.deepEqual(sent.map(m => m.type), ['stroke-part', 'add-stroke', 'stroke-part', 'add-stroke']);

  // Two others draw at the same time, one of them with a version that only sends whole strokes.
  const part = (number, ...points) => ({ type: 'stroke-part', number, color: '#ef4444', points: points.map(([x, y]) => ({ x, y })) });
  for (const [who, msg] of [['a', part(1, [1, 1], [2, 2])], ['b', part(1, [9, 9])], ['a', part(1, [3, 3])], ['a', part('?', [3, 3])], ['a', part(1)]]) assert.equal(board.receive(msg, null, who), true);
  assert.equal(board.strokeCount, 2, 'not before they are done');
  board.receive({ type: 'add-stroke', number: 1, stroke: { color: '#ef4444', points: [{ x: 1, y: 1 }, { x: 2, y: 2 }, { x: 3, y: 3 }] } }, null, 'a');
  board.receive({ type: 'add-stroke', stroke: { color: '#ef4444', points: [{ x: 5, y: 999 }] } }, null, 'c');
  assert.equal(board.strokeCount, 4);
  let synced;
  board.receive({ type: 'request-state' }, msg => { synced = msg.state.canvas.strokes; });
  assert.deepEqual(synced.at(-1).points, [{ x: 5, y: 540 }], 'kept on the board');

  // Cleared while someone is drawing: what they had drawn before that comes back when they're done.
  board.receive(part(2, [10, 10], [20, 20]), null, 'a');
  board.receive({ type: 'clear-canvas' });
  assert.equal(board.strokeCount, 0);
  board.receive(part(2, [30, 30], [40, 40]), null, 'a');
  lines.length = 0;
  board.receive({ type: 'add-stroke', number: 2, stroke: { color: '#ef4444', points: [[10, 10], [20, 20], [30, 30], [40, 40]].map(([x, y]) => ({ x, y })) } }, null, 'a');
  assert.deepEqual(lines, [[20, 20], [30, 30], [40, 40]]);

  // Closed in the middle of a stroke, and others go on.
  listeners.get('pointerdown')({ pointerId: 3, clientX: 30, clientY: 30, preventDefault() {} });
  close();
  assert.deepEqual([board.strokeCount, sent.at(-1).type], [2, 'add-stroke']);
  lines.length = 0;
  board.receive(part(3, [10, 10], [20, 20]), null, 'a');
  board.receive({ type: 'add-stroke', number: 3, stroke: { color: '#ef4444', points: [{ x: 10, y: 10 }, { x: 20, y: 20 }] } }, null, 'a');
  assert.deepEqual([board.strokeCount, lines], [3, []]);

  // What we asked for comes when there is something here by now: that counts.
  board.receive({ type: 'state-sync', state: { canvas: { strokes: [] } } });
  assert.equal(board.strokeCount, 3);
  const later = new Board(() => {});
  later.receive({ type: 'state-sync', state: { canvas: { strokes: board.strokes } } });
  assert.equal(later.strokeCount, 3);
});

test('waitForGathering resolves immediately when the peer connection closes', async () => {
  const pc = new EventTarget();
  pc.iceGatheringState = 'gathering';
  pc.signalingState = 'have-local-offer';
  const t0 = Date.now();
  const promise = waitForGathering(pc, 5000);
  pc.signalingState = 'closed';
  pc.dispatchEvent(new Event('signalingstatechange'));
  await promise;
  assert.ok(Date.now() - t0 < 500, 'waitForGathering should resolve immediately on close');
});

test('Scanner stops leaked tracks when stop() is called during getUserMedia, and restores facing on switch failure', async () => {
  const prevNav = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  let resolveStream;
  let stopped = false;
  let failNext = false;
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      mediaDevices: {
        getUserMedia: () => {
          if (failNext) return Promise.reject(Object.assign(new Error('no rear camera'), { name: 'OverconstrainedError' }));
          return new Promise(r => { resolveStream = r; });
        },
      },
    },
  });
  try {
    const video = { srcObject: null, classList: { toggle() {} }, play: async () => {} };
    const scanner = new Scanner(video, { onCode: () => {}, reader: async () => null, facing: 'user' });
    const starting = scanner.start();
    scanner.stop();
    resolveStream({ getTracks: () => [{ stop() { stopped = true; } }] });
    await starting;
    assert.equal(stopped, true, 'late-arriving stream tracks must be stopped');
    assert.equal(scanner.running, false);

    failNext = true;
    await assert.rejects(() => scanner.switchCamera(), /no rear camera/);
    assert.equal(scanner.facing, 'user', 'facing must roll back when switchCamera fails');
  } finally {
    if (prevNav) Object.defineProperty(globalThis, 'navigator', prevNav);
    else delete globalThis.navigator;
  }
});
