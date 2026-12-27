// Several devices: one scan links a newcomer to everyone, and any phone can be the hub.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { disconnect, enter, hears, leaveRoom, said, startServer, launchBrowser, openApp, phone, sleep, BROWSERS } from './helpers.mjs';

let server;
let browser;
before(async () => { server = await startServer(); browser = await launchBrowser(); });
after(async () => { await browser?.close(); await server?.close(); });

const open = opts => openApp(browser, server.url, opts);
const code = d => d.page.evaluate(() => Array.from(pair2peer.code));
const size = (n, timeout = 10000) => d => d.page.waitForFunction(k => pair2peer.members.length === k, { timeout }, n);
const errors = devs => devs.flatMap(d => d.errors);
const close = devs => Promise.all(devs.map(d => d.context.close()));

const inviting = host => host.page.waitForFunction(() => pair2peer.phase === 'offering' && pair2peer.code?.length > 0, { timeout: 12000 });
// `guest` scans the code `host` shows. Hosts that are connected already have one for the next device.
async function join(host, guest) {
  await inviting(host);
  assert.equal(await guest.page.evaluate(c => pair2peer.accept(c), await code(host)), 'answered');
}

test('one scan each, and four devices are all linked, chat and draw together', async () => {
  const devs = [await open(), await open(), await open({ as: BROWSERS.iphone }), await open()];
  const [host, ...guests] = devs;
  for (const [i, guest] of guests.entries()) {
    await join(host, guest);
    await Promise.all([host, ...guests.slice(0, i + 1)].map(size(i + 1)));
  }
  assert.deepEqual(await host.page.$$eval('#devices .line', els => els.map(el => el.dataset.kind)), ['one', 'one', 'one', 'all']);
  await guests[0].page.evaluate(() => pair2peer.send('hello all'));
  for (const d of [host, guests[1], guests[2]]) await hears(d, 'hello all');
  assert.match(await said(guests[2]), /Added by/);
  // Every pair compares the same check code, whether they scanned or were introduced.
  for (const d of devs) await enter(d, null, 'Everyone');
  const lists = await Promise.all(devs.map(d => d.page.waitForFunction(() => {
    const t = [...document.querySelectorAll('#members li')].map(li => /\w{3}-\w{3}/.exec(li.textContent)?.[0]);
    return t.length === 3 && t.every(Boolean) && t;
  }).then(h => h.jsonValue())));
  assert.equal(new Set(lists.flat()).size, 6);
  assert.deepEqual(errors(devs), []);
  await close(devs);
});

test('a newcomer gets the drawing, and everyone sees what it draws', async () => {
  const devs = [await open(), await open(), await open(), await open()];
  const draw = async (d, x) => {
    await enter(d, 'draw', 'Everyone');
    const box = await (await d.page.$('#board')).boundingBox();
    await d.page.mouse.move(box.x + x, box.y + 30);
    await d.page.mouse.down();
    await d.page.mouse.move(box.x + x + 40, box.y + 80, { steps: 4 });
    await d.page.mouse.up();
  };
  const strokes = n => d => d.page.waitForFunction(k => pair2peer.strokeCount === k, { timeout: 5000 }, n);
  await join(devs[0], devs[1]);
  await Promise.all(devs.slice(0, 2).map(size(1)));
  await join(devs[0], devs[2]);
  await Promise.all(devs.slice(0, 3).map(size(2)));
  await draw(devs[1], 40);
  await strokes(1)(devs[0]);
  await join(devs[2], devs[3]);
  await Promise.all(devs.map(size(3)));
  await strokes(1)(devs[3]);
  await draw(devs[3], 120);
  await Promise.all(devs.map(strokes(2)));
  await close(devs);
});

