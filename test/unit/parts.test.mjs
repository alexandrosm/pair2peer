// Asking for and lending parts, without a browser: two devices joined by a pipe.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PARTS, cleanParts, partsHere, wordFor } from '../../src/parts/catalogue.js';
import { Uses, reasonFor } from '../../src/parts/uses.js';
import { plain } from '../../src/parts/media.js';
import { howlDetector, loudness } from '../../src/parts/sound.js';
import { textOf } from '../../src/parts/drivers.js';
import { nameOfModel } from '../../src/pairing/identity.js';

const settle = () => new Promise(r => setTimeout(r, 5));

/** A and B, connected. `yes(part)`: does whoever holds B allow it? */
function two({ yes = () => true, drivers = {} } = {}) {
  const started = [], stopped = [], orders = [], questions = [], said = [];
  const toA = { id: 'b' }, toB = { id: 'a' };   // each names the link after the one at the other end
  const make = part => async io => {
    started.push({ part, io });
    return { can: { bright: true }, act: order => orders.push([part, order]), stop: () => stopped.push(part), ...drivers[part]?.(io) };
  };
  const b = new Uses({
    send: msg => { said.push(msg); queueMicrotask(() => a.receive(toA, JSON.parse(JSON.stringify(msg)))); return true; },
    confirm: async ({ part, start, signal }) => {
      questions.push({ part, signal });
      const answer = await yes(part, signal);
      if (answer) start();
      return answer;
    },
    drivers: Object.fromEntries(['camera', 'flashlight', 'vibration', 'speaker'].map(part => [part, make(part)])),
  });
  const a = new Uses({ send: msg => { queueMicrotask(() => b.receive(toB, JSON.parse(JSON.stringify(msg)))); return true; }, confirm: async () => false, drivers: {} });
  return { a, b, toA, toB, started, stopped, orders, questions, said };
}

test('parts: ask, allow, use, stop', async () => {
  const t = two();
  const use = t.a.ask(t.toA, 'flashlight');
  assert.equal(use.state, 'asking');
  assert.equal(use.act({ on: true }), false, 'not before they allow it');
  await settle();
  assert.equal(use.state, 'live');
  assert.deepEqual(use.can, { bright: true });
  assert.deepEqual(t.b.lent.map(u => u.part), ['flashlight']);

  const readings = [];
  use.addEventListener('data', e => readings.push(e.detail));
  use.act({ on: true });
  await settle();
  assert.deepEqual(t.orders, [['flashlight', { on: true }]]);
  t.started[0].io.data({ on: true });
  await settle();
  assert.deepEqual(readings, [{ on: true }]);

  use.end();
  await settle();
  assert.equal(use.why, 'done');
  assert.deepEqual(t.stopped, ['flashlight']);
  assert.deepEqual(t.b.lent, []);
});

test('parts: allowed once is allowed until they stop it or disconnect', async () => {
  const t = two();
  for (let i = 0; i < 2; i++) { t.a.ask(t.toA, 'vibration').end(); await settle(); }
  const use = t.a.ask(t.toA, 'vibration');
  await settle();
  assert.equal(use.state, 'live');
  assert.equal(t.questions.length, 1);
  t.b.lent[0].end('stopped');
  await settle();
  assert.equal(use.why, 'stopped');
  t.a.ask(t.toA, 'vibration');
  await settle();
  assert.equal(t.questions.length, 2);
  for (const side of [t.a, t.b]) side.drop(side === t.a ? 'b' : 'a');
  assert.deepEqual(t.b.lent, []);
  t.a.ask(t.toA, 'vibration');
  await settle();
  assert.equal(t.questions.length, 3);
});

test('parts: a no is passed on, and after three nobody is asked for a while', async () => {
  const t = two({ yes: () => false });
  for (let i = 0; i < 5; i++) {
    const use = t.a.ask(t.toA, 'camera');
    await settle();
    assert.equal(use.state, 'ended');
    assert.equal(use.why, 'refused');
  }
  assert.equal(t.questions.length, 3);
  assert.equal(t.started.length, 0);
});

