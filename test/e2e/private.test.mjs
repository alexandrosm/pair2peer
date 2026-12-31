// The app is for private connections. Through a relay two devices only find out what's in the way, unless someone on both wants to use it
// all the same. Then there's a red margin around everything.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startMail } from '../../lab/mail/server.mjs';
import { startRelay } from '../../lab/relay/turn.mjs';
import { cutOff, enter, hears, launchBrowser, leaveRoom, openApp, outThere, phone, said, sleep, startServer, useAnyway } from './helpers.mjs';

let server, browser, mail, relay, google;
const seen = ({ port }) => ({ address: '203.0.113.7', port });
before(async () => { [server, browser, mail, relay, google] = await Promise.all([startServer(), launchBrowser(), startMail(), startRelay({ open: true, seen }), startRelay({ seen })]); });
after(async () => { await browser?.close(); await server?.close(); relay?.close(); google?.close(); await mail?.close(); });

const viewport = { width: 390, height: 780, isMobile: true, hasTouch: true };
// Notes what is sent over the connections to others, and keeps them, for messages that only an older version would send. `quiet`: doesn't say
// what it sees, as if its screen were off.
const noting = (also, quiet) => async page => {
  await also(page);
  await page.evaluateOnNewDocument(quiet => {
    window.quiet = quiet;
    window.sent = [];
    window.channels = [];
    const { send } = RTCDataChannel.prototype;
    RTCDataChannel.prototype.send = function (data) {
      if (window.quiet && typeof data === 'string' && data.includes('"saw"')) return;
      try { sent.push(JSON.parse(data).type); if (!channels.includes(this)) channels.push(this); } catch { /* not one of ours */ }
      return send.call(this, data);
    };
  }, quiet);
};
const open = (model, { cut = {}, url = server.url, its = relay, quiet = false } = {}) => openApp(browser, url, { viewport, as: noting(outThere({ mail, relay: its, google }, cut ? cutOff(phone({ model }), cut) : phone({ model })), quiet) });
const until = (d, fn, arg, timeout = 15000) => d.page.waitForFunction(fn, { timeout, polling: 25 }, arg);
const all = (devs, fn, ...rest) => Promise.all(devs.map(d => until(d, fn, ...rest)));
// Asks from outside, over and over. In Chrome 162 whatever waits inside a page that has only just been loaded may wait forever.
const allAsked = (devs, fn) => Promise.all(devs.map(async ({ page }) => {
  for (const since = Date.now(); !await page.evaluate(fn).catch(() => false); await sleep(50)) assert.ok(Date.now() - since < 40000, `in vain: ${fn}`);
}));
const code = d => until(d, () => pair2peer.phase === 'offering' && pair2peer.code?.length > 0 && [...pair2peer.code]).then(h => h.jsonValue());
const text = (d, selector) => d.page.$eval(selector, el => (el.checkVisibility() ? el.textContent : null));
const shown = (d, selector) => d.page.$eval(selector, el => el.checkVisibility());
const red = d => d.page.evaluate(() => [document.body.hasAttribute('data-exposed'), document.querySelector('#exposed').checkVisibility() && document.querySelector('#exposed').dataset.tone]);
const close = (...devs) => Promise.all(devs.map(d => d.context.close()));

/** Two that can only meet at the relay. */
async function pair(options, others = options) {
  const devs = [await open('Pixel 9', options), await open('moto g84 5G', others)], [a, b] = devs;
  await all(devs, () => pair2peer.mail.length > 0);
  await b.page.evaluate(c => pair2peer.accept(c), await code(a));
  await all(devs, () => pair2peer.members[0]?.relayed != null);
  return devs;
}
const FOR_THAT = ['hello', 'members', 'way', 'signal', 'meet', 'knock-proof', 'moved'];

