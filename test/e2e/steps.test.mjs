// Pairing with two scans, and with fewer steps (one-scan.test.mjs has the default): a second phone that opens a code from its ordinary camera, remembered
// devices that need one scan in total, and a computer that serves the app without internet.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { disconnect, enter, said, startServer, launchBrowser, openApp, sleep, BROWSERS } from './helpers.mjs';

let server;
let browser;
before(async () => {
  server = await startServer();
  // phone.test stands for another address on the network: plain http, so no camera and no storage
  browser = await launchBrowser([], { names: ['MAP phone.test 127.0.0.1'] });
});
after(async () => { await browser?.close(); await server?.close(); });

const state = dev => dev.page.evaluate(() => ({ phase: pair2peer.phase, role: pair2peer.role, connected: pair2peer.connected, code: Array.from(pair2peer.code || []) }));
const accept = (dev, code) => dev.page.evaluate(c => pair2peer.accept(c), code);
const connected = (dev, timeout = 5000) => dev.page.waitForFunction(() => pair2peer.connected, { timeout });
const link = dev => dev.page.evaluate(() => { const u = new URL(pair2peer.link); return u.hash; });
const cameraOn = dev => dev.page.$eval('#camera', v => v.srcObject !== null);
const open = (query = '', opts) => openApp(browser, server.url + query, { twoScans: true, ...opts });
const close = (...devs) => Promise.all(devs.map(d => d.context.close()));

async function reload(dev) {
  await dev.page.goto('about:blank');
  await dev.page.goto(server.url, { waitUntil: 'load' });
  await dev.page.waitForFunction(() => window.pair2peer?.phase === 'offering', { timeout: 15000 });
}
async function faceToFace(a, b, timeout = 20000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    const [sa, sb] = await Promise.all([state(a), state(b)]);
    if (sa.connected && sb.connected) return Date.now() - t0;
    await Promise.all([accept(a, sb.code), accept(b, sa.code)]);
    await sleep(100);
  }
  throw new Error(`no connection: ${JSON.stringify([await state(a), await state(b)])}`);
}
async function remembered(a, b) {
  for (const d of [a, b]) await d.page.waitForFunction(() => pair2peer.peers.length > 0, { timeout: 5000 });
}
async function pairAndRemember() {
  const a = await open();
  const b = await open();
  await faceToFace(a, b);
  await remembered(a, b);
  await Promise.all([reload(a), reload(b)]);
  return [a, b];
}

for (const mode of ['chrome', 'iphone']) {
  test(`a phone that opens the link answers at once, without its camera (${mode})`, async () => {
    for (let round = 0; round < 4; round++) {
      const a = await open('', { as: BROWSERS[mode] });
      const b = await open(await link(a), { as: BROWSERS[mode] });
      const s = await state(b);
      assert.equal(s.phase, 'answered');
      assert.equal(await cameraOn(b), false);
      assert.equal(await b.page.evaluate(() => location.hash), '', 'the code is taken out of the address');
      assert.equal(await b.page.$eval('#camera-wrap', el => el.hidden), true);
      assert.equal(await accept(a, s.code), 'connecting');
      await Promise.all([connected(a), connected(b)]);
      assert.deepEqual([...a.errors, ...b.errors], []);
      await close(a, b);
    }
  });
}

test('after disconnecting, the phone that came in through a link still leaves its camera off until asked', async () => {
  const a = await open();
  const b = await open(await link(a));
  await accept(a, (await state(b)).code);
  await Promise.all([connected(a), connected(b)]);
  await disconnect(a);
  await b.page.waitForFunction(() => !pair2peer.connected && pair2peer.phase === 'offering', { timeout: 10000 });
  assert.equal(await cameraOn(b), false);
  await b.page.click('#use-camera');
  await b.page.waitForFunction(() => document.getElementById('camera').srcObject !== null, { timeout: 5000 });
  await close(a, b);
});

