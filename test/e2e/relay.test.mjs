// Two phones that can't reach each other, and a relay. It's a real one, on this computer (lab/relay/turn.mjs).

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import dgram from 'node:dgram';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startRelay } from '../../lab/relay/turn.mjs';
import { encodeInfo } from '../../src/codec/sdp-codec-v3.js';
import { disconnect, enter, hears, leaveRoom, openApp, phone, sleep, startServer, launchBrowser } from './helpers.mjs';

// `google`: in place of its server, which isn't there for the tests. It says what one behind a router would hear. `free`: in
// place of the free relay that the app uses.
let server, browser, relay, google, free;
const seen = ({ port }) => ({ address: '203.0.113.7', port });
before(async () => { [server, browser, relay, google, free] = await Promise.all([startServer(), launchBrowser(), startRelay(), startRelay({ seen }), startRelay({ open: true, seen })]); });
after(async () => { await browser?.close(); await server?.close(); relay?.close(); google?.close(); free?.close(); });

const until = (d, fn, arg, timeout = 15000) => d.page.waitForFunction(fn, { timeout, polling: 50 }, arg);
const setting = () => ({ urls: [relay.url], username: relay.user, credential: relay.password });
// `has`: this phone has the relay in its settings. `walled`: nothing gets in or out directly, until window.walled is false.
const open = (model, { has = false, walled = false } = {}) => openApp(browser, server.url, { viewport: { width: 390, height: 780, isMobile: true, hasTouch: true }, as: async page => {
  await phone({ model })(page);
  await page.evaluateOnNewDocument((relay, walled) => {
    if (relay) localStorage['pair2peer.settings'] ??= JSON.stringify({ relay });
    window.walled = walled;
    window.RTCPeerConnection = class extends RTCPeerConnection { constructor(config) { super({ ...config, ...(window.walled && { iceTransportPolicy: 'relay' }) }); } };
  }, has ? setting() : null, walled);
} });
const code = d => until(d, () => pair2peer.phase === 'offering' && pair2peer.code?.length > 0 && [...pair2peer.code]).then(h => h.jsonValue());
const reply = d => until(d, () => pair2peer.phase === 'answered' && [...pair2peer.code]).then(h => h.jsonValue());
const accept = (d, c) => d.page.evaluate(c => pair2peer.accept(c), c);
const relayCalls = async d => { const { cands } = (await import('../../src/codec/sdp-codec-v3.js')).decode(Uint8Array.from(await code(d))); return cands.map(c => c.kind); };
const text = (d, selector) => d.page.$eval(selector, el => el.textContent.trim());
const relayed = (d, is) => until(d, is => pair2peer.members[0]?.relayed === is, is, 40000);
const press = (d, words) => d.page.evaluate(t => [...document.querySelectorAll('button')].find(b => b.textContent.startsWith(t) && b.offsetParent).click(), words);