test('only a relay in between: they find out why and do nothing else, until someone on both wants to use it', async () => {
  const devs = await pair(), [a, b] = devs;
  await all(devs, () => document.querySelector('#view-gate').checkVisibility());
  for (const d of devs) {
    assert.deepEqual(await d.page.evaluate(() => [pair2peer.members.map(m => m.open), pair2peer.rooms.length, pair2peer.send('x'), document.querySelector('#view-pair').hidden]), [[false], 0, false, true]);
    assert.deepEqual(await red(d), [false, false]);
    assert.equal(await d.page.$eval('#connect-flash', el => el.dataset.count ?? null), null, 'it hasn\'t worked yet');
  }
  assert.match(await text(a, '#gate-title'), /^Looking for a private connection…$|^No private connection yet$/);
  await all(devs, () => /it keeps them apart/.test(document.querySelector('#gate-cause').textContent), null, 30000);
  assert.equal(await text(a, '#gate-title'), 'No private connection yet');
  assert.ok((await a.page.$$eval('#gate-steps li', els => els.map(el => el.textContent))).some(t => /same Wi-Fi name/.test(t)));
  // One of them would. The other one is told, and nothing happens before someone there wants it, too.
  await a.page.click('#use-anyway');
  await until(b, () => /^Someone at the Pixel 9 wants to go on without a private connection/.test(document.querySelector('#gate-wish').textContent));
  assert.equal(await text(a, '#gate-wish'), 'Now tap “Use non-private connection” on the moto g84 5G as well.');
  await sleep(500);
  assert.deepEqual(await Promise.all(devs.map(d => d.page.evaluate(() => pair2peer.members[0].open))), [false, false]);
  for (const d of devs) assert.deepEqual((await d.page.evaluate(() => [...new Set(sent)])).filter(t => !FOR_THAT.includes(t)), [], 'nothing for the app has been sent');
  // An older version doesn't ask, and may have written already. That isn't lost.
  await b.page.evaluate(() => channels.at(-1).send(JSON.stringify({ type: 'chat', text: 'too early' })));
  await sleep(300);
  assert.equal(await a.page.evaluate(() => pair2peer.rooms.length), 0);
  await b.page.click('#use-anyway');
  await all(devs, () => pair2peer.members[0].open);
  await hears(a, 'too early');
  // From now on everything has a red margin, and says why.
  for (const d of devs) assert.deepEqual([await red(d), await text(d, '#exposed-text')], [[true, 'exposed'], 'Not private: goes through a relay']);
  assert.equal(await a.page.$eval('meta[name="theme-color"]', el => el.content), '#c81e2c');
  for (const app of [null, 'chat']) {
    await enter(a, app);
    assert.deepEqual(await red(a), [true, 'exposed']);
  }
  await a.page.type('#chat-input', 'hello');
  await a.page.keyboard.press('Enter');
  await hears(b, 'hello');
  // It leads back to what's in the way, and there someone can have enough of it.
  await a.page.click('#exposed-fix');
  assert.equal(await text(a, '#gate-title'), 'Not a private connection');
  await a.page.click('#gate-back');
  await all(devs, () => !pair2peer.members[0].open && document.querySelector('#view-gate').checkVisibility());
  for (const d of devs) assert.deepEqual(await red(d), [false, false]);
  assert.deepEqual(await a.page.evaluate(() => pair2peer.screens), []);
  assert.equal(await text(b, '#gate-wish'), 'Now tap “Use non-private connection” on the Pixel 9 as well.', 'here someone still wants to');
  assert.deepEqual(devs.flatMap(d => d.errors), []);
  await close(...devs);
});

test('the other one says nothing: whoever waits for it hears where to look', async () => {
  const devs = await pair({}, { quiet: true }), [a, b] = devs;
  await until(a, () => document.querySelector('#gate-trying').textContent === 'This takes a few seconds.');
  await until(a, () => document.querySelector('#gate-trying').textContent === 'Nothing from the moto g84 5G so far. Is this page open there, with the screen on?', null, 20000);
  assert.equal(await text(a, '#gate-cause'), null);
  await b.page.evaluate(() => { window.quiet = false; });
  await until(a, () => /it keeps them apart/.test(document.querySelector('#gate-cause').textContent), null, 30000);
  assert.equal(await text(a, '#gate-trying'), 'Trying again all the time. Once it works, the app opens by itself.');
  assert.deepEqual(devs.flatMap(d => d.errors), []);
  await close(...devs);
});

test('as soon as there is a direct way, the app opens by itself', async () => {
  const devs = await pair(), [a, b] = devs;
  await all(devs, () => document.querySelector('#gate-cause').checkVisibility(), null, 30000);
  for (const d of devs) await d.page.evaluate(() => { window.cutOff = false; });
  const since = Date.now();
  await all(devs, () => pair2peer.members[0].open, null, 20000);
  console.log(`the app opened ${Date.now() - since} ms after the obstacle was gone`);
  for (const d of devs) {
    assert.deepEqual([await d.page.evaluate(() => pair2peer.members[0].relayed), await red(d), await shown(d, '#view-pair'), await shown(d, '#view-gate')], [false, [false, false], true, false]);
    assert.equal(await d.page.$eval('#connect-flash', el => el.dataset.count), '1');
    assert.match(await text(d, '#status'), /is connected\. Tap it to see what you can do together\.$/);
  }
  await enter(a, 'chat');
  await b.page.evaluate(() => pair2peer.send('in private'));
  await hears(a, 'in private');
  assert.deepEqual(devs.flatMap(d => d.errors), []);
  await close(...devs);
});

