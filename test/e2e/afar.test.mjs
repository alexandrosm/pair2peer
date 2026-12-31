// Two devices that can't call each other: they write to each other through servers that pass letters on, and then connect over the
// internet. One scan or one link is enough, and nobody is asked anything. The servers are stand-ins on this computer.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { startMail } from '../../lab/mail/server.mjs';
import { startRelay } from '../../lab/relay/turn.mjs';
import { cutOff, disconnect, enter, hears, launchBrowser, openApp, outThere, phone, sleep, startServer, useAnyway } from './helpers.mjs';

let server, browser, mail, relay, google;
const seen = ({ port }) => ({ address: '203.0.113.7', port });
before(async () => { [server, browser, mail, relay, google] = await Promise.all([startServer(), launchBrowser(), startMail(), startRelay({ open: true, seen }), startRelay({ seen })]); });
after(async () => { await browser?.close(); await server?.close(); relay?.close(); google?.close(); await mail?.close(); });

const viewport = { width: 390, height: 780, isMobile: true, hasTouch: true };
// Counts what it asks of whom, before that goes to a stand-in.
const counting = also => async page => {
  await also(page);
  await page.evaluateOnNewDocument(() => {
    window.asked = [];
    navigator.share = async what => { window.shared = what; };
    const [Socket, Peer] = [window.WebSocket, window.RTCPeerConnection];
    window.WebSocket = class extends Socket { constructor(url, ...rest) { super(url, ...rest); asked.push(url); } };
    window.RTCPeerConnection = class extends Peer { constructor(config) { super(config); asked.push(...(config?.iceServers ?? []).flatMap(s => s.urls)); } };
  });
};
// An old browser that shows no certificates, not even its own.
const blind = page => page.evaluateOnNewDocument(() => {
  delete RTCDtlsTransport.prototype.getRemoteCertificates;
  const get = RTCPeerConnection.prototype.getStats;
  RTCPeerConnection.prototype.getStats = async function (...x) { return new Map([...await get.apply(this, x)].filter(([, s]) => s.type !== 'certificate')); };
});
const open = (model, { url = server.url, away = true, settings = null, old = false, ...options } = {}) => openApp(browser, url, { viewport, ...options, as: counting(outThere({ mail, relay, google }, async page => {
  const as = phone({ model });
  await (away ? cutOff(as) : as)(page);
  if (old) await blind(page);
  if (settings) await page.evaluateOnNewDocument(s => { localStorage['pair2peer.settings'] ??= JSON.stringify(s); }, settings);
})) });
const until = (d, fn, arg, timeout = 15000) => d.page.waitForFunction(fn, { timeout, polling: 25 }, arg);
const code = d => until(d, () => pair2peer.phase === 'offering' && pair2peer.code?.length > 0 && [...pair2peer.code]).then(h => h.jsonValue());
const accept = (d, c) => d.page.evaluate(c => pair2peer.accept(c), c);
const status = d => d.page.$eval('#status', el => el.textContent);
const says = (d, words, timeout) => until(d, w => document.querySelector('#status').textContent.startsWith(w), words, timeout);
const reachable = d => until(d, () => pair2peer.mail.length > 0);
const together = (...all) => Promise.all(all.map(d => until(d, () => pair2peer.connected)));
const relayed = (d, is) => until(d, is => pair2peer.members[0]?.relayed === is, is, 40000);
const close = (...all) => Promise.all(all.map(d => d.context.close()));
/** Tap the button for a link. Returns it. */
async function link(d) {
  await d.page.evaluate(() => { delete window.shared; });
  await until(d, () => pair2peer.phase === 'offering');
  await d.page.click('#cant-scan');
  return (await until(d, () => window.shared?.url)).jsonValue();
}

