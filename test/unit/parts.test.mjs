// Asking for and lending parts, without a browser: two devices joined by a pipe.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PARTS, cleanParts, partsFound, partsHere, wordFor } from '../../src/parts/catalogue.js';
import { Uses, reasonFor } from '../../src/parts/uses.js';
import { plain, startSharp } from '../../src/parts/media.js';
import { Unpacker, sendParcel } from '../../src/parts/parcel.js';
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
      return answer === true ? 'part' : answer;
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

test('parts: everything can be allowed at once, and taken back at once', async () => {
  const t = two({ yes: () => 'everything' });
  for (const part of ['flashlight', 'vibration', 'speaker']) {
    const use = t.a.ask(t.toA, part);
    await settle();
    assert.equal(use.state, 'live', part);
    use.end();
    await settle();
  }
  assert.equal(t.questions.length, 1);
  assert.deepEqual(t.b.trusted, [t.toB]);

  // Stop takes it all back, also what had not been asked about.
  t.a.ask(t.toA, 'camera');
  await settle();
  t.b.lent[0].end('stopped');
  assert.deepEqual(t.b.trusted, []);
  t.a.ask(t.toA, 'vibration');
  await settle();
  assert.equal(t.questions.length, 2);
  t.b.distrust(t.toB.id);
  assert.deepEqual(t.b.trusted, []);
  t.a.ask(t.toA, 'speaker');
  await settle();
  assert.equal(t.questions.length, 3);
  t.b.drop('a');
  assert.deepEqual(t.b.trusted, []);
});

test('parts: if the browser wants a tap, someone gets asked although it was allowed before', async () => {
  let tapped = false;
  const t = two({ yes: () => { tapped = true; return true; }, drivers: { camera: () => { if (!tapped) throw new DOMException('no tap', 'NotAllowedError'); tapped = false; return {}; } } });
  for (let i = 1; i <= 2; i++) {
    const use = t.a.ask(t.toA, 'camera');
    await settle();
    assert.equal(use.state, 'live');
    assert.equal(t.questions.length, i);
    use.end();
    await settle();
  }
});

