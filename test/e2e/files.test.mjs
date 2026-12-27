// Files, chosen on one phone and saved on another.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { enter, leaveRoom, openApp, phone, sleep, startServer, launchBrowser } from './helpers.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p2p-files-'));
let server, browser;
before(async () => { server = await startServer(); browser = await launchBrowser(); });
after(async () => { await browser?.close(); await server?.close(); fs.rmSync(dir, { recursive: true, force: true }); });

const until = (d, fn, arg, timeout = 15000) => d.page.waitForFunction(fn, { timeout, polling: 50 }, arg);
async function together(...models) {
  const devs = [];
  for (const model of models) {
    const d = await openApp(browser, server.url, { as: phone({ model }), viewport: { width: 390, height: 780, isMobile: true, hasTouch: true } });
    if (devs.length) {
      const code = await until(devs[0], () => pair2peer.phase === 'offering' && pair2peer.code?.length > 0 && [...pair2peer.code]);
      await d.page.evaluate(c => pair2peer.accept(c), await code.jsonValue());
    }
    devs.push(d);
    for (const x of devs) await until(x, n => pair2peer.members.length === n && pair2peer.members.every(m => m.has.length), devs.length - 1);
  }
  return devs;
}
const make = (name, bytes) => { fs.writeFileSync(path.join(dir, name), bytes); return path.join(dir, name); };
const choose = async (d, ...paths) => (await d.page.$('.files input[type=file]')).uploadFile(...paths);
const press = (d, text) => d.page.evaluate(t => [...document.querySelectorAll('.files button')].find(b => b.textContent.startsWith(t)).click(), text);
const rows = d => d.page.$$eval('.batches li', all => all.map(li => `${li.dataset.state ?? 'ours'}: ${li.querySelector('strong').textContent}, ${li.querySelector('small').textContent}`));
// What "Save" would put on the phone: its name, and the hash of what's in it.
const saved = (d, nth) => d.page.evaluate(async nth => {
  const { click } = HTMLAnchorElement.prototype;
  let link = null;
  HTMLAnchorElement.prototype.click = function () { link = this; };
  [...document.querySelectorAll('.batches li')][nth].querySelector('button:last-child').click();
  HTMLAnchorElement.prototype.click = click;
  const bytes = await (await fetch(link.href)).arrayBuffer();
  return [link.download, Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), b => b.toString(16).padStart(2, '0')).join(''), (await (await fetch(link.href)).blob()).type];
}, nth);
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const close = devs => Promise.all(devs.map(d => d.context.close()));

test('a photo and a large file arrive as they were, and nothing comes before someone wants it', async () => {
  const devs = await together('Pixel 9', 'moto g84 5G'), [a, b] = devs;
  const large = randomBytes(40e6 + 12345), photo = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'), evil = Buffer.from('<script>window.owned = 1</script>');
  await enter(a, 'files');
  await choose(a, make('Holiday.png', photo), make('film.mkv', large), make('page.html', evil), make('nothing.txt', Buffer.alloc(0)));
  await until(b, () => document.querySelector('#devices small').textContent === 'Has 4 files for you, 40 MB');
  await enter(b, 'files');
  assert.deepEqual(await rows(b), ['offered: Holiday.png, 1 KB', 'offered: film.mkv, 40 MB', 'offered: page.html, 1 KB', 'offered: nothing.txt, 0 KB']);
  await sleep(500);
  assert.equal(await b.page.evaluate(() => pair2peer.rooms[0].files.reduce((n, f) => n + f.done, 0)), 0);
  await press(b, 'Get all');
  await until(b, () => document.querySelectorAll('.batches li[data-state="here"]').length === 4, null, 60000);
  assert.deepEqual(await saved(b, 0), ['Holiday.png', hash(photo), 'image/png']);
  assert.deepEqual((await saved(b, 1)).slice(0, 2), ['film.mkv', hash(large)]);
  assert.deepEqual(await saved(b, 2), ['page.html', hash(evil), 'application/octet-stream'], 'never something that would run as a part of this page');
  assert.deepEqual(await saved(b, 3), ['nothing.txt', hash(Buffer.alloc(0)), 'text/plain']);
  await until(a, () => [...document.querySelectorAll('.batches li small')].every(s => /moto g84 5G has it$/.test(s.textContent)));
  await b.page.click('.batches .thumb[aria-label="Show Holiday.png"]');
  await until(b, () => document.querySelector('.photo[open] img')?.naturalWidth === 1);
  assert.deepEqual(devs.flatMap(d => d.errors), []);
  await close(devs);
});

test('in a group each gets what it wants, stops in the middle, and goes on from there, also after the connection was lost', async () => {
  const devs = await together('Pixel 9', 'moto g84 5G', 'SM-S921B'), [a, b, c] = devs;
  const large = randomBytes(60e6);
  await enter(a, 'files', 'Everyone');
  await choose(a, make('film.mkv', large));
  for (const d of [b, c]) { await until(d, () => pair2peer.rooms.find(r => r.kind === 'all')?.unread.files); await enter(d, 'files', 'Everyone'); }
  // Slow it down, so that there is a middle.
  await a.page.evaluate(() => { const { send } = RTCDataChannel.prototype; window.slow = true; const { slice } = Blob.prototype; Blob.prototype.arrayBuffer = (original => async function () { if (window.slow) await new Promise(r => setTimeout(r, 120)); return original.call(this); })(Blob.prototype.arrayBuffer); });
  await press(b, 'Get');
  const done = d => d.page.evaluate(() => pair2peer.rooms.find(r => r.kind === 'all').files[0].done);
  await until(b, () => pair2peer.rooms.find(r => r.kind === 'all').files[0].done > 5e6);
  await press(b, 'Stop');
  await sleep(500);
  const stopped = await done(b);
  await sleep(500);
  assert.equal(await done(b), stopped);
  assert.ok(stopped < 60e6);
  assert.equal(await done(c), 0, 'the other one has not asked for it');
  await press(b, 'Go on');
  await until(b, n => pair2peer.rooms.find(r => r.kind === 'all').files[0].done > n + 2e6, stopped);
  assert.ok(await done(b) > stopped);
  // Their connection breaks, and is made again through the third one.
  await b.page.evaluate(() => { for (const pc of pcs) if (pc.connectionState === 'connected') { window.cut = (window.cut ?? 0) + 1; pc.close(); pc.dispatchEvent(new Event('connectionstatechange')); } });
  await until(b, () => window.cut === 2 && pair2peer.members.length === 0);
  await b.page.reload();                                        // both of its links were cut, so nobody is left to introduce it
  await until(b, () => window.pair2peer?.members?.length === 2, null, 30000);
  await enter(b, 'files', 'Everyone');
  assert.deepEqual(await rows(b), ['offered: film.mkv, 60 MB'], 'offered again');
  await a.page.evaluate(() => { window.slow = false; });
  for (const d of [b, c]) await press(d, 'Get');
  for (const d of [b, c]) await until(d, () => document.querySelector('.batches li[data-state="here"]'), null, 60000);
  for (const d of [b, c]) assert.deepEqual((await saved(d, 0)).slice(0, 2), ['film.mkv', hash(large)]);
  await until(a, () => /(moto g84 5G and Samsung phone|Samsung phone and moto g84 5G) have it$/.test(document.querySelector('.batches li small').textContent));
  await press(a, 'Take back');
  await until(a, () => !document.querySelector('.batches li'));
  await close(devs);
});