test('no direct way: one scan is enough all the same, and nobody is asked anything', async () => {
  const a = await open('Pixel 9'), b = await open('moto g84 5G');
  await Promise.all([a, b].map(reachable));
  assert.equal(await a.page.$eval('#hint', el => el.textContent), 'Its normal camera app will do.', 'nothing about the same Wi-Fi');
  const before = [a, b].map(d => d.page.evaluate(() => asked.filter(url => /^(stun|turn)/.test(url))));
  assert.deepEqual(await Promise.all(before), [[], []], 'the relay and Google aren\'t asked for as long as there is no need');
  const dialogs = Promise.all([a, b].map(d => d.page.evaluate(() => new Promise(resolve => { const t = setInterval(() => { if (document.querySelector('dialog[open]')) resolve(true); else if (pair2peer.connected) { clearInterval(t); resolve(false); } }, 20); }))));
  assert.equal(await accept(b, await code(a)), 'answered');
  await together(a, b);
  assert.deepEqual(await dialogs, [false, false]);
  for (const d of [a, b]) await relayed(d, true);
  await useAnyway(a, b);         // the app itself wants to know whether that's fine (private.test.mjs)
  await a.page.evaluate(() => pair2peer.send('over the internet'));
  await hears(b, 'over the internet');
  await b.page.evaluate(() => pair2peer.send('and back'));
  await hears(a, 'and back');
  // All that is out there of it is unreadable, and doesn't say what it's about.
  assert.ok(mail.letters.length > 4);
  for (const { topic, text } of mail.letters) { assert.match(topic, /^[0-9a-f]{32}$/); assert.doesNotMatch(Buffer.from(text, 'base64').toString('latin1'), /fingerprint|candidate|type/); }
  assert.equal(mail.refused, undefined);
  assert.deepEqual([...a.errors, ...b.errors], []);
  await close(a, b);
});

test('the other phone\'s own camera app opens the code: one scan as well, and the camera isn\'t needed', async () => {
  for (const [away, is] of [[true, 'through the relay'], [false, 'directly']]) {
    const a = await open('Pixel 9', { away });
    await reachable(a);
    await code(a);
    const since = Date.now(), b = await open('moto g84 5G', { away, url: await a.page.evaluate(() => pair2peer.link) });
    await together(a, b);
    console.log(`${is}: ${Date.now() - since} ms after it was opened, loading the app included`);
    for (const d of [a, b]) await relayed(d, away);
    assert.equal(await b.page.$eval('#camera', v => v.srcObject), null);
    assert.deepEqual([...a.errors, ...b.errors], []);
    await close(a, b);
  }
});

test('a direct way is taken, and then neither the relay nor Google hears of it', async () => {
  const a = await open('Pixel 9', { away: false }), b = await open('moto g84 5G', { away: false });
  await Promise.all([a, b].map(reachable));
  await accept(b, await code(a));
  await together(a, b);
  for (const d of [a, b]) await relayed(d, false);
  for (const d of [a, b]) assert.deepEqual(await d.page.evaluate(() => asked.filter(url => /^(stun|turn)/.test(url))), []);
  await close(a, b);
});

test('one that can\'t knock needs no second scan either: its reply goes by mail', async () => {
  const a = await open('Pixel 9', { away: false }), b = await open('moto g84 5G', { away: false, old: true }), said = [];
  await a.page.evaluate(() => { window.deaf = true; });
  a.page.on('console', m => said.push(m.text()));
  await Promise.all([a, b].map(reachable));
  await accept(b, await code(a));
  await together(a, b);
  for (const d of [a, b]) await relayed(d, false);
  assert.ok(said.some(t => /reply came by mail: connecting/.test(t)), said.join('\n'));
  await close(a, b);
});

