// Calls: it rings there, someone answers, and they see and hear each other. Among several, too. The phones are contexts of
// one headless Chrome, with its make-believe camera (green, with something that moves) and microphone (a beep every so often).

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { BROWSERS, enter, hears, launchBrowser, leaveRoom, openApp, phone, startServer } from './helpers.mjs';

let server, browser;
before(async () => { server = await startServer(); browser = await launchBrowser(); });
after(async () => { await browser?.close(); await server?.close(); });

const waitFor = (d, fn, arg, timeout = 10000) => d.page.waitForFunction(fn, { timeout, polling: 50 }, arg);
const text = (d, selector) => d.page.$eval(selector, el => el.textContent.trim());

// What plays without being on screen can't be found from outside, so keep hold of it.
const withVoices = as => async page => {
  await as(page);
  await page.evaluateOnNewDocument(() => {
    window.pcs = { push() {} };  // keeping hold of hundreds of closed connections leaves no room for new ones
    window.voices = [];
    window.Audio = class extends Audio { constructor(...args) { super(...args); voices.push(this); } };
    // How loud the call is here within the next moment.
    window.callLoud = async (ms = 1500) => {
      const context = window.listening ??= new AudioContext(), ears = voices.filter(v => !v.paused && v.srcObject).map(v => {
        const ear = context.createAnalyser();
        context.createMediaStreamSource(v.srcObject).connect(ear);
        return ear;
      });
      let most = 0;
      for (const t0 = Date.now(); Date.now() - t0 < ms; await new Promise(r => setTimeout(r, 20))) {
        for (const ear of ears) { const samples = new Float32Array(ear.fftSize); ear.getFloatTimeDomainData(samples); most = Math.max(most, ...samples.map(Math.abs)); }
      }
      return most;
    };
  });
};
const open = model => openApp(browser, server.url, { as: withVoices(phone({ model })), viewport: { width: 390, height: 780, isMobile: true, hasTouch: true } });

async function connect(a, b) {
  await waitFor(a, () => pair2peer.code?.length);
  await b.page.evaluate(code => pair2peer.accept(code), await a.page.evaluate(() => Array.from(pair2peer.code)));
}
const knows = (d, count) => waitFor(d, n => pair2peer.members.length === n && pair2peer.members.every(m => m.has.length), count, 20000);
async function pair() {
  const [a, b] = [await open('Pixel 9'), await open('SM-S921B')];
  await connect(a, b);
  for (const d of [a, b]) await knows(d, 1);
  return [a, b];
}
const leave = (...all) => Promise.all(all.map(d => d.context.close()));

const press = (d, label) => d.page.evaluate(label => {
  const button = [...document.querySelectorAll('button')].find(b => b.offsetParent && !b.disabled && [b.textContent, b.getAttribute('aria-label')].includes(label));
  if (!button) throw new Error(`There is no button "${label}"`);
  button.click();
}, label);
async function call(d, how = 'Video call', room = null) {
  await enter(d, 'call', room);
  await press(d, how);
}
async function answer(d, which = 'yes') {
  await d.page.waitForSelector(`#ringing[open] #ringing-${which}:not([disabled])`);
  await d.page.click(`#ringing-${which}`);
}
// They see a picture of this one, and it moves.
const sees = async (d, name) => {
  const at = name => { const tile = [...document.querySelectorAll('.call-tile:not(.mine)')].find(t => t.textContent.includes(name)); return tile && !tile.matches('[data-dark]') && tile.querySelector('video').videoWidth ? tile.querySelector('video').getVideoPlaybackQuality().totalVideoFrames : null; };
  await waitFor(d, at, name);
  const before = await d.page.evaluate(at, name);
  await d.page.waitForFunction((at, name, before) => new Function(`return (${at})(...arguments)`)(name) > before + 5, { timeout: 10000 }, String(at), name, before);
};
const loud = (d, ms) => d.page.evaluate(ms => callLoud(ms), ms);
// What was on its way may still come.
const silent = async d => { for (let i = 0; await loud(d, 1000) > 0.005; i++) assert.ok(i < 5, 'there is still something to hear'); };
const live = d => d.page.evaluate(() => tracks.filter(t => t.readyState === 'live').map(t => t.kind).sort());
const over = d => waitFor(d, () => pair2peer.call === null);

