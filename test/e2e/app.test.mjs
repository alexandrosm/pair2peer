// End-to-end tests: the built app (dist/) in headless Chrome, two browser contexts standing in
// for two phones. The fake camera has no QR code in it, so "scanning" is simulated by handing
// each page whatever code the other page currently shows, over and over, the way two cameras
// pointed at each other keep seeing the other screen.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { android17, disconnect, enter, hears, leaveRoom, phone, shyIphone, startServer, launchBrowser, openApp, sleep, BROWSERS, DIST } from './helpers.mjs';
import { decode, encodeInfo, offerId } from '../../src/codec/sdp-codec-v3.js';
import { codeToLink } from '../../src/codec/link.js';

const PAIRS = [['chrome', 'chrome'], ['iphone', 'chrome'], ['iphone', 'iphone'], ['strict', 'strict'], ['strict', 'chrome']];
const openPair = ([x, y], bothScan = true) => Promise.all([x, y].map(b => openApp(browser, server.url, { as: BROWSERS[b], bothScan })));

let server;
let browser;

before(async () => {
  server = await startServer();
  browser = await launchBrowser();
});

after(async () => {
  await browser?.close();
  await server?.close();
});

const state = dev => dev.page.evaluate(() => ({
  phase: pair2peer.phase, role: pair2peer.role, connected: pair2peer.connected, code: Array.from(pair2peer.code || []),
}));

async function pairFaceToFace(a, b, { timeoutMs = 25000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const [sa, sb] = await Promise.all([state(a), state(b)]);
    if (sa.connected && sb.connected) return;
    // both "cameras" see the other screen at the same moment: the worst case for role conflicts
    await Promise.all([
      sb.code.length && a.page.evaluate(c => pair2peer.accept(c), sb.code),
      sa.code.length && b.page.evaluate(c => pair2peer.accept(c), sa.code),
    ]);
    await sleep(120);
  }
  throw new Error(`no connection: ${JSON.stringify([await state(a), await state(b)].map(({ code, ...s }) => s))}`);
}

const waitFor = (dev, fn, arg, timeout = 15000) => dev.page.waitForFunction(fn, { timeout }, arg);