test('one tap makes a link, and one link is enough, wherever they are', async () => {
  const a = await open('Pixel 9');
  assert.equal(await a.page.$eval('#cant-scan', el => el.textContent), 'Can\'t scan? Send a link');
  const url = await link(a);
  assert.match(url, /^http:\/\/localhost:\d+\/pair2peer\/#i[\w-]{71}[A-Za-z0-9]$/);
  await says(a, 'Link sent. It connects as soon as they open it');
  const b = await open('moto g84 5G', { url });
  await together(a, b);
  for (const d of [a, b]) await relayed(d, true);
  assert.equal(await b.page.evaluate(() => location.hash), '');
  await useAnyway(a, b);
  await b.page.evaluate(() => pair2peer.send('one link'));
  await hears(a, 'one link');
  // Whoever is there gets the next code, for others.
  await until(a, () => pair2peer.phase === 'offering');
  assert.deepEqual([...a.errors, ...b.errors], []);
  await close(a, b);
});

test('a link is still good when the app has been closed meanwhile: whoever opens it waits, and they connect once it\'s open again', async () => {
  const a = await open('Pixel 9'), url = await link(a);
  await a.page.goto('about:blank');
  const b = await open('moto g84 5G', { url });
  await says(b, 'Waiting for the other device. It connects as soon as pair2peer is open there');
  assert.deepEqual(await b.page.evaluate(() => [pair2peer.waiting, pair2peer.code, ...['#camera-off', '#cant-scan', '#stop-waiting'].map(s => !!document.querySelector(s).offsetParent)]), [true, null, false, false, true]);
  if (process.env.SHOTS) await b.page.screenshot({ path: `${process.env.SHOTS}/waiting.png` });
  // Its phone throws the page away while they do something else, and loads it again.
  await b.page.reload({ waitUntil: 'load' });
  await until(b, () => window.pair2peer?.waiting && document.querySelector('#status').textContent.startsWith('Waiting for the other device'));
  await sleep(1000);
  await a.page.goto(server.url, { waitUntil: 'load' });
  const since = Date.now();
  await together(a, b);
  assert.ok(Date.now() - since < 5000, `${Date.now() - since} ms`);
  await close(a, b);
});

test('a link lets in one device, as often as that one comes back, and nobody else', async () => {
  const a = await open('Pixel 9'), url = await link(a), b = await open('moto g84 5G', { url });
  await together(a, b);
  await b.page.goto('about:blank');
  await until(a, () => !pair2peer.connected);
  const c = await open('Galaxy S24', { url });
  await says(c, 'Someone else has used that link. Ask them for a new one');
  assert.equal(await c.page.evaluate(() => pair2peer.connected), false);
  await until(c, () => pair2peer.phase === 'offering' && !!document.querySelector('#cant-scan').offsetParent);
  await b.page.goto(url, { waitUntil: 'load' });
  await together(a, b);
  // There's nothing wrong with opening it on the device it came from. It just doesn't lead anywhere.
  const d = await a.context.newPage();
  await d.goto(url);
  await d.waitForFunction(() => /^That is your own link/.test(document.querySelector('#status').textContent), { timeout: 8000 });
  await close(a, b, c);
});

test('someone who has the link can\'t pass for the one who sent it', async () => {
  // A third one has got hold of the link, and answers in place of the first.
  const a = await open('Pixel 9'), url = await link(a), stored = await a.page.evaluate(() => localStorage['pair2peer.invitations']);
  await a.page.goto('about:blank');
  const m = await open('Pixel 9', { settings: {} });
  await m.page.evaluate(stored => { localStorage['pair2peer.invitations'] = stored; }, stored);
  await m.page.reload({ waitUntil: 'load' });
  await m.page.waitForFunction(() => window.pair2peer?.mail.length > 0, { timeout: 15000 });
  const b = await open('moto g84 5G', { url }), said = [];
  b.page.on('console', msg => said.push(msg.text()));
  await sleep(5000);
  assert.equal(await b.page.evaluate(() => pair2peer.connected), false);
  assert.ok(said.some(t => /Someone else has answered/.test(t)), said.join('\n'));
  // The right one is back, and gets through.
  await m.page.goto('about:blank');
  await a.page.goto(server.url, { waitUntil: 'load' });
  await Promise.all([a, b].map(d => until(d, () => pair2peer.connected, null, 30000)));
  await close(a, b, m);
});

test('someone far away connects by mail as well, and still has to show a number where new devices are checked', async () => {
  const a = await open('Pixel 9', { settings: { policy: 'careful' } }), b = await open('moto g84 5G');
  await Promise.all([reachable(b), sleep(1000)]);
  await b.page.goto(await link(a), { waitUntil: 'load' });
  await until(b, () => document.querySelector('#door-shown')?.textContent.length === 4, null, 30000);
  assert.deepEqual(await Promise.all([a, b].map(d => d.page.evaluate(() => pair2peer.members.map(m => m.open)))), [[false], [false]]);
  const number = await b.page.$eval('#door-shown', el => el.textContent);
  await until(a, () => document.querySelector('#door').open);
  await a.page.type('#door-number', number);
  await together(a, b);
  await close(a, b);
});

test('with the internet switched off nobody out there hears of us', async () => {
  const a = await open('Pixel 9', { away: false }), b = await open('moto g84 5G', { away: false });
  await a.page.click('#open-settings');
  await a.page.click('#internet');
  await a.page.evaluate(() => { document.querySelector('#settings').close(); asked.length = 0; });
  await sleep(500);
  await until(a, () => pair2peer.phase === 'offering' && /Both phones need the same Wi-Fi/.test(document.querySelector('#hint').textContent));
  await accept(b, await code(a));
  await together(a, b);
  assert.deepEqual(await a.page.evaluate(() => asked), []);
  await disconnect(a);
  await a.page.click('#cant-scan');
  await a.page.waitForSelector('#no-camera[open]');
  assert.match(await a.page.$eval('#no-link-text', el => el.textContent), /switched off in Settings/);
  // And someone who opens a link hears why that doesn't work.
  const url = await link(b);
  await a.page.goto('about:blank');
  await a.page.goto(url, { waitUntil: 'load' });
  await says(a, 'That link needs the internet, and that is switched off in Settings');
  await close(a, b);
});

test('where nobody out there answers, the app says what it takes then, but only once it knows', async () => {
  // They can't be found at all, or they don't say anything.
  const silent = net.createServer(() => {}).listen(0, '127.0.0.1');
  const mute = page => page.evaluateOnNewDocument(port => { window.WebSocket = class extends WebSocket { constructor(url, ...rest) { super(/^wss:/.test(url) ? `ws://127.0.0.1:${port}/` : url, ...rest); } }; }, silent.address().port);
  for (const [as, least, most] of [[null, 0, 2000], [mute, 4000, 9000]]) {
    const a = await openApp(browser, server.url, { as });
    assert.equal(as ? await a.page.$eval('#hint', el => el.textContent) : null, as ? 'Its normal camera app will do.' : null);
    const since = Date.now();
    await a.page.waitForFunction(() => /Both phones need the same Wi-Fi/.test(document.querySelector('#hint').textContent), { timeout: 12000 });
    assert.ok(Date.now() - since >= least && Date.now() - since <= most, `${Date.now() - since} ms`);
    await a.page.click('#cant-scan');
    await a.page.waitForSelector('#no-camera[open]');
    assert.match(await a.page.$eval('#no-link-text', el => el.textContent), /isn't online/);
    await close(a);
  }
  silent.close();
});

test('the letters take their time, as on a slow phone: nobody is asked for a second scan meanwhile', async () => {
  // Each line needs 3 s before it's up.
  const slow = also => async page => { await also(page); await page.evaluateOnNewDocument(() => { const Socket = window.WebSocket; window.WebSocket = class extends Socket { set onopen(fn) { super.onopen = () => setTimeout(fn, 3000); } }; }); };
  const a = await open('Pixel 9');
  await reachable(a);
  await code(a);
  const b = await openApp(browser, await a.page.evaluate(() => pair2peer.link), { viewport, as: slow(outThere({ mail, relay, google }, cutOff(phone({ model: 'moto g84 5G' })))) });
  const seen = await Promise.all([a, b].map(d => d.page.evaluate(() => new Promise(resolve => {
    const all = new Set(), t = setInterval(() => { all.add(document.querySelector('#status').textContent); if (pair2peer.connected) { clearInterval(t); resolve([...all]); } }, 20);
  }))));
  for (const text of seen.flat()) assert.doesNotMatch(text, /Your turn|Almost there|let their camera/i, JSON.stringify(seen));
  await close(a, b);
});

test('both scan at the same moment, and there is no direct way', async () => {
  for (let i = 0; i < 3; i++) {
    const a = await open('Pixel 9'), b = await open('moto g84 5G');
    await Promise.all([a, b].map(reachable));
    const [ca, cb] = [await code(a), await code(b)];
    await Promise.all([accept(a, cb), accept(b, ca)]);
    await Promise.all([a, b].map(d => until(d, () => pair2peer.connected, null, 30000)));
    await sleep(1500);
    assert.deepEqual(await Promise.all([a, b].map(d => d.page.evaluate(() => [pair2peer.connected, pair2peer.members.length]))), [[true, 1], [true, 1]]);
    await close(a, b);
  }
});

for (const away of [true, false]) {
  test(`all around the table scan the same code at once, and all get in${away ? ', although none can reach another one directly' : ''}`, async () => {
    const a = await open('Pixel 9', { away }), others = [await open('moto g84 5G', { away }), await open('Galaxy S24', { away }), await open('Xperia 5', { away })];
    await Promise.all([a, ...others].map(reachable));
    const same = await code(a);
    await Promise.all(others.map(d => accept(d, same)));
    // One after the other, and then they are introduced to each other.
    await Promise.all([a, ...others].map(d => until(d, () => pair2peer.members.length === 3, null, 60000)));
    // After a while that code is good for nobody any more.
    await sleep(21000);
    const late = await open('Pixel 3', { away });
    await reachable(late);
    await accept(late, same);
    await sleep(4000);
    assert.equal(await late.page.evaluate(() => pair2peer.connected), false);
    assert.deepEqual([a, ...others].flatMap(d => d.errors), []);
    await close(a, late, ...others);
  });
}

test('on Android 17 nobody has to allow anything first: they connect, and then see what would make it direct', async () => {
  const { android17 } = await import('./helpers.mjs');
  const openHere = () => openApp(browser, server.url, { viewport, as: outThere({ mail, relay, google }, android17({ keeps: true })) });
  const a = await openHere(), b = await openHere();
  await sleep(6000);
  assert.equal(await a.page.$eval('#trouble', el => el.open), false);
  await accept(b, await code(a));
  await together(a, b);
  for (const d of [a, b]) await relayed(d, true);
  for (const d of [a, b]) {
    await until(d, () => document.querySelector('#gate-cause').textContent === 'Android keeps Chrome off the Wi-Fi on both of them.', null, 8000);
    assert.deepEqual(await d.page.evaluate(() => [document.querySelector('#gate-allow').textContent, document.querySelector('#gate-steps').textContent]), ['Allow', 'On the Pixel 9, tap “Allow” in pair2peer.']);
  }
  await close(a, b);
});

test('not over the internet either: it says so, and what to try', async () => {
  // Without the relay, and Google says nothing, either.
  const openThere = model => openApp(browser, server.url, { viewport, as: outThere({ mail }, cutOff(phone({ model }))) });
  const a = await openThere('Pixel 9'), b = await openThere('moto g84 5G');
  await Promise.all([a, b].map(reachable));
  await accept(b, await code(a));
  await b.page.waitForSelector('#trouble[open]', { timeout: 60000 });
  assert.equal(await b.page.$eval('#trouble-title', el => el.textContent), 'They can\'t reach each other');
  assert.match(await b.page.$eval('#trouble-text', el => el.textContent), /neither directly nor over the internet/);
  await b.page.click('#trouble-again');
  await until(b, () => pair2peer.phase === 'offering');
  await until(a, () => pair2peer.phase === 'offering', null, 30000);
  await close(a, b);
});
