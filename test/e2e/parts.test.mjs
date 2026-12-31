// Using the other phone's camera and the like, from its page on: someone asks, someone allows it, it works, and
// it's over when either wants that. The phones are two contexts of one headless Chrome, with its make-believe camera
// (green, with a clock) and microphone (a beep every half second), and stand-ins for what it hasn't got.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { disconnect, enter, leaveRoom, startServer, launchBrowser, openApp, phone, sleep } from './helpers.mjs';
import { qrPixels } from '../../src/qr/render.js';

const ALL = ['camera', 'microphone', 'speaker', 'screen', 'flashlight', 'vibration', 'motion', 'location', 'scanner', 'nfc'];
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p2p-parts-'));
let server, browser;
before(async () => { server = await startServer(); browser = await launchBrowser(); });
after(async () => { await browser?.close(); await server?.close(); fs.rmSync(dir, { recursive: true, force: true }); });

const waitFor = (d, fn, arg, timeout = 10000) => d.page.waitForFunction(fn, { timeout, polling: 50 }, arg);
const text = (d, selector) => d.page.$eval(selector, el => el.textContent.trim());
// What it says while someone has to allow it. That takes a moment, since they tell each other how far they are.
const asks = (d, words) => waitFor(d, words => document.querySelector('.asking')?.textContent.includes(words), words);
const lending = d => d.page.evaluate(() => pair2peer.lending);
const loud = (d, ms = 1200) => d.page.evaluate(ms => window.loud(ms), ms);
const did = d => d.page.evaluate(() => did.filter(what => !/^vibrate (40|60)/.test(what)));   // not what the app does by itself

async function open(as = phone(), where = browser) {
  const d = await openApp(where, server.url, { as, viewport: { width: 390, height: 780, isMobile: true, hasTouch: true } });
  await d.context.overridePermissions(server.url, ['geolocation', 'clipboard-read', 'clipboard-write', 'accelerometer', 'gyroscope', 'magnetometer', 'camera', 'microphone']);
  return d;
}

async function connect(a, b) {
  await waitFor(a, () => pair2peer.phase === 'offering' && pair2peer.code?.length > 0);       // after a goodbye the next one takes a moment
  await b.page.evaluate(code => pair2peer.accept(code), await a.page.evaluate(() => Array.from(pair2peer.code)));
  for (const d of [a, b]) await waitFor(d, () => pair2peer.connected && pair2peer.members[0].has.length > 0, null, 20000);
  // The app lets a question stand for a moment before a tap counts, so nobody allows something by accident.
  for (const d of [a, b]) d.allow = async () => {
    await d.page.waitForSelector('#lend[open] #lend-yes:not([disabled])');
    await d.page.click('#lend-yes');
  };
}

async function pair(first = phone(), second = phone({ model: 'SM-S921B' })) {
  const [a, b] = [await open(first), await open(second)];
  await connect(a, b);
  return [a, b];
}
const leave = (...all) => Promise.all(all.map(d => d.context.close()));

const start = async (d, part) => { await enter(d, 'parts'); await d.page.click(`#parts [data-app="${part}"]`); };
const atParts = d => waitFor(d, () => pair2peer.screens.at(-1) === 'parts');
async function use(b, a, part) {
  await start(b, part);
  await a.allow();
  await b.page.waitForSelector(`.app-${part}`);
}
async function home(d) {
  await d.page.goBack();       // the phone's Back button
  await atParts(d);
}

