// The hub with three phones that each have an address of their own, like on a real network: three
// network namespaces on a bridge, one Chrome in each. All scan at the same moment. Then a fourth
// check: two linked phones, one of which scans the hub, and the other finds its own way there.
//
//   npm run build && sudo node lab/super-hub/separate.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import puppeteer from 'puppeteer-core';
import { chromePath, sleep } from '../../test/e2e/helpers.mjs';
import { startHub } from './hub.mjs';

const ip = (...a) => execFileSync('ip', a, { stdio: 'pipe' });
const quiet = (...a) => { try { ip(...a); } catch { /* not there */ } };
const NS = ['p2phA', 'p2phB', 'p2phC'];
const down = () => { NS.forEach(n => quiet('netns', 'del', n)); quiet('link', 'del', 'p2phbr'); };
const children = [];
const browsers = [];
const state = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-'));
let hub;
let failed = false;
try {
  down();
  ip('link', 'add', 'p2phbr', 'type', 'bridge');
  ip('addr', 'add', '192.168.79.1/24', 'dev', 'p2phbr');
  ip('link', 'set', 'p2phbr', 'up');
  const urls = [];
  for (const [i, ns] of NS.entries()) {
    ip('netns', 'add', ns);
    ip('link', 'add', `p2ph${i}`, 'type', 'veth', 'peer', 'name', 'wlan0', 'netns', ns);
    ip('link', 'set', `p2ph${i}`, 'master', 'p2phbr', 'up');
    ip('-n', ns, 'link', 'set', 'lo', 'up');
    ip('-n', ns, 'addr', 'add', `192.168.79.${11 + i}/24`, 'dev', 'wlan0');
    ip('-n', ns, 'link', 'set', 'wlan0', 'up');
    const srv = spawn('ip', ['netns', 'exec', ns, process.execPath, 'lab/network-switch/switch.mjs', '--serve']);
    children.push(srv);
    urls.push(await new Promise(r => srv.stdout.once('data', d => r(String(d).trim()))));
  }
  hub = await startHub({ state, address: '192.168.79.1', port: 4435, log() {} });
  for (const [label, flags] of [['today', []], ['changed credentials refused', ['--force-fieldtrials=WebRTC-NoSdpMangleUfrag/Enabled/']]]) {
    const own = await Promise.all(NS.map(ns => {
      const wrapper = path.join(state, `chrome-${ns}`);
      fs.writeFileSync(wrapper, `#!/bin/sh\nexec ip netns exec ${ns} "${chromePath()}" "$@"\n`, { mode: 0o755 });
      return puppeteer.launch({ executablePath: wrapper, pipe: true, args: ['--headless=new', '--no-sandbox', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', ...flags] });
    }));
    browsers.push(...own);
    const open = () => Promise.all(own.map(async (b, i) => {
      const page = await (await b.createBrowserContext()).newPage();
      await page.goto(`${urls[i]}?flags=group`);
      await page.waitForFunction(() => window.pair2peer?.code?.length > 0);
      return page;
    }));
    const scan = (p, code) => p.evaluate(c => pair2peer.accept(c), Array.from(code));
    const members = n => p => p.waitForFunction(k => pair2peer.members.length === k, { timeout: 15000 }, n);
    for (let round = 0; round < 2; round++) {
      const pages = await open();
      await sleep(2500);
      const t = Date.now();
      if (round % 2 === 0) {
        await Promise.all(pages.map(p => scan(p, hub.code)));
        await Promise.all(pages.map(members(3)));
        console.log(`ok  ${label}: three at once, all linked after ${Date.now() - t} ms`);
      } else {
        await scan(pages[1], await pages[0].evaluate(() => Array.from(pair2peer.code)));
        await Promise.all(pages.slice(0, 2).map(members(1)));
        await pages[0].click('#add-device');
        await pages[0].waitForFunction(() => pair2peer.phase === 'offering');
        const t2 = Date.now();
        await scan(pages[0], hub.code);
        await Promise.all(pages.slice(0, 2).map(members(2)));
        console.log(`ok  ${label}: the other phone found the hub by itself, ${Date.now() - t2} ms after the scan`);
      }
      await Promise.all(pages.map(p => p.browserContext().close()));
      while (hub.group.size) await sleep(100);   // up to half a minute if a phone goes without a word
    }
  }
  assert.equal(hub.group.size, 0);
} catch (err) {
  failed = true;
  console.error('FAILED', err);
} finally {
  await Promise.all(browsers.map(b => b.close().catch(() => {})));
  hub?.close();
  children.forEach(c => c.kill());
  down();
  fs.rmSync(state, { recursive: true, force: true });
  setTimeout(() => process.exit(failed ? 1 : 0), 500);
}
