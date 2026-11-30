// End-to-end tests: the built app (dist/) in headless Chrome, two browser contexts standing in
// for two phones. The fake camera has no QR code in it, so "scanning" is simulated by handing
// each page whatever code the other page currently shows, over and over, the way two cameras
// pointed at each other keep seeing the other screen.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, launchBrowser, openApp, sleep } from './helpers.mjs';
import { decode } from '../../src/codec/sdp-codec-v3.js';

// Experiments are off by default; these tests turn one scan each on with its flag.
const ONE_SCAN = '?flags=one-scan';
const MODES = [['', ''], [' (one scan each)', ONE_SCAN]];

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

  await t.test('both screens show the same check code', async () => {
    const read = dev => dev.page.waitForFunction(() => /^[0-9A-Z]{3}-[0-9A-Z]{3}$/.test(document.getElementById('check-code').textContent))
      .then(() => dev.page.$eval('#check-code', el => el.textContent));
    const [ca, cb] = await Promise.all([read(a), read(b)]);
    assert.equal(ca, cb);
  });

  await t.test('the connection is direct and encrypted', async () => {
    const d = await a.page.evaluate(() => pair2peer.diagnostics());
    assert.match(d.path, /^Direct/);
    assert.equal(d.local.candidateType, 'host');
  });

  await t.test('chat messages arrive, rendered as text rather than HTML', async () => {
    await a.page.type('#chat-input', 'hello from A');
    await a.page.click('#chat-form button');
    await waitFor(b, () => [...document.querySelectorAll('#messages .theirs')].some(li => li.textContent === 'hello from A'));

    const evil = '<img src=x onerror="window.__owned=1">';
    await b.page.evaluate(text => pair2peer.send(text), evil);
    await waitFor(a, text => [...document.querySelectorAll('#messages .theirs')].some(li => li.textContent === text), evil);
    assert.equal(await a.page.evaluate(() => document.querySelector('#messages img')), null);
    assert.equal(await a.page.evaluate(() => window.__owned), undefined);
  });

  await t.test('a stroke drawn on one canvas appears on the other', async () => {
    await a.page.click('#tab-draw');
    const box = await (await a.page.$('#board')).boundingBox();
    await a.page.mouse.move(box.x + 40, box.y + 40);
    await a.page.mouse.down();
    for (let i = 1; i <= 10; i++) await a.page.mouse.move(box.x + 40 + i * 15, box.y + 40 + i * 8);
    await a.page.mouse.up();
    await waitFor(b, () => pair2peer.strokeCount === 1);
    await a.page.click('#clear-canvas');
    await waitFor(b, () => pair2peer.strokeCount === 0);
  });

  await t.test('disconnecting returns both devices to pairing, and they pair again', async () => {
    await a.page.click('#disconnect');
    await waitFor(b, () => !pair2peer.connected && pair2peer.phase === 'offering');
    await waitFor(a, () => !pair2peer.connected && pair2peer.phase === 'offering');
    assert.match(await b.page.$eval('#status', el => el.textContent), /Disconnected/);
    await pairFaceToFace(a, b);
  });

  await t.test('nothing was requested from anywhere but the app itself', () => {
    for (const url of [...a.requests, ...b.requests]) assert.equal(new URL(url).host, `localhost:${server.port}`, url);
    assert.deepEqual([...a.errors, ...b.errors], []);
  });

  await a.context.close();
  await b.context.close();
});