test('each phone shows what the other one has', async () => {
  const [a, b] = await pair();
  const tiles = async d => { await enter(d, 'parts'); return d.page.$$eval('.tile', all => all.map(el => el.dataset.app)); };
  assert.equal(await text(a, '#devices strong'), 'Samsung phone');
  assert.equal(await text(b, '#devices strong'), 'Pixel 9');
  assert.deepEqual(await tiles(a), ALL);
  assert.deepEqual(await tiles(b), ALL);
  await leave(a, b);

  const [computer, mine] = await pair(null, phone());
  assert.deepEqual(await tiles(mine), ['camera', 'microphone', 'speaker', 'screen', 'location', 'scanner'], 'a computer has less');
  await start(mine, 'camera');
  await computer.page.waitForSelector('#lend[open]');
  assert.match(await text(computer, '#lend-title'), /^Let the Pixel 9 use this computer's camera\?$/);
  await leave(computer, mine);
});

test('the camera: a live picture, its light, the other camera, a photo', async () => {
  const [a, b] = await pair();
  await start(b, 'camera');
  await a.page.waitForSelector('#lend[open]');
  await a.page.click('#lend-yes');
  assert.ok(await a.page.$('#lend[open]'), 'a tap that comes too soon doesn\'t count');
  assert.equal(await text(a, '#lend-title'), 'Let the Samsung phone use this phone\'s camera?');
  await asks(b, 'allow it on the Pixel 9');
  assert.equal(await a.page.evaluate(() => tracks.filter(t => t.readyState === 'live').length), 0, 'nothing runs before someone allows it');
  await a.allow();

  const green = () => { const v = document.querySelector('.app-camera video'); if (!v?.videoWidth) return false;
    const c = document.createElement('canvas').getContext('2d'); c.drawImage(v, 0, 0, 100, 100); const [r, g, b] = c.getImageData(30, 30, 1, 1).data; return g > 90 && r < 60 && b < 60; };
  await waitFor(b, green);
  assert.deepEqual(await lending(a), ['camera']);
  assert.match(await text(a, '#lending'), /The Samsung phone uses this phone's camera/);
  await waitFor(a, () => document.querySelector('#lending video').videoWidth > 0);

  await waitFor(b, () => !document.querySelector('[aria-label="Light"]').hidden);
  await b.page.click('[aria-label="Light"]');
  await waitFor(b, () => document.querySelector('[aria-label="Light"]').getAttribute('aria-pressed') === 'true');
  await b.page.click('[aria-label="Light"]');
  await waitFor(b, () => document.querySelector('[aria-label="Light"]').getAttribute('aria-pressed') === 'false');
  assert.deepEqual(await did(a), ['light on', 'light off']);

  await b.page.click('.app [aria-label="Switch camera"]');
  await waitFor(a, () => tracks.length >= 2 && tracks.filter(t => t.readyState === 'live').length === 1);
  await sleep(500);
  const before = await b.page.evaluate(() => document.querySelector('.app-camera video').getVideoPlaybackQuality().totalVideoFrames);
  await waitFor(b, n => document.querySelector('.app-camera video').getVideoPlaybackQuality().totalVideoFrames > n + 5, before);

  // Taken over there, by the camera itself if it can, else from its video before that is squeezed through the air.
  // (The make-believe camera has photos no larger than its video, but tells them apart by the format.)
  await b.page.evaluate(() => { navigator.canShare = () => true; navigator.share = async ({ files: [file] }) => { window.shared = `${file.name} ${file.type}`; }; });
  await a.page.evaluate(() => { const { takePhoto } = ImageCapture.prototype; ImageCapture.prototype.takePhoto = function (how) { did.push(`photo ${JSON.stringify(how)}`); return takePhoto.call(this, how); }; });
  for (const [kind, before] of [['png', () => {}], ['jpg', () => { ImageCapture.prototype.takePhoto = () => Promise.reject(new DOMException('it would rather not', 'UnknownError')); }]]) {
    await a.page.evaluate(before);
    await b.page.waitForSelector('[aria-label="Take a photo"]:not([disabled])');
    await b.page.click('[aria-label="Take a photo"]');
    await waitFor(b, () => document.querySelector('.photo[open] img')?.naturalWidth);
    const shown = await b.page.$eval('.photo', photo => { const img = photo.querySelector('img'), save = photo.querySelector('a'); return [save.download, save.href === img.src, img.naturalWidth, img.naturalHeight]; });
    assert.match(shown[0], new RegExp(`^photo-\\d{14}\\.${kind}$`));
    assert.deepEqual(shown.slice(1), [true, 1280, 720]);
    await b.page.click('.photo .keys button');
    assert.equal(await b.page.evaluate(() => window.shared), `${shown[0]} image/${kind === 'jpg' ? 'jpeg' : kind}`);
    if (kind === 'png') await b.page.click('[aria-label="Back to the camera"]'); else await b.page.keyboard.press('Escape');   // like the phone's Back button
    await waitFor(b, () => !document.querySelector('.photo') && document.querySelector('.app-camera'));
  }
  assert.equal((await did(a)).at(-1), 'photo {"imageWidth":1920,"imageHeight":1080}', 'as large as that camera can');

  await home(b);
  await waitFor(a, () => !pair2peer.lending.length && document.querySelector('#lending').hidden);
  assert.equal(await a.page.evaluate(() => tracks.filter(t => t.readyState === 'live').length), 0, 'the camera is off again');
  assert.deepEqual([...a.errors, ...b.errors], []);
  await leave(a, b);
});

test('the microphone: shown first, heard only when asked for', async () => {
  const [a, b] = await pair();
  await use(b, a, 'microphone');
  const height = () => Math.max(...[...document.querySelectorAll('.wave i')].map(i => Number(/scaleY\((.+)\)/.exec(i.style.transform)?.[1] ?? 0)));
  await waitFor(b, `(${height})() > 0.4`);
  assert.equal(await text(b, '.app .wide'), 'Listen');
  assert.equal(await loud(b), 0);
  await b.page.click('.app .wide');
  assert.equal(await text(b, '.app .wide'), 'Stop listening');
  assert.ok(await loud(b) > 0.1);
  await b.page.click('.app .wide');
  await sleep(100);
  assert.equal(await loud(b), 0);
  await home(b);

  // Phones too close together: it hears itself, and that gets louder and louder.
  await a.page.evaluate(() => { navigator.mediaDevices.getUserMedia = async () => {
    const ctx = new AudioContext(), howl = ctx.createOscillator(), out = ctx.createMediaStreamDestination();
    howl.frequency.value = 2600;
    howl.connect(out);
    howl.start();
    return out.stream;
  }; });
  await start(b, 'microphone');
  await b.page.waitForSelector('.app .wide:not([disabled])');
  await b.page.click('.app .wide');
  await waitFor(b, () => /It squealed, so the sound is off/.test(document.querySelector('.app .hint').textContent), null, 4000);
  assert.equal(await text(b, '.app .wide'), 'Listen');
  await sleep(100);
  assert.equal(await loud(b, 300), 0);
  await leave(a, b);
});

test('the speaker: words, talking, and a file', async () => {
  const [a, b] = await pair();
  await use(b, a, 'speaker');
  await b.page.type('.app input:not([type=file])', 'Dinner is ready');
  await b.page.keyboard.press('Enter');
  await waitFor(a, () => did.includes('say Dinner is ready (en-US)'));

  assert.equal(await loud(a), 0);
  const box = await (await b.page.$('.app .hold')).boundingBox();
  await b.page.mouse.move(box.x + 50, box.y + 50);
  await b.page.mouse.down();
  await waitFor(b, () => /They hear you|Now hold it down/.test(document.querySelector('.app .hint').textContent));
  if (/Now/.test(await text(b, '.app .hint'))) {   // it took long, so it might have been a person allowing it
    await b.page.mouse.up();
    await b.page.mouse.down();
  }
  await waitFor(b, () => /They hear you at the Pixel 9/.test(document.querySelector('.app .hint').textContent));
  await sleep(1500);
  assert.ok(await loud(a) > 0.1, 'they hear me while I hold it');
  await b.page.mouse.up();
  await sleep(700);
  assert.ok(await loud(a) < 0.01, 'and not when I let go');

  // A second of a tone.
  const wav = Buffer.alloc(44 + 16000), rate = 8000;
  wav.write('RIFF', 0); wav.writeUInt32LE(36 + 16000, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(rate, 24); wav.writeUInt32LE(rate * 2, 28);
  wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(16000, 40);
  for (let i = 0; i < 8000; i++) wav.writeInt16LE(Math.round(12000 * Math.sin(i * 2 * Math.PI * 440 / rate)), 44 + 2 * i);
  fs.writeFileSync(path.join(dir, 'tone.wav'), wav);
  await (await b.page.$('.app input[type=file]')).uploadFile(path.join(dir, 'tone.wav'));
  await waitFor(b, () => /Playing tone\.wav/.test(document.querySelector('.app .hint').textContent));
  assert.ok(await loud(a) > 0.1, 'the file plays there');
  await waitFor(b, () => document.querySelector('.app .hint').textContent === '');

  await sleep(500);
  const [bell] = await b.page.$$('.app .keys button');
  await bell.click();
  assert.ok(await loud(a) > 0.3, 'it rings');
  assert.equal(await bell.evaluate(el => el.textContent), 'Stop ringing');
  await bell.click();
  await waitFor(b, () => document.querySelector('.app .keys button').textContent === 'Ring');
  assert.ok(await loud(a) < 0.01);
  assert.deepEqual([...a.errors, ...b.errors], []);
  await leave(a, b);
});

test('the screen: words, a colour and a picture, until whoever holds it stops that', async () => {
  const [a, b] = await pair();
  await use(b, a, 'screen');
  await b.page.type('.app input:not([type=file])', 'Dinner is ready');
  await b.page.keyboard.press('Enter');
  await waitFor(a, () => document.querySelector('.cover p')?.textContent === 'Dinner is ready' && !document.querySelector('.cover').hidden);
  const fits = await a.page.evaluate(() => { const p = document.querySelector('.cover p'); return [p.scrollWidth <= innerWidth && p.scrollHeight <= innerHeight, parseFloat(p.style.fontSize)]; });
  assert.ok(fits[0] && fits[1] > 60, `it fills the screen (${fits})`);
  await b.page.click('.app [data-color="#ffc83d"]');
  await waitFor(a, () => getComputedStyle(document.querySelector('.cover')).backgroundColor === 'rgb(255, 200, 61)');

  // A photo from a phone is far too big for one message.
  const photo = await b.page.evaluate(async () => {
    const c = Object.assign(document.createElement('canvas'), { width: 4000, height: 3000 }), pen = c.getContext('2d');
    for (let i = 0; i < 20000; i++) { pen.fillStyle = `hsl(${i * 7} 80% 50%)`; pen.fillRect(i * 37 % 4000, i * 53 % 3000, 60, 45); }
    return c.toDataURL('image/jpeg', 0.95).split(',')[1];
  });
  assert.ok(photo.length > 1e6);
  fs.writeFileSync(path.join(dir, 'photo.jpg'), Buffer.from(photo, 'base64'));
  await (await b.page.$('.app input[type=file]')).uploadFile(path.join(dir, 'photo.jpg'));
  await waitFor(a, () => document.querySelector('.cover img').naturalWidth === 2560 && !document.querySelector('.cover img').hidden, null, 20000);

  await a.page.click('.cover button');
  await waitFor(b, () => /They stopped it on the Pixel 9/.test(document.querySelector('.asking')?.textContent));
  assert.equal(await a.page.$('.cover'), null);
  await b.page.click('.asking button');
  await a.page.waitForSelector('#lend[open]');      // after Stop they are asked again
  assert.deepEqual([...a.errors, ...b.errors], []);
  await leave(a, b);
});

test('a phone as a screen for a computer', async () => {
  const [a, b] = await pair(phone(), null);
  await use(b, a, 'screen');
  const [mine] = await b.page.$$('.app .keys button:nth-of-type(2)');
  assert.equal(await mine.evaluate(el => el.textContent), 'My screen');
  const live = () => { const v = document.querySelector('.cover video'); return !v.hidden && !document.querySelector('.cover').hidden && v.videoWidth > 0; };
  for (let i = 0; i < 2; i++) {
    await mine.click();
    await waitFor(a, live);
    const at = await a.page.evaluate(() => document.querySelector('.cover video').currentTime);
    await waitFor(a, t => document.querySelector('.cover video').currentTime > t + 0.2, at);
    assert.equal(await mine.evaluate(el => el.textContent), 'Stop my screen');
    await mine.click();
    await waitFor(a, () => document.querySelector('.cover').hidden);
    assert.equal(await mine.evaluate(el => el.textContent), 'My screen');
  }
  assert.deepEqual([...a.errors, ...b.errors], []);
  await leave(a, b);
});

test('the flashlight and the vibration end with the app', async () => {
  const [a, b] = await pair();
  await use(b, a, 'flashlight');
  await b.page.click('.lamp');
  await waitFor(b, () => document.querySelector('.lamp').getAttribute('aria-pressed') === 'true');
  await b.page.click('.app .keys button');
  await waitFor(a, () => did.length > 12);
  await home(b);
  await waitFor(a, () => !pair2peer.lending.length);
  await sleep(300);
  const after = (await did(a)).length;
  await sleep(900);
  assert.equal((await did(a)).length, after, 'no more signals');
  assert.equal(await a.page.evaluate(() => tracks.filter(t => t.readyState === 'live').length), 0);

  await use(b, a, 'vibration');
  await a.page.evaluate(() => { did.length = 0; });
  const box = await (await b.page.$('.app .hold')).boundingBox();
  await b.page.mouse.move(box.x + 50, box.y + 50);
  await b.page.mouse.down();
  await waitFor(a, () => did.at(-1) === 'vibrate 3000');
  await b.page.mouse.up();
  await waitFor(a, () => did.at(-1) === 'vibrate 0');
  await b.page.click('.app .keys button');
  await waitFor(a, () => did.at(-1) === 'vibrate 120');
  await leave(a, b);
});

test('motion, location and tags', async () => {
  const [a, b] = await pair();
  await use(b, a, 'motion');
  const cdp = await a.page.createCDPSession();
  const turn = () => b.page.$eval('.twin', el => el.style.transform);
  await cdp.send('DeviceOrientation.setDeviceOrientationOverride', { alpha: 10, beta: 0, gamma: 0 });
  await waitFor(b, () => /rotateZ\(0deg\) rotateX\(0deg\) rotateY\(0deg\)/.test(document.querySelector('.twin').style.transform));
  await cdp.send('DeviceOrientation.setDeviceOrientationOverride', { alpha: 40, beta: 30, gamma: -20 });
  await waitFor(b, () => /rotateZ\(-30deg\) rotateX\(-30deg\) rotateY\(-20deg\)/.test(document.querySelector('.twin').style.transform)).catch(async () => assert.fail(await turn()));
  await home(b);

  await a.page.setGeolocation({ latitude: 37.9715, longitude: 23.7257, accuracy: 12 });
  await use(b, a, 'location');
  await waitFor(b, () => document.querySelector('.figures').textContent === '37.97150, 23.72570');
  assert.match(await text(b, '.app .hint'), /^Within 12 m/);
  assert.match(await b.page.$eval('.app a.button', el => el.href), /^https:\/\/www\.openstreetmap\.org\/\?mlat=37\.97150&mlon=23\.72570/);
  await home(b);

  await use(b, a, 'nfc');
  await a.page.evaluate(() => {
    const data = t => new DataView(new TextEncoder().encode(t).buffer);
    tags.dispatchEvent(Object.assign(new Event('reading'), { serialNumber: '04:a2', message: { records: [{ recordType: 'text', encoding: 'utf-8', data: data('Front door') }, { recordType: 'url', data: data('https://example.org/12') }] } }));
  });
  await waitFor(b, () => document.querySelector('.finds p')?.textContent === 'Front door\nhttps://example.org/12');
  await home(b);
  await waitFor(a, () => did.at(-1) === 'nfc off');
  assert.deepEqual([...a.errors, ...b.errors], []);
  await leave(a, b);
});

test('the scanner sends what a code says, not the picture', async () => {
  const says = 'https://example.org/menu?table=7';
  const W = 640, H = 480, img = qrPixels(new TextEncoder().encode(says), { scale: 8, pad: 4 }), Y = Buffer.alloc(W * H, 170);
  const ox = (W - img.width) >> 1, oy = (H - img.height) >> 1;
  for (let y = 0; y < img.height; y++) for (let x = 0; x < img.width; x++) Y[(oy + y) * W + ox + x] = img.data[(y * img.width + x) * 4];
  const frame = Buffer.concat([Buffer.from('FRAME\n'), Y, Buffer.alloc(W * H / 2, 128)]), file = path.join(dir, 'menu.y4m');
  fs.writeFileSync(file, Buffer.concat([Buffer.from(`YUV4MPEG2 W${W} H${H} F15:1 Ip A1:1 C420jpeg\n`), frame, frame]));
  const looking = await launchBrowser([`--use-file-for-fake-video-capture=${file}`]);
  try {
    const [a, b] = [await open(phone(), looking), await open()];
    await connect(a, b);
    await use(b, a, 'scanner');
    await waitFor(b, () => document.querySelector('.finds p')?.textContent === 'https://example.org/menu?table=7');
    assert.equal(await b.page.$eval('.finds a', el => el.href), says);
    await sleep(3500);
    assert.equal(await b.page.$$eval('.finds li', all => all.length), 1, 'once, although the camera keeps seeing it');
    assert.equal(await b.page.evaluate(() => pcs.filter(pc => pc.getReceivers().some(r => r.track.kind === 'video')).length), 0, 'no picture gets sent');
    await leave(a, b);
  } finally { await looking.close(); }
});

test('no is an answer, and after three of them nobody is asked for a while', async () => {
  const [a, b] = await pair();
  await start(b, 'location');
  for (let i = 0; i < 3; i++) {
    await a.page.waitForSelector('#lend[open]');
    await a.page.click('#lend-no');
    await waitFor(b, () => /They said “Not now” on the Pixel 9/.test(document.querySelector('.asking')?.textContent));
    await b.page.click('.asking button');
  }
  await sleep(500);
  assert.equal(await a.page.$('#lend[open]'), null);
  await asks(b, 'Not now');

  // The other way round it still goes. And allowed once is allowed until they disconnect.
  await start(a, 'vibration');
  await b.allow();
  await a.page.waitForSelector('.app-vibration');
  await home(a);
  await start(a, 'vibration');
  await a.page.waitForSelector('.app-vibration');
  assert.equal(await b.page.$('#lend[open]'), null);
  await leave(a, b);
});

test('everything at once, for as long as nobody presses Stop', async () => {
  const [a, b] = await pair();
  await start(b, 'vibration');
  await a.page.waitForSelector('#lend[open]');
  assert.equal(await a.page.$eval('#lend-all', el => el.checked), false);
  await a.page.click('#lend-all');
  await a.allow();
  await b.page.waitForSelector('.app-vibration');
  for (const part of ['camera', 'speaker', 'motion', 'location']) {
    await home(b);
    await waitFor(a, () => /The Samsung phone may use everything here/.test(document.querySelector('#lending').textContent));
    await start(b, part);
    await b.page.waitForSelector(`.app-${part}`);
    assert.equal(await a.page.$('#lend[open]'), null, `${part} without asking`);
  }
  // Only this way round.
  await start(a, 'vibration');
  await b.page.waitForSelector('#lend[open]');
  await b.page.click('#lend-no');

  await home(b);
  await a.page.click('#lending button');
  await waitFor(a, () => document.querySelector('#lending').hidden);
  await start(b, 'camera');
  await a.page.waitForSelector('#lend[open]');
  assert.equal(await a.page.$eval('#lend-all', el => el.checked), false, 'and it has to be chosen again');
  assert.deepEqual([...a.errors, ...b.errors], []);
  await leave(a, b);
});

test('an iPhone wants a tap for its motion sensors, so someone is asked even if everything is allowed', async () => {
  const iphone = async page => {
    await phone({ nfc: false })(page);
    await page.evaluateOnNewDocument(() => {
      let inTap = false, granted = false;
      addEventListener('click', () => { inTap = true; setTimeout(() => { inTap = false; }); }, true);
      DeviceOrientationEvent.requestPermission = async () => {
        if (!granted && !inTap) throw new DOMException('Requesting device orientation access requires a user gesture to prompt', 'NotAllowedError');
        granted = true;
        return 'granted';
      };
    });
  };
  const [a, b] = await pair(iphone);
  await start(b, 'vibration');
  await a.page.waitForSelector('#lend[open]');
  await a.page.click('#lend-all');
  await a.allow();
  await b.page.waitForSelector('.app-vibration');
  await home(b);
  await start(b, 'motion');
  await a.allow();
  await b.page.waitForSelector('.app-motion');
  await home(b);
  await start(b, 'motion');
  await b.page.waitForSelector('.app-motion');
  assert.equal(await a.page.$('#lend[open]'), null, 'once');
  await leave(a, b);
});

test('a question goes away with whoever asked, and everything ends with the connection', async () => {
  const [a, b] = await pair();
  await start(b, 'camera');
  await a.page.waitForSelector('#lend[open]');
  await home(b);
  await waitFor(a, () => !document.querySelector('#lend').open);

  // One question right after the other: the end of the first isn't an answer to the second.
  for (const part of ['vibration', 'location', 'microphone']) {
    await b.page.evaluate(p => document.querySelector(`#parts [data-app="${p}"]`).click(), part);
    await a.page.waitForSelector('#lend[open]');
    if (part === 'microphone') break;
    await b.page.evaluate(() => history.back());
    await atParts(b);
  }
  await waitFor(a, () => /microphone/.test(document.querySelector('#lend-title').textContent));
  await sleep(300);
  await asks(b, 'allow it on the Pixel 9');
  await a.allow();
  await b.page.waitForSelector('.app-microphone');
  await home(b);

  await use(b, a, 'camera');
  await waitFor(b, () => document.querySelector('.app-camera video')?.videoWidth > 0);
  await disconnect(a);
  for (const d of [a, b]) await waitFor(d, () => !pair2peer.connected && !document.querySelector('#view-pair').hidden && document.querySelector('#lending').hidden);
  assert.equal(await b.page.$('.app'), null);
  await sleep(300);
  assert.equal(await b.page.evaluate(() => history.state), null, 'and Back has nothing to close any more');

  await connect(a, b);         // a new connection starts from nothing
  await start(b, 'camera');
  await a.page.waitForSelector('#lend[open]');
  assert.deepEqual([...a.errors, ...b.errors], []);
  await leave(a, b);
});

test('the other side hears why nothing happens', async () => {
  const [a, b] = await pair(phone({ light: false }));
  await use(b, a, 'flashlight').catch(() => {});
  await waitFor(b, () => /That phone has no flashlight/.test(document.querySelector('.asking')?.textContent));
  await home(b);

  await a.page.evaluate(() => { navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('no', 'NotAllowedError')); });
  await start(b, 'camera');
  await a.allow();
  await waitFor(b, () => /The browser on the Pixel 9 doesn't let this page use it/.test(document.querySelector('.asking')?.textContent));
  await home(b);

  // Their phone goes to sleep.
  await use(b, a, 'vibration');
  const hide = hidden => a.page.evaluate(h => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: h });
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: h ? 'hidden' : 'visible' });
    document.dispatchEvent(new Event('visibilitychange'));
  }, hidden);
  await hide(true);
  await waitFor(b, () => /The Pixel 9 is asleep/.test([...document.querySelectorAll('#screen-body .notice')].find(n => !n.hidden)?.textContent));
  await hide(false);
  await waitFor(b, () => [...document.querySelectorAll('#screen-body .notice')].every(n => n.hidden));
  await leave(a, b);
});