test('no direct way: they connect through the relay that one of them has, say why, and change over once there is one', async () => {
  const a = await open('Pixel 9', { has: true, walled: true }), b = await open('moto g84 5G');
  await until(a, () => pair2peer.code?.length > 0);
  await sleep(500);
  assert.deepEqual(await relayCalls(a), ['relay']);
  assert.equal(await accept(b, await code(a)), 'answered');
  await sleep(500);
  assert.equal(await accept(a, await reply(b)), 'connecting');
  for (const d of [a, b]) await relayed(d, true);
  assert.match(await text(a, '#devices small'), /through the relay/);
  for (const [i, d] of [a, b].entries()) { await d.page.evaluate(i => pair2peer.send(`hello from ${i}`), i); }
  await hears(b, 'hello from 0');
  await hears(a, 'hello from 1');

  // Each knows what the other one saw. (The pages can't tell what is in the way here.)
  await leaveRoom(a);
  await enter(a);
  for (const d of [a, b]) await until(d, () => / No direct way: /.test(pair2peer.ways), null, 40000);
  assert.match(await text(a, '#room-way'), /^Connected through the relay/);
  await a.page.click('#room-way button');
  await until(a, () => String(pair2peer.screens) === 'room,way');
  assert.ok((await text(a, '.way-text')).length > 30);
  await a.page.click('.way details summary');
  assert.match(await text(a, '.way .facts'), /This one.*Android 16.*moto g84 5G.*Android 16/s);

  // The wall comes down, and someone asks for it, on the one that doesn't look for it by itself. Meanwhile they go on talking.
  await a.page.evaluate(() => { window.walled = false; });
  await until(a, () => [...document.querySelectorAll('.way button')].some(b => b.textContent === 'Look again' && !b.disabled), null, 20000);
  await press(a, 'Look again');
  const talk = b.page.evaluate(async () => { for (let i = 0; i < 60; i++) { pair2peer.send(`n${i}`); await new Promise(r => setTimeout(r, 50)); } });
  for (const d of [a, b]) await relayed(d, false);
  await talk;
  assert.equal(await text(a, '.way-text'), 'The moto g84 5G is connected directly now.');
  await until(a, () => pair2peer.rooms[0].said.includes('n59'));
  const said = await a.page.evaluate(() => pair2peer.rooms[0].said.filter(t => /^n\d+$/.test(t)));
  assert.deepEqual(said, Array.from({ length: 60 }, (_, i) => `n${i}`), 'each of them once, and in order');
  await sleep(2500);             // the old connection is gone by now
  await a.page.evaluate(() => pair2peer.send('still here'));
  await hears(b, 'still here');
  assert.deepEqual([...a.errors, ...b.errors], []);
  await Promise.all([a, b].map(d => d.context.close()));
});

test('with a relay a direct way still takes one scan, and nothing goes through it', async () => {
  const a = await open('Pixel 9', { has: true }), b = await open('moto g84 5G');
  await until(a, () => pair2peer.code?.length > 0);
  await sleep(700);
  assert.ok((await relayCalls(a)).includes('relay'));
  await accept(b, await code(a));
  for (const d of [a, b]) await relayed(d, false);
  assert.equal(await a.page.evaluate(() => pair2peer.ways), 'Connected devices\n  moto g84 5G: directly');
  await enter(a);
  assert.equal(await a.page.$eval('#room-way', el => el.hidden), true);
  await Promise.all([a, b].map(d => d.context.close()));
});

test('a large file goes on without a gap when the connection moves from the relay to a direct one', async () => {
  const a = await open('Pixel 9', { has: true, walled: true }), b = await open('moto g84 5G');
  await until(a, () => pair2peer.code?.length > 0);
  await sleep(500);
  await accept(b, await code(a));
  await sleep(500);
  await accept(a, await reply(b));
  for (const d of [a, b]) await relayed(d, true);
  await until(b, () => / No direct way: /.test(pair2peer.ways), null, 40000);
  for (const d of [a, b]) await enter(d, 'files');
  assert.match(await b.page.$$eval('.files > .hint:not([hidden])', all => all.map(p => p.textContent).join()), /connected through a relay/);
  const hash = await b.page.evaluate(async () => {
    const bytes = new Uint8Array(80e6), data = new DataTransfer();
    for (let i = 0; i < bytes.length; i += 65536) crypto.getRandomValues(bytes.subarray(i, i + 65536));
    data.items.add(new File([bytes], 'film.mkv'));
    dispatchEvent(new DragEvent('drop', { dataTransfer: data, cancelable: true }));
    // So that it takes a while, for now.
    const { arrayBuffer } = Blob.prototype;
    window.slow = 600;
    Blob.prototype.arrayBuffer = async function () { await new Promise(r => setTimeout(r, window.slow)); return arrayBuffer.call(this); };
    return String(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)));
  });
  const film = () => a.page.evaluate(() => pair2peer.rooms[0].files[0]);
  await until(a, () => pair2peer.rooms[0].files.length === 1);
  await press(a, 'Get');
  await until(a, () => pair2peer.rooms[0].files[0].done > 5e6);
  await a.page.evaluate(() => { window.walled = false; });
  for (const d of [a, b]) await relayed(d, false);
  const { done, state } = await film();
  assert.ok(done < 80e6 && state === 'coming', `${done} bytes, ${state}`);
  await b.page.evaluate(() => { window.slow = 0; });
  await until(a, () => pair2peer.rooms[0].files[0].state === 'here', null, 60000);
  assert.equal(await a.page.evaluate(async () => {
    let url;
    HTMLAnchorElement.prototype.click = function () { url = this.href; };
    document.querySelector('.batches li button:last-child').click();
    return String(new Uint8Array(await crypto.subtle.digest('SHA-256', await (await fetch(url)).arrayBuffer())));
  }), hash);
  assert.deepEqual([...a.errors, ...b.errors], []);
  await Promise.all([a, b].map(d => d.context.close()));
});