test('two devices pair face to face, chat, draw, disconnect and pair again', async t => {
  const a = await openApp(browser, server.url);
  const b = await openApp(browser, server.url);

  await t.test('pairs with no ICE servers configured', async () => {
    assert.deepEqual(await a.page.evaluate(() => pair2peer.iceServers), []);
    assert.deepEqual(await b.page.evaluate(() => pair2peer.iceServers), []);
    await pairFaceToFace(a, b);
    const roles = [(await state(a)).role, (await state(b)).role].sort();
    assert.deepEqual(roles, ['answerer', 'offerer']);
  });

  await t.test('both screens flash on connect; one camera means no switch button', async () => {
    for (const dev of [a, b]) {
      assert.equal(await dev.page.$eval('#connect-flash', el => el.dataset.count), '1');
      assert.equal(await dev.page.$eval('#switch-camera', el => el.hidden), true);
    }
  });

  await t.test('the other one is in the list, with the code for the next one below, and both show the same check code', async () => {
    const read = async dev => {
      await waitFor(dev, () => /^[0-9A-Z]{3}-[0-9A-Z]{3}$/.test(document.querySelector('#devices small')?.textContent));
      const listed = await dev.page.$eval('#devices small', el => el.textContent);
      await enter(dev);
      assert.equal(await dev.page.$eval('#check-code', el => el.textContent), listed);
      await leaveRoom(dev);
      return listed;
    };
    const [ca, cb] = await Promise.all([read(a), read(b)]);
    assert.equal(ca, cb);
    await waitFor(a, () => pair2peer.phase === 'offering' && document.querySelector('#qr-card').dataset.state === 'ready' && /add another device/.test(document.querySelector('#status').textContent), null, 12000);
    assert.deepEqual(await a.page.evaluate(() => [document.querySelector('#camera').srcObject, document.querySelector('#camera-off').hidden]), [null, false], 'the camera is off until somebody wants it');
  });

  await t.test('the connection is direct and encrypted', async () => {
    const d = await a.page.evaluate(() => pair2peer.diagnostics());
    assert.match(d.path, /^Direct/);
    assert.equal(d.local.candidateType, 'host');
  });

  await t.test('chat messages arrive, rendered as text rather than HTML', async () => {
    await enter(a, 'chat');
    await a.page.type('#chat-input', 'hello from A');
    await a.page.click('#chat-form button');
    // Nobody has the chat open there, so the list says what has come.
    await waitFor(b, () => document.querySelector('#devices small').textContent === 'hello from A' && document.querySelector('#devices .unread')?.textContent === '1');
    // On another screen a line at the top does, and a tap opens it.
    await enter(b, 'draw');
    await a.page.type('#chat-input', 'anyone?');
    await a.page.click('#chat-form button');
    await waitFor(b, () => document.querySelector('#notices small')?.textContent === 'anyone?');
    await b.page.click('#notices button');
    await waitFor(b, () => String(pair2peer.screens) === 'room,chat' && [...document.querySelectorAll('#messages .theirs')].map(li => li.textContent).join() === 'hello from A,anyone?');
    assert.equal(await b.page.evaluate(() => pair2peer.rooms[0].unread.chat), 0);
    await leaveRoom(b);
    assert.equal(await b.page.$('#devices .unread'), null);
    assert.match(await b.page.$eval('#devices small', el => el.textContent), /^\w{3}-\w{3}$/);

    const evil = '<img src=x onerror="window.__owned=1">';
    await b.page.evaluate(text => pair2peer.send(text), evil);
    await waitFor(a, text => [...document.querySelectorAll('#messages .theirs')].some(li => li.textContent === text), evil);
    assert.equal(await a.page.evaluate(() => document.querySelector('#messages img')), null);
    assert.equal(await a.page.evaluate(() => window.__owned), undefined);

    // Web addresses can be tapped, and nothing else becomes a link.
    const message = 'See https://example.org/a?b=1&c=(2), (or http://192.168.1.5:8080/x). Not javascript:alert(1) or ftp://x.y';
    await b.page.evaluate(text => pair2peer.send(text), message);
    await waitFor(a, text => document.querySelector('#messages').lastElementChild.textContent === text, message);
    assert.deepEqual(await a.page.$$eval('#messages li:last-child a', all => all.map(el => `${el.textContent} ${el.rel}`)), ['https://example.org/a?b=1&c=(2) noopener noreferrer', 'http://192.168.1.5:8080/x noopener noreferrer']);
  });

  await t.test('a stroke drawn on one canvas appears on the other, while it is being drawn', async () => {
    await leaveRoom(a);
    await Promise.all([a, b].map(d => enter(d, 'draw')));
    const box = await (await a.page.$('#board')).boundingBox();
    await a.page.mouse.move(box.x + 40, box.y + 40);
    await a.page.mouse.down();
    for (let i = 1; i <= 10; i++) await a.page.mouse.move(box.x + 40 + i * 15, box.y + 40 + i * 8);
    // How much is drawn over there, in dark pixels.
    const dark = d => d.page.evaluate(() => { const c = document.querySelector('#board'), { data } = c.getContext('2d').getImageData(0, 0, c.width, c.height); let n = 0; for (let i = 0; i < data.length; i += 4) if (data[i] < 128) n++; return n; });
    await sleep(200);
    const [mine, theirs] = [await dark(a), await dark(b)];
    assert.ok(mine > 300 && Math.abs(theirs - mine) < 5, `${theirs} of ${mine} before the finger is lifted`);
    assert.equal(await b.page.evaluate(() => pair2peer.strokeCount), 0);
    await a.page.mouse.up();
    await waitFor(b, () => pair2peer.strokeCount === 1);
    assert.ok(Math.abs(await dark(b) - mine) < 5, 'and the same after');
    await a.page.click('#clear-canvas');
    await waitFor(b, () => pair2peer.strokeCount === 0);
    assert.equal(await dark(b), 0);
    // What is drawn while nobody looks is there later on.
    await leaveRoom(b);
    await a.page.mouse.move(box.x + 190, box.y + 120);
    await a.page.mouse.down();
    await a.page.mouse.move(box.x + 40, box.y + 40, { steps: 5 });
    await a.page.mouse.up();
    await waitFor(b, () => pair2peer.strokeCount === 1);
    await enter(b, 'draw');
    assert.ok(Math.abs(await dark(b) - await dark(a)) < 5);
    await a.page.click('#clear-canvas');
  });

  await t.test('disconnecting returns both devices to pairing, and they pair again', async () => {
    await disconnect(a);
    await waitFor(b, () => !pair2peer.connected && pair2peer.phase === 'offering' && !pair2peer.screens.length);
    await waitFor(a, () => !pair2peer.connected && pair2peer.phase === 'offering');
    assert.match(await b.page.$eval('#status', el => el.textContent), /Disconnected/);
    await pairFaceToFace(a, b);
  });

  await t.test('nothing was requested from anywhere but the app itself', () => {
    for (const url of [...a.requests, ...b.requests]) if (!url.startsWith('data:')) assert.equal(new URL(url).host, `localhost:${server.port}`, url);
    assert.deepEqual([...a.errors, ...b.errors], []);
  });

  await a.context.close();
  await b.context.close();
});