test('parts: files go in pieces, and come out whole or not at all', async () => {
  const bytes = Uint8Array.from({ length: 500_000 }, (_, i) => (i * 7919) >> 3), sent = [];
  assert.equal(await sendParcel(new Blob([bytes], { type: 'image/jpeg' }), { photo: true }, { send: piece => sent.push(JSON.parse(JSON.stringify(piece))) }), true);
  assert.equal(sent.length, 3);
  assert.ok(sent.every(piece => JSON.stringify({ type: 'use-file', id: 'x'.repeat(40), ...piece }).length < 256 * 1024));
  const put = pieces => { const u = new Unpacker(); return pieces.map(p => u.add(p)).at(-1); };
  const { about, file } = put(sent);
  assert.deepEqual(about, { photo: true });
  assert.equal(file.type, 'image/jpeg');
  assert.deepEqual(new Uint8Array(await file.arrayBuffer()), bytes);

  const [one, two_, three] = sent;
  for (const wrong of [[one, three], [two_, three], [one, two_, two_, three], [one, two_, { ...three, of: 9 }], [one, two_, { ...three, data: '%' }], [{ ...one, of: 1e9 }, two_, three]]) assert.equal(put(wrong), null);
  assert.equal(put([one, one, two_, three]).file.size, bytes.length, 'a new start is fine');
  assert.equal(put([{ no: 0, of: 1, data: 'AAAA', mime: 'image/svg+xml' }]).file.type, 'application/octet-stream');
  assert.equal(await sendParcel(new Blob([]), {}, { send: () => true }), false);
  assert.equal(await sendParcel(new Blob([bytes]), {}, { send: ({ no }) => no < 1 }), false, 'the other side is gone');

  // Through Use, both ways and mixed with other messages.
  const t = two({ drivers: { camera: io => ({ act: async order => { t.orders.push(['camera', order]); if (order.photo) await io.hand(new Blob([bytes], { type: 'image/png' }), { photo: true }); } }) } });
  const use = t.a.ask(t.toA, 'camera'), got = [];
  await settle();
  use.addEventListener('data', e => got.push(e.detail));
  use.act({ photo: true });
  assert.equal(await use.hand(new Blob(['hello'], { type: 'image/webp' }), { show: 1 }), true);
  await settle();
  await settle();
  assert.equal(got[0].photo, true);
  assert.equal(got[0].file.size, bytes.length);
  assert.equal(t.orders[1][1].show, 1);
  assert.equal(await t.orders[1][1].file.text(), 'hello');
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
  const again = t.a.ask(t.toA, 'camera');
  await settle();
  assert.equal(t.questions.length, 2, 'that wasn\'t a no');
  again.end();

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

test('parts: what a device has, by its browser', async () => {
  const browser = (userAgent, more = {}) => ({
    navigator: { userAgent, maxTouchPoints: 0, geolocation: {}, mediaDevices: { getUserMedia() {}, getSupportedConstraints: () => ({ torch: true }) }, vibrate() {}, ...more },
    DeviceOrientationEvent: class {},
  });
  const pixel = { ...browser('Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Mobile Safari/537.36', { userAgentData: { mobile: true } }), NDEFReader: class {} };
  assert.deepEqual(partsHere(pixel), Object.keys(PARTS));
  const iphone = browser('Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1', { vibrate: undefined });
  assert.deepEqual(partsHere(iphone), ['camera', 'microphone', 'speaker', 'screen', 'flashlight', 'motion', 'location', 'scanner', 'report']);
  // It has the functions, but no light, no motor and no gyroscope.
  const laptop = browser('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36', { userAgentData: { mobile: false } });
  assert.deepEqual(partsHere(laptop), ['camera', 'microphone', 'speaker', 'screen', 'location', 'scanner', 'report']);
  // Some computers have no camera, or not even a microphone.
  const found = async (...kinds) => { laptop.navigator.mediaDevices.enumerateDevices = async () => kinds.map(kind => ({ kind, label: '' })); return partsFound(laptop); };
  assert.deepEqual(await found('audioinput', 'videoinput', 'audiooutput'), partsHere(laptop));
  assert.deepEqual(await found('audioinput', 'audiooutput'), ['microphone', 'speaker', 'screen', 'location', 'report']);
  assert.deepEqual(await found('audiooutput'), ['speaker', 'screen', 'location', 'report']);
  assert.deepEqual(await found(), partsHere(laptop), 'that browser won\'t tell');
  // Over plain http there are no cameras, sensors or positions.
  assert.deepEqual(partsHere({ navigator: { userAgent: 'Mozilla/5.0 (iPhone)', maxTouchPoints: 5 } }), ['speaker', 'screen', 'report']);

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

test('media: a picture starts sharp, whatever the codec', () => {
  const sdp = ['v=0', 'm=audio 9 UDP/TLS/RTP/SAVPF 111', 'a=rtpmap:111 opus/48000/2', 'a=fmtp:111 minptime=10', 'm=video 9 UDP/TLS/RTP/SAVPF 96 97 108', 'a=rtpmap:96 VP8/90000', 'a=rtcp-fb:96 nack',
    'a=rtpmap:97 rtx/90000', 'a=fmtp:97 apt=96', 'a=rtpmap:108 H264/90000', 'a=fmtp:108 packetization-mode=1;profile-level-id=42e01f', ''].join('\r\n');
  const lines = startSharp(sdp).split('\r\n');
  assert.deepEqual(lines.filter(l => l.startsWith('a=fmtp')), [
    'a=fmtp:111 minptime=10', 'a=fmtp:96 x-google-start-bitrate=4000', 'a=fmtp:97 apt=96', 'a=fmtp:108 packetization-mode=1;profile-level-id=42e01f;x-google-start-bitrate=4000',
  ]);
  assert.equal(lines.filter(l => !l.includes('x-google')).length, sdp.split('\r\n').length - 1, 'nothing else changes');
  const sound = sdp.slice(0, sdp.indexOf('m=video'));
  assert.equal(startSharp(sound), sound);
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