test('a call goes through the relay, and then directly without a gap', async () => {
  const a = await open('Pixel 9', { has: true, walled: true }), b = await open('moto g84 5G');
  await until(a, () => pair2peer.code?.length > 0);
  await sleep(500);
  await accept(b, await code(a));
  await sleep(500);
  await accept(a, await reply(b));
  for (const d of [a, b]) await relayed(d, true);
  await until(b, () => / No direct way: /.test(pair2peer.ways), null, 40000);
  await enter(a, 'call');
  await press(a, 'Video call');
  await b.page.waitForSelector('#ringing[open] #ringing-yes:not([disabled])');
  await b.page.click('#ringing-yes');
  for (const d of [a, b]) await until(d, () => { const v = document.querySelector('.call-tile:not(.mine):not([data-dark]) video'); return v?.videoWidth > 0 && v.currentTime > 0.5; });
  // How the connections with sound and picture get there, those that are still open.
  const paths = d => d.page.evaluate(() => Promise.all(pcs.filter(pc => pc.signalingState !== 'closed' && pc.getTransceivers().length).map(async pc => {
    const all = [...(await pc.getStats()).values()], pair = all.find(s => s.type === 'candidate-pair' && s.nominated && s.state === 'succeeded');
    return [pair?.localCandidateId, pair?.remoteCandidateId].map(id => all.find(s => s.id === id)?.candidateType).includes('relay') ? 'relay' : pair ? 'direct' : 'none';
  })));
  for (const d of [a, b]) assert.deepEqual(await paths(d), ['relay', 'relay'], 'one there, and one back');

  // How long the picture stands still, at most.
  for (const d of [a, b]) await d.page.evaluate(() => {
    const video = document.querySelector('.call-tile:not(.mine) video');
    let last = performance.now();
    window.gap = 0;
    const next = () => { const now = performance.now(); window.gap = Math.max(window.gap, now - last); last = now; video.requestVideoFrameCallback(next); };
    video.requestVideoFrameCallback(next);
  });
  await a.page.evaluate(() => { window.walled = false; });
  for (const d of [a, b]) await relayed(d, false);
  for (const d of [a, b]) for (let i = 0; String(await paths(d)) !== 'direct,direct'; i++) { assert.ok(i < 60, String(await paths(d))); await sleep(200); }
  await sleep(1000);
  for (const d of [a, b]) assert.ok(await d.page.evaluate(() => window.gap) < 1500, `the picture stood still for ${await d.page.evaluate(() => window.gap)} ms`);
  for (const d of [a, b]) assert.equal(await d.page.evaluate(() => pair2peer.call.members[0].here), true);
  assert.deepEqual([...a.errors, ...b.errors], []);
  await Promise.all([a, b].map(d => d.context.close()));
});

