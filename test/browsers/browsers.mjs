// Every pair of browser engines, both ways round, with one scan and, if that isn't enough, a second
// one after 8 seconds, as people do it. And each engine with the hub.
//
//   (cd test/browsers && npm install && npm run install-browsers) && (cd lab/super-hub && npm install)
//   npm run build && npm run test:browsers
//
// WebKit here is Safari's engine on Linux, not Safari: it has no camera, so its addresses stay hidden
// behind .local names, which only resolve where multicast works.

import { firefox, webkit } from 'playwright-core';
import { startServer, launchBrowser, openApp, sleep } from '../e2e/helpers.mjs';
import { startHub } from '../../lab/super-hub/hub.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const server = await startServer();
const state = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-'));
const hub = await startHub({ state, port: 4436, app: server.url, log() {} });
const chrome = await launchBrowser();
const others = {
  firefox: await firefox.launch({ firefoxUserPrefs: { 'media.navigator.streams.fake': true, 'media.navigator.permission.disabled': true, 'media.peerconnection.ice.obfuscate_host_addresses': false } }),
  webkit: await webkit.launch(),
};
const errors = [];
const open = async name => {
  if (name === 'chrome') return (await openApp(chrome, server.url)).page;
  const page = await (await others[name].newContext()).newPage();
  page.on('pageerror', e => errors.push(`${name}: ${e.message}`));
  await page.goto(server.url);
  for (let i = 0; i < 100 && !await page.evaluate(() => window.pair2peer?.code?.length > 0); i++) await sleep(100);
  return page;
};
const code = p => p.evaluate(() => Array.from(pair2peer.code));
const accept = (p, c) => p.evaluate(x => pair2peer.accept(x), c);
const within = async (ms, ...pages) => {
  const t = Date.now();
  while (Date.now() - t < ms) {
    if ((await Promise.all(pages.map(p => p.evaluate(() => pair2peer.connected)))).every(Boolean)) return Date.now() - t;
    await sleep(15);
  }
  return null;
};
const names = ['chrome', 'firefox', 'webkit'];
let failed = 0;
try {
  for (const name of names) {
    const times = [];
    for (let i = 0; i < 5; i++) {
      const p = await open(name);
      await sleep(1000);
      await accept(p, Array.from(hub.code));
      times.push(await within(8000, p));
      await p.close();
    }
    const good = times.filter(Boolean).sort((a, b) => a - b);
    failed += times.length - good.length;
    console.log(`hub    <- ${name.padEnd(8)} ${good.length}/${times.length} with one scan, median ${good[good.length >> 1]} ms`);
  }
  for (const shows of names) for (const scans of names) {
    const [a, b] = [await open(shows), await open(scans)];
    await sleep(1500);
    await accept(b, await code(a));
    const one = await within(8000, a, b);
    let two = null;
    if (one === null) {
      await accept(a, await code(b));
      two = await within(8000, a, b);
    }
    if (one === null && two === null) failed++;
    console.log(`${shows.padEnd(8)} <- ${scans.padEnd(8)} ${one !== null ? `one scan, ${one} ms` : two !== null ? `two scans, ${two} ms after the second` : 'NO CONNECTION'}`);
    await a.close();
    await b.close();
  }
  for (const e of new Set(errors)) console.log('page error:', e);
} finally {
  await Promise.all([chrome, ...Object.values(others)].map(b => b.close()));
  hub.close();
  await server.close();
  fs.rmSync(state, { recursive: true, force: true });
  setTimeout(() => process.exit(failed || errors.length ? 1 : 0), 400);
}
