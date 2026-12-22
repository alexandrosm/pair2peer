// What happens when a phone changes network while its code is on screen? (Linux, root, iproute2)
// Two network namespaces stand in for two phones on one LAN (10.78.0.0/24). Phone A starts on
// another network (10.79.0.0/24), gets its code, then moves to the LAN, as someone does after
// being told "make sure both phones are on the same Wi-Fi". Then the phones scan each other.
//
//   npm run build && sudo node lab/network-switch/switch.mjs [--rounds 3] [--hide] [--both]
//                                       [--query '?flags=one-scan']
//
// --hide puts another tab in front of A during the move, like opening the Wi-Fi settings.
// --both starts B on a third network (10.80.0.0/24) and moves it too, so neither code is current.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { chromePath, sleep } from '../../test/e2e/helpers.mjs';
import { decode } from '../../src/codec/sdp-codec-v3.js';

const arg = (name, fallback) => { const i = process.argv.indexOf(name); return i < 0 ? fallback : process.argv[i + 1]; };
const rounds = Number(arg('--rounds', 3));
const hide = process.argv.includes('--hide');
const both = process.argv.includes('--both');
const query = arg('--query', '');
const self = fileURLToPath(import.meta.url);
const ip = (...a) => execFileSync('ip', a, { stdio: ['ignore', 'pipe', 'pipe'] });
const quiet = (...a) => { try { ip(...a); } catch { /* not there */ } };

if (process.argv.includes('--serve')) {   // runs inside a namespace, so the page is on its localhost
  const { startServer } = await import('../../test/e2e/helpers.mjs');
  console.log((await startServer()).url);
} else {
  const down = () => { quiet('netns', 'del', 'p2psA'); quiet('netns', 'del', 'p2psB'); };
  const children = [];
  const browsers = [];
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'p2p-switch-'));
  const address = (ns, a) => { ip('-n', ns, 'addr', 'flush', 'dev', 'wlan0'); ip('-n', ns, 'addr', 'add', a, 'dev', 'wlan0'); };

  async function phone(ns) {
    const server = spawn('ip', ['netns', 'exec', ns, process.execPath, self, '--serve']);
    children.push(server);
    const url = await new Promise((resolve, reject) => {
      server.stdout.once('data', d => resolve(String(d).trim()));
      server.once('exit', () => reject(new Error('page server exited')));
    });
    const wrapper = path.join(tmp, `chrome-${ns}`);
    fs.writeFileSync(wrapper, `#!/bin/sh\nexec ip netns exec ${ns} "${chromePath()}" "$@"\n`, { mode: 0o755 });
    const browser = await puppeteer.launch({
      executablePath: wrapper, pipe: true,
      args: ['--headless=new', '--no-sandbox', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
    });
    browsers.push(browser);
    const page = await browser.newPage();
    await page.goto(url + query);
    await page.waitForFunction(() => window.pair2peer?.code?.length > 0);
    return { browser, page };
  }
  const code = p => p.page.evaluate(() => Array.from(pair2peer.code || []));
  const addresses = c => decode(Uint8Array.from(c)).cands.map(x => x.addr ?? x.ip ?? x.address).join(',');

  try {
    for (let round = 1; round <= rounds; round++) {
      down();
      ip('netns', 'add', 'p2psA'); ip('netns', 'add', 'p2psB');
      ip('link', 'add', 'wlan0', 'netns', 'p2psA', 'type', 'veth', 'peer', 'name', 'wlan0', 'netns', 'p2psB');
      for (const ns of ['p2psA', 'p2psB']) { ip('-n', ns, 'link', 'set', 'lo', 'up'); ip('-n', ns, 'link', 'set', 'wlan0', 'up'); }
      address('p2psA', '10.79.0.5/24');
      address('p2psB', both ? '10.80.0.6/24' : '10.78.0.6/24');
      const a = await phone('p2psA');
      const b = await phone('p2psB');
      const before = addresses(await code(a));
      const settingsTab = hide ? await a.browser.newPage() : null;
      if (settingsTab) await settingsTab.bringToFront();
      address('p2psA', '10.78.0.5/24');
      if (both) address('p2psB', '10.78.0.6/24');
      await sleep(4000);
      if (settingsTab) { await a.page.bringToFront(); await settingsTab.close(); }
      await sleep(1500);
      const after = addresses(await code(a));
      const t0 = Date.now();
      let ok = false;
      while (!ok && Date.now() - t0 < 90000) {
        const [ca, cb] = await Promise.all([code(a), code(b)]);
        await Promise.all([a.page.evaluate(c => pair2peer.accept(c), cb), b.page.evaluate(c => pair2peer.accept(c), ca)]);
        await sleep(120);
        const up = await Promise.all([a, b].map(p => p.page.evaluate(() => pair2peer.connected)));
        ok = up.every(Boolean);
      }
      console.log(`round ${round}: code before the move ${before}, after ${after}; A ${await a.page.evaluate(() => pair2peer.role)}; ${ok ? `connected ${((Date.now() - t0) / 1000).toFixed(1)} s after scanning started` : 'no connection in 90 s'}`);
      await Promise.all(browsers.splice(0).map(x => x.close()));
      children.splice(0).forEach(c => c.kill());
    }
  } finally {
    await Promise.all(browsers.map(x => x.close().catch(() => {})));
    children.forEach(c => c.kill());
    down();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
