// Devices that have paired before connect by themselves: no scan, just the app open on both.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, launchBrowser, openApp, sleep } from './helpers.mjs';

let server;
let browser;
before(async () => { server = await startServer(); browser = await launchBrowser(); });
after(async () => { await browser?.close(); await server?.close(); });

const open = opts => openApp(browser, server.url, opts);
const close = (...devs) => Promise.all(devs.map(d => d.context.close()));
const code = dev => dev.page.evaluate(() => Array.from(pair2peer.code));
const accept = (dev, bytes) => dev.page.evaluate(c => pair2peer.accept(c), bytes);
const connected = (dev, timeout = 12000) => dev.page.waitForFunction(() => window.pair2peer?.connected, { timeout, polling: 50 });
const offering = dev => dev.page.waitForFunction(() => window.pair2peer?.phase === 'offering', { timeout: 12000 });
const isConnected = dev => dev.page.evaluate(() => pair2peer.connected);
const chat = dev => dev.page.$eval('#messages', el => el.textContent);
const hint = dev => dev.page.$eval('#hint', el => el.textContent);
const leave = dev => dev.page.goto('about:blank');
const back = dev => dev.page.goto(server.url, { waitUntil: 'load' });
async function reopen(dev) {   // as after closing the app
  await dev.page.close();
  dev.page = await dev.context.newPage();
  await back(dev);
}

async function pair(a, b) {
  await accept(b, await code(a));
  await Promise.all([connected(a), connected(b)]);
  for (const d of [a, b]) await d.page.waitForFunction(() => pair2peer.peers.length > 0, { timeout: 5000 });
  await sleep(200);
}

test('opening the app again on either phone, or both, is enough', async () => {
  const [a, b] = [await open(), await open()];
  await pair(a, b);
  for (const again of [[b], [a], [a, b]]) {
    await Promise.all(again.map(leave));
    if (again.length === 1) {
      const other = again[0] === a ? b : a;
      await offering(other);   // it notices at once that the other one is gone
      await other.page.waitForFunction(() => /connects by itself/.test(document.getElementById('hint').textContent), { timeout: 10000 });
    }
    await Promise.all(again.map(back));
    await Promise.all([connected(a), connected(b)]);
    await b.page.evaluate(() => pair2peer.send('back again'));
    await a.page.waitForFunction(() => document.getElementById('messages').textContent.includes('back again'), { timeout: 3000 });
    for (const d of [a, b]) assert.match(await chat(d), /Reconnected to a device you know/);
    await sleep(1200);   // a second connection may have formed; only one is kept, the same on both sides
    assert.deepEqual([await isConnected(a), await isConnected(b)], [true, true]);
  }
  assert.deepEqual([...a.errors, ...b.errors], []);
  await close(a, b);
});

test('after Disconnect they stay apart until asked, or until the app is opened again', async () => {
  const [a, b] = [await open(), await open()];
  await pair(a, b);
  await a.page.click('#disconnect');
  await Promise.all([offering(a), offering(b)]);
  await reopen(b);   // it calls right away, and gets no answer
  await offering(b);
  await sleep(5000);
  assert.deepEqual([await isConnected(a), await isConnected(b)], [false, false]);
  assert.match(await a.page.$eval('#again', el => el.textContent), /^Reconnect to /);
  await a.page.click('#again');
  await Promise.all([connected(a), connected(b)]);
  await b.page.click('#disconnect');
  await Promise.all([offering(a), offering(b)]);
  await b.page.reload();   // an update does that
  await offering(b);
  await sleep(5000);
  assert.deepEqual([await isConnected(a), await isConnected(b)], [false, false]);
  await reopen(b);
  await Promise.all([connected(a), connected(b)]);
  await close(a, b);
});

test('a phone that was put away for a moment can be found all the same', async () => {
  const [a, b] = [await open(), await open()];
  await pair(a, b);
  await leave(b);
  await offering(a);
  const turn = state => a.page.evaluate(s => {
    Object.defineProperty(document, 'visibilityState', { value: s, configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
  }, state);
  for (const state of ['hidden', 'visible', 'hidden', 'visible']) {
    await turn(state);
    await sleep(400);
  }
  await back(b);
  await Promise.all([connected(a), connected(b)]);
  await close(a, b);
});

test('a scan comes first, whoever else is around', async () => {
  const [a, b] = [await open(), await open()];
  await pair(a, b);
  await b.page.click('#disconnect');
  await offering(a);
  for (let i = 0; i < 3; i++) {   // while a is calling b, or has just stopped
    const c = await open();
    await sleep(700 * i);
    await accept(c, await code(a));
    await Promise.all([connected(a), connected(c)]);
    await a.page.click('#disconnect');
    await offering(a);
    await close(c);
    await reopen(a);
    await offering(a);
  }
  await close(a, b);
});

test('who has been forgotten is a stranger', async () => {
  const [a, b] = [await open(), await open()];
  await pair(a, b);
  await a.page.evaluate(() => document.querySelector('#peers button').click());
  await a.page.waitForFunction(() => pair2peer.peers.length === 0);
  await leave(a);
  await back(a);
  await offering(a);
  assert.doesNotMatch(await hint(a), /by itself/);
  await sleep(5000);
  assert.deepEqual([await isConnected(a), await isConnected(b)], [false, false]);
  await pair(a, b);   // with a scan it's as before
  await close(a, b);
});

test('they are left alone where both phones must scan', async () => {
  const [a, b] = [await open(), await open()];
  await pair(a, b);
  await a.page.evaluate(() => { const s = JSON.parse(localStorage['pair2peer.settings'] ?? '{}'); localStorage['pair2peer.settings'] = JSON.stringify({ ...s, bothScan: true }); });
  await leave(a);
  await back(a);
  await offering(a);
  assert.doesNotMatch(await hint(a), /by itself/);
  await sleep(5000);
  assert.deepEqual([await isConnected(a), await isConnected(b)], [false, false]);
  await close(a, b);
});

test('in a group, opening the app is enough to join again, and everyone is linked', async () => {
  const devs = [];
  for (let i = 0; i < 3; i++) devs.push(await openApp(browser, `${server.url}?flags=group`));
  const [a, b, c] = devs;
  await pair(a, b);
  await a.page.click('#add-device');
  await a.page.waitForFunction(() => pair2peer.code?.length > 0, { timeout: 5000 });
  await accept(c, await code(a));
  const all = n => Promise.all(devs.slice(0, n).map(d => d.page.waitForFunction(k => window.pair2peer?.members.length === k, { timeout: 15000 }, n - 1)));
  await all(3);
  await a.page.click('#adding-done');
  await sleep(500);
  for (let round = 0; round < 2; round++) {
    await leave(c);
    await all(2);
    await sleep(1500);
    await back(c);
    await all(3);
  }
  assert.deepEqual(devs.flatMap(d => d.errors), []);
  await close(...devs);
});
