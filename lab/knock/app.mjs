// The app itself with the knock experiment on, between two separate network stacks, in a Chrome that
// refuses changed ICE credentials (--today: one that allows them). One scan per round, by B.
//
//   npm run build && sudo node lab/knock/app.mjs [--rounds 10] [--today]
import fs from 'node:fs';
import { execFileSync, spawn } from 'node:child_process';
import puppeteer from 'puppeteer-core';
import { chromePath, sleep } from '../../test/e2e/helpers.mjs';

const at = process.argv.indexOf('--rounds');
const rounds = at < 0 ? 10 : Number(process.argv[at + 1]);
const flags = process.argv.includes('--today') ? [] : ['--force-fieldtrials=WebRTC-NoSdpMangleUfrag/Enabled/'];

const quiet = (...a) => { try { execFileSync(a[0], a.slice(1), { stdio: 'pipe' }); } catch { /* not there */ } };
async function phones(loss, slow) {   // two network stacks joined by a cable, optionally dropping packets
  const children = [], out = [], ip = (...a) => execFileSync('ip', a, { stdio: 'pipe' });
  quiet('ip', 'netns', 'del', 'p2pkA'); quiet('ip', 'netns', 'del', 'p2pkB');
  ip('netns', 'add', 'p2pkA'); ip('netns', 'add', 'p2pkB');
  ip('link', 'add', 'wlan0', 'netns', 'p2pkA', 'type', 'veth', 'peer', 'name', 'wlan0', 'netns', 'p2pkB');
  for (const [ns, addr] of [['p2pkA', '192.168.78.5/24'], ['p2pkB', '192.168.78.6/24']]) {
    ip('-n', ns, 'link', 'set', 'lo', 'up'); ip('-n', ns, 'addr', 'add', addr, 'dev', 'wlan0'); ip('-n', ns, 'link', 'set', 'wlan0', 'up');
    if (loss) ip('netns', 'exec', ns, 'iptables', '-A', 'INPUT', '-i', 'wlan0', '-m', 'statistic', '--mode', 'random', '--probability', String(loss), '-j', 'DROP');
    const srv = spawn('ip', ['netns', 'exec', ns, process.execPath, 'lab/network-switch/switch.mjs', '--serve']);
    children.push(srv);
    const url = await new Promise(r => srv.stdout.once('data', d => r(String(d).trim())));
    const wrapper = `/tmp/chrome-${ns}`;
    fs.writeFileSync(wrapper, `#!/bin/sh\nexec ip netns exec ${ns} "${chromePath()}" "$@"\n`, { mode: 0o755 });
    const browser = await puppeteer.launch({ executablePath: wrapper, pipe: true, args: ['--headless=new', '--no-sandbox', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', ...flags] });
    const page = await browser.newPage();
    if (slow > 1) await page.emulateCPUThrottling(slow);
    await page.goto(`${url}?flags=knock`);
    await page.waitForFunction(() => window.pair2peer?.code?.length > 0);
    out.push({ page, browser });
  }
  return { a: out[0], b: out[1], async close() { await Promise.all(out.map(o => o.browser.close())); children.forEach(c => c.kill()); quiet('ip', 'netns', 'del', 'p2pkA'); quiet('ip', 'netns', 'del', 'p2pkB'); } };
}


let failed = 0;
for (const [label, loss, slow] of [['clean', 0, 1], ['5% loss', 0.05, 1], ['5% loss, 6x slower', 0.05, 6]]) {
  const times = [];
  const n = slow > 1 ? Math.ceil(rounds / 2) : rounds;
  for (let r = 0; r < n; r++) {
    const { a, b, close } = await phones(loss, slow);
    try {
      await sleep(slow > 1 ? 12000 : 3000);   // someone aiming the camera
      const code = await a.page.evaluate(() => Array.from(pair2peer.code));
      const t0 = Date.now();
      await b.page.evaluate(c => pair2peer.accept(c), code);
      await Promise.all([a, b].map(d => d.page.waitForFunction(() => pair2peer.connected, { timeout: 25000 })));
      times.push(Date.now() - t0);
    } catch (err) {
      failed++;
      console.log(`${label}: FAILED (${err.message})`);
    } finally { await close(); }
  }
  times.sort((x, y) => x - y);
  console.log(`${label}: ${times.length}/${n} connected; median ${times[times.length >> 1]} ms, slowest ${times.at(-1)} ms`);
}
process.exit(failed ? 1 : 0);