test('the report of the other phone comes along with ours, once someone allows it there', async () => {
  const [a, b] = await pair();
  await a.page.evaluate(() => console.warn('a clue on the other phone'));
  await b.page.click('#open-settings');
  await b.page.click('#open-report');
  await a.page.waitForSelector('#lend[open]');
  assert.equal(await text(a, '#lend-title'), 'Let the Samsung phone have this phone\'s test report?');
  await waitFor(b, () => /^Pixel 9: someone has to allow it there/.test(document.querySelector('#report-others').textContent.trim()));
  await a.page.click('#lend-no');
  await waitFor(b, () => /they said “Not now” there/.test(document.querySelector('#report-others').textContent));
  assert.match(await b.page.evaluate(() => pair2peer.report.text), /= Pixel 9 =+\s+No report: they said “Not now” there/);

  await b.page.click('#report-others button');
  await a.allow();
  await waitFor(b, () => /testing itself, step \d+ of 10/.test(document.querySelector('#report-others').textContent), null, 20000);
  assert.equal(await a.page.$eval('#view-report', el => el.hidden), false, 'whoever holds it sees what it does');
  assert.match(await text(a, '#lending'), /The Samsung phone gets this phone's test report/);
  await waitFor(b, () => /its report is in here, too/.test(document.querySelector('#report-others').textContent), null, 90000);
  await waitFor(b, () => pair2peer.report.done, null, 60000);
  const [ours, theirs] = (await b.page.evaluate(() => pair2peer.report.text)).split('========== Pixel 9 ==========');
  assert.match(ours, /^pair2peer browser report[\s\S]*ok {3}Connection to itself[\s\S]*What happened before the test/);
  assert.match(theirs, /^\s+pair2peer browser report[\s\S]*ok {3}Connection to itself[\s\S]*What happened before the test[\s\S]*a clue on the other phone/);
  assert.match(await text(b, '#report-status'), /Copy or share it all at once/);

  // Both are where they were, and still connected.
  await waitFor(a, () => document.querySelector('#view-report').hidden && !document.querySelector('#devices').hidden && document.querySelector('#lending').hidden);
  await b.page.click('#report-back');
  await waitFor(b, () => !document.querySelector('#view-pair').hidden && !document.querySelector('#devices').hidden && document.querySelector('#report-others').hidden);
  assert.deepEqual([await a.page.evaluate(() => pair2peer.connected), await b.page.evaluate(() => pair2peer.connected)], [true, true]);
  await leave(a, b);
});
