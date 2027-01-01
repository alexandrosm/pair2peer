// The part of hub/test/join.mjs that takes so long on Windows with the coming ban, with what the pages say.
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { startServer, launchBrowser, openApp, sleep } from '../test/e2e/helpers.mjs';
import { startHub } from '../hub/hub.mjs';
const server = await startServer(), state = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-'));
const hub = await startHub({ state, port: 4434, app: server.url, log() {} });
const browser = await launchBrowser(['--force-fieldtrials=WebRTC-NoSdpMangleUfrag/Enabled/']);
for (let i = 0; i < 6; i++) {
  const t = Date.now(), logs = [], say = (who, text) => logs.push([Date.now(), who, text]);
  const open = async (name, hash = '') => openApp(browser, server.url + hash, { as: async p => { p.on('console', m => { const text = m.text(); if (!/^(Mail:|WebSocket)/.test(text)) say(name, text.slice(0, 200)); }); } });
  const members = n => d => d.page.waitForFunction(k => pair2peer.members.length === k, { timeout: 45000 }, n);
  const [a, b, c] = [await open('A'), await open('B'), await open('C')];
  try {
    say('-', 'B scans A');
    await b.page.evaluate(x => pair2peer.accept(x), await a.page.evaluate(() => Array.from(pair2peer.code)));
    await Promise.all([a, b].map(members(1))); say('-', 'A and B are linked');
    await a.page.waitForFunction(() => pair2peer.phase === 'offering', { timeout: 12000 });
    say('-', 'A scans the hub');
    await a.page.evaluate(x => pair2peer.accept(x), Array.from(hub.code));
    await Promise.all([a, b].map(members(2))); say('-', 'A and B are at the hub');
    await a.page.waitForFunction(l => pair2peer.link === l, { timeout: 5000 }, hub.link);
    const d = await open('D', new URL(await a.page.evaluate(() => pair2peer.link)).hash); say('-', 'D has the link');
    await Promise.all([a, b, d].map(members(3))); say('-', 'all are linked');
    await d.context.close();
  } catch (err) { say('-', `FAILED ${err.message.split('\n')[0]}`); }
  console.log(`== try ${i + 1}: ${Date.now() - t} ms`);
  const slow = Date.now() - t > 9000;
  if (slow || i === 0) for (const [at, who, text] of logs) console.log(`${String(at - t).padStart(7)} ${who} ${text}`);
  await Promise.all([a, b, c].map(x => x.context.close()));
}
await browser.close(); await hub.close(); await server.close(); process.exit();