for (const pair of PAIRS) for (const bothScan of [true, false]) test(`pairing recovers when the other device reloads halfway through (${pair}, ${bothScan ? 'two scans' : 'one scan'})`, async () => {
  for (let round = 0; round < 3; round++) {
    const [a, b] = await openPair(pair, bothScan);
    // one exchange: one of them has now answered (or is waiting for an answer)
    const [sa, sb] = await Promise.all([state(a), state(b)]);
    await Promise.all([a.page.evaluate(c => pair2peer.accept(c), sb.code), b.page.evaluate(c => pair2peer.accept(c), sa.code)]);
    await b.page.reload({ waitUntil: 'load' });   // new page, new certificate, new fingerprint
    await b.page.waitForFunction(() => window.pair2peer?.code?.length > 0, { timeout: 15000 });
    const t0 = Date.now();
    await pairFaceToFace(a, b, { timeoutMs: 15000 });
    assert.ok(Date.now() - t0 < 10000, `took ${Date.now() - t0} ms`);
    await a.context.close();
    await b.context.close();
  }
});

for (const pair of PAIRS) for (const bothScan of [true, false]) test(`pairing recovers when a phone reloads after replying, before its reply is scanned (${pair}, ${bothScan ? 'two scans' : 'one scan'})`, async () => {
  for (let round = 0; round < 3; round++) {
    const [a, b] = await openPair(pair, bothScan);
    await b.page.evaluate(c => pair2peer.accept(c), (await state(a)).code);
    await sleep(150);   // its connectivity checks reach the other phone first
    await b.page.reload({ waitUntil: 'load' });
    await b.page.waitForFunction(() => window.pair2peer?.code?.length > 0, { timeout: 15000 });
    const t0 = Date.now();
    await pairFaceToFace(a, b, { timeoutMs: 15000 });
    assert.ok(Date.now() - t0 < 10000, `took ${Date.now() - t0} ms`);
    await a.context.close();
    await b.context.close();
  }
});

for (const pair of PAIRS) test(`exactly two scans connect, in either order (${pair})`, async () => {
  for (let round = 0; round < 4; round++) {
    const pairOfPhones = await openPair(pair);
    const [a, b] = round % 2 ? pairOfPhones : pairOfPhones.toReversed();
    const shown = (await state(a)).code;
    assert.equal(await b.page.evaluate(c => pair2peer.accept(c), shown), 'answered');
    await waitFor(a, () => /Your turn/.test(document.getElementById('status').textContent), undefined, 3000);
    assert.deepEqual((await state(a)).code, shown, 'the first phone still shows the same code');
    assert.equal(await a.page.evaluate(c => pair2peer.accept(c), (await state(b)).code), 'connecting');
    await waitFor(a, () => pair2peer.connected, undefined, 3000);
    await waitFor(b, () => pair2peer.connected, undefined, 3000);
    await a.context.close();
    await b.context.close();
  }
});

test('when both scan at the same moment, both keep the same connection, and it stays up', async () => {
  for (let round = 0; round < 8; round++) {
    const [a, b] = await openPair(['chrome', round % 2 ? 'chrome' : 'iphone']);
    const accept = (d, c) => d.page.evaluate(x => pair2peer.accept(x), c);
    let [sa, sb] = await Promise.all([state(a), state(b)]);
    await Promise.all([accept(a, sb.code), accept(b, sa.code)]);
    [sa, sb] = await Promise.all([state(a), state(b)]);
    assert.deepEqual([sa.phase, sb.phase], ['answered', 'answered'], 'both show a reply');
    await Promise.all([accept(a, sb.code), accept(b, sa.code)]);
    await waitFor(a, () => pair2peer.connected, undefined, 3000);
    await waitFor(b, () => pair2peer.connected, undefined, 3000);
    await sleep(1000);
    [sa, sb] = await Promise.all([state(a), state(b)]);
    assert.ok(sa.connected && sb.connected);
    assert.deepEqual([sa.role, sb.role].sort(), ['answerer', 'offerer']);
    await a.page.evaluate(() => pair2peer.send('same connection?'));
    await hears(b, 'same connection?', 2000);
    assert.deepEqual([...a.errors, ...b.errors], []);
    await a.context.close();
    await b.context.close();
  }
});