for (const [label, query] of MODES) test(`pairing recovers when the other device reloads halfway through${label}`, async () => {
  for (let round = 0; round < 3; round++) {
    const a = await openApp(browser, server.url + query);
    const b = await openApp(browser, server.url + query);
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

for (const [label, query] of MODES) test(`pairing recovers when the answerer reloads before the offerer has scanned it${label}`, async () => {
  // Timing matters: the answer's connectivity checks must reach the offerer before the reload.
  let rounds = 0;
  for (let attempt = 0; rounds < 4 && attempt < 40; attempt++) {
    const a = await openApp(browser, server.url + query);
    const b = await openApp(browser, server.url + query);
    await a.page.evaluate(c => pair2peer.accept(c), (await state(b)).code);
    if ((await state(a)).role === 'answerer') {
      rounds++;
      await sleep(150);
      await a.page.reload({ waitUntil: 'load' });
      await a.page.waitForFunction(() => window.pair2peer?.code?.length > 0, { timeout: 15000 });
      const t0 = Date.now();
      await pairFaceToFace(a, b, { timeoutMs: 15000 });
      assert.ok(Date.now() - t0 < 10000, `took ${Date.now() - t0} ms`);
    }
    await a.context.close();
    await b.context.close();
  }
  assert.equal(rounds, 4, 'not enough rounds where the first scanner became the answerer');
});

test('one scan each connects when the offering phone scans first', async () => {
  // The offerer's checks meet the other phone's old (offer) connection before it answers: the
  // one-scan answer must use credentials that old connection can't respond to.
  let rounds = 0;
  for (let attempt = 0; rounds < 4 && attempt < 40; attempt++) {
    const a = await openApp(browser, server.url + ONE_SCAN);
    const b = await openApp(browser, server.url + ONE_SCAN);
    const [sa, sb] = await Promise.all([state(a), state(b)]);
    await a.page.evaluate(c => pair2peer.accept(c), sb.code);
    if ((await state(a)).role === 'offerer') {
      rounds++;
      await sleep(1000);
      await b.page.evaluate(c => pair2peer.accept(c), sa.code);
      await waitFor(a, () => pair2peer.connected, undefined, 3000);
      await waitFor(b, () => pair2peer.connected, undefined, 3000);
    }
    await a.context.close();
    await b.context.close();
  }
  assert.equal(rounds, 4, 'not enough rounds where the first scanner became the offerer');
});

test('one scan each still connects when the second scan comes much later', async () => {
  // People take a while to swap, and the first phone must not give up in the meantime (its code
  // would change). Answering phone first: its ICE connects at once, because the other phone's
  // offer connection answers checks on its own, so that can't start the 5 s DTLS watchdog.
  // Offering phone first: its checks go unanswered and Chrome fails ICE after about 15 s, which
  // can't restart the attempt either.
  const gaps = { answerer: 6000, offerer: 17000 };
  const pairs = [];
  for (let attempt = 0; pairs.length < 2 && attempt < 20; attempt++) {
    const a = await openApp(browser, server.url + ONE_SCAN);
    const b = await openApp(browser, server.url + ONE_SCAN);
    await a.page.evaluate(c => pair2peer.accept(c), (await state(b)).code);
    const { role, code } = await state(a);
    if (role in gaps && !pairs.some(p => p.role === role)) pairs.push({ a, b, role, code, t0: Date.now() });
    else { await a.context.close(); await b.context.close(); }
  }
  assert.equal(pairs.length, 2, 'could not get both scan orders');
  await Promise.all(pairs.map(async ({ a, b, role, code, t0 }) => {
    await sleep(gaps[role] - (Date.now() - t0));
    const now = await state(a);
    assert.deepEqual(now.code, code, `${role} scanned first and changed its code while waiting`);
    assert.equal(now.phase, 'waiting');
    await b.page.evaluate(c => pair2peer.accept(c), now.code);
    await waitFor(a, () => pair2peer.connected, undefined, 3000);
    await waitFor(b, () => pair2peer.connected, undefined, 3000);
    await a.context.close();
    await b.context.close();
  }));
});

test('pairing by copy and paste, without cameras', async () => {
  const a = await openApp(browser, server.url);
  const b = await openApp(browser, server.url);
  for (const dev of [a, b]) await dev.page.click('#no-camera summary');   // open "Can't scan?"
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

test('the built-in self-test passes, one-scan checks included', async () => {
  const a = await openApp(browser, server.url);
  await a.page.click('#debug summary');
  await a.page.click('#run-selftest');
  await a.page.waitForFunction(() => document.querySelectorAll('#selftest-results li').length === 6, { timeout: 30000 });
  const results = await a.page.$$eval('#selftest-results li', lis => lis.map(li => ({ ok: li.className === 'pass', text: li.textContent })));
  for (const r of results) assert.ok(r.ok, r.text);
  assert.match(results[3].text, /^One-scan: rewritten ICE credentials/);
  assert.match(results[5].text, /^One-scan: connection without an answer code: data flowed after \d+ ms/);
  // Chrome reaches the other side as peer-reflexive, the way it does when two phones pair this way.
  assert.match(results[5].text, /\(other side found as prflx, DTLS 1\.[23]\)/);
  await a.context.close();
});

test('experiments are off by default; a ?flags= link turns one on and the device remembers it', async () => {
  const derived = async dev => decode(Uint8Array.from((await state(dev)).code)).derived;
  const go = async (dev, query) => {
    await dev.page.goto(server.url + query, { waitUntil: 'load' });
    await dev.page.waitForFunction(() => window.pair2peer?.code?.length > 0, { timeout: 15000 });
  };
  const a = await openApp(browser, server.url);
  assert.equal(await derived(a), false, 'two-code offer by default');
  assert.equal(await a.page.$eval('#flags-badge', el => el.hidden), true);

  await go(a, ONE_SCAN);
  assert.equal(await derived(a), true, 'one-scan offer with the flag');
  assert.match(await a.page.$eval('#flags-badge', el => el.textContent), /One scan each/);
  assert.equal(await a.page.$eval('[data-flag="one-scan"]', el => el.checked), true);
  await go(a, '');
  assert.equal(await derived(a), true, 'remembered without the link');

  await go(a, '?flags=none');
  assert.equal(await derived(a), false);
  assert.equal(await a.page.$eval('#flags-badge', el => el.hidden), true);

  // The switch in Experiments restarts pairing with a code for the new mode.
  await a.page.click('#experiments summary');
  await a.page.click('[data-flag="one-scan"]');
  await a.page.waitForFunction(() => window.pair2peer?.flags?.includes('one-scan') && window.pair2peer?.code?.length > 0, { timeout: 15000 });
  await waitFor(a, () => pair2peer.phase === 'offering');
  assert.equal(await derived(a), true);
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
  for (const re of [/^pair2peer browser report/, /ok {3}Connection to itself/, /ok {3}Passive DTLS answer/,
    /Check pacing.*one check every \d+ ms/, /ok {3}Connections a page can open: at least 100/,
    /ok {3}Certificate in IndexedDB/, /Summary\n {2}Pairing: works\n {2}One scan each: works here/]) assert.match(text, re, text);
  assert.equal(await page.evaluate(() => pair2peer.code), null, 'test mode must not start pairing');
  assert.equal(await page.$eval('#view-pair', el => el.hidden), true);
  assert.equal(await page.$eval('#report-copy', el => el.disabled), false);
  assert.deepEqual(errors, []);
  await context.close();
});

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
