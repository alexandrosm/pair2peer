// The code on screen: small enough to be read from far away, and what it says about itself (src/codec/compact.js).

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { launchBrowser, openApp, sleep, startServer } from './helpers.mjs';
import { decode } from '../../src/codec/sdp-codec-v3.js';
import { madeNow, minutesSince } from '../../src/codec/compact.js';

let server, browser;
before(async () => { server = await startServer(); browser = await launchBrowser(); });
after(async () => { await browser?.close(); await server?.close(); });

const until = (d, fn, arg = null, timeout = 8000) => d.page.waitForFunction(fn, { timeout }, arg);
const code = d => d.page.evaluate(() => [...pair2peer.code]);
const accept = (d, bytes) => d.page.evaluate(c => pair2peer.accept(c), bytes);
const both = (a, b, timeout) => Promise.all([a, b].map(d => until(d, () => pair2peer.connected, null, timeout)));
const close = (...devs) => Promise.all(devs.map(d => d.context.close()));
const says = async d => decode(Uint8Array.from(await code(d)));
const picture = d => d.page.evaluate(() => { const { width } = document.querySelector('#qr'); return { squares: width - 4, px: document.querySelector('#qr').getBoundingClientRect().width / width }; });
// A clock that can be set, in minutes from now.
const clock = (minutes = 0) => page => page.evaluateOnNewDocument(minutes => { const real = Date.now; window.later = minutes * 60000; Date.now = () => real() + window.later; }, minutes);

test('on a phone the code has 33 squares a side, on a larger screen it says more', async () => {
  for (const [viewport, squares] of [[{ width: 390, height: 844 }, 33], [{ width: 390, height: 664 }, 33], [{ width: 820, height: 1180 }, 37]]) {
    const a = await openApp(browser, server.url, { viewport }), info = await says(a), drawn = await picture(a);
    assert.equal(drawn.squares, squares, JSON.stringify(viewport));
    assert.ok(info.compact && info.seed && info.cands.length === 4, 'three doors');
    assert.equal(minutesSince(info.made), 0);
    if (squares === 33) assert.equal(info.name, '');
    else assert.ok(info.name === 'Linux computer' && info.more.bits > 100, `${info.name}, ${info.more.bits} bits`);
    if (viewport.height === 844) assert.ok(drawn.px > 10, `each of them ${drawn.px} pixels`);
    await close(a);
  }
});

test('whoever scans it reads the name on the screen, and connects', async () => {
  const a = await openApp(browser, server.url, { viewport: { width: 820, height: 1180 } }), b = await openApp(browser, server.url);
  await b.page.evaluate(() => { window.seen = []; new MutationObserver(() => seen.push(document.querySelector('#status').textContent)).observe(document.querySelector('#status'), { childList: true }); });
  assert.equal(await accept(b, await code(a)), 'answered');
  await both(a, b);
  assert.ok((await b.page.evaluate(() => seen)).includes('Got it. Connecting to Linux computer…'));
  await close(a, b);
});

test('a screen makes its code anew every five minutes, and one that was read before that is still good', async () => {
  const a = await openApp(browser, server.url, { as: clock() }), b = await openApp(browser, server.url), before = await code(a), first = await says(a);
  await a.page.evaluate(() => { later += 6 * 60000; });
  await until(a, old => pair2peer.code.join() !== old, before.join());
  const { made, more, ...second } = await says(a), { made: then, more: _, ...rest } = first;
  assert.deepEqual(second, rest, 'all but the time');
  assert.notEqual(made, then);
  assert.ok(more.bits);
  assert.equal(await accept(b, before), 'answered');
  await both(a, b);
  await close(a, b);
});

test('the same code scanned again a moment later, when it says another time, isn\'t taken for another one', async () => {
  const a = await openApp(browser, server.url, { as: clock() }), b = await openApp(browser, server.url), before = await code(a);
  await a.page.evaluate(() => { later += 6 * 60000; });
  await until(a, old => pair2peer.code.join() !== old, before.join());
  const [now, twice] = [await code(a), b.page.evaluate(async codes => { const first = pair2peer.accept(codes[0]); return [await first, await pair2peer.accept(codes[1])]; }, [before, await code(a)])];
  assert.ok(now.length);
  assert.deepEqual(await twice.then(r => [r[0], ['duplicate', 'ignored', 'connected'].includes(r[1])]), ['answered', true]);
  await both(a, b);
  await close(a, b);
});