test('the second scan can come much later', async () => {
  const [a, b] = await openPair(['chrome', 'chrome']);
  await b.page.evaluate(c => pair2peer.accept(c), (await state(a)).code);
  const { code } = await state(b);
  await sleep(20000);   // longer than Chrome takes to give up on unanswered checks
  assert.deepEqual((await state(b)).code, code);
  await a.page.evaluate(c => pair2peer.accept(c), code);
  await waitFor(a, () => pair2peer.connected, undefined, 3000);
  await waitFor(b, () => pair2peer.connected, undefined, 3000);
  await a.context.close();
  await b.context.close();
});

test('pairing by copy and paste, without cameras', async () => {
  const a = await openApp(browser, server.url, { bothScan: true });
  const b = await openApp(browser, server.url, { bothScan: true });
  for (const dev of [a, b]) await dev.page.click('#cant-scan');
  const paste = async (from, to) => {
    if ((await state(to)).connected) return;
    const text = await from.page.$eval('#my-code-text', el => el.value);
    await to.page.$eval('#their-code-text', (el, value) => { el.value = value; }, text);
    await to.page.click('#paste-form button');
    await sleep(200);
  };
  const deadline = Date.now() + 25000;
  while (!((await state(a)).connected && (await state(b)).connected)) {
    if (Date.now() > deadline) throw new Error('copy/paste pairing did not connect');
    await paste(a, b);
    await paste(b, a);
  }
  await a.context.close();
  await b.context.close();
});