test('it rings, they answer, and see and hear each other', async () => {
  const [a, b] = await pair();
  await enter(a, 'call');
  assert.equal(await text(a, '.call-text'), 'Call the Samsung phone?');
  assert.deepEqual(await live(a), [], 'nothing is on before somebody wants it');
  await press(a, 'Video call');
  await waitFor(a, () => document.querySelector('.call-head').textContent === 'Calling the Samsung phone…');
  await b.page.waitForSelector('#ringing[open]');
  assert.equal(await text(b, '#ringing-title'), 'The Pixel 9 is calling');
  assert.equal(await text(b, '#ringing-yes'), 'Answer with video');
  assert.deepEqual(await live(b), [], 'and neither here');
  await b.page.click('#ringing-yes');
  assert.ok(await b.page.$('#ringing[open]'), 'a tap that comes too soon doesn\'t count');
  await answer(b);
  await waitFor(b, () => pair2peer.screens.at(-1) === 'call');
  await Promise.all([sees(a, 'Samsung phone'), sees(b, 'Pixel 9')]);
  for (const d of [a, b]) assert.ok(await loud(d) > 0.02, 'they hear the beeps');
  for (const d of [a, b]) assert.match(await text(d, '.call-head'), /^0:\d\d$/);
  assert.deepEqual(await a.page.$$eval('.call-name', all => all.map(e => e.textContent)), ['Samsung phone', 'You']);

  // Without sound.
  await press(b, 'Microphone');
  await waitFor(a, () => pair2peer.call.members[0].audio === false);
  await silent(a);
  await press(b, 'Microphone');
  await waitFor(a, () => pair2peer.call.members[0].audio);
  assert.ok(await loud(a) > 0.02, 'and then there is again');

  // Without a picture. The camera is really off then.
  await press(b, 'Camera');
  await waitFor(a, () => document.querySelector('.call-tile:not(.mine)').matches('[data-dark]'));
  assert.deepEqual(await live(b), ['audio']);
  await press(b, 'Camera');
  await sees(a, 'Samsung phone');
  const before = await b.page.evaluate(() => tracks.length);
  await press(b, 'Other camera');
  await waitFor(b, before => tracks.length === before + 1 && tracks.filter(t => t.readyState === 'live').length === 2, before);
  await sees(a, 'Samsung phone');

  // It goes on while they do something else.
  await a.page.click('#screen-back');
  await waitFor(a, () => !document.querySelector('#calling').hidden);
  assert.match(await text(a, '#calling'), /^In a call with the Samsung phone/);
  assert.ok(await loud(a) > 0.02, 'still to be heard');
  await sees(b, 'Pixel 9');
  await press(a, 'Open');
  await waitFor(a, () => pair2peer.screens.at(-1) === 'call' && document.querySelector('#calling').hidden);
  await sees(a, 'Samsung phone');
  await leaveRoom(a);
  await press(a, 'Hang up');
  await Promise.all([over(a), waitFor(b, () => pair2peer.call.members.length === 0)]);
  assert.deepEqual(await live(a), [], 'nothing stays on');
  await press(b, 'Hang up');
  await over(b);
  assert.deepEqual(await live(b), []);
  assert.deepEqual([...a.errors, ...b.errors], []);
  await leave(a, b);
});

