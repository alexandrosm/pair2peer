// A place without internet: the code leads to the hub itself, and a phone that has never seen the app gets it from there. In Chrome, or in Firefox or WebKit
// (test/browsers has them): BROWSER=firefox.
//
//   npm run build && (cd hub && npm install) && node hub/test/offline.mjs
//
// This computer needs an address of the kind that there is at home, because pages don't believe any other.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DIST, launchBrowser, openApp, sleep, startServer } from '../../test/e2e/helpers.mjs';
import { lanBase, linkToCode } from '../../src/codec/link.js';
import { makeQR } from '../../src/qr/render.js';
import { MARGIN } from '../../src/qr/room.js';
import { nets } from '../address.mjs';
import { startHub } from '../hub.mjs';

const which = process.env.BROWSER ?? 'chrome', address = nets().find(n => lanBase(n.address))?.address;
if (!address) throw new Error('This computer has no address of the kind that there is at home. Give it one: ip addr add 192.168.77.1/24 dev eth0');
const state = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-')), web = await startServer();       // the same app, as if it was on the web
const browser = which !== 'chrome' ? await (await import('../../test/browsers/node_modules/playwright-core/index.mjs'))[which].launch() : await launchBrowser();
const start = (options = {}) => startHub({ state, address, name: 'Spark', files: DIST, internet: false, log: process.env.V ? console.log : () => {}, ...options });
let hub, failed = 0;

const open = async (url, context = null) => {
  if (which === 'chrome') return openApp(browser, url, { context });
  const ctx = context ?? await browser.newContext({ viewport: { width: 390, height: 844 } }), page = await ctx.newPage(), errors = [];
  // (Two iPhones look each other up by name. There's nobody here who would answer to that, so put in the addresses.)
  if (which === 'webkit') await page.addInitScript(ip => {
    const { get } = Object.getOwnPropertyDescriptor(RTCPeerConnection.prototype, 'localDescription');
    Object.defineProperty(RTCPeerConnection.prototype, 'localDescription', { get() { const d = get.call(this); return d && { type: d.type, sdp: d.sdp.replace(/[\w-]+\.local/g, ip) }; } });
  }, address);
  page.on('pageerror', e => errors.push(String(e)));
  await page.goto(url);
  return { context: ctx, page, errors };
};
const until = (d, fn, arg, timeout = 12000) => (which === 'chrome' ? d.page.waitForFunction(fn, { timeout }, arg) : d.page.waitForFunction(fn, arg, { timeout })).catch(err => { throw new Error(`${fn}: ${err.message.split('\n')[0]}`); });
const ask = (d, fn, arg) => d.page.evaluate(fn, arg);
const isIn = (d, n = 1) => until(d, k => window.pair2peer?.members.filter(m => m.open).length === k, n);
const close = (...devs) => Promise.all(devs.map(d => d.context.close()));
const check = async (name, fn) => {
  const t = Date.now();
  try { await fn(); console.log(`ok   ${name} (${Date.now() - t} ms)`); } catch (err) {
    failed++;
    console.log(`FAIL ${name}: ${err.stack.split('\n').slice(0, 3).join(' ')}`);
    for (const context of which === 'chrome' ? browser.browserContexts() : browser.contexts()) for (const page of await context.pages()) {
      console.log('     ', page.url().slice(0, 60), await page.evaluate(() => JSON.stringify([pair2peer.phase, document.querySelector('#status').textContent, pair2peer.members])).catch(e => e.message.slice(0, 100)));
    }
  }
  await hub.close();
  await sleep(600);
  fs.rmSync(state, { recursive: true, force: true });
};