test('someone far away: a link there, and one back, which finds the tab with the code by itself', async () => {
  const a = await open('Pixel 9', { has: true, walled: true });
  await until(a, () => pair2peer.code?.length > 0);
  await sleep(500);
  await a.page.click('#cant-scan');
  assert.match(await text(a, '#send-link-text'), /wherever it is.*send back/);
  await a.page.evaluate(() => document.querySelector('#no-camera').close());
  const b = await openApp(browser, await a.page.evaluate(() => pair2peer.link), { as: async page => { await phone({ model: 'moto g84 5G' })(page); await page.evaluateOnNewDocument(() => { navigator.share = async what => { window.shared = what; }; }); } });
  await until(b, () => !document.querySelector('#send-reply').hidden);
  assert.match(await text(b, '#status'), /send it back to them/);
  await b.page.click('#send-reply');
  const { url } = await b.page.evaluate(() => window.shared);
  // It takes them a while. Browsers have long given up by then, if left to themselves.
  await sleep(18000);
  assert.equal(await b.page.evaluate(() => pair2peer.link), url, 'the reply is still the same');
  const tab = await a.context.newPage();
  await tab.goto(url);
  await tab.waitForFunction(() => !document.querySelector('#view-done').hidden, { timeout: 5000 });
  for (const d of [a, b]) await relayed(d, true);
  await b.page.evaluate(() => pair2peer.send('from far away'));
  await hears(a, 'from far away');
  assert.equal(await b.page.$eval('#send-reply', el => el.hidden), true);
  // The same link once more: it has done its work. And once they are gone, nobody is waiting for it.
  const again = async () => { await tab.goto('about:blank'); await tab.goto(url); };
  await again();
  await tab.waitForFunction(() => !document.querySelector('#view-done').hidden && document.querySelector('#done-title').textContent === 'That did it', { timeout: 5000 });
  assert.deepEqual([...a.errors, ...b.errors], []);
  await disconnect(b);
  await until(a, () => !pair2peer.connected);
  await again();
  await tab.waitForFunction(() => document.querySelector('#status').textContent.startsWith('That link answers a code that is gone'), { timeout: 8000 });
  await Promise.all([a, b].map(d => d.context.close()));
});

// `asked`: how often this page has asked each of the servers out there. `gone`: the free relay doesn't answer.
const withServers = (as, { gone = false, walled = false } = {}) => async page => {
  await as(page);
  await page.evaluateOnNewDocument((stun, free, walled) => {
    navigator.share = async what => { window.shared = what; };
    window.asked = { google: 0, free: 0 };
    const real = u => (/^stun:stun\.l\.google\.com:\d+$/.test(u) ? ['google', stun] : /^turns?:turn\.evan-brass\.net\b/.test(u) ? ['free', free]
      : /^stun:turn\.evan-brass\.net\b/.test(u) ? ['free', free.replace('turn:', 'stun:')] : [null, u]);
    window.RTCPeerConnection = class extends RTCPeerConnection {
      constructor(c) {
        const servers = (c?.iceServers ?? []).map(o => ({ ...o, urls: [o.urls].flat().map(real) }));
        for (const who of new Set(servers.flatMap(o => o.urls.map(([who]) => who)))) if (who) window.asked[who]++;
        super({ ...c, iceServers: servers.map(o => ({ ...o, urls: [...new Set(o.urls.map(([, url]) => url))] })), ...(walled && { iceTransportPolicy: 'relay' }) });
      }
    };
  }, google.url.replace('turn:', 'stun:'), gone ? 'turn:127.0.0.1:9' : free.url, walled);
};
const small = { width: 390, height: 780, isMobile: true, hasTouch: true };

const outsideOf = kinds => kinds.filter(kind => kind !== 'host');