test('not now, missed, voice only, and no microphone', async () => {
  const [a, b] = await pair();
  // This one is about to scan someone else's code when it rings. Many phones run only one camera at a time.
  await press(b, 'Turn on the camera');
  await waitFor(b, () => document.querySelector('#view-pair video')?.videoWidth > 0);
  await b.page.evaluate(() => {
    const { getUserMedia } = MediaDevices.prototype;
    window.atOnce = [];
    MediaDevices.prototype.getUserMedia = function (wanted) { atOnce.push(tracks.filter(t => t.kind === 'video' && t.readyState === 'live').length); return getUserMedia.call(this, wanted); };
  });
  await call(a);
  await answer(b);
  await sees(a, 'Samsung phone');
  assert.deepEqual(await b.page.evaluate(() => atOnce), [0]);
  await Promise.all([press(a, 'Hang up'), press(b, 'Hang up')]);
  await Promise.all([over(a), over(b)]);
  await leaveRoom(b);

  await press(a, 'Video call');
  await answer(b, 'no');
  await waitFor(a, () => document.querySelector('.call-head').textContent === 'The Samsung phone can\'t talk right now');
  assert.equal(await b.page.$('#ringing[open]'), null);
  await press(a, 'Hang up');
  await over(a);
  assert.ok(!(await b.page.evaluate(() => pair2peer.rooms[0].said.join())).includes('Missed'), 'they didn\'t miss it');
  assert.equal(await b.page.evaluate(() => pair2peer.rooms[0].unread.call ?? 0), 0);

  await press(a, 'Voice only');
  await b.page.waitForSelector('#ringing[open]');
  await press(a, 'Hang up');
  await waitFor(b, () => !document.querySelector('#ringing').open);
  await hears(b, 'Missed a call from the Pixel 9');
  assert.match(await text(b, '#devices'), /Missed call, \d/);

  await press(a, 'Voice only');
  await b.page.waitForSelector('#ringing[open]');
  assert.equal(await text(b, '#ringing-yes'), 'Answer');
  await answer(b);
  await waitFor(b, () => pair2peer.call?.members[0]?.here);
  await waitFor(a, () => pair2peer.call?.members[0]?.here);
  for (const d of [a, b]) {
    assert.deepEqual(await live(d), ['audio'], 'no camera');
    assert.ok(await d.page.$('.call-tile:not(.mine)[data-dark]'));
    assert.ok(await loud(d) > 0.02);
  }
  await press(a, 'Camera');      // now they want to show something
  await sees(b, 'Pixel 9');

  await Promise.all([press(a, 'Hang up'), press(b, 'Hang up')]);
  await Promise.all([over(a), over(b)]);
  await a.page.evaluate(() => { MediaDevices.prototype.getUserMedia = () => Promise.reject(new DOMException('no', 'NotAllowedError')); });
  await press(a, 'Video call');
  await waitFor(a, () => document.querySelector('.call .notice:not([hidden])')?.textContent.startsWith('The browser doesn\'t let this page use the microphone'));
  assert.equal(await b.page.$('#ringing[open]'), null, 'nobody was called');
  assert.deepEqual([...a.errors, ...b.errors], []);
  await leave(a, b);
});

test('an iPhone rings, too, although nobody has tapped anything for that', async () => {
  const iphone = async page => {
    await BROWSERS.iphone(page);
    await page.evaluateOnNewDocument(() => {
      Object.defineProperty(navigator, 'audioSession', { value: { type: 'auto' } });
      window.AudioContext = class extends AudioContext { constructor(...args) { super(...args); window.sound = this; window.inTap = navigator.userActivation.isActive; } };
    });
  };
  const a = await open('Pixel 9'), b = await openApp(browser, server.url, { as: iphone, viewport: { width: 390, height: 780, isMobile: true, hasTouch: true } });
  assert.equal(await b.page.evaluate(() => !!window.sound), false);
  await connect(a, b);
  for (const d of [a, b]) await knows(d, 1);
  await b.page.click('#open-settings');
  await b.page.keyboard.press('Escape');
  assert.deepEqual(await b.page.evaluate(() => [sound.state, inTap]), ['running', true]);
  await call(a);
  await b.page.waitForSelector('#ringing[open]');
  await leave(a, b);
});