await check('one scan opens the app from the hub, and the phone is in. It knows the hub the next time, and the hub knows it', async () => {
  hub = await start();
  assert.match(hub.link, /^HTTP:\/\/(\d+\.){3}\d+:80\d\d\/#k?\d+$/);
  const t = Date.now(), a = await open(hub.link);
  await isIn(a);
  console.log(`     in ${Date.now() - t} ms after the scan`);
  assert.deepEqual(await ask(a, () => [isSecureContext, location.hash, pair2peer.members[0].name]), [false, '', 'Spark']);
  await sleep(400);
  assert.equal(hub.people.list.length, 1);
  // Opened again by its address alone, as from an icon on the home screen.
  await a.page.goto('about:blank');
  await a.page.goto(new URL('/', hub.link).href);
  await isIn(a);
  await sleep(400);
  assert.equal(hub.people.list.length, 1, 'it is the same one');
  assert.deepEqual(a.errors, []);
  await close(a);
});

await check('whoever is in shows a code that leads to the hub, also with the app from the web', async () => {
  hub = await start();
  const a = await open(web.url);
  await until(a, () => window.pair2peer?.phase === 'offering');
  assert.equal(await ask(a, c => pair2peer.accept(c), Array.from(linkToCode(hub.link))), 'answered');
  await isIn(a);
  await until(a, at => pair2peer.link?.startsWith(at), hub.link.split('#')[0]);
  const b = await open(await ask(a, () => pair2peer.link));
  await Promise.all([a, b].map(d => isIn(d, 2)));
  assert.deepEqual([...a.errors, ...b.errors], []);
  await close(a, b);
});

await check('somebody types in the address of the hub: it asks to be let in by itself', async () => {
  hub = await start();
  const a = await open(hub.link);
  await isIn(a);
  const b = await open(new URL('/', hub.link).href);
  await until(a, () => document.querySelector('#door').open);
  await until(b, () => /^\d{4}$/.test(document.querySelector('#door-shown')?.textContent));
  const number = await ask(b, () => document.querySelector('#door-shown').textContent);
  await (which === 'chrome' ? a.page.type('#door-number', number) : a.page.locator('#door-number').pressSequentially(number));
  await Promise.all([a, b].map(d => isIn(d, 2)));
  await close(a, b);
});

await check('whoever is in can print its code, and sees only what a hub has', async () => {
  hub = await start();
  const a = await open(hub.link);
  await isIn(a);
  await until(a, () => document.querySelector('#devices button'));
  await ask(a, () => { window.print = () => { window.printed = (window.printed ?? 0) + 1; }; document.querySelector('#devices button').click(); });
  await until(a, () => document.querySelector('[data-key=print]'));
  assert.deepEqual(await ask(a, () => [...document.querySelectorAll('#room-apps strong')].map(s => s.textContent)), ['Draw', 'Print its code', 'Who gets in', 'People', 'What it\'s called']);
  const [times, text, size] = await ask(a, () => { document.querySelector('[data-key=print]').click(); const label = document.querySelector('#label'); return [window.printed, label.textContent, label.querySelector('canvas').width]; });
  assert.deepEqual([times, text], [1, 'SparkPoint your phone\'s camera at this.']);
  assert.equal(size, makeQR(hub.link).size + 2 * MARGIN, 'the code that the hub shows, with the white around it');
  assert.deepEqual(a.errors, []);
  await close(a);
});

await check('a page of somebody\'s own, and nothing else from this computer', async () => {
  const mine = fs.mkdtempSync(path.join(os.tmpdir(), 'page-'));
  fs.writeFileSync(path.join(mine, 'index.html'), '<title>My page</title>');
  hub = await start({ app: null, files: mine, id: null });
  const base = hub.link.split('#')[0], get = async at => { const r = await fetch(base + at); return [r.status, r.ok ? await r.text() : '']; };
  assert.deepEqual(await get(''), [200, '<title>My page</title>']);
  for (const at of ['..%2f..%2fetc%2fpasswd', '../people.json', 'people.json', 'state/key.pem']) assert.equal((await get(at))[0], 404, at);
  fs.rmSync(mine, { recursive: true });
});

await browser.close();
await web.close();
console.log(failed ? `${failed} FAILED` : 'All as expected');
setTimeout(() => process.exit(failed ? 1 : 0), 300);