test('parts: whoever asks can take it back, and then the question goes away', async () => {
  let gone = false;
  const t = two({ yes: (part, signal) => new Promise(resolve => signal.addEventListener('abort', () => { gone = true; resolve(false); })) });
  const use = t.a.ask(t.toA, 'camera');
  await settle();
  use.end();
  await settle();
  assert.ok(gone);
  t.a.ask(t.toA, 'camera');
  await settle();
  assert.equal(t.questions.length, 2, 'that wasn\'t a no');

  // But not again and again, or whoever holds the phone could do nothing else.
  for (let i = 0; i < 20; i++) { t.a.ask(t.toA, 'camera').end(); await settle(); }
  assert.ok(t.questions.length <= 10, `${t.questions.length}`);
});

test('parts: one camera for one device, and its light is part of it', async () => {
  const t = two();
  const c = { id: 'c' }, sent = [];
  const camera = t.a.ask(t.toA, 'camera');
  await settle();
  // Somebody else in the group.
  t.b.receive(c, { type: 'use', id: 'x1', part: 'flashlight' });
  await settle();
  sent.push(...t.said.filter(m => m.id === 'x1'));
  assert.deepEqual(sent, [{ type: 'use-no', id: 'x1', why: 'busy' }]);
  assert.equal(t.questions.length, 1, 'there is no point in asking');
  // The same one goes on to the light, so the camera is over.
  const light = t.a.ask(t.toA, 'flashlight');
  await settle();
  assert.equal(light.state, 'live');
  assert.equal(camera.state, 'ended');
  assert.deepEqual(t.b.lent.map(u => u.part), ['flashlight']);
});

test('parts: a browser that says no, and parts that aren\'t there', async () => {
  const t = two({ drivers: { camera: () => { throw new DOMException('no', 'NotAllowedError'); } } });
  const camera = t.a.ask(t.toA, 'camera'), tags = t.a.ask(t.toA, 'nfc'), nonsense = t.a.ask(t.toA, 'toaster');
  await settle();
  assert.equal(camera.why, 'blocked');
  assert.equal(tags.why, 'missing');
  assert.equal(nonsense.why, 'missing');
  assert.equal(reasonFor(new DOMException('', 'NotFoundError')), 'missing');
  assert.equal(reasonFor(new Error('?')), 'failed');
});

test('parts: strangers\' messages do nothing', async () => {
  const t = two();
  const use = t.a.ask(t.toA, 'camera');
  await settle();
  const c = { id: 'c' }, { id } = use;
  // Another member can't use, stop or read what isn't theirs, and nobody gets orders in before being allowed to.
  for (const msg of [{ type: 'use-do', id, turn: true }, { type: 'use-end', id }, { type: 'use-media', id, sdp: { type: 'offer', sdp: '' } }]) assert.equal(t.b.receive(c, msg), true);
  assert.deepEqual(t.orders, []);
  assert.equal(t.b.lent.length, 1);
  for (const msg of [{ type: 'use' }, { type: 'use', id: 7, part: 'camera' }, { type: 'use', id: 'x'.repeat(41), part: 'camera' }, { type: 'use-do' }, { type: 'use-ok', id: '__proto__' }]) assert.equal(t.b.receive(c, msg), true);
  assert.equal(t.b.receive(c, { type: 'user' }), false);
  assert.equal(t.b.receive(c, { type: 'chat', text: 'use-do' }), false);
  await settle();
  assert.equal(t.questions.length, 1);
});

