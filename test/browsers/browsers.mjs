// Every pair of browser engines, both ways round, with one scan. If that isn't enough it counts as a
// failure, and a second scan follows after 8 seconds, as people do it. And each engine with the hub.
// Then without a scan: whoever has met the hub, or has met Chrome, only opens the app again. And through a relay, with two
// scans, when there's no direct way: through one that the first has in its settings, and with nothing set up, over the internet.
//
//   (cd test/browsers && npm install && npm run install-browsers) && (cd lab/super-hub && npm install)
//   npm run build && npm run test:browsers
//
// WebKit here is Safari's engine on Linux, not Safari: it has no camera, so it hides its addresses
// behind .local names. HIDDEN=1 leaves them hidden; they only resolve where multicast works.

import { firefox, webkit } from 'playwright-core';
import { startServer, launchBrowser, openApp, sleep } from '../e2e/helpers.mjs';
import { startHub, lanAddress } from '../../lab/super-hub/hub.mjs';
import { startRelay } from '../../lab/relay/turn.mjs';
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
// Chrome as it will be when pages can't change ICE credentials any more.
const strict = await launchBrowser(['--force-fieldtrials=WebRTC-NoSdpMangleUfrag/Enabled/']);
const errors = [];
// A star means: with the switch on for what gives the strict one and Firefox one scan (src/pairing/names.js). The strict one
// turns that on by itself.
// `relay`: it has this one in its settings, and gets nowhere without it until window.walled is false. `free`: where the free
// relay is that the app uses over the internet, and likewise. `home`: there's no wall.
const wall = ({ relay, free, home = false }) => {
  if (relay) localStorage['pair2peer.settings'] ??= JSON.stringify({ relay });
  window.walled = !home;
  const real = o => ({ ...o, urls: [...new Set([o.urls].flat().map(u => (/^turns?:turn\.evan-brass\.net\b/.test(u) ? free : /^stun:stun\.l\.google/.test(u) ? free.replace('turn:', 'stun:') : u)))] });
  window.RTCPeerConnection = class extends RTCPeerConnection { constructor(config) { super({ ...config, ...(free && { iceServers: (config?.iceServers ?? []).map(real) }), ...(window.walled && { iceTransportPolicy: 'relay' }) }); } };
};
const open = async (starred, { relay = null, free = null, home = false } = {}) => {
  const [name, star] = starred.split(/(?=\*)/), url = server.url + (star ? '?flags=names' : '');
  if (name === 'chrome' && (relay || free)) return (await openApp(chrome, url, { as: page => page.evaluateOnNewDocument(wall, { relay, free, home }) })).page;
  if (name === 'chrome') return (await openApp(chrome, url)).page;
  if (name === 'strict') return (await openApp(strict, url)).page;
  const page = await (await others[name].newContext()).newPage();
  // With the camera on, Safari shows real addresses. This one has no camera, so put them in.
  if (name === 'webkit' && !process.env.HIDDEN) await page.addInitScript(ip => {
    const { get } = Object.getOwnPropertyDescriptor(RTCPeerConnection.prototype, 'localDescription');
    Object.defineProperty(RTCPeerConnection.prototype, 'localDescription', { get() {
      const d = get.call(this);
      return d && { type: d.type, sdp: d.sdp.replace(/\S+\.local/g, ip) };
    } });
  }, lanAddress());
  if (relay || free) await page.addInitScript(wall, { relay, free, home });
  page.on('pageerror', e => errors.push(`${name}: ${e.message}`));
  await page.goto(url);
  for (let i = 0; i < 100 && !await page.evaluate(() => window.pair2peer?.code?.length > 0); i++) await sleep(100);
  return page;
};
const code = p => p.evaluate(() => Array.from(pair2peer.code ?? []));
const accept = (p, c) => p.evaluate(x => pair2peer.accept(x), c);
const within = async (ms, ...pages) => {
  const t = Date.now();
  while (Date.now() - t < ms) {
    if ((await Promise.all(pages.map(p => p.evaluate(() => window.pair2peer?.connected).catch(() => false)))).every(Boolean)) return Date.now() - t;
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
      if (!i) {
        await sleep(1000);
        await p.reload();
        const ms = await within(8000, p);
        if (ms === null) failed++;
        console.log(`hub    <- ${name.padEnd(8)} opened again: ${ms === null ? 'NO CONNECTION' : `${ms} ms, no scan`}`);
      }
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
    if (one === null) failed++;   // the second scan is only there to show whether that still works
    console.log(`${shows.padEnd(8)} <- ${scans.padEnd(8)} ${one !== null ? `one scan, ${one} ms` : two !== null ? `two scans, ${two} ms after the second` : 'NO CONNECTION'}`);
    await a.close();
    await b.close();
  }
  for (const name of names) {
    const [a, b] = [await open('chrome'), await open(name)];
    await sleep(1000);
    await accept(b, await code(a));
    await within(8000, a, b);
    await sleep(1000);
    for (const [who, page] of [['it', b], ['Chrome', a]]) {
      await page.reload();
      const ms = await within(25000, a, b);
      if (ms === null) failed++;
      console.log(`chrome -- ${name.padEnd(8)} ${who} is opened again: ${ms === null ? 'NO CONNECTION' : `${ms} ms, no scan`}`);
      await sleep(1000);
    }
    // Now it keeps calling Chrome, which isn't there any more. A stranger must get in all the same.
    await a.close();
    await b.reload();
    await sleep(2500);
    const c = await open('chrome');
    await accept(c, await code(b));
    const ms = await within(5000, b, c);
    if (ms === null) failed++;
    console.log(`${name.padEnd(8)} <- chrome   while calling someone else: ${ms === null ? 'NO CONNECTION' : `one scan, ${ms} ms`}`);
    await b.close();
    await c.close();
  }
  // Face to face each camera sees the other's screen, whatever is on it. Then no pair may notice.
  const all = ['strict', 'firefox', 'webkit'];
  for (const [x, y] of [...all.flatMap((x, i) => all.slice(i).map(y => [x, y])), ['strict*', 'firefox*']]) {
    const [a, b] = [await open(x), await open(y)];
    await sleep(1000);
    let on = true;
    const watch = async (eye, screen, delay) => {
      for (await sleep(delay); on; await sleep(150)) {
        const seen = await code(screen);
        if (on && seen.length) await accept(eye, seen);
      }
    };
    const eyes = [watch(a, b, 0), watch(b, a, 300)];
    const ms = await within(5000, a, b);
    on = false;
    await Promise.allSettled(eyes);
    if (ms === null) failed++;
    console.log(`${x.padEnd(8)} == ${y.padEnd(8)} face to face: ${ms === null ? 'NO CONNECTION' : `${ms} ms`}`);
    await a.close();
    await b.close();
  }
  // Only a Firefox that has never met the strict one needs the second scan, and should say so at once. Otherwise they don't,
  // given a few seconds to aim, and nobody else should notice it.
  for (const [shows, scans] of [['strict', 'strict'], ['strict', 'firefox'], ['strict', 'webkit'], ['webkit', 'strict'], ['firefox', 'strict'], ['firefox*', 'strict'], ['firefox', 'strict*'],
    ['firefox*', 'strict*'], ['strict*', 'firefox*'], ['strict*', 'strict*'], ['webkit*', 'strict*'], ['firefox*', 'chrome'], ['firefox*', 'firefox*'], ['firefox*', 'webkit']]) {
    const [a, b] = [await open(shows), await open(scans)];
    await sleep(shows === 'firefox*' && scans.startsWith('strict') ? 5000 : 1500);
    const cannot = shows === 'firefox' && scans.startsWith('strict');
    await accept(b, await code(a));
    let good;
    if (cannot) {
      await sleep(300);
      good = /their camera (has to )?see this code/.test(await b.evaluate(() => document.querySelector('#status').textContent));
      await accept(a, await code(b));
    }
    const ms = await within(8000, a, b);
    if (ms === null || good === false) failed++;
    console.log(`${shows.padEnd(8)} <- ${scans.padEnd(8)} ${ms === null ? 'NO CONNECTION' : cannot ? `two scans, ${ms} ms after the second${good ? ', asked for at once' : ', NOT ASKED FOR'}` : `one scan, ${ms} ms`}`);
    await a.close();
    await b.close();
  }
  // Firefox meets the strict one for the first time: two scans. From then on it listens for it, and one is enough.
  {
    const [a, b] = [await open('firefox'), await open('strict')], took = [];
    for (let i = 0; i < 3; i++) {
      await sleep(i ? 5000 : 1500);
      await accept(b, await code(a));
      let ms = await within(i ? 15000 : 1500, a, b);   // (well under a second, unless the computer is busy)
      if (!i && ms === null) { await accept(a, await code(b)); ms = await within(8000, a, b); }
      if (ms === null) failed++;
      took.push(ms ?? 'NO CONNECTION');
      await sleep(1000);
      for (const p of [a, b]) await p.reload();
      await sleep(500);
    }
    console.log(`firefox  <- strict   meet for the first time: two scans, ${took[0]} ms after the second. The next times: one scan, ${took.slice(1).join(' and ')} ms`);
    await a.close();
    await b.close();
  }
  // The second scan comes while the reply is still on its way, which here names the desk rather than the offer.
  {
    const [a, b] = [await open('firefox*'), await open('strict*')];
    await sleep(3000);
    await accept(b, await code(a));
    const result = await accept(a, await code(b));
    const ms = await within(8000, a, b);
    if (ms === null || !['connecting', 'ignored'].includes(result)) failed++;     // ignored: it had arrived by then
    console.log(`firefox* <- strict*  two scans, one right after the other: ${result}, ${ms === null ? 'NO CONNECTION' : `${ms} ms`}`);
    await a.close();
    await b.close();
  }
  // No direct way for the first one, which has a relay. Where they meet, and then on their own once the way is clear.
  const relay = await startRelay({ address: lanAddress() });
  for (const shows of names) for (const scans of names) {
    const [a, b] = [await open(shows, { relay: { urls: [relay.url], username: relay.user, credential: relay.password } }), await open(scans)];
    await sleep(1000);
    await accept(b, await code(a));
    await sleep(1000);
    const t = Date.now(), result = await accept(a, await code(b)), ms = await within(8000, a, b);
    let direct = null;
    if (ms !== null) {
      while (Date.now() - t < 12000 && !await a.evaluate(() => pair2peer.members[0]?.relayed)) await sleep(50);
      await a.evaluate(() => { window.walled = false; });
      for (const since = Date.now(); Date.now() - since < 60000 && direct === null; await sleep(100)) if ((await Promise.all([a, b].map(p => p.evaluate(() => pair2peer.members[0]?.relayed)))).every(r => r === false)) direct = Date.now() - since;
    }
    if (ms === null || direct === null) failed++;
    console.log(`${shows.padEnd(8)} ~~ ${scans.padEnd(8)} through a relay: ${ms === null ? `${result}, NO CONNECTION` : `${ms} ms after the second scan`}${ms === null ? '' : `, ${direct === null ? 'NEVER DIRECT' : `direct ${(direct / 1000).toFixed(1)} s after there's a way`}`}`);
    await a.close();
    await b.close();
  }
  relay.close();
  // Nobody lets anybody in, and nobody has set up anything. The first one says that the other is somewhere else.
  const free = await startRelay({ address: lanAddress(), open: true });
  for (const shows of names) for (const scans of names) {
    const [a, b] = [await open(shows, { free: free.url }), await open(scans, { free: free.url })], t = Date.now();
    await a.evaluate(() => { document.querySelector('#cant-scan').click(); document.querySelector('#elsewhere').click(); });
    for (let i = 0; i < 100 && await a.evaluate(() => document.querySelector('#send-link').disabled); i++) await sleep(50);
    const ready = Date.now() - t;
    await accept(b, await code(a));
    await sleep(1000);
    const since = Date.now(), result = await accept(a, await code(b)), ms = await within(8000, a, b);
    if (ms === null) failed++;
    console.log(`${shows.padEnd(8)} ~~ ${scans.padEnd(8)} over the internet, through the free relay: the link was ready after ${ready} ms, ${ms === null ? `${result}, NO CONNECTION` : `connected ${Date.now() - since} ms after the reply`}`);
    await a.close();
    await b.close();
  }
  // And if they are in the same place after all, one scan is enough, as always.
  for (const shows of names) for (const scans of names) {
    const [a, b] = [await open(shows, { free: free.url, home: true }), await open(scans, { free: free.url, home: true })];
    await sleep(1000);
    await a.evaluate(() => { document.querySelector('#cant-scan').click(); document.querySelector('#elsewhere').click(); });
    for (let i = 0; i < 100 && await a.evaluate(() => document.querySelector('#send-link').disabled); i++) await sleep(50);
    await accept(b, await code(a));
    let ms = await within(8000, a, b), two = null;
    if (ms === null) {
      failed++;
      const result = await accept(a, await code(b));
      two = `${result}, ${await within(8000, a, b)} ms after the second`;
    }
    console.log(`${shows.padEnd(8)} <- ${scans.padEnd(8)} at home, with a code for the internet: ${ms === null ? `NOT WITH ONE SCAN (${two})` : `one scan, ${ms} ms`}`);
    await a.close();
    await b.close();
  }
  free.close();
  // The browser report's own check, which people run on their phones.
  for (const name of ['firefox', 'webkit']) {
    const p = await open(name);
    await p.goto(server.url + '?test');
    for (let i = 0; i < 600 && !await p.evaluate(() => window.pair2peer?.report?.done); i++) await sleep(100);
    const line = (await p.evaluate(() => pair2peer.report.text)).split('\n').find(l => l.includes('A reply sent by knocking'));
    if (!/^\s*ok/.test(line ?? '')) failed++;
    console.log(`${name} report: ${line?.trim()}`);
    await p.close();
  }
  for (const e of new Set(errors)) console.log('page error:', e);
} finally {
  await Promise.all([chrome, strict, ...Object.values(others)].map(b => b.close()));
  hub.close();
  await server.close();
  fs.rmSync(state, { recursive: true, force: true });
  setTimeout(() => process.exit(failed || errors.length ? 1 : 0), 400);
}
