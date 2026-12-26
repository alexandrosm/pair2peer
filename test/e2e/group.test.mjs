// The 'group' experiment: one scan links a newcomer to everyone, and any phone can be the hub.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, launchBrowser, openApp, phone, sleep, BROWSERS } from './helpers.mjs';

let server;
let browser;
before(async () => { server = await startServer(); browser = await launchBrowser(); });
after(async () => { await browser?.close(); await server?.close(); });

const open = (query = '?flags=group', opts) => openApp(browser, server.url + query, opts);
const code = d => d.page.evaluate(() => Array.from(pair2peer.code));
const size = (n, timeout = 10000) => d => d.page.waitForFunction(k => pair2peer.members.length === k, { timeout }, n);
const chat = d => d.page.$eval('#messages', el => el.textContent);
const says = (d, text) => d.page.waitForFunction(t => document.getElementById('messages').textContent.includes(t), { timeout: 5000 }, text);
const errors = devs => devs.flatMap(d => d.errors);
const close = devs => Promise.all(devs.map(d => d.context.close()));

async function invite(host) {
  if (await host.page.$eval('#adding', el => el.hidden)) await host.page.click('#add-device');
  await host.page.waitForFunction(() => pair2peer.phase === 'offering' && pair2peer.code?.length > 0, { timeout: 8000 });
}
// `guest` scans the code `host` shows; hosts that are connected already show one to add devices.
async function join(host, guest) {
  if (await host.page.evaluate(() => pair2peer.connected)) await invite(host);
  assert.equal(await guest.page.evaluate(c => pair2peer.accept(c), await code(host)), 'answered');
}

test('one scan each, and four devices are all linked, chat and draw together', async () => {
  const devs = [await open(), await open(), await open('?flags=group', { as: BROWSERS.iphone }), await open()];
  const [host, ...guests] = devs;
  for (const [i, guest] of guests.entries()) {
    await join(host, guest);
    await Promise.all([host, ...guests.slice(0, i + 1)].map(size(i + 1)));
  }
  assert.match(await host.page.$eval('#adding-text', el => el.textContent), /Connected to 3 devices/);
  await host.page.click('#adding-done');
  assert.equal(await host.page.$eval('#view-connected', el => el.hidden), false);
  assert.equal(await host.page.$$eval('#members li', els => els.length), 3);
  await guests[0].page.evaluate(() => pair2peer.send('hello all'));
  for (const d of [host, guests[1], guests[2]]) await says(d, 'hello all');
  assert.match(await chat(guests[2]), /joined, added by/);
  // Every pair compares the same check code, whether they scanned or were introduced.
  const lists = await Promise.all(devs.map(d => d.page.waitForFunction(() => {
    const t = [...document.querySelectorAll('#members li')].map(li => /\w{3}-\w{3}/.exec(li.textContent)?.[0]);
    return t.length === 3 && t.every(Boolean) && t;
  }).then(h => h.jsonValue())));
  assert.equal(new Set(lists.flat()).size, 6);
  assert.deepEqual(errors(devs), []);
  await close(devs);
});

test('a newcomer gets the drawing, and everyone sees what it draws', async () => {
  const devs = [await open(), await open(), await open()];
  const draw = async (d, x) => {
    await d.page.click('#open-draw');
    const box = await (await d.page.$('#board')).boundingBox();
    await d.page.mouse.move(box.x + x, box.y + 30);
    await d.page.mouse.down();
    await d.page.mouse.move(box.x + x + 40, box.y + 80, { steps: 4 });
    await d.page.mouse.up();
  };
  const strokes = n => d => d.page.waitForFunction(k => pair2peer.strokeCount === k, { timeout: 5000 }, n);
  await join(devs[0], devs[1]);
  await Promise.all(devs.slice(0, 2).map(size(1)));
  await draw(devs[1], 40);
  await strokes(1)(devs[0]);
  await join(devs[0], devs[2]);
  await Promise.all(devs.map(size(2)));
  await strokes(1)(devs[2]);
  await draw(devs[2], 120);
  await Promise.all(devs.map(strokes(2)));
  await close(devs);
});

test('the group goes on when the one who started it leaves, and any member can add the next', async () => {
  const devs = [await open(), await open(), await open(), await open()];
  const [host, b, c, d] = devs;
  await join(host, b);
  await Promise.all([host, b].map(size(1)));
  await join(host, c);
  await Promise.all([host, b, c].map(size(2)));
  await host.page.click('#adding-done');
  await host.page.click('#disconnect');
  await Promise.all([b, c].map(size(1)));
  await sleep(1000);
  assert.deepEqual(await Promise.all([b, c].map(x => x.page.evaluate(() => pair2peer.members.length))), [1, 1], 'and is not called back');
  await join(c, d);
  await Promise.all([b, c, d].map(size(2)));
  await close(devs);
});

