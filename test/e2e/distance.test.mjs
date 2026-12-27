// Distance by sound, in a room that the tests make up.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { air, enter, leaveRoom, openApp, phone, sleep, startServer, launchBrowser } from './helpers.mjs';

let server, browser;
before(async () => { server = await startServer(); browser = await launchBrowser(); });
after(async () => { await browser?.close(); await server?.close(); });

const until = (d, fn, arg, timeout = 15000) => d.page.waitForFunction(fn, { timeout, polling: 50 }, arg);
async function together(places, ...models) {
  const devs = [], rooms = air(places);
  for (const [i, model] of models.entries()) {
    const d = await openApp(browser, server.url, { as: async page => { await phone({ model })(page); await rooms[i](page); }, viewport: { width: 390, height: 780, isMobile: true, hasTouch: true } });
    if (devs.length) {
      const code = await until(devs[0], () => pair2peer.phase === 'offering' && pair2peer.code?.length > 0 && [...pair2peer.code]);
      await d.page.evaluate(c => pair2peer.accept(c), await code.jsonValue());
    }
    devs.push(d);
    for (const x of devs) await until(x, n => pair2peer.members.length === n && pair2peer.members.every(m => m.has.length), devs.length - 1);
  }
  return devs;
}
const start = async (d, room = null) => { await enter(d, 'distance', room); await d.page.click('.distance .wide'); };
const says = (d, text) => until(d, t => document.querySelector('.distance .hint').textContent.startsWith(t), text);
// The big number, in metres.
const far = d => d.page.$eval('.far', el => { const [n, unit] = el.textContent.split(' '); return n ? Number(n) / (unit === 'cm' ? 100 : 1) : null; });
const close = devs => Promise.all(devs.map(d => d.context.close()));

test('two phones: how far apart they are, also when one moves, or has its sound off', async () => {
  const places = [{ x: 0, y: 0 }, { x: 1.2, y: 0.5, silent: true }], devs = await together(places, 'Pixel 9', 'moto g84 5G'), [a, b] = devs;
  await start(a);
  await says(a, 'Now open Distance on the moto g84 5G');
  await until(b, () => /Wants to measure how far apart you are/.test(document.querySelector('#devices small').textContent));
  await start(b);
  await says(b, 'This phone doesn\'t hear its own chirps');
  places[1].silent = false;
  for (const d of devs) await until(d, () => document.querySelector('.far').textContent);
  await sleep(1500);
  for (const d of devs) assert.ok(Math.abs(await far(d) - 1.3) < 0.03, `${await far(d)} m instead of 1.30`);
  Object.assign(places[1], { x: 0.12, y: 0.16 });
  await until(a, () => /^\d+ cm$/.test(document.querySelector('.far').textContent));
  await sleep(3000);
  assert.ok(Math.abs(await far(a) - 0.2) < 0.03, `${await far(a)} m instead of 0.20`);
  // Laid next to each other, that's 0 from now on, on both.
  await a.page.evaluate(() => [...document.querySelectorAll('.distance button')].find(x => /They touch now/.test(x.textContent)).click());
  for (const d of devs) await until(d, () => Number(document.querySelector('.far').textContent.split(' ')[0]) <= 2);
  await leaveRoom(b);
  await says(a, 'Now open Distance on the moto g84 5G');
  assert.deepEqual(devs.flatMap(d => d.errors), []);
  await close(devs);
});

test('three phones: a map of where they are', async () => {
  const places = [{ x: 0, y: 0 }, { x: 3, y: 0 }, { x: 0, y: 2 }], devs = await together(places, 'Pixel 9', 'moto g84 5G', 'SM-S921B');
  for (const d of devs) await start(d, 'Everyone');
  for (const d of devs) await until(d, () => pair2peer.distances?.length === 3, null, 30000);
  await sleep(4000);
  for (const d of devs) {
    const found = await d.page.evaluate(() => pair2peer.distances.map(x => x.far));
    for (const [i, real] of [2, 3, Math.hypot(3, 2)].entries()) assert.ok(Math.abs(found.sort((x, y) => x - y)[i] - real) < 0.05, `${found} instead of 2, 3 and 3.61`);
  }
  assert.deepEqual(devs.flatMap(d => d.errors), []);
  await close(devs);
});