for (const [how, hours, words] of [['the camera app', 2.7, 'more than 2 hours old'], ['this one', 50, 'more than 2 days old']]) {
  test(`an old picture of a code, read by ${how}: it says how old that is, and what to do`, async () => {
    const a = await openApp(browser, server.url, { as: clock(-hours * 60) }), [old, link] = [await code(a), await a.page.evaluate(() => new URL(pair2peer.link).hash)];
    await close(a);
    const b = await openApp(browser, server.url + (how === 'this one' ? '' : link));
    if (how === 'this one') assert.equal(await accept(b, old), 'answered');
    await until(b, words => document.querySelector('#status').textContent.includes(words), words, 7000);
    assert.match(await b.page.$eval('#status', el => el.textContent), /Ask them for a new one/);
    // Its own code is back on screen, and good.
    await until(b, () => pair2peer.phase === 'offering' && document.querySelector('#qr-card').dataset.kind === 'offer' && document.querySelector('#qr-card').dataset.state === 'ready');
    const c = await openApp(browser, server.url);
    assert.equal(await accept(c, await code(b)), 'answered');
    await both(b, c);
    await close(b, c);
  });
}

test('a phone whose clock is wrong connects all the same', async () => {
  for (const minutes of [-26 * 60, 26 * 60]) {
    const a = await openApp(browser, server.url, { as: clock(minutes) }), b = await openApp(browser, server.url);
    assert.equal(await accept(b, await code(a)), 'answered');
    await both(a, b);
    await sleep(3500);
    assert.doesNotMatch(await b.page.$eval('#status', el => el.textContent), /old/);
    await close(a, b);
  }
});

test('where both have to scan, nobody would have answered yet: so it goes on showing its reply, whatever the age of the code', async () => {
  const a = await openApp(browser, server.url, { as: clock(-2.7 * 60) }), old = await code(a), b = await openApp(browser, server.url, { twoScans: true });
  assert.equal(await accept(b, old), 'answered');
  await sleep(4500);
  assert.doesNotMatch(await b.page.$eval('#status', el => el.textContent), /old/, 'that one is there');
  assert.equal(await accept(a, await code(b)), 'connecting');
  await both(a, b);
  await close(a, b);

  const c = await openApp(browser, server.url, { twoScans: true });
  assert.equal(await accept(c, old), 'answered');
  await until(c, () => /more than 2 hours old\. If it's only a picture, ask/.test(document.querySelector('#status').textContent), null, 7000);
  assert.deepEqual(await c.page.evaluate(() => [pair2peer.phase, document.querySelector('#qr-card').dataset.kind]), ['answered', 'answer']);
  await close(c);
});

test('someone else with the same SHA-1 wouldn\'t get in: what more there is of the fingerprint has to be right, too', async () => {
  const a = await openApp(browser, server.url, { viewport: { width: 820, height: 1180 } }), b = await openApp(browser, server.url), bytes = await code(a);
  bytes[bytes.length - 2] ^= 1;
  await accept(b, bytes);
  await until(b, () => document.querySelector('#status').textContent.includes("didn't connect"));
  await until(b, () => pair2peer.phase === 'offering');
  await sleep(1500);
  assert.deepEqual(await Promise.all([a, b].map(d => d.page.evaluate(() => pair2peer.connected))), [false, false], 'and it stays that way');
  await close(a, b);
});

test('the next code of someone who is here is known to be theirs, also when it changes', async () => {
  const [a, b] = [await openApp(browser, server.url), await openApp(browser, server.url)];
  await accept(b, await code(a));
  await both(a, b);
  for (const [one, other] of [[a, b], [b, a]]) {
    await until(one, () => pair2peer.phase === 'offering' && pair2peer.code?.length > 0, null, 15000);
    assert.equal(await accept(other, await code(one)), 'connected');
  }
  await close(a, b);
});

test('an hour in a pocket: the code is new as soon as someone looks at it again', async () => {
  const a = await openApp(browser, server.url, { as: clock() }), then = (await says(a)).made;
  await a.page.evaluate(() => { later += 60 * 60000; document.dispatchEvent(new Event('visibilitychange')); });
  await until(a, () => true);
  await sleep(700);
  const { made } = await says(a);
  assert.notEqual(made, then);
  assert.equal(minutesSince(made, Date.now() + 3600000), 0);
  assert.equal(madeNow(Date.now() + 3600000) - made <= 1, true);
  await close(a);
});