test('two pairs become one group of four', async () => {
  const devs = [await open(), await open(), await open(), await open()];
  const [a, b, c, d] = devs;
  await join(a, b);
  await join(c, d);
  await Promise.all(devs.map(size(1)));
  await invite(b);
  await invite(c);
  await b.page.evaluate(x => pair2peer.accept(x), await code(c));
  await Promise.all(devs.map(size(3)));
  await close(devs);
});

test('a lost link between two members is made again through a third', async () => {
  const devs = [await open('?flags=group', { as: p => p.evaluateOnNewDocument(() => { window.pcs = []; const R = RTCPeerConnection; window.RTCPeerConnection = class extends R { constructor(c) { super(c); pcs.push(this); } }; }) }), await open(), await open()];
  const [a, b, c] = devs;
  await join(b, a);
  await Promise.all([a, b].map(size(1)));
  await join(b, c);
  await Promise.all(devs.map(size(2)));
  await sleep(300);
  const target = (await c.page.evaluate(() => pair2peer.members.find(m => m.via)?.fp));
  assert.ok(target);
  // Close the introduced connection behind the app's back.
  await a.page.evaluate(() => { const live = pcs.filter(p => p.connectionState === 'connected'); live.at(-1).close(); live.at(-1).dispatchEvent(new Event('connectionstatechange')); });
  await sleep(200);
  await Promise.all(devs.map(size(2, 15000)));
  await a.page.evaluate(() => pair2peer.send('still here'));
  await says(c, 'still here');
  await close(devs);
});

test('without the experiment on one side they still pair, just the two of them', async () => {
  const devs = [await open(), await open('?flags=none'), await open()];
  const [host, plain, third] = devs;
  await join(host, plain);
  await Promise.all([host, plain].map(size(1)));
  assert.equal(await plain.page.$eval('#add-device', el => el.hidden), true);
  await join(host, third);
  await size(2)(host);
  await sleep(1000);
  assert.deepEqual(await Promise.all([plain, third].map(d => d.page.evaluate(() => pair2peer.members.length))), [1, 1]);
  await close(devs);
});

test('closing the page counts as leaving, at once', async () => {
  const devs = [await open(), await open(), await open()];
  await join(devs[0], devs[1]);
  await Promise.all(devs.slice(0, 2).map(size(1)));
  await join(devs[0], devs[2]);
  await Promise.all(devs.map(size(2)));
  await devs[1].page.goto('about:blank');
  await Promise.all([devs[0], devs[2]].map(size(1, 2000)));
  await close(devs);
});

test('in a group you choose whose camera to use, and only one at a time gets it', async () => {
  const devs = [];
  for (const model of ['Pixel 9', 'moto g84 5G', 'SM-S921B']) devs.push(await open('?flags=group', { as: phone({ model }) }));
  const [pixel, moto, samsung] = devs;
  await join(pixel, moto);
  await Promise.all([pixel, moto].map(size(1)));
  await join(pixel, samsung);
  await Promise.all(devs.map(size(2)));
  await pixel.page.click('#adding-done');

  const ask = async d => {
    await d.page.waitForFunction(() => pair2peer.members.every(m => m.has.length) && document.querySelectorAll('#owners button').length === 2, { timeout: 5000 });
    await d.page.evaluate(() => [...document.querySelectorAll('#owners button')].find(b => b.textContent === 'Pixel 9').click());
    await d.page.click('[data-app="camera"]');
  };
  await ask(moto);
  await pixel.page.waitForSelector('#lend[open]');
  assert.match(await pixel.page.$eval('#lend-title', el => el.textContent), /^Let the moto g84 5G use/);
  await pixel.page.waitForSelector('#lend-yes:not([disabled])');
  await pixel.page.click('#lend-yes');
  await moto.page.waitForFunction(() => document.querySelector('.app-camera video')?.videoWidth > 0, { timeout: 10000 });
  await ask(samsung);
  await samsung.page.waitForFunction(() => /Someone else is using it/.test(document.querySelector('.asking')?.textContent), { timeout: 5000 });
  assert.equal(await pixel.page.$('#lend[open]'), null);

  // It ends with the one who used it.
  await moto.context.close();
  await pixel.page.waitForFunction(() => !pair2peer.lending.length, { timeout: 40000 });
  assert.deepEqual(errors([pixel, samsung]), []);
  await close([pixel, samsung]);
});