test('devices in the same room: when it squeals, the sound goes off', async () => {
  const [a, b] = await pair();
  await b.page.evaluate(() => {
    const { getUserMedia } = navigator.mediaDevices;
    navigator.mediaDevices.getUserMedia = async wanted => {
      const stream = await getUserMedia.call(navigator.mediaDevices, wanted), context = new AudioContext(), howl = context.createOscillator(), out = context.createMediaStreamDestination();
      howl.frequency.value = 2600;
      howl.connect(out);
      howl.start();
      window.howl = howl;
      return new MediaStream([...out.stream.getAudioTracks(), ...stream.getVideoTracks()]);
    };
  });
  await call(a);
  await answer(b);
  await waitFor(a, () => document.querySelector('.call-on .notice:not([hidden])')?.textContent.startsWith('It squealed'));
  assert.ok(await a.page.evaluate(() => voices.every(v => v.muted)));
  assert.equal(await b.page.$('.call-on .notice:not([hidden])'), null, 'only where it can be heard');
  await sees(a, 'Samsung phone');
  await b.page.evaluate(() => howl.stop());
  await press(a, 'Turn it on');
  await waitFor(a, () => document.querySelector('.call-on .notice').hidden && voices.every(v => !v.muted));
  assert.deepEqual([...a.errors, ...b.errors], []);
  await leave(a, b);
});

test('a computer shows its screen', async () => {
  const a = await open('Pixel 9'), pc = await openApp(browser, server.url, { viewport: { width: 1100, height: 700 } });
  await connect(a, pc);
  for (const d of [a, pc]) await knows(d, 1);
  await call(a);
  await answer(pc);
  await sees(a, 'computer');
  assert.equal(await pc.page.$('[aria-label="Other camera"]'), null);
  assert.equal(await a.page.$('[aria-label="Show the screen"]'), null);
  const what = () => pc.page.evaluate(() => document.querySelector('.call-tile.mine video').srcObject.getVideoTracks().map(t => t.label.split(':')[0]));
  await press(pc, 'Show the screen');
  await waitFor(a, () => pair2peer.call.members[0].screen && document.querySelector('.call-tile:not(.mine)').matches('[data-whole]'));
  assert.deepEqual(await what(), ['screen']);
  await sees(a, 'computer');
  await press(pc, 'Camera');
  await waitFor(a, () => pair2peer.call.members[0].video && !pair2peer.call.members[0].screen && !document.querySelector('.call-tile:not(.mine)').matches('[data-whole]'));
  assert.deepEqual(await what(), ['fake_device_0']);
  await sees(a, 'computer');
  assert.deepEqual([...a.errors, ...pc.errors], []);
  await leave(a, pc);
});

test('three in a call: one joins later, one is gone, and one comes back', async () => {
  const [a, b] = await pair(), c = await open('moto g84 5G');
  await connect(a, c);
  for (const d of [a, b, c]) await knows(d, 2);
  await call(a, 'Video call', 'Everyone');
  await b.page.waitForSelector('#ringing[open]');
  assert.equal(await text(b, '#ringing-title'), 'The Pixel 9 is calling everyone');
  await answer(b);
  await answer(c, 'no');
  await Promise.all([sees(a, 'Samsung phone'), sees(b, 'Pixel 9')]);

  await enter(c, 'call', 'Everyone');
  assert.match(await text(c, '.call-text'), /^The (Pixel 9 and the Samsung phone|Samsung phone and the Pixel 9) are in a call$/);
  await press(c, 'Join with video');
  await Promise.all([sees(a, 'moto g84 5G'), sees(b, 'moto g84 5G'), sees(c, 'Pixel 9'), sees(c, 'Samsung phone')]);
  await Promise.all([sees(a, 'Samsung phone'), sees(b, 'Pixel 9')]);

  await b.context.close();
  for (const d of [a, c]) await waitFor(d, () => pair2peer.call.members.length === 1);
  await Promise.all([sees(a, 'moto g84 5G'), sees(c, 'Pixel 9')]);

  await c.page.reload();
  await waitFor(a, () => !pair2peer.call.members.length);
  await answer(c);
  await Promise.all([sees(a, 'moto g84 5G'), sees(c, 'Pixel 9')]);
  assert.deepEqual([...a.errors, ...c.errors], []);
  await leave(a, c);
});