test('scanning a QR code that is not a pair2peer code says so', async () => {
  const a = await openApp(browser, server.url);
  const result = await a.page.evaluate(() => pair2peer.accept(new TextEncoder().encode('https://example.com/menu')));
  assert.equal(result, 'invalid');
  assert.match(await a.page.$eval('#status', el => el.textContent), /isn't a pair2peer code/);
  await a.context.close();
});

test('the built-in self-test passes, recognising devices included', async () => {
  const a = await openApp(browser, server.url);
  assert.equal(await a.page.$eval('#debug', el => el.hidden), true);
  await a.page.click('#open-settings');
  await a.page.click('#version');
  await a.page.click('#debug summary');
  await a.page.click('#run-selftest');
  await a.page.waitForFunction(() => document.querySelectorAll('#selftest-results li').length === 6, { timeout: 30000 });
  const results = await a.page.$$eval('#selftest-results li', lis => lis.map(li => ({ ok: li.className === 'pass', text: li.textContent })));
  for (const r of results) assert.ok(r.ok, r.text);
  assert.match(results[5].text, /connection without scanning the reply: data flowed after \d+ ms; DTLS 1\.[23]/);
  await a.context.close();
});

test('the browser report runs here, finds nothing broken, and leaves pairing off', async () => {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  await page.goto(server.url + '?test', { waitUntil: 'load' });
  await page.waitForFunction(() => window.pair2peer?.report?.done, { timeout: 60000 });
  const text = await page.evaluate(() => pair2peer.report.text);
  assert.doesNotMatch(text, /FAIL/, text);
  for (const re of [/^pair2peer browser report/, /ok {3}Connection to itself/, /ok {3}Connection without scanning the reply/,
    /Check pacing.*one check every \d+ ms/, /ok {3}Connections a page can open: at least 100/,
    /ok {3}Certificate in IndexedDB/, /Summary\n {2}Pairing: works\n( {2}Reaching other phones: allowed\n)? {2}Recognising a remembered device: works here/]) assert.match(text, re, text);
  assert.equal(await page.evaluate(() => pair2peer.code), null, 'test mode must not start pairing');
  assert.equal(await page.$eval('#view-pair', el => el.hidden), true);
  assert.equal(await page.$eval('#report-copy', el => el.disabled), false);
  assert.deepEqual(errors, []);
  await context.close();
});

test('the test is in the app: from Settings, with what happened before it, and back to pairing', async () => {
  const a = await openApp(browser, server.url);
  await a.page.click('#open-settings');
  await a.page.click('#open-report');
  await a.page.waitForFunction(() => pair2peer.report.done, { timeout: 60000 });
  const text = await a.page.evaluate(() => pair2peer.report.text);
  assert.match(text, /Pairing: works/);
  assert.match(text, /What happened before the test\n[\s\S]*Showing offer code/);
  assert.equal(await a.page.evaluate(() => pair2peer.code), null);
  assert.equal(await a.page.$eval('#view-pair', el => el.hidden), true);
  await a.page.click('#report-back');
  await a.page.waitForFunction(() => pair2peer.code?.length > 0, { timeout: 15000 });
  assert.equal(await a.page.$eval('#view-report', el => el.hidden), true);
  assert.equal(await a.page.$eval('#view-pair', el => el.hidden), false);
  assert.deepEqual(a.errors, []);
  await a.context.close();
});

test('two phones that can\'t connect: the camera of one reads the report off the screen of the other', async () => {
  const [a, b] = [await openApp(browser, server.url, { as: phone({ model: 'Pixel 9' }) }), await openApp(browser, server.url)];
  await a.page.evaluate(() => { console.warn('a clue on the other phone'); for (let i = 0; i < 300; i++) console.log(`line ${i} ${Math.random()}`); });
  await a.page.click('#open-settings');
  await a.page.click('#open-report');
  await a.page.waitForFunction(() => pair2peer.report.done, { timeout: 60000 });
  await a.page.click('#report-show');
  await a.page.waitForFunction(() => document.querySelector('#report-codes').open && document.querySelector('#report-code').width > 50);
  const frames = await a.page.evaluate(() => pair2peer.report.frames.map(f => [...f]));
  assert.ok(frames.length > 2 && frames.length <= 20, `${frames.length}`);
  for (const [i, frame] of [...frames.slice(1), frames[1], frames[0]].entries()) {
    assert.equal(await b.page.evaluate(f => pair2peer.accept(f), frame), 'report');
    if (i === 1) assert.match(await b.page.$eval('#status', el => el.textContent), new RegExp(`2 of ${frames.length}`));
  }
  await b.page.waitForFunction(() => pair2peer.report.done && !document.querySelector('#view-report').hidden, { timeout: 60000 });
  const text = await b.page.evaluate(() => pair2peer.report.text);
  assert.match(text, /^pair2peer browser report[\s\S]*========== Pixel 9 · Android 16 · Chrome[^\n]* ==========\n\npair2peer browser report[\s\S]*The older part is left out[\s\S]*line 299/);
  assert.doesNotMatch(text, /line 100 /);
  await a.page.click('#report-codes button');
  await a.page.waitForFunction(() => !document.querySelector('#report-codes').open);
  await Promise.all([a, b].map(d => d.context.close()));
});

test('pairing starts although Chrome still counts hundreds of connections that are gone', async () => {
  const a = await openApp(browser, server.url);
  await a.page.click('#open-settings');
  await a.page.click('#open-report');
  // As many as a page may have, and not by way of the app, so it can't know.
  const left = await a.page.evaluate(() => { let n = 0; try { for (; n < 600; n++) new RTCPeerConnection().close(); } catch { /* that's all of them */ } return n; });
  assert.ok(left < 600, 'Chrome still has a limit');
  await a.page.click('#report-back');
  await a.page.waitForFunction(() => pair2peer.code?.length > 0, { timeout: 15000 });
  assert.equal(await a.page.$eval('#qr-card', el => el.dataset.state), 'ready');
  await a.context.close();
});

test('the report can be copied while a check hangs, and no check hangs for ever; the log survives a reload', async () => {
  const context = await browser.createBrowserContext();
  await context.overridePermissions(new URL(server.url).origin, ['clipboard-read', 'clipboard-write', 'camera']);
  const a = await openApp(browser, server.url, { context, as: page => page.evaluateOnNewDocument(() => {
    const ask = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = c => (c.video?.facingMode?.exact ? new Promise(() => {}) : ask(c));
  }) });
  await a.page.evaluate(() => console.warn('a clue from before'));
  await a.page.reload({ waitUntil: 'load' });
  await a.page.waitForFunction(() => window.pair2peer?.code?.length > 0, { timeout: 15000 });
  await a.page.click('#open-settings');
  await a.page.click('#open-report');
  await a.page.waitForFunction(() => pair2peer.report.text.includes('Cameras:'), { timeout: 30000 });
  await a.page.bringToFront();
  await a.page.click('#report-copy');
  await a.page.waitForFunction(() => document.querySelector('#report-copy').textContent === 'Copied', { timeout: 5000 });
  const early = await a.page.evaluate(() => navigator.clipboard.readText());
  assert.match(early, /Pairing\n[\s\S]*still running[\s\S]*a clue from before[\s\S]*app opened again/);
  // The bar stands at the check that hangs, and says when the test moves on.
  await a.page.waitForFunction(() => /moves on by itself within \d+ s/.test(document.querySelector('#report-wait').textContent), { timeout: 10000 });
  const bar = () => a.page.$eval('#report-progress', el => [el.value, el.max]);
  assert.deepEqual(await bar(), [4, 9]);
  assert.match(await a.page.$eval('#report-status', el => el.textContent), /^Step 5 of 9/);
  await a.page.waitForFunction(() => pair2peer.report.done, { timeout: 40000 });
  assert.deepEqual(await bar(), [9, 9]);
  assert.equal(await a.page.$eval('#report-wait', el => el.hidden), true);
  assert.match(await a.page.evaluate(() => pair2peer.report.text), /Rear camera can be chosen: no answer within 10 s[\s\S]*Summary[\s\S]*a clue from before/);
  await context.close();
});

// Someone who can't be reached: their codes name an address where nobody is.
const FAR = [{ kind: 'host', addr: '10.99.99.99', port: 40000 }];
const stranger = Uint8Array.from({ length: 32 }, (_, i) => i * 7 + 1);

test('a reply stays on screen, made anew, until the other phone has scanned it', async () => {
  const a = await openApp(browser, server.url);
  const offer = encodeInfo({ type: 'offer', ufrag: 'abcd', pwd: 'abcdefghijklmnopqrstuvwx', fpAlg: 'sha-256', fp: stranger, cands: FAR }, 'offer');
  assert.equal(await a.page.evaluate(c => pair2peer.accept(c), [...offer]), 'answered');
  const first = await a.page.evaluate(() => pair2peer.codeText);
  await a.page.waitForFunction(old => pair2peer.codeText !== old, { timeout: 30000 }, first);
  await sleep(500);
  assert.equal(await a.page.evaluate(() => pair2peer.phase), 'answered');
  assert.equal(await a.page.$eval('#qr-card', el => el.dataset.kind), 'answer');
  await a.context.close();
});

test('both codes scanned and no way through: the app says why, and stops scanning until asked', async () => {
  const a = await openApp(browser, server.url);
  const mine = decode(Uint8Array.from(await a.page.evaluate(() => [...pair2peer.code])));
  const reply = encodeInfo({ type: 'answer', ufrag: 'wxyz', pwd: 'zyxwvutsrqponmlkjihgfedc', fpAlg: 'sha-256', fp: stranger, cands: FAR }, 'answer', { replyTo: offerId(mine) });
  assert.equal(await a.page.evaluate(c => pair2peer.accept(c), [...reply]), 'connecting');
  await a.page.waitForFunction(() => document.querySelector('#trouble').open, { timeout: 40000 });
  assert.match(await a.page.$eval('#trouble-title', el => el.textContent), /different networks|can't reach each other|blocking/);
  assert.ok(await a.page.$$eval('#trouble-steps li', lis => lis.length) >= 2);
  assert.equal(await a.page.evaluate(c => pair2peer.accept(c), [...reply]), 'ignored');
  const old = await a.page.evaluate(() => pair2peer.codeText);
  await a.page.click('#trouble-again');
  await a.page.waitForFunction(old => pair2peer.phase === 'offering' && pair2peer.codeText && pair2peer.codeText !== old, { timeout: 15000 }, old);
  assert.equal(await a.page.evaluate(c => pair2peer.accept(c), [...reply]), 'stale');
  assert.match(await a.page.$eval('#status', el => el.textContent), /older one/);
  await a.context.close();
});

// ---------- Android 17 keeps Chrome off the Wi-Fi until someone allows it ----------

const troubleTitle = a => a.page.$eval('#trouble-title', el => el.textContent);
const troubleSteps = a => a.page.$eval('#trouble-steps', el => el.textContent);
const troubleOpen = (a, open = true, timeout = 5000) => a.page.waitForFunction(open => document.querySelector('#trouble').open === open, { timeout }, open);
const shot = (a, name) => process.env.SHOTS && a.page.screenshot({ path: `${process.env.SHOTS}/${name}.png` });

test('on Android 17 it asks before anyone scans, and carries on once allowed', async () => {
  const a = await openApp(browser, server.url, { as: android17({ keeps: true }) });
  await troubleOpen(a);
  assert.equal(await troubleTitle(a), 'Let Chrome reach the other phone');
  assert.match(await a.page.$eval('#trouble-text', el => el.textContent), /Two questions follow, one from Chrome and one from Android\. Choose Allow both times/);
  await shot(a, 'android-early');
  const old = await a.page.evaluate(() => pair2peer.codeText);
  await a.page.click('#trouble-allow');
  await troubleOpen(a, false);
  // Connections that Android has refused may be of no use any more, so there are new ones.
  await a.page.waitForFunction(old => pair2peer.phase === 'offering' && pair2peer.codeText && pair2peer.codeText !== old, { timeout: 10000 }, old);
  await sleep(2000);
  assert.deepEqual(await a.page.evaluate(() => [window.android.asked, document.querySelector('#trouble').open]), [1, false]);
  await a.context.close();
});

test('refused, it says where the setting is, and notices when that has changed', async () => {
  const a = await openApp(browser, server.url, { as: android17({ keeps: true, allows: false }) });
  await troubleOpen(a);
  await a.page.click('#trouble-allow');
  await a.page.waitForFunction(() => document.querySelector('#trouble-title').textContent === 'Chrome isn\'t allowed yet', { timeout: 5000 });
  assert.match(await troubleSteps(a), /Open Settings → Apps → Chrome → Permissions → Nearby devices, and choose Allow\.Come back here/);
  await shot(a, 'android-refused');
  await a.page.evaluate(() => { window.android.keeps = false; });
  await troubleOpen(a, false, 8000);
  await a.context.close();
});

// They point the camera app at the code, and open the link. The page hasn't had the camera yet, so Chrome hides our
// addresses from it, and with them all that could tell whether Android lets it onto the Wi-Fi.
test('on Android 17, someone who came by a link is asked once the other phone doesn\'t react', async () => {
  const offer = encodeInfo({ type: 'offer', ufrag: 'abcd', pwd: 'abcdefghijklmnopqrstuvwx', fpAlg: 'sha-256', fp: stranger, cands: [{ kind: 'host', addr: '192.168.77.105', port: 40000 }] }, 'offer');
  const a = await openApp(browser, codeToLink(offer, server.url), { as: android17({ keeps: true }) });
  await a.page.waitForFunction(() => pair2peer.phase === 'answered', { timeout: 10000 });
  assert.equal(await a.page.$eval('#trouble', el => el.open), false, 'it may work, so there is no need to ask yet');
  await troubleOpen(a, true, 10000);
  assert.equal(await troubleTitle(a), 'Let Chrome reach the other phone');
  await a.page.click('#trouble-allow');
  await troubleOpen(a, false);
  assert.equal(await a.page.evaluate(() => window.android.asked), 1);
  await a.page.waitForFunction(() => pair2peer.phase === 'answered', { timeout: 10000 });   // the link still counts
  await sleep(5000);
  assert.equal(await a.page.$eval('#trouble', el => el.open), false, 'once is enough');
  await a.context.close();
});

test('an iPhone that came by a link is asked for the camera once the other phone doesn\'t react, and then says where it is', async () => {
  const offer = encodeInfo({ type: 'offer', ufrag: 'abcd', pwd: 'abcdefghijklmnopqrstuvwx', fpAlg: 'sha-256', fp: stranger, cands: [{ kind: 'host', addr: '192.168.77.105', port: 40000 }] }, 'offer');
  const a = await openApp(browser, codeToLink(offer, server.url), { as: shyIphone });
  const where = async () => {
    const code = await a.page.waitForFunction(() => pair2peer.code?.length > 0 && [...pair2peer.code], { timeout: 5000 });   // it's drawn a moment later
    return decode(Uint8Array.from(await code.jsonValue())).cands.map(c => c.addr);
  };
  await a.page.waitForFunction(() => pair2peer.phase === 'answered', { timeout: 10000 });
  assert.equal((await where()).filter(addr => /^[\d.]+$/.test(addr)).length, 0, 'at most a name that only this phone can read');
  await troubleOpen(a, true, 15000);
  assert.equal(await troubleTitle(a), 'The other phone doesn\'t react yet');
  await a.page.click('#trouble-allow');
  await troubleOpen(a, false);
  await a.page.waitForFunction(() => pair2peer.phase === 'answered' && document.querySelector('#camera').srcObject, { timeout: 15000 });
  assert.match((await where())[0], /^\d+\.\d+\.\d+\.\d+$/);
  await sleep(4000);
  assert.equal(await a.page.$eval('#trouble', el => el.open), false, 'once is enough');
  await a.context.close();
});

for (const [name, phone, title, step] of [
  ['someone who won\'t allow it now can go on, and hears it again when nothing gets through', { keeps: true }, 'Android is blocking Chrome', /The other phone may need the same/],
  ['if this phone may, and the other one answers, the browser there may not', { there: '192.168.77.105' }, 'The other phone blocks its browser', /open Settings → Apps → the browser with pair2peer → Permissions → Nearby devices.*Local Network/],
  ['if the other phone doesn\'t answer at all, it\'s the Wi-Fi', {}, 'This Wi-Fi keeps the phones apart', /same Wi-Fi name.*hotspot/],
  ['it says so if Android sends everything over mobile data', { via: 'cellular' }, 'This phone is using mobile data', /Turn off mobile data on this phone/],
]) {
  test(`on Android 17: ${name}`, async () => {
    const a = await openApp(browser, server.url, { as: android17(phone) });
    if (phone.keeps) {
      await troubleOpen(a);
      await a.page.click('#trouble-again');
      await troubleOpen(a, false);
      await a.page.waitForFunction(() => pair2peer.phase === 'offering' && pair2peer.code?.length > 0, { timeout: 15000 });
    }
    await sleep(1500);
    assert.equal(await a.page.$eval('#trouble', el => el.open), false);
    const mine = decode(Uint8Array.from(await a.page.evaluate(() => [...pair2peer.code])));
    const nobody = { kind: 'host', addr: '192.168.77.105', port: 40000 };
    const reply = encodeInfo({ type: 'answer', ufrag: 'wxyz', pwd: 'zyxwvutsrqponmlkjihgfedc', fpAlg: 'sha-256', fp: stranger, cands: [nobody] }, 'answer', { replyTo: offerId(mine) });
    assert.equal(await a.page.evaluate(c => pair2peer.accept(c), [...reply]), 'connecting');
    await troubleOpen(a, true, 40000);
    assert.equal(await troubleTitle(a), title);
    assert.match(await troubleSteps(a), step);
    await shot(a, `android-${phone.via ?? (phone.keeps ? 'late' : phone.there ? 'theirs' : 'apart')}`);
    await a.context.close();
  });
}

test('after one visit the app starts with the server gone', async () => {
  const own = await startServer();
  const a = await openApp(browser, own.url);
  await a.page.waitForFunction(() => navigator.serviceWorker.controller !== null, { timeout: 15000 });
  await own.close();
  await a.page.reload({ waitUntil: 'load' });
  await a.page.waitForFunction(() => window.pair2peer?.code?.length > 0, { timeout: 15000 });
  assert.equal(await a.page.$eval('#qr-card', el => el.dataset.state), 'ready');
  await a.context.close();
});

// The same app under another name, as after a deploy.
function deploy(dir, version) {
  fs.cpSync(DIST, dir, { recursive: true });
  const sw = path.join(dir, 'sw.js');
  fs.writeFileSync(sw, fs.readFileSync(sw, 'utf8').replace(/const BUILD = '[^']*';/, `const BUILD = '${version}';`));
  const html = path.join(dir, 'index.html');
  fs.writeFileSync(html, fs.readFileSync(html, 'utf8').replace('<title>pair2peer</title>', `<title>${version}</title>`));
}

test('a new version loads by itself, but waits while a sheet is open or two devices are connected', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pair2peer-'));
  deploy(dir, 'one');
  const own = await startServer(dir);
  const [a, b] = [await openApp(browser, own.url), await openApp(browser, own.url)];
  const loaded = (page, version) => page.waitForFunction(v => document.title === v && window.pair2peer?.code?.length > 0, { timeout: 40000 }, version);
  const look = page => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));   // back from another app
  for (const { page } of [a, b]) {
    await loaded(page, 'one');
    await page.waitForFunction(() => navigator.serviceWorker.controller !== null, { timeout: 40000 });
  }

  deploy(dir, 'two');
  await b.page.click('#open-settings');
  await look(a.page);
  await loaded(a.page, 'two');
  await look(b.page);
  await b.page.waitForFunction(() => !document.querySelector('#update-banner').hidden, { timeout: 40000 });
  await sleep(2500);
  assert.equal(await b.page.title(), 'one', 'not while Settings is open');
  await b.page.evaluate(() => document.querySelector('#settings').close());
  await loaded(b.page, 'two');

  const code = await a.page.evaluate(() => [...pair2peer.code]);
  await b.page.evaluate(c => void pair2peer.accept(c), code);
  for (const { page } of [a, b]) await page.waitForFunction(() => pair2peer.connected, { timeout: 40000 });
  deploy(dir, 'three');
  await look(a.page);
  await a.page.waitForFunction(() => !document.querySelector('#update-banner').hidden, { timeout: 40000 });
  await sleep(2500);
  assert.equal(await a.page.title(), 'two');
  assert.equal(await a.page.evaluate(() => pair2peer.connected), true, 'an update must not drop a connection');
  await disconnect(a);
  await loaded(a.page, 'three');
  for (const { context } of [a, b]) await context.close();
  await own.close();
  fs.rmSync(dir, { recursive: true });
});
