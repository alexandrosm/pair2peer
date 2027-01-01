// The app in Chrome against the hub, today and with changed ICE credentials refused, as a coming Chrome does. (That one opens hundreds of sockets for each phone. Four phones on one of GitHub's Windows computers
// are too many for that, and so it's only for Linux.)
//
//   npm run build && (cd hub && npm install) && node hub/test/join.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { enter, startServer, launchBrowser, openApp, sleep } from '../../test/e2e/helpers.mjs';
import { startHub } from '../hub.mjs';

const server = await startServer();
const state = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-'));
const quiet = { state, port: 4434, app: server.url, log() {} };
const members = n => d => d.page.waitForFunction(k => pair2peer.members.length === k, { timeout: 15000 }, n);
let hub = await startHub(quiet);
const same = String(hub.code);
let t = 0, said = [];            // what the pages have said since then
const check = async (name, fn) => {
  [t, said] = [Date.now(), []];
  try { await fn(); } catch (err) { console.log(`FAIL ${name} (${Date.now() - t} ms)\n${said.join('\n')}`); throw err; }
  console.log(`ok  ${name} (${Date.now() - t} ms)`);
};

try {
  for (const [label, flags] of [['today', []], ...(process.platform === 'linux' ? [['changed credentials refused', ['--force-fieldtrials=WebRTC-NoSdpMangleUfrag/Enabled/']]] : [])]) {
    const browser = await launchBrowser(flags);
    let count = 0;
    const listen = (page, who = ++count) => page.on('console', m => { if (!/^(Mail:|WebSocket)/.test(m.text())) said.push(`${String(Date.now() - t).padStart(7)} phone ${who}: ${m.text().slice(0, 200)}`); });
    const open = (query = '') => openApp(browser, server.url + query, { as: listen });
    const scan = d => d.page.evaluate(c => pair2peer.accept(c), Array.from(hub.code));
    const close = devs => Promise.all(devs.map(d => d.context.close()));
    try {
      await check(`${label}: a phone joins with one scan of the permanent code, ten times over`, async () => {
        const times = [];
        for (let i = 0; i < 10; i++) {
          const d = await open();
          await sleep(1200);
          const t = Date.now();
          assert.equal(await scan(d), 'answered');
          await members(1)(d);
          times.push(Date.now() - t);
          await d.page.waitForFunction(() => pair2peer.members[0].hub, { timeout: 3000 });
          assert.deepEqual((await d.page.evaluate(() => pair2peer.members[0].can)).sort(), ['introduce', 'invite', 'reachable', 'state', 'store']);
          assert.deepEqual(d.errors, []);
          await close([d]);
        }
        console.log(`      from scan to joined: median ${times.sort((x, y) => x - y)[5]} ms, slowest ${times[9]} ms`);
      });
      await check(`${label}: three phones at once end up linked to the hub and each other`, async () => {
        const devs = [await open(), await open(), await open()];
        await sleep(1500);
        await Promise.all(devs.map(scan));
        await Promise.all(devs.map(members(3)));
        await close(devs);
      });
      await check(`${label}: a phone shows the hub's code, and those it was with get to the hub by themselves`, async () => {
        const [a, b, c] = [await open(), await open(), await open()];
        await b.page.evaluate(x => pair2peer.accept(x), await a.page.evaluate(() => Array.from(pair2peer.code)));
        await Promise.all([a, b].map(members(1)));
        await a.page.waitForFunction(() => pair2peer.phase === 'offering', { timeout: 12000 });
        await scan(a);
        await Promise.all([a, b].map(members(2)));
        await a.page.waitForFunction(l => pair2peer.link === l, { timeout: 5000 }, hub.link);
        const d = await open(new URL(await a.page.evaluate(() => pair2peer.link)).hash);
        await Promise.all([a, b, d].map(members(3)));
        await close([a, b, c, d]);
      });
      await check(`${label}: the drawing is still there after everyone left and the hub restarted`, async () => {
        const [a, a2] = [await open(), await open()];
        await Promise.all([a, a2].map(scan));
        await Promise.all([a, a2].map(members(2)));
        const before = hub.store.strokesIn('all');
        await enter(a, 'draw', 'Everyone');
        const box = await (await a.page.$('#board')).boundingBox();
        await a.page.mouse.move(box.x + 20, box.y + 20);
        await a.page.mouse.down();
        await a.page.mouse.move(box.x + 90, box.y + 60, { steps: 3 });
        await a.page.mouse.up();
        await sleep(500);
        assert.equal(hub.store.strokesIn('all'), before + 1);
        await close([a, a2]);
        hub.close();
        await sleep(1000);
        hub = await startHub(quiet);
        assert.equal(String(hub.code), same, 'the printed code still works');
        const [b, b2] = [await open(), await open()];
        for (const d of [b, b2]) await scan(d);
        await Promise.all([b, b2].map(members(2)));
        for (const d of [b, b2]) await d.page.waitForFunction(k => pair2peer.rooms.find(r => r.kind === 'all')?.strokes === k, { timeout: 5000 }, before + 1);
        await close([b, b2]);
      });
      await check(`${label}: someone who hasn't read the code properly is turned away`, async () => {
        const d = await openApp(browser, server.url, { as: p => p.evaluateOnNewDocument(() => {
          const sign = SubtleCrypto.prototype.sign;
          SubtleCrypto.prototype.sign = async function (...args) { const mac = new Uint8Array(await sign.apply(this, args)); mac[0] ^= 1; return mac.buffer; };
        }) });
        await sleep(1000);
        const before = hub.group.size;
        let joined = 0;
        hub.group.addEventListener('join', () => joined++);
        await scan(d);
        await sleep(3000);
        assert.deepEqual([joined, hub.group.size], [0, before]);
        await close([d]);
      });
    } finally { await browser.close(); }
  }
} finally {
  hub.close();
  await server.close();
  fs.rmSync(state, { recursive: true, force: true });
  setTimeout(() => process.exit(process.exitCode), 500);
}
