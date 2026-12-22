#!/usr/bin/env node
// Randomized pairing stress test (not part of npm test; run with npm run test:stress [rounds]).
//
// Two browser contexts pair the way two people do: each "camera" keeps reading the other screen,
// with scan latency, so it sometimes reads what the screen showed up to LAG_MS ago. Now and then a
// device reloads in the middle. Every round must connect; the script reports how long it took.

import { startServer, launchBrowser, openApp, sleep, BROWSERS } from '../e2e/helpers.mjs';

const ROUNDS = Number(process.argv[2]) || 20;
const LAG_MS = Number(process.env.LAG_MS) || 300;
const RELOAD_CHANCE = Number(process.env.RELOAD_CHANCE) || 0.35;   // per round
const AS = BROWSERS[process.env.AS || 'chrome'];   // AS=iphone or AS=strict: see helpers.mjs
const FLAGS = process.env.FLAGS || 'none';         // FLAGS=knock: with an experiment on
const TIMEOUT_MS = 30000;

const server = await startServer();
const url = `${server.url}?flags=${FLAGS}`;
const browser = await launchBrowser();
const results = [];

async function track(dev) {
  // history of what this device's screen showed, with timestamps
  const code = await dev.page.evaluate(() => Array.from(pair2peer.code || []));
  const last = dev.history[dev.history.length - 1];
  if (code.length && (!last || last.code.join() !== code.join())) dev.history.push({ at: Date.now(), code });
  return dev.page.evaluate(() => pair2peer.connected);
}

function seenBy(dev) {
  // the other screen as of a random moment within the last LAG_MS
  const t = Date.now() - Math.random() * LAG_MS;
  const h = dev.history;
  for (let i = h.length - 1; i >= 0; i--) if (h[i].at <= t) return h[i].code;
  return h[0]?.code;
}

try {
  for (let round = 1; round <= ROUNDS; round++) {
    const a = Object.assign(await openApp(browser, url, { as: AS }), { history: [] });
    const b = Object.assign(await openApp(browser, url, { as: AS }), { history: [] });
    const reloadAt = Math.random() < RELOAD_CHANCE ? 50 + Math.random() * 600 : Infinity;
    const who = Math.random() < 0.5 ? a : b;
    const t0 = Date.now();
    const log = [];   // TRACE=<ms>: print what both devices logged in rounds slower than that
    for (const [n, d] of [['A', a], ['B', b]]) d.page.on('console', m => log.push(`  ${Date.now() - t0} ${n} ${m.text()}`));
    let reloaded = false;
    let ok = false;
    while (Date.now() - t0 < TIMEOUT_MS) {
      const [ca, cb] = await Promise.all([track(a), track(b)]);
      if (ca && cb) { ok = true; break; }
      if (!reloaded && Date.now() - t0 > reloadAt) {
        reloaded = true;
        await who.page.reload({ waitUntil: 'load' });
        await who.page.waitForFunction(() => window.pair2peer?.code?.length > 0, { timeout: 15000 });
        who.history = [];
        continue;
      }
      // each camera scans at its own moment
      const scans = [[a, seenBy(b)], [b, seenBy(a)]].filter(([, code]) => code && Math.random() < 0.8);
      await Promise.all(scans.map(([dev, code]) => sleep(Math.random() * 80).then(() => dev.page.evaluate(c => pair2peer.accept(c), code))));
      await sleep(60 + Math.random() * 120);
    }
    const ms = Date.now() - t0;
    if (process.env.TRACE && ms > Number(process.env.TRACE)) console.log(log.join('\n'));
    results.push({ ok, ms, reloaded });
    console.log(`round ${String(round).padStart(2)}: ${ok ? 'connected' : 'FAILED   '} in ${(ms / 1000).toFixed(1)} s${reloaded ? ' (one device reloaded)' : ''}`);
    await a.context.close();
    await b.context.close();
  }
} finally {
  await browser.close();
  await server.close();
}

const times = results.filter(r => r.ok).map(r => r.ms).sort((x, y) => x - y);
const failed = results.filter(r => !r.ok).length;
const pct = p => times.length ? (times[Math.min(times.length - 1, Math.floor(p * times.length))] / 1000).toFixed(1) : '-';
console.log(`\n${results.length - failed}/${results.length} connected; median ${pct(0.5)} s, 90th percentile ${pct(0.9)} s, slowest ${pct(1)} s`);
process.exit(failed ? 1 : 0);