test('in use without a private connection: the red margin goes away when there is one, and everything goes on', async () => {
  const devs = await pair(), [a, b] = devs;
  await useAnyway(a, b);
  await enter(a, 'parts');
  await a.page.click('#parts [data-app="vibration"]');
  await b.page.waitForSelector('#lend[open]');
  assert.equal(await shown(b, '#lend-exposed'), true, 'whoever is asked for something here should know');
  assert.ok(parseFloat(await b.page.$eval('#lend', el => getComputedStyle(el).borderLeftWidth)) > 0, 'the margin is around that, too');
  await b.page.waitForSelector('#lend-yes:not([disabled])');
  await b.page.click('#lend-yes');
  await until(a, () => !document.querySelector('.asking'));
  for (const d of devs) await d.page.evaluate(() => { window.cutOff = false; });
  await all(devs, () => pair2peer.members[0].relayed === false, null, 60000);
  for (const d of devs) {
    await until(d, () => !document.body.hasAttribute('data-exposed'));
    assert.match(await text(d, '#exposed-text'), /^Private now: directly connected to the /);
  }
  assert.deepEqual([await a.page.evaluate(() => pair2peer.screens.at(-1)), await b.page.evaluate(() => pair2peer.lending)], ['vibration', ['vibration']]);
  await b.page.evaluate(() => pair2peer.send('still there'));
  await hears(a, 'still there');
  assert.match(await said(a), /Connected directly now, so this is private/);
  await until(a, () => !document.querySelector('#exposed').checkVisibility(), null, 8000);
  // From here on it takes a new yes if that way is lost.
  assert.deepEqual(devs.flatMap(d => d.errors), []);
  await close(...devs);
});

test('two are connected directly, and a third one only through the relay: it is in the list, and red is only what it takes part in', async () => {
  const a = await open('Pixel 9', { cut: null }), b = await open('moto g84 5G', { cut: null }), c = await open('Galaxy S26', { cut: { blind: true } });
  await all([a, b, c], () => pair2peer.mail.length > 0);
  await b.page.evaluate(x => pair2peer.accept(x), await code(a));
  await all([a, b], () => pair2peer.members[0]?.open);
  await sleep(300);
  await enter(a, 'chat');
  await c.page.evaluate(x => pair2peer.accept(x), await code(a));
  // Whoever is looking at something else hears of it, and finds more behind that.
  await until(a, () => document.querySelector('#notices small')?.textContent === 'There\'s no private connection to it yet');
  assert.equal(await a.page.$eval('#notices strong', el => el.textContent), 'Galaxy S26');
  await a.page.click('#notices button');
  await until(a, () => pair2peer.screens.at(-1) === 'gate');
  await leaveRoom(a);
  await all([a, b, c], () => pair2peer.members.length === 2, null, 30000);
  const list = d => d.page.$$eval('#devices .line', els => els.map(el => [el.querySelector('strong').textContent, el.dataset.kind]));
  await until(a, () => document.querySelectorAll('#devices .line').length === 2);
  assert.deepEqual(await list(a), [['moto g84 5G', 'one'], ['Galaxy S26', 'shut']]);
  assert.deepEqual((await list(c)).map(([, kind]) => kind), ['shut', 'shut'], 'here nobody else is there, and it says what to do for each');
  assert.deepEqual(await red(a), [false, false]);
  await a.page.click('#devices [data-kind="shut"]');
  await until(a, () => pair2peer.screens[0] === 'gate');
  await until(a, () => !document.querySelector('#use-anyway').disabled);
  await a.page.click('#use-anyway');
  await c.page.evaluate(() => [...document.querySelectorAll('#devices .line')].find(el => el.textContent.startsWith('Pixel 9')).click());
  await useAnyway(c);
  await until(a, () => pair2peer.members.every(m => m.open));
  await until(a, () => pair2peer.screens.length === 0);     // that's settled, so its screen is closed
  assert.deepEqual((await list(a)).map(([, kind]) => kind), ['one', 'one', 'all']);
  assert.deepEqual([await red(a), await text(a, '#exposed-text')], [[true, 'exposed'], 'Not private with the Galaxy S26: goes through a relay']);
  for (const [title, is] of [['moto g84 5G', false], ['Galaxy S26', true], ['Everyone', true]]) {
    await enter(a, null, title);
    assert.deepEqual([title, (await red(a))[0]], [title, is]);
    await leaveRoom(a);
  }
  assert.deepEqual(await red(b), [false, false], 'it has nothing to do with this one');
  assert.deepEqual([a, b, c].flatMap(d => d.errors), []);
  await close(a, b, c);
});