test('a link with a code that no longer works ends in a normal pairing', async () => {
  const a = await open();
  const stale = await link(a);
  const c = await open();
  await close(a);
  const b = await open(stale);
  assert.equal((await state(b)).phase, 'answered');
  await b.page.evaluate(h => { location.hash = h; }, await link(c));   // scans the live phone instead, same tab
  await b.page.waitForFunction(() => pair2peer.phase === 'answered' && location.hash === '', { timeout: 10000 });
  await sleep(300);
  await accept(c, (await state(b)).code);
  await Promise.all([connected(c), connected(b)]);
  const d = await open('#123');   // not a code at all
  assert.equal((await state(d)).phase, 'offering');
  await close(b, c, d);
});

test('over plain http the second phone still pairs, with two scans too, and is not remembered', async () => {
  const a = await open();
  const b = await openApp(browser, server.url.replace('localhost', 'phone.test') + await link(a), { twoScans: true });
  assert.equal(await b.page.evaluate(() => isSecureContext), false);
  await accept(a, (await state(b)).code);
  await Promise.all([connected(a), connected(b)]);
  await sleep(300);
  assert.deepEqual(await a.page.evaluate(() => pair2peer.peers), []);
  await Promise.all([a, b].map(d => enter(d)));
  const [one, other] = await Promise.all([a, b].map(d => d.page.waitForFunction(() => /^\w{3}-\w{3}$/.exec(document.querySelector('#check-code').textContent)?.[0]).then(h => h.jsonValue())));
  assert.equal(one, other, 'both show the same code to compare');
  await close(a, b);
});

test('where somebody has blocked all cookies two phones pair as well, and nobody is remembered', async () => {
  // Not even looking at any of these is allowed then: the first four in Chrome, the last one in Firefox.
  const as = page => page.evaluateOnNewDocument(() => {
    const denied = () => { throw new DOMException('Access is denied for this document.', 'SecurityError'); };
    for (const name of ['localStorage', 'sessionStorage', 'indexedDB', 'caches']) Object.defineProperty(window, name, { get: denied });
    window.BroadcastChannel = class { constructor() { denied(); } };
  });
  const a = await openApp(browser, server.url, { as }), b = await openApp(browser, server.url + await link(a), { as });
  await Promise.all([connected(a), connected(b)]);
  await sleep(300);
  assert.deepEqual(await Promise.all([a, b].map(d => d.page.evaluate(() => pair2peer.peers))), [[], []]);
  assert.deepEqual([...a.errors, ...b.errors], []);
  await close(a, b);
});

test('a browser that can\'t connect to anything says so, and what to do about it', async () => {
  for (const [mode, what] of [['chrome', /Open this page in Chrome, Firefox or Safari/], ['iphone', /Lockdown Mode.*page menu/]]) {
    const context = await browser.createBrowserContext(), page = await context.newPage(), errors = [];
    page.on('pageerror', err => errors.push(String(err)));
    await BROWSERS[mode]?.(page);
    await page.evaluateOnNewDocument(() => { delete window.RTCPeerConnection; });
    await page.goto(server.url);
    await page.waitForFunction(() => document.querySelector('#status').dataset.tone === 'warn', { timeout: 5000 });
    assert.match(await page.$eval('#status', el => el.textContent), what);
    assert.deepEqual(await page.$$eval('.your-half, .their-half, #cant-scan', all => all.map(el => el.checkVisibility())), [false, false, false], 'nothing that is no use');
    assert.deepEqual(errors, []);
    await context.close();
  }
});

test('remembered devices reconnect with one scan in total, by link', async () => {
  const [a, b] = await pairAndRemember();
  const hash = await link(a);
  await b.page.goto('about:blank');
  await b.page.goto(server.url + hash, { waitUntil: 'load' });
  const t0 = Date.now();
  await Promise.all([connected(a), connected(b)]);   // nobody scans b
  assert.ok(Date.now() - t0 < 3000, `took ${Date.now() - t0} ms`);
  assert.match(await said(a), /Connected again/);
  const codes = await Promise.all([a, b].map(d => d.page.waitForFunction(() => /^\w{3}-\w{3}$/.exec(document.querySelector('#devices small')?.textContent)?.[0]).then(h => h.jsonValue())));
  assert.equal(codes[0], codes[1]);
  await close(a, b);
});

test('remembered devices held face to face reconnect too, every time', async () => {
  const [a, b] = await pairAndRemember();
  for (let round = 0; round < 4; round++) {
    const ms = await faceToFace(a, b);
    assert.ok(ms < 5000, `took ${ms} ms`);
    await sleep(200);
    await Promise.all([reload(a), reload(b)]);
  }
  await close(a, b);
});