test('what is for one device, or for some, is for nobody else', async () => {
  const devs = [];
  for (const model of ['Pixel 9', 'moto g84 5G', 'SM-S921B', 'Nothing Phone']) devs.push(await open({ as: phone({ model }) }));
  const [pixel, moto, samsung, nothing] = devs;
  for (const [i, d] of [moto, samsung, nothing].entries()) {
    await join(pixel, d);
    await Promise.all([pixel, moto, samsung, nothing].slice(0, i + 2).map(size(i + 1)));
  }
  const write = async (d, text) => { await d.page.type('#chat-input', text); await d.page.click('#chat-form button'); };
  const others = (d, room) => d.page.evaluate(t => pair2peer.rooms.find(r => r.title === t)?.said.filter(s => !/ at |From now on|Added by/.test(s)), room);
  await enter(moto, 'chat', 'Pixel 9');
  await write(moto, 'just you');
  await hears(pixel, 'just you');

  // Three of the four, picked on one of them.
  await pixel.page.click('#pick');
  assert.equal(await pixel.page.$eval('#open-picked', el => el.disabled), true);
  for (const name of ['moto g84 5G', 'Nothing Phone']) {
    const at = await pixel.page.evaluateHandle(name => [...document.querySelectorAll('#devices [role="checkbox"]')].find(el => el.textContent.startsWith(name)), name);
    await at.click();
  }
  assert.match(await pixel.page.$eval('#open-picked', el => el.textContent), /^Open (moto g84 5G and Nothing Phone|Nothing Phone and moto g84 5G)$/);
  await pixel.page.click('#open-picked');
  await pixel.page.waitForFunction(() => String(pair2peer.screens) === 'room', { timeout: 3000 });
  await enter(pixel, 'chat');
  await write(pixel, 'us three');
  for (const d of [moto, nothing]) await hears(d, 'Pixel 9: us three');
  const room = await nothing.page.evaluate(() => pair2peer.rooms.find(r => r.kind === 'some').title);
  assert.ok(['Pixel 9 and moto g84 5G', 'moto g84 5G and Pixel 9'].includes(room), room);
  await enter(nothing, 'chat', room);
  await write(nothing, 'yes, us');
  await hears(moto, 'Nothing Phone: yes, us');
  await pixel.page.waitForFunction(() => document.querySelector('#messages').textContent.includes('Nothing Phone: yes, us'), { timeout: 3000 });

  assert.doesNotMatch(await said(samsung), /just you|us three|yes, us/);
  assert.equal(await samsung.page.evaluate(() => pair2peer.rooms.some(r => r.kind === 'some')), false);
  assert.deepEqual(await others(pixel, 'moto g84 5G'), ['just you']);
  assert.doesNotMatch(await said(nothing), /just you/);
  assert.deepEqual(errors(devs), []);
  await close(devs);
});

test('disconnecting from one of them, and staying with the others', async () => {
  const devs = [await open({ as: phone({ model: 'Pixel 9' }) }), await open({ as: phone({ model: 'moto g84 5G' }) }), await open({ as: phone({ model: 'SM-S921B' }) })];
  const [a, b, c] = devs;
  await join(a, b);
  await Promise.all([a, b].map(size(1)));
  await join(a, c);
  await Promise.all(devs.map(size(2)));
  await enter(b, 'chat', 'Pixel 9');
  await disconnect(a, 'moto g84 5G');
  await Promise.all([a, b].map(size(1)));
  await b.page.waitForFunction(() => !pair2peer.screens.length, { timeout: 3000 });   // nothing to do with it any more
  await sleep(6000);
  assert.deepEqual(await Promise.all(devs.map(d => d.page.evaluate(() => pair2peer.members.length))), [1, 1, 2], 'and neither is called back');
  await join(a, b);          // a scan is something else
  await Promise.all(devs.map(size(2)));
  await close(devs);
});

test('the group goes on when the one who started it leaves, and any member can add the next', async () => {
  const devs = [await open(), await open(), await open(), await open()];
  const [host, b, c, d] = devs;
  await join(host, b);
  await Promise.all([host, b].map(size(1)));
  await join(host, c);
  await Promise.all([host, b, c].map(size(2)));
  await disconnect(host, 'Everyone');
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
  await inviting(c);
  await inviting(b);
  await b.page.evaluate(x => pair2peer.accept(x), await code(c));
  await Promise.all(devs.map(size(3)));
  await close(devs);
});

test('a lost link between two members is made again through a third', async () => {
  const devs = [await open({ as: p => p.evaluateOnNewDocument(() => { window.pcs = []; const R = RTCPeerConnection; window.RTCPeerConnection = class extends R { constructor(c) { super(c); pcs.push(this); } }; }) }), await open(), await open()];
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
  await hears(c, 'still here');
  await close(devs);
});

test('eight devices, and then there is no code any more, until one of them leaves', async () => {
  const devs = [];
  for (let i = 0; i < 8; i++) devs.push(await open());
  const [host, ...guests] = devs;
  for (const [i, d] of guests.entries()) {
    await join(host, d);
    await Promise.all([host, ...guests.slice(0, i + 1)].map(size(i + 1, 30000)));
  }
  await host.page.waitForFunction(() => /everyone there's room for: 8 devices/.test(document.querySelector('#status').textContent), { timeout: 12000 });
  assert.deepEqual(await host.page.evaluate(() => [pair2peer.code, document.querySelector('#qr-card').offsetParent]), [null, null]);
  await guests[3].context.close();
  await Promise.all([host, guests[0]].map(size(6, 40000)));
  await inviting(host);
  assert.deepEqual(errors([host, guests[0]]), []);
  await close(devs.filter(d => d !== guests[3]));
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
  for (const model of ['Pixel 9', 'moto g84 5G', 'SM-S921B']) devs.push(await open({ as: phone({ model }) }));
  const [pixel, moto, samsung] = devs;
  await join(pixel, moto);
  await Promise.all([pixel, moto].map(size(1)));
  await join(pixel, samsung);
  await Promise.all(devs.map(size(2)));

  const ask = async d => {
    await enter(d, 'parts', 'Everyone');
    await d.page.waitForFunction(() => pair2peer.members.every(m => m.has.length) && document.querySelectorAll('#owners button').length === 2, { timeout: 5000 });
    await d.page.evaluate(() => [...document.querySelectorAll('#owners button')].find(b => b.textContent === 'Pixel 9').click());
    await d.page.click('#parts [data-app="camera"]');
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
