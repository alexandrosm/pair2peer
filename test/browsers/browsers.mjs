// Every pair of browser engines, both ways round, with one scan. If that isn't enough it counts as a
// failure, and a second scan follows after 8 seconds, as people do it. And each engine with the hub.
// Then without a scan: whoever has met the hub, or has met Chrome, only opens the app again. And where there's no direct way: with one scan
// and with one link, over an internet that is only on this computer, and with two scans through a relay that the first has in its settings.
//
//   (cd test/browsers && npm install && npm run install-browsers) && (cd lab/super-hub && npm install)
//   npm run build && npm run test:browsers [hub pairs http again faces strict relay internet report]
//
// WebKit here is Safari's engine on Linux, not Safari: it has no camera, so it hides its addresses
// behind .local names. HIDDEN=1 leaves them hidden; they only resolve where multicast works.

import { firefox, webkit } from 'playwright-core';
import { cutOff, startServer, launchBrowser, openApp, sleep } from '../e2e/helpers.mjs';
import { startHub, lanAddress } from '../../lab/super-hub/hub.mjs';
import { startRelay } from '../../lab/relay/turn.mjs';
import { startMail } from '../../lab/mail/server.mjs';
import fs from 'node:fs';
import net from 'node:net';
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
const parts = process.argv.slice(2), on = part => !parts.length || parts.includes(part);
// A star means: with the switch on for what gives the strict one and Firefox one scan (src/pairing/names.js). The strict one
// turns that on by itself.
// `relay`: it has this one in its settings, and gets nowhere without it until window.walled is false. `out`: what stands in for the servers
// out there, { mail, free }. Without that nobody answers there. `away`: nothing gets through to it directly. `link`: open this.
const out = { mail: await startMail(), free: await startRelay({ address: lanAddress(), open: true }) };
const world = ({ relay, mail, free }) => {
  if (relay) localStorage['pair2peer.settings'] ??= JSON.stringify({ relay, internet: false });
  window.walled = !!relay;
  navigator.share = async what => { window.shared = what; };
  window.WebSocket = class extends WebSocket { constructor(url, ...rest) { super(/^wss:/.test(url) ? mail?.[url.endsWith('/mqtt') ? 'mqtt' : 'nostr'] ?? 'ws://127.0.0.1:3479/' : url, ...rest); } };
  const real = o => ({ ...o, urls: [...new Set([o.urls].flat().map(u => (!/evan-brass|google/.test(u) ? u : !free ? 'stun:127.0.0.1:3479' : /^turn/.test(u) ? free : free.replace('turn:', 'stun:'))))] });
  window.RTCPeerConnection = class extends RTCPeerConnection { constructor(config) { super({ ...config, iceServers: (config?.iceServers ?? []).map(real), ...(window.walled && { iceTransportPolicy: 'relay' }) }); } };
};
const open = async (starred, { relay = null, online = false, away = false, link = null } = {}) => {
  const [name, star] = starred.split(/(?=\*)/), url = link ?? server.url + (star ? '?flags=names' : ''), as = { relay, mail: online && { mqtt: out.mail.url('mqtt'), nostr: out.mail.url('nostr') }, free: online && out.free.url };
  if (name === 'chrome' || name === 'strict') return (await openApp(name === 'chrome' ? chrome : strict, url, { as: async page => { await page.evaluateOnNewDocument(world, as); if (away) await cutOff()(page); } })).page;
  const page = await (await others[name].newContext()).newPage();
  // With the camera on, Safari shows real addresses. This one has no camera, so put them in.
  if (name === 'webkit' && !process.env.HIDDEN) await page.addInitScript(ip => {
    const { get } = Object.getOwnPropertyDescriptor(RTCPeerConnection.prototype, 'localDescription');
    Object.defineProperty(RTCPeerConnection.prototype, 'localDescription', { get() {
      const d = get.call(this);
      return d && { type: d.type, sdp: d.sdp.replace(/\S+\.local/g, ip) };
    } });
  }, lanAddress());
  await page.addInitScript(world, as);
  if (away) await cutOff()({ evaluateOnNewDocument: fn => page.addInitScript(fn) });
  page.on('pageerror', e => errors.push(`${name}: ${e.stack || e.message}`));
  await page.goto(url);
  for (let i = 0; i < 100 && !await page.evaluate(() => window.pair2peer?.code?.length > 0 || window.pair2peer?.connected || ['answered', 'connecting'].includes(window.pair2peer?.phase)); i++) await sleep(100);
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
  if (on('hub')) for (const name of names) {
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
  if (on('pairs')) for (const shows of names) for (const scans of names) {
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
  // The first is a computer that serves the app itself (npm run serve), and so the other one's page comes over plain http: it has opened the link, as
  // any camera app does.
  if (on('http')) {
    const { port, pathname } = new URL(server.url), plain = net.createServer(s => s.on('error', () => {}).pipe(net.connect(port, '127.0.0.1').on('error', () => {})).pipe(s));
    await new Promise(done => plain.listen(0, lanAddress(), done));
    const there = hash => `http://${lanAddress()}:${plain.address().port}${pathname}${hash}`;
    for (const name of names) {        // likewise a hub with a printed code
      const t = Date.now(), p = await open(name, { link: there(new URL(hub.link).hash) }), ms = await within(8000, p);
      if (ms === null) failed++;
      console.log(`hub      <- ${name.padEnd(8)} over http: ${ms === null ? 'NO CONNECTION' : `one scan, ${Date.now() - t} ms after opening the page`}`);
      await p.close();
    }
    for (const shows of names) for (const scans of names) {
      const a = await open(shows);
      await sleep(1500);
      const t = Date.now(), b = await open(scans, { link: there(await a.evaluate(() => new URL(pair2peer.link).hash)) });
      const secure = await b.evaluate(() => isSecureContext || !!crypto.subtle), ms = await within(8000, a, b);
      if (ms === null || secure) failed++;
      console.log(`${shows.padEnd(8)} <- ${scans.padEnd(8)} over ${secure ? 'HTTPS?' : 'http'}: ${ms === null ? 'NO CONNECTION' : `one scan, ${Date.now() - t} ms after opening the page`}`);
      await a.close();
      await b.close();
    }
    plain.close();
  }
  if (on('again')) for (const name of names) {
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
  if (on('faces')) for (const [x, y] of [...all.flatMap((x, i) => all.slice(i).map(y => [x, y])), ['strict*', 'firefox*']]) {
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
  if (on('strict')) for (const [shows, scans] of [['strict', 'strict'], ['strict', 'firefox'], ['strict', 'webkit'], ['webkit', 'strict'], ['firefox', 'strict'], ['firefox*', 'strict'], ['firefox', 'strict*'],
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
  if (on('strict')) {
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
  if (on('strict')) {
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
  // No direct way for the first one, which has a relay. There they meet, the app stays closed until someone on both wants to use that, and it's
  // private once the way is clear.
  const open2 = (...pages) => Promise.all(pages.map(p => p.evaluate(() => [pair2peer.members[0]?.open ?? null, document.body.hasAttribute('data-exposed')].join())));
  const relay = await startRelay({ address: lanAddress() });
  if (on('relay')) for (const shows of names) for (const scans of names) {
    const [a, b] = [await open(shows, { relay: { urls: [relay.url], username: relay.user, credential: relay.password } }), await open(scans)];
    await sleep(1000);
    await accept(b, await code(a));
    await sleep(1000);
    const t = Date.now(), result = await accept(a, await code(b)), ms = await within(8000, a, b);
    let direct = null, gate = [], cause = null;
    if (ms !== null) {
      while (Date.now() - t < 12000 && !await a.evaluate(() => pair2peer.members[0]?.relayed)) await sleep(50);
      const since = Date.now(), told = p => p.evaluate(() => { const el = document.querySelector('#gate-cause'); return !!el && !el.hidden; });
      while (Date.now() - since < 15000 && cause === null) { if ((await Promise.all([a, b].map(told))).every(Boolean)) cause = Date.now() - since; else await sleep(50); }
      gate.push(await open2(a, b));
      for (const p of [a, b]) {
        for (let i = 0; i < 60 && await p.evaluate(() => document.querySelector('#use-anyway')?.disabled !== false); i++) await sleep(50);
        await p.evaluate(() => document.querySelector('#use-anyway').click());
      }
      await sleep(700);
      gate.push(await open2(a, b));
      await b.evaluate(() => pair2peer.send('through the relay'));
      await sleep(500);
      gate.push(await a.evaluate(() => pair2peer.rooms[0]?.said.includes('through the relay')));
      await a.evaluate(() => { window.walled = false; });
      for (const since = Date.now(); Date.now() - since < 60000 && direct === null; await sleep(100)) if ((await Promise.all([a, b].map(p => p.evaluate(() => pair2peer.members[0]?.relayed)))).every(r => r === false)) direct = Date.now() - since;
    }
    if (direct !== null) { await sleep(300); gate.push(await open2(a, b)); }
    const right = JSON.stringify(gate) === JSON.stringify([['false,false', 'false,false'], ['true,true', 'true,true'], true, ['true,false', 'true,false']]);
    if (ms === null || direct === null || !right) failed++;
    console.log(`${shows.padEnd(8)} ~~ ${scans.padEnd(8)} through a relay: ${ms === null ? `${result}, NO CONNECTION` : `${ms} ms after the second scan`}${ms === null ? '' : `, ${cause === null ? 'NOBODY KNOWS WHY' : `why after ${(cause / 1000).toFixed(1)} s`}, ${right ? 'closed until both agree' : `WRONG ${JSON.stringify(gate)}`}, ${direct === null ? 'NEVER DIRECT' : `direct ${(direct / 1000).toFixed(1)} s after there's a way`}`}`);
    await a.close();
    await b.close();
  }
  relay.close();
  // Nothing gets through directly, and nobody has set up anything: one scan, and one link. And if there is a way after all, they take it.
  const ready = async (...pages) => { for (const p of pages) for (let i = 0; i < 100 && !await p.evaluate(() => pair2peer.mail.length > 0); i++) await sleep(50); };
  const way = async p => { for (let i = 0; i < 60; i++) { const is = await p.evaluate(() => pair2peer.members[0]?.relayed); if (is != null) return is ? 'through the relay' : 'directly'; await sleep(50); } return 'NO WAY'; };
  if (on('internet')) for (const [what, options, wanted] of [['one scan, no direct way', { online: true, away: true }, 'through the relay'], ['one scan, a direct way', { online: true }, 'directly'], ['one link, no direct way', { online: true, away: true }, 'through the relay'], ['one link, a direct way', { online: true }, 'directly']]) {
    for (const shows of names) for (const scans of names) {
      const a = await open(shows, options);
      await ready(a);
      let b, since;
      if (/link/.test(what)) {
        for (let i = 0; i < 100 && await a.evaluate(() => pair2peer.phase) !== 'offering'; i++) await sleep(50);
        await a.evaluate(() => document.querySelector('#cant-scan').click());
        for (let i = 0; i < 100 && !await a.evaluate(() => window.shared); i++) await sleep(20);
        since = Date.now();
        b = await open(scans, { ...options, link: await a.evaluate(() => shared.url) });
      } else {
        b = await open(scans, options);
        await ready(b);
        since = Date.now();
        await accept(b, await code(a));
      }
      const ms = await within(15000, a, b) === null ? null : Date.now() - since, path = ms === null ? '' : await way(a);
      await sleep(200);
      const gate = ms === null ? '' : String(await open2(a, b)), right = gate === (wanted === 'directly' ? 'true,false,true,false' : 'false,false,false,false');
      if (ms === null || path !== wanted || !right) failed++;
      console.log(`${shows.padEnd(8)} ~~ ${scans.padEnd(8)} ${what}: ${ms === null ? `NO CONNECTION (${await b.evaluate(() => document.querySelector('#status').textContent)})` : `${ms} ms, ${path}${path === wanted ? '' : ' (WRONG)'}, ${right ? wanted === 'directly' ? 'open' : 'closed' : `WRONG: ${gate}`}`}`);
      await a.close();
      await b.close();
    }
  }
  out.free.close();
  await out.mail.close();
  // The browser report's own check, which people run on their phones.
  if (on('report')) for (const name of ['firefox', 'webkit']) {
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
