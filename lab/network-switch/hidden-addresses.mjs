// Can two phones pair before either has allowed the camera? Until then browsers hide the phone's
// address behind an mDNS name, which the other phone has to look up by multicast. Some Wi-Fi
// networks drop multicast between devices. (Linux, root, iproute2, iptables)
//
//   npm run build && sudo node lab/network-switch/hidden-addresses.mjs [--rounds 3]
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import puppeteer from 'puppeteer-core';
import { chromePath } from '../../test/e2e/helpers.mjs';

const rounds = Number(process.argv[process.argv.indexOf('--rounds') + 1]) || 3;
const ip = (...a) => execFileSync('ip', a, { stdio: 'pipe' });
const quiet = (...a) => { try { ip(...a); } catch { /* not there */ } };
const down = () => { quiet('netns', 'del', 'p2psA'); quiet('netns', 'del', 'p2psB'); };

for (const [name, camera, block] of [
  ['first phone allowed the camera', true, false], ['first phone allowed the camera, no multicast', true, true],
  ['no camera yet', false, false], ['no camera yet, no multicast', false, true],
]) {
  const out = [];
  for (let k = 0; k < rounds; k++) {
    down();
    for (const ns of ['p2psA', 'p2psB']) ip('netns', 'add', ns);
    ip('link', 'add', 'wlan0', 'netns', 'p2psA', 'type', 'veth', 'peer', 'name', 'wlan0', 'netns', 'p2psB');
    for (const [ns, a] of [['p2psA', '10.78.0.5/24'], ['p2psB', '10.78.0.6/24']]) {
      ip('-n', ns, 'link', 'set', 'lo', 'up');
      ip('-n', ns, 'addr', 'add', a, 'dev', 'wlan0');
      ip('-n', ns, 'link', 'set', 'wlan0', 'up');
      ip('-n', ns, 'route', 'add', 'default', 'dev', 'wlan0');
      if (block) {   // drop arriving multicast, as an access point that filters it would
        execFileSync('ip', ['netns', 'exec', ns, 'iptables', '-A', 'INPUT', '-d', '224.0.0.0/4', '-i', 'wlan0', '-j', 'DROP'], { stdio: 'pipe' });
      }
    }
    const children = [];
    const phone = async (ns, allowed) => {
      const server = spawn('ip', ['netns', 'exec', ns, process.execPath, 'lab/network-switch/switch.mjs', '--serve']);
      children.push(server);
      const url = await new Promise(r => server.stdout.once('data', d => r(String(d).trim())));
      const wrapper = `/tmp/chrome-${ns}`;
      fs.writeFileSync(wrapper, `#!/bin/sh\nexec ip netns exec ${ns} "${chromePath()}" "$@"\n`, { mode: 0o755 });
      const browser = await puppeteer.launch({ executablePath: wrapper, pipe: true, args: ['--headless=new', '--no-sandbox',
        '--use-fake-device-for-media-stream', allowed ? '--use-fake-ui-for-media-stream' : '--deny-permission-prompts'] });
      return { browser, url };
    };
    const A = await phone('p2psA', camera);
    const B = await phone('p2psB', false);
    const a = await A.browser.newPage();
    await a.goto(A.url);
    await a.waitForFunction(() => pair2peer.code?.length > 0);
    const b = await B.browser.newPage();
    await b.goto(B.url + await a.evaluate(() => new URL(pair2peer.link).hash));
    await b.waitForFunction(() => pair2peer.phase === 'answered');
    const t = Date.now();
    await a.evaluate(c => pair2peer.accept(c), await b.evaluate(() => Array.from(pair2peer.code)));
    out.push(await a.waitForFunction(() => pair2peer.connected, { timeout: 12000 }).then(() => `${Date.now() - t} ms`, () => 'no connection'));
    await A.browser.close();
    await B.browser.close();
    children.forEach(c => c.kill());
  }
  console.log(`${name}: ${out.join(', ')}`);
}
down();