test('they\'re somewhere else: one tap makes a link that works from there, with nothing set up', async () => {
  const a = await openApp(browser, server.url, { as: withServers(phone({ model: 'Pixel 9' })), viewport: small });
  await sleep(500);
  assert.deepEqual([outsideOf(await relayCalls(a)), await a.page.evaluate(() => asked)], [[], { google: 0, free: 0 }], 'nobody is asked before that');
  await a.page.click('#cant-scan');
  assert.match(await text(a, '#send-link-text'), /same Wi-Fi/);
  const before = await a.page.evaluate(() => pair2peer.link);
  await a.page.click('#elsewhere');
  await until(a, () => !document.querySelector('#send-link').disabled && document.querySelector('#send-link').textContent === 'Send a link');
  assert.match(await text(a, '#send-link-text'), /wherever it is.*send back/);
  assert.match(await text(a, '#elsewhere-text'), /server of Google's tells each device its address.*a relay \(turn\.evan-brass\.net\) passes on/);
  assert.deepEqual(outsideOf(await relayCalls(a)), ['srflx', 'relay']);
  await a.page.click('#send-link');
  const { url } = await a.page.evaluate(() => shared);
  assert.ok(url !== before && url === await a.page.evaluate(() => pair2peer.link));

  // Here they are on the same network after all, so one link is enough.
  const b = await openApp(browser, url, { as: withServers(phone({ model: 'moto g84 5G' })) });
  for (const d of [a, b]) await relayed(d, false);
  assert.equal(await a.page.evaluate(() => document.querySelector('#no-camera').open), false);
  // The report says how it can be reached from outside.
  await a.page.click('#open-settings');
  await a.page.click('#open-report');
  await until(a, () => pair2peer.report.done, null, 60000);
  assert.match(await a.page.evaluate(() => pair2peer.report.text), /\nOver the internet\n +ok +Seen from outside: by IPv4\n +Its router, or the mobile network: keeps one port for everyone, so others can find it\n +ok +turn\.evan-brass\.net: It works: turn\.evan-brass\.net answers within \d+ ms/);
  assert.deepEqual([...a.errors, ...b.errors], []);
  await Promise.all([a, b].map(d => d.context.close()));
});

test('they\'re somewhere else, and no router lets anything in: with nothing set up, the free relay passes it on', async () => {
  const a = await openApp(browser, server.url, { as: withServers(phone({ model: 'Pixel 9' }), { walled: true }), viewport: small });
  await a.page.click('#cant-scan');
  await a.page.click('#elsewhere');
  await until(a, () => document.querySelector('#send-link').textContent === 'Send a link' && !document.querySelector('#send-link').disabled);
  await a.page.click('#send-link');
  // The one who opens it has chosen nothing. But the code names a relay that it takes a relay to call, so it uses that as well.
  const b = await openApp(browser, await a.page.evaluate(() => shared.url), { as: withServers(phone({ model: 'moto g84 5G' }), { walled: true }) });
  await until(b, () => !document.querySelector('#send-reply').hidden);
  // The relay lets it through when someone calls, so the first one learns that they have the link.
  await until(a, () => /^They've opened your link\. Now open the one they send back/.test(document.querySelector('#paste-status').textContent) && !document.querySelector('#paste-status').hidden);
  await b.page.click('#send-reply');
  assert.ok(await b.page.evaluate(() => asked.free) > 0);
  const tab = await a.context.newPage();
  await tab.goto(await b.page.evaluate(() => shared.url));
  for (const d of [a, b]) await relayed(d, true);
  assert.match(await text(a, '#devices small'), /through the relay/);
  await b.page.evaluate(() => pair2peer.send('from far away'));
  await hears(a, 'from far away');
  await a.page.evaluate(() => pair2peer.send('good to hear you'));
  await hears(b, 'good to hear you');
  assert.ok(free.counts.passedOn > 10);

  // Someone taps the link again, to get back to the app. It opens in a new tab, which says that there is one already.
  const both = async when => {
    await a.page.evaluate(t => pair2peer.send(t), `${when}, to b`);
    await b.page.evaluate(t => pair2peer.send(t), `${when}, to a`);
    await hears(b, `${when}, to b`);
    await hears(a, `${when}, to a`);
  };
  const more = async lonely => {
    const page = await b.context.newPage();
    await withServers(phone({ model: 'moto g84 5G' }), { walled: true })(page);
    if (lonely) await page.evaluateOnNewDocument(() => { delete window.BroadcastChannel; });
    await page.goto(await a.page.evaluate(() => shared.url));
    return { page };
  };
  const second = await more(false);
  await until(second, () => !document.querySelector('#view-done').hidden && document.querySelector('#done-title').textContent === 'It\'s open already');
  await both('with a second tab');
  // If the tabs don't hear each other, it answers once more, as the same device. The connection there is stays as it is.
  const third = await more(true);
  await until(third, () => pair2peer.phase === 'answered');
  await sleep(1500);
  await both('with a third');
  // It isn't at home here, though the two relayed addresses look like it.
  assert.deepEqual(await b.page.evaluate(() => pair2peer.rooms[0].said.filter(t => /by themselves/.test(t))), []);
  assert.deepEqual([...a.errors, ...b.errors], []);
  await Promise.all([a, b].map(d => d.context.close()));
});

test('nobody gets in from out there with the code alone, not even where the offer itself listens for knocks', async t => {
  // In a Chrome that doesn't let pages choose credentials there are no doors. The free relay lets anyone call that offer.
  const strict = await launchBrowser(['--force-fieldtrials=WebRTC-NoSdpMangleUfrag/Enabled/']);
  t.after(() => strict.close());
  const { decode } = await import('../../src/codec/sdp-codec-v3.js');
  const openThere = model => openApp(strict, server.url, { as: withServers(phone({ model })), viewport: small });
  const a = await openThere('Pixel 9'), b = await openThere('moto g84 5G');
  await a.page.click('#cant-scan');
  await a.page.click('#elsewhere');
  await until(a, () => document.querySelector('#send-link').textContent === 'Send a link' && !document.querySelector('#send-link').disabled);
  await a.page.evaluate(() => document.querySelector('#no-camera').close());
  // Whoever it is knocks although they shouldn't: they take it for a code that is good at home only.
  const { cands, ...rest } = decode(Uint8Array.from(await code(a))), home = cands.filter(c => c.kind === 'host');
  assert.deepEqual([home.length, outsideOf(cands.map(c => c.kind))], [1, ['srflx', 'relay']], 'no doors');
  await accept(b, [...encodeInfo({ ...rest, cands: home }, 'offer')]);
  await sleep(4000);
  assert.deepEqual(await Promise.all([a, b].map(d => d.page.evaluate(() => !!pair2peer.connected))), [false, false]);
  await accept(a, await reply(b));
  await relayed(a, false);
  await a.context.close();
  await b.context.close();
});

test('without the free relay the link is there all the same, a few seconds later, and a failure says so', async () => {
  const a = await openApp(browser, server.url, { as: withServers(phone({ model: 'Pixel 9' }), { gone: true }), viewport: small });
  await a.page.click('#cant-scan');
  const since = Date.now();
  await a.page.click('#elsewhere');
  await until(a, () => document.querySelector('#send-link').textContent === 'Send a link' && !document.querySelector('#send-link').disabled);
  assert.ok(Date.now() - since > 4000);
  assert.deepEqual(outsideOf(await relayCalls(a)), ['srflx']);
  // A reply from somewhere that nothing gets through to.
  const { decode } = await import('../../src/codec/sdp-codec-v3.js'), offer = decode(Uint8Array.from(await code(a)));
  await a.page.evaluate(() => document.querySelector('#no-camera').close());
  await accept(a, [...encodeInfo({ type: 'answer', ufrag: 'abcdefgh', pwd: 'abcdefghijklmnopqrstuvwx', fpAlg: 'sha-256', fp: Uint8Array.from({ length: 32 }, (_, i) => i * 5 + 1), cands: [{ kind: 'srflx', addr: '203.0.113.99', port: 40000 }] }, 'answer', { replyTo: offer.cands[0].port })]);
  await a.page.waitForSelector('#trouble[open]', { timeout: 40000 });
  await until(a, () => /The relay didn't help\. turn\.evan-brass\.net doesn't answer/.test(document.querySelector('#trouble-steps').textContent), null, 20000);
  assert.match(await text(a, '#trouble-title'), /over the internet/);
  assert.match(await text(a, '#trouble-steps li:last-child'), /^Or enter a relay in Settings/);
  await a.page.click('#trouble-test');
  await until(a, () => pair2peer.report?.done, null, 60000);
  assert.match(await a.page.evaluate(() => pair2peer.report.text), /\nOver the internet\n +ok +Seen from outside: by IPv4\n +no +turn\.evan-brass\.net: turn\.evan-brass\.net doesn't answer/);
  await a.context.close();
});

test('whoever has answered from afar goes on calling until the reply gets there', async () => {
  // Or the router there would forget about it, and let nothing in. Someone who isn't there yet, but whose door it is:
  const heard = [], door = dgram.createSocket('udp4').unref();
  const here = Object.values(os.networkInterfaces()).flat().find(i => i.family === 'IPv4' && !i.internal).address;
  await new Promise(r => door.bind(0, here, r));
  door.on('message', () => heard.push(performance.now()));
  const offer = encodeInfo({ type: 'offer', ufrag: 'abcdefgh', pwd: 'abcdefghijklmnopqrstuvwx', fpAlg: 'sha-256', fp: Uint8Array.from({ length: 32 }, (_, i) => i * 7 + 1),
    cands: [{ kind: 'host', addr: '10.99.99.99', port: 40000 }, { kind: 'srflx', addr: door.address().address, port: door.address().port }] }, 'offer');
  const b = await openApp(browser, server.url, { as: withServers(phone()) });
  assert.equal(await accept(b, [...offer]), 'answered');
  await b.page.waitForSelector('#send-reply:not([hidden])', { timeout: 5000 });
  await sleep(24000);            // left to itself, a browser stops after 15
  const lately = heard.filter(at => at > performance.now() - 4000).length;
  assert.ok(lately > 5, `${lately} calls in the last 4 s`);
  await b.context.close();
  door.close();
});

test('another relay for everyone, built into the app: where nothing else works, they connect through it with one tap', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p2p-relay-'));
  execFileSync(process.execPath, [fileURLToPath(new URL('../../scripts/build.mjs', import.meta.url))], { env: { ...process.env, OUT: dir, RELAY: `${relay.url} username: ${relay.user} password: ${relay.password}` } });
  assert.throws(() => execFileSync(process.execPath, [fileURLToPath(new URL('../../scripts/build.mjs', import.meta.url))], { env: { ...process.env, OUT: dir + '-not', RELAY: 'relay.example.com' }, stdio: 'pipe' }), /RELAY has to hold the address, the name and the password/);
  const own = await startServer(dir);
  t.after(() => { fs.rmSync(dir, { recursive: true, force: true }); return own.close(); });
  const openThere = (model, walled) => openApp(browser, own.url, { viewport: { width: 390, height: 780, isMobile: true, hasTouch: true }, as: withServers(async page => {
    await phone({ model })(page);
    await page.evaluateOnNewDocument(walled => { window.RTCPeerConnection = class extends RTCPeerConnection { constructor(config) { super({ ...config, ...(walled && { iceTransportPolicy: 'relay' }) }); } }; }, walled);
  }) });
  const a = await openThere('Pixel 9', true), b = await openThere('moto g84 5G', false);
  // It can't send anything directly, so its code says nothing of where it is, and the other one can't call.
  await until(a, () => pair2peer.code?.length > 0);
  assert.deepEqual([await relayCalls(a), await a.page.evaluate(() => pair2peer.iceServers)], [[], []], 'the relay isn\'t asked before that');
  await accept(b, await code(a));
  await accept(a, await reply(b));
  await a.page.waitForSelector('#trouble[open] #trouble-outside:not([hidden])', { timeout: 40000 });
  assert.match(await text(a, '#trouble-outside-text'), /^That should connect them all the same.*a relay \(127\.0\.0\.1\) passes on what they send\. It can't read any of it/);
  await a.page.click('#trouble-outside');
  await until(a, () => document.querySelector('#status').textContent.startsWith('Once more, over the internet'));
  await until(a, () => pair2peer.code?.length > 0);
  for (let i = 0; !(await relayCalls(a)).includes('relay'); i++) { assert.ok(i < 40); await sleep(100); }
  await accept(b, await code(a));
  await sleep(300);
  await accept(a, await reply(b));
  for (const d of [a, b]) await relayed(d, true);
  assert.deepEqual([...a.errors, ...b.errors], []);
  await Promise.all([a, b].map(d => d.context.close()));
});

test('settings: paste what a provider shows, try it, let another device have it, and take it out again', async () => {
  const a = await open('Pixel 9'), b = await open('moto g84 5G');
  const status = (d, pattern) => until(d, p => new RegExp(p).test(document.querySelector('#relay-status').textContent), pattern);
  await a.page.click('#open-settings');
  await a.page.click('#relay summary');
  const paste = snippet => a.page.evaluate(snippet => {
    const data = new DataTransfer();
    data.setData('text', snippet);
    document.querySelector('#relay-server').dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  }, snippet);
  await a.page.type('#relay-server', 'nonsense');
  await a.page.click('#relay-form [type=submit]');
  await status(a, 'not the address');
  await paste(`{ urls: "${relay.url}", username: "${relay.user}", credential: "wrong" }`);
  assert.equal(await a.page.$eval('#relay-server', el => el.value), relay.url);
  await a.page.click('#relay-form [type=submit]');
  await status(a, 'doesn\'t accept this name and password');
  await press(a, 'Change');
  assert.equal(await a.page.$eval('#relay-password', el => el.value), '', 'it is not shown again');
  await paste(JSON.stringify([setting()]));
  await a.page.click('#relay-form [type=submit]');
  await status(a, '^It works: 127\\.0\\.0\\.1 answers within \\d+ ms');
  assert.equal(await text(a, '#relay-name'), '127.0.0.1');
  assert.ok(!(await a.page.$eval('body', el => el.outerHTML)).includes(relay.password));
  assert.equal(await a.page.$eval('#relay-give', el => el.hidden), true, 'nobody here to give it to');
  await a.page.evaluate(() => document.querySelector('#settings').close());

  await until(a, () => pair2peer.code?.length > 0);
  await sleep(500);
  await accept(b, await code(a));
  await until(b, () => pair2peer.members[0]?.has.length);
  await a.page.click('#open-settings');
  await until(a, () => !document.querySelector('#relay-give').hidden);
  assert.equal(await text(a, '#relay-give'), 'Also set it up on the moto g84 5G');
  await a.page.click('#relay-give');
  await b.page.waitForSelector('#gift[open]');
  assert.match(await text(b, '#gift'), /Use the Pixel 9's relay too\?/);
  await b.page.click('#gift-yes');
  await until(a, () => document.querySelector('#relay-give').hidden);
  assert.deepEqual(await b.page.evaluate(() => JSON.parse(localStorage['pair2peer.settings']).relay), setting());
  await press(a, 'Remove');
  assert.equal(await a.page.evaluate(() => JSON.parse(localStorage['pair2peer.settings']).relay), null);
  assert.equal(await text(a, '#relay-name'), 'none of your own');
  assert.match(await text(a, '#relay-common'), /turn\.evan-brass\.net helps out/);
  // It's in a report, without the password.
  await b.page.click('#open-settings');
  await b.page.click('#open-report');
  await until(b, () => pair2peer.report.done, null, 60000);
  const report = await b.page.evaluate(() => pair2peer.report.text);
  assert.match(report, /\nOver the internet\n +ok +127\.0\.0\.1: It works/, 'and nobody else was asked');
  assert.match(report, /\nConnected devices\n +Pixel 9: directly/);
  assert.ok(!report.includes(relay.password));
  assert.deepEqual([...a.errors, ...b.errors].filter(e => !/401|turn/i.test(e)), []);
  await Promise.all([a, b].map(d => d.context.close()));
});