test('parts: what a device has, by its browser', () => {
  const browser = (userAgent, more = {}) => ({
    navigator: { userAgent, maxTouchPoints: 0, geolocation: {}, mediaDevices: { getUserMedia() {}, getSupportedConstraints: () => ({ torch: true }) }, vibrate() {}, ...more },
    DeviceOrientationEvent: class {},
  });
  const pixel = { ...browser('Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Mobile Safari/537.36', { userAgentData: { mobile: true } }), NDEFReader: class {} };
  assert.deepEqual(partsHere(pixel), Object.keys(PARTS));
  const iphone = browser('Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1', { vibrate: undefined });
  assert.deepEqual(partsHere(iphone), ['camera', 'microphone', 'speaker', 'screen', 'flashlight', 'motion', 'location', 'scanner']);
  // It has the functions, but no light, no motor and no gyroscope.
  const laptop = browser('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36', { userAgentData: { mobile: false } });
  assert.deepEqual(partsHere(laptop), ['camera', 'microphone', 'speaker', 'screen', 'location', 'scanner']);
  // Over plain http there are no cameras, sensors or positions.
  assert.deepEqual(partsHere({ navigator: { userAgent: 'Mozilla/5.0 (iPhone)', maxTouchPoints: 5 } }), ['speaker', 'screen']);

  assert.deepEqual(cleanParts(['nfc', 'camera', 'camera', 'toaster', 4]), ['camera', 'nfc']);
  assert.deepEqual(cleanParts(undefined), []);
  assert.deepEqual(['iPhone', 'Pixel 9', 'iPad', 'Android tablet', 'Mac', 'Windows PC', 'Linux computer', 'Chromebook'].map(wordFor), ['phone', 'phone', 'tablet', 'tablet', 'computer', 'computer', 'computer', 'computer']);
});

test('names: models that people know by name', () => {
  assert.equal(nameOfModel('Pixel 9 Pro'), 'Pixel 9 Pro');
  assert.equal(nameOfModel('moto g84 5G'), 'moto g84 5G');
  assert.equal(nameOfModel('SM-S921B'), 'Samsung phone');
  assert.equal(nameOfModel('SM-X710'), 'Samsung tablet');
  for (const unknown of ['23049PCD8G', 'V2309', '', null, undefined]) assert.equal(nameOfModel(unknown), null);
});

test('media: hidden addresses are replaced by the ones we know from pairing', () => {
  const hidden = { candidate: 'candidate:1 1 udp 2113937151 0b1c2d3e-aaaa-4bbb-8ccc-1234567890ab.local 51234 typ host generation 0 ufrag Ab network-cost 999', sdpMid: '0', sdpMLineIndex: 0 };
  assert.deepEqual(plain(hidden, []), [hidden]);
  assert.deepEqual(plain(hidden, ['192.168.1.5', '10.0.0.2']).map(c => c.candidate.split(' ').slice(3, 6).join(' ')), ['2113937151 192.168.1.5 51234', '2113937151 10.0.0.2 51234']);
  const open = { ...hidden, candidate: 'candidate:1 1 udp 2113937151 192.168.1.5 51234 typ host' };
  assert.deepEqual(plain(open, ['10.0.0.2']), [open]);
});

test('sound: loudness and howling', () => {
  const tone = level => Float32Array.from({ length: 2048 }, (_, i) => level * Math.sin(i / 5));
  assert.equal(loudness(new Float32Array(2048)), 0);
  assert.ok(loudness(tone(1)) > 0.9 && loudness(tone(1)) <= 1);
  assert.ok(Math.abs(loudness(tone(0.1)) - (loudness(tone(1)) - 1 / 3)) < 0.01, '20 dB of 60 less');

  // Peaks at these places, on a floor of noise, for a while. When does it take that for a howl?
  const after = (frame, level = 0.9) => {
    const howls = howlDetector();
    for (let n = 1; n <= 100; n++) {
      const peaks = frame(n);
      if (howls(Float32Array.from({ length: 1024 }, (_, i) => peaks[i] ?? peaks[i - 1] ?? -80), level)) return n * 60;
    }
    return null;
  };
  assert.equal(after(() => ({ 130: -12 })), 600);
  assert.equal(after(() => ({ 130: -12 }), 0.6), null, 'a quiet tone is fine');
  assert.equal(after(() => ({ 40: -15, 80: -18, 120: -20, 160: -20 })), null, 'a voice has overtones');
  assert.equal(after(n => ({ [130 + (n % 8)]: -12 })), null, 'and moves up and down');
  assert.equal(after(n => ({ [100 + 10 * (n >> 3)]: -12 })), null, 'so does a tune');
  assert.equal(after(() => ({}), 0.9), null, 'noise');
});

test('scanner: what a code says, as text', () => {
  assert.equal(textOf(new TextEncoder().encode('Grüße 🌊')), 'Grüße 🌊');
  assert.equal(textOf(Uint8Array.of(0x47, 0x72, 0xfc)), 'Grü');
});