test('one side forgetting the other falls back to scanning, whichever side it is', async () => {
  const [a, b] = await pairAndRemember();
  for (const forgetful of [a, b, a, b]) {   // the fingerprint rule gives each a different role
    await forgetful.page.evaluate(() => document.querySelector('#peers button').click());
    await forgetful.page.waitForFunction(() => pair2peer.peers.length === 0);
    const ms = await faceToFace(a, b);
    assert.ok(ms < 5000, `took ${ms} ms`);
    await remembered(a, b);
    await sleep(200);
    await Promise.all([reload(a), reload(b)]);
  }
  await close(a, b);
});

test('a phone that remembers others pairs with a new one just the same', async () => {
  const [a, b] = await pairAndRemember();
  await close(b);
  for (let round = 0; round < 4; round++) {
    const c = await open();
    const ms = await faceToFace(a, c);
    assert.ok(ms < 6000, `took ${ms} ms`);
    await sleep(200);
    await close(c);
    await a.page.waitForFunction(() => pair2peer.phase === 'offering', { timeout: 20000 });
  }
  await close(a);
});

test('wrong guesses do not spoil the code for a new phone that is scanned much later', async () => {
  const [a, b] = await pairAndRemember();
  await close(b);
  const before = (await state(a)).code;
  const c = await open(await link(a));
  await sleep(20000);   // longer than Chrome takes to give up on the guesses
  assert.deepEqual((await state(a)).code, before);
  await accept(a, (await state(c)).code);
  await Promise.all([connected(a), connected(c)]);
  await close(a, c);
});

test('turning remembering off forgets everyone and changes the identity', async () => {
  const [a, b] = await pairAndRemember();
  const before = (await state(a)).code;
  await a.page.evaluate(() => document.getElementById('remember').click());
  await a.page.waitForFunction(c => pair2peer.phase === 'offering' && String(Array.from(pair2peer.code)) !== c, { timeout: 10000 }, String(before));
  assert.deepEqual(await a.page.evaluate(() => pair2peer.peers), []);
  await faceToFace(a, b);
  await sleep(300);
  assert.deepEqual(await a.page.evaluate(() => pair2peer.peers), []);
  await close(a, b);
});

test('codes can point at a computer on the network, after asking, until told to stop', async () => {
  const a = await open('?via=192.168.1.20:8080');
  const base = () => a.page.evaluate(() => pair2peer.link.split('#')[0]);
  assert.match(await base(), /LOCALHOST/);
  assert.equal(await a.page.$eval('#via', el => el.hidden), false);
  await a.page.click('#via-use');
  assert.equal(await base(), 'HTTP://192.168.1.20:8080/');
  await a.page.click('#via-stop');
  assert.match(await base(), /LOCALHOST/);
  const evil = await open('?via=example.com');
  assert.equal(await evil.page.$eval('#via', el => el.hidden), true);
  await close(a, evil);
});

test('npm run serve: a phone without the app scans a computer\'s screen, and that\'s it, with no internet and no camera on the computer', async () => {
  const child = spawn(process.execPath, ['scripts/serve.mjs', '--address', '192.168.77.5', '--port', '18765'], { stdio: ['ignore', 'pipe', 'inherit'] });
  try {
    await new Promise((resolve, reject) => { child.stdout.once('data', resolve); child.once('exit', () => reject(new Error('server exited'))); });
    const a = await openApp(browser, 'http://localhost:18765/');
    assert.match(await a.page.evaluate(() => pair2peer.link), /^HTTP:\/\/192\.168\.77\.5:18765\/#k\d+$/);
    const b = await openApp(browser, `http://phone.test:18765/${await link(a)}`);
    assert.deepEqual(await b.page.evaluate(() => [isSecureContext, typeof crypto.subtle]), [false, 'undefined']);
    await Promise.all([connected(a), connected(b)]);
    assert.deepEqual(await Promise.all([a, b].map(async d => (await state(d)).role)), ['offerer', 'answerer']);
    assert.equal((await fetch('http://localhost:18765/..%2fpackage.json')).status, 404);
    await close(a, b);
  } finally {
    child.kill();
  }
});