test('a report of both helps to find out more, and that goes through the relay as well', async () => {
  const devs = await pair(), [a, b] = devs;
  await all(devs, () => document.querySelector('#gate-cause').checkVisibility(), null, 30000);
  await a.page.evaluate(() => [...document.querySelectorAll('.gate button')].find(el => el.textContent === 'Test both').click());
  await b.page.waitForSelector('#lend[open]');
  assert.equal(await text(b, '#lend-title'), 'Let the Pixel 9 have this phone\'s test report?');
  await b.page.waitForSelector('#lend-yes:not([disabled])');
  await b.page.click('#lend-yes');
  await until(a, () => pair2peer.report.done && /========== moto g84 5G ==========/.test(pair2peer.report.text), null, 120000);
  const report = await a.page.evaluate(() => pair2peer.report.text);
  assert.match(report, /moto g84 5G: through the relay, only to find out why\. No direct way: apart, between/);
  await a.page.click('#report-back');
  await all(devs, () => document.querySelector('#view-gate').checkVisibility(), null, 30000);
  assert.deepEqual(await Promise.all(devs.map(d => d.page.evaluate(() => pair2peer.members[0].open))), [false, false]);
  await close(...devs);
});

test('one changes to the other one\'s Wi-Fi, which ends the connection: they find each other again, and now it is private', async () => {
  const its = await startRelay({ open: true, seen }), devs = await pair({ its }), [a, b] = devs;
  await all(devs, () => document.querySelector('#gate-cause').checkVisibility(), null, 30000);
  its.close();                                   // it goes nowhere from the new network
  await sleep(1000);
  for (const d of devs) await d.page.evaluate(() => { window.cutOff = false; });
  const since = Date.now();
  await all(devs, () => pair2peer.members[0]?.open && pair2peer.members[0].relayed === false, null, 60000);
  console.log(`back together ${Date.now() - since} ms after that`);
  assert.deepEqual(await Promise.all([a, b].map(d => d.page.evaluate(() => pair2peer.members.length))), [1, 1]);
  await b.page.evaluate(() => pair2peer.send('here again'));
  await hears(a, 'here again');
  assert.deepEqual(devs.flatMap(d => d.errors), []);
  await close(...devs);
});

test('the page of one is loaded again while they look for a private connection: it comes back by itself', async () => {
  const devs = await pair(), [a, b] = devs;
  await all(devs, () => document.querySelector('#gate-cause').checkVisibility(), null, 30000);
  // Either of them may be the one.
  for (const [d, other] of [[a, b], [b, a]]) {
    await d.page.reload();
    await until(other, () => !pair2peer.connected, null, 20000).catch(() => {});       // or it was too quick for us
    await all(devs, () => pair2peer.members[0]?.relayed === true && document.querySelector('#view-gate').checkVisibility(), null, 40000);
    assert.equal(await d.page.evaluate(() => pair2peer.members[0].open), false);
  }
  // One of them is loaded again the very moment that they are connected.
  const loads = d => d.page.evaluate(() => performance.timeOrigin), hasWay = d => d.page.evaluate(() => 'pair2peer.back' in sessionStorage);
  for (const [d, other] of [[a, b], [b, a]]) {
    await d.page.reload();
    const first = await loads(d);
    await d.page.evaluate(() => { const timer = setInterval(() => { if (window.pair2peer?.members[0]?.relayed) { clearInterval(timer); location.reload(); } }, 1); });
    for (let i = 0; i < 400 && await loads(d).catch(() => first) === first; i++) await sleep(25);
    assert.notEqual(await loads(d), first);
    await allAsked([d, other], () => window.pair2peer?.members[0]?.relayed === true && document.querySelector('#view-gate').checkVisibility());
  }
  // One is gone for a while, and the other one's page is loaded again meanwhile. It goes on trying behind the usual screen.
  await sleep(300);
  const guest = await hasWay(a) ? a : b, host = guest === a ? b : a;
  assert.deepEqual([await hasWay(guest), await hasWay(host)], [true, false]);
  await host.page.goto('about:blank');
  await until(guest, () => !pair2peer.connected);
  await guest.page.reload();
  await until(guest, () => /^Trying to reach the .+ again…$/.test(document.querySelector('#status').textContent) && document.querySelector('#view-pair').checkVisibility());
  await until(guest, () => pair2peer.phase === 'offering');
  await host.page.goto(server.url);
  await all(devs, () => pair2peer.members[0]?.relayed === true && document.querySelector('#view-gate').checkVisibility(), null, 40000);
  // After a goodbye nobody comes back.
  await a.page.click('#gate-disconnect');
  await all(devs, () => !pair2peer.connected);
  await sleep(4000);
  assert.deepEqual(await Promise.all(devs.map(d => d.page.evaluate(() => pair2peer.connected))), [false, false]);
  await close(...devs);
});
