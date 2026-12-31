// The package (lib/, docs/package.md) as another app uses it: the example page, and pages with nothing on them but the package.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { startMail } from '../../lab/mail/server.mjs';
import { startRelay } from '../../lab/relay/turn.mjs';
import { scanToText } from '../../src/codec/link.js';
import { QRReader } from '../../src/qr/reader.js';
import { cutOff, follow, launchBrowser, note, outThere, putAway, sleep, startServer } from './helpers.mjs';

let server, browser;
before(async () => { server = await startServer(undefined, { pages: { 'blank/': '<!DOCTYPE html><title>A page</title>' } }); browser = await launchBrowser(); });
after(async () => { await browser?.close(); await server?.close(); });

const newPage = async context => follow(await (context ?? await browser.createBrowserContext()).newPage());
const until = (page, fn, arg = null, ms = 8000) => page.waitForFunction(fn, { timeout: ms }, arg);

/** A device with a page that has only the package on it. `options`: for new Pair2Peer. They can hold functions, as this runs there. It remembers all that happens. */
async function device(options = () => ({}), { context = null, at = '', as = null, start = true } = {}) {
  const page = await newPage(context), errors = [];
  if (as) await as(page);
  page.on('pageerror', err => errors.push(String(err)));
  await page.goto(`${server.url}blank/${at}`);
  await page.evaluate(async (options, start) => {
    const { Pair2Peer } = await import('../lib/pair2peer.js');
    window.happened = [];
    window.p = new Pair2Peer({ internet: false, ...(0, eval)(`(${options})`)() });
    for (const type of ['device', 'left', 'gone', 'news', 'trouble', 'door', 'message', 'code', 'connected', 'remembered']) {
      p.on(type, x => happened.push([type, type === 'news' ? x : type === 'message' ? x.data : type === 'left' || type === 'gone' ? { name: x.device.name, ...x, device: undefined } : x?.name ?? x?.kind ?? null]));
    }
    if (start) await p.start();
  }, options.toString(), start);
  return {
    page, errors, context: page.browserContext(), run: (fn, arg) => page.evaluate(fn, arg), until: (fn, arg, ms) => until(page, fn, arg, ms),
    /** What has happened of this type. */
    all: type => page.evaluate(type => happened.filter(([t]) => t === type).map(([, x]) => x), type),
    async close() { assert.deepEqual(errors, []); await page.browserContext().close(); },
  };
}
const codeOf = d => d.run(() => p.code.text);
/** `b` scans what `a` shows. */
const scan = async (b, a) => b.run(text => p.scan(text), await codeOf(a));
// (Without a scan it may take a second call, on a machine that is busy, and that one comes after eight seconds.)
const connected = d => d.until(() => p.devices.length > 0, null, 20000);

test('package: a few lines, one scan, and there is a line between two devices', async () => {
  const [a, b] = await Promise.all(['Kitchen', 'Hall'].map(name => device(`() => ({ app: 'Test', name: '${name}', version: '1.2', about: { color: 'red' } })`)));
  assert.deepEqual(await a.run(() => [p.state, p.code.kind, p.connected, p.devices, p.code.qr === p.code.link]), ['ready', 'offer', false, [], true]);
  assert.match(await a.run(() => p.code.link), /^HTTP:\/\/LOCALHOST:\d+\/pair2peer\/blank\/#k\d+$/, 'the code leads to the app that shows it');
  assert.equal(await scan(b, a), 'answered');
  await Promise.all([connected(a), connected(b)]);
  assert.deepEqual(await a.run(() => p.devices.map(({ name, version, about, open, direct, hub, as, guest }) => ({ name, version, about, open, direct, hub, as, guest }))),
    [{ name: 'Hall', version: '1.2', about: { color: 'red' }, open: true, direct: true, hub: false, as: 'member', guest: false }]);
  const [one, two] = await Promise.all([a, b].map(async d => { await d.until(() => p.devices[0].check); return d.run(() => p.devices[0].check); }));
  assert.equal(one, two, 'both can show the same');

  // Whatever is sent arrives as it was, and in order.
  const things = [{ type: 'move', to: 'e4' }, 'text', 7, null, [1, { a: 2 }], { type: 'hello', from: 'the app' }];
  assert.equal(await a.run(things => things.map(x => p.send(x)).join(), things), '1,1,1,1,1,1');
  await a.run(() => p.devices[0].send(Uint8Array.of(1, 2, 255)));
  await b.until(n => happened.filter(([t]) => t === 'message').length === n, things.length + 1);
  assert.deepEqual(await b.run(() => happened.filter(([t]) => t === 'message').map(([, x]) => (x instanceof Uint8Array ? [...x] : x))), [...things, [1, 2, 255]]);
  assert.match(await a.run(() => { try { p.send('x'.repeat(300 * 1024)); } catch (err) { return `${err.name}: ${err.message}`; } }), /^RangeError: .*307/);

  // One of them leaves, and both are ready for the next one.
  await b.run(() => p.devices[0].disconnect());
  await a.until(() => p.state === 'ready' && !p.connected);
  assert.deepEqual([(await a.all('left')).map(({ name, bye, ours }) => [name, bye, ours]), (await b.all('left')).map(({ name, bye, ours }) => [name, bye, ours])], [[['Hall', true, false]], [['Kitchen', false, true]]]);
  await a.close(); await b.close();
});

/** Both know each other after this. */
async function pair(a, b) {
  assert.equal(await scan(b, a), 'answered');
  await Promise.all([connected(a), connected(b)]);
}
const named = (name, more = '') => `() => ({ app: 'Test', name: '${name}', ${more} })`;

test('package: two tabs of one browser are the same device, unless it remembers nobody', async () => {
  const a = await device(named('One')), b = await device(named('Two'), { context: a.context });
  assert.equal(await scan(b, a), 'own-code');
  await b.run(() => p.stop());
  await a.run(() => p.stop());
  const [c, d] = [await device(named('One', 'remember: false'), { context: a.context }), await device(named('Two', 'remember: false'), { context: a.context })];
  assert.equal(await scan(d, c), 'answered');
  await Promise.all([connected(c), connected(d)]);
  await a.close();
});

test('package: devices that know each other connect by themselves, until somebody says goodbye, and the app at the same address next door has its own', async () => {
  const [a, b] = await Promise.all(['Kitchen', 'Hall'].map(name => device(named(name))));
  await pair(a, b);
  await Promise.all([a, b].map(d => d.until(() => p.known.length === 1)));
  await b.page.close();
  await a.until(() => !p.connected);
  assert.deepEqual((await a.all('left')).map(({ name, back }) => [name, back]), [['Hall', true]], 'it is likely to come back');

  const back = await device(named('Hall'), { context: b.context });
  await Promise.all([connected(a), connected(back)]);
  assert.equal((await back.all('news')).length, 0);
  // Another app in the same browser is somebody else, and knows nobody.
  const other = await device(`() => ({ app: 'Other', name: 'Hall' })`, { context: b.context });
  assert.deepEqual([await other.run(() => p.known), await other.run(() => p.id) === await back.run(() => p.id)], [[], false]);
  await other.page.close();

  await back.run(() => p.disconnect());
  await a.until(() => !p.connected && p.state === 'ready');
  await sleep(1500);
  assert.deepEqual(await back.run(() => [p.connected, p.parted]), [false, ['Kitchen']], 'they leave each other alone');
  await back.run(() => p.reconnect());
  note(`And back. Expecting whom, and where are they: ${JSON.stringify(await Promise.all([a, back].map(d => d.run(() => [p.expected, p.session?.addresses]))))}`);
  await Promise.all([connected(a), connected(back)]);
  assert.deepEqual(await back.run(() => p.parted), []);

  // And forgotten is forgotten.
  await back.run(() => p.forgetAll());
  assert.deepEqual(await back.run(() => p.known), []);
  await a.close(); await back.close();
});

test('package: whether the camera is on or not, devices that know each other connect, also when one has been put away for a while', async () => {
  // As with the panel, whose camera is off until somebody taps.
  const open = async (name, context = null) => {
    const d = await device(named(name), { context, start: false });
    await d.run(() => { p.scanning = false; p.start(); });
    await d.until(() => p.state === 'ready');
    return d;
  };
  const [a, b] = await Promise.all(['Kitchen', 'Hall'].map(name => open(name)));
  await scan(b, a);
  await Promise.all([a, b].map(d => d.until(() => p.known.length === 1)));
  await b.page.close();
  await a.until(() => !p.connected && p.state === 'ready');
  await sleep(500);
  await putAway(a);
  await sleep(500);
  await putAway(a, false);
  const back = await open('Hall', b.context);
  await Promise.all([connected(a), connected(back)]);
  // Both of them have just been opened, so neither knows where the other one can be reached.
  await Promise.all([a.page.close(), back.page.close()]);
  const both = await Promise.all([open('Kitchen', a.context), open('Hall', b.context)]);
  await Promise.all(both.map(connected));
  for (const d of both) await d.close();
});

test('package: a device whose page has crashed is back in a moment, long before the line is known to be dead, but a second tab doesn\'t push out the first', async () => {
  const [a, b] = await Promise.all(['Kitchen', 'Hall'].map(name => device(named(name))));
  await pair(a, b);
  await Promise.all([a, b].map(d => d.until(() => p.known.length === 1)));
  // The same device twice: it's here already.
  const twice = await device(named('Hall'), { context: b.context });
  await sleep(4000);
  assert.deepEqual([await a.run(() => p.devices.length), await b.run(() => p.connected), await twice.run(() => p.connected), await a.all('gone')], [1, true, false, []]);
  await twice.page.close();
  let there = b;
  for (const times of [1, 2]) {
    await sleep(3000);                   // until it has been told where to call
    const { page } = there, crashed = new Promise(resolve => page.once('error', resolve)), cdp = await page.createCDPSession();
    await a.run(() => { window.old = p.devices[0]; });
    cdp.send('Page.crash').catch(() => {});                  // nobody is left to answer that
    await crashed;
    there = await device(named('Hall'), { context: b.context });
    const since = Date.now();
    await a.until(() => p.devices[0] && p.devices[0] !== old);
    assert.ok(Date.now() - since < 3000, `${Date.now() - since} ms`);
    await connected(there);
    assert.deepEqual((await a.all('gone')).map(({ again }) => again), Array(times).fill(true));
    await page.close();
  }
  for (const d of [a, there]) await d.close();
});

test('package: a device with another app isn\'t for us, and both hear why', async () => {
  const [a, b] = await Promise.all([`() => ({ app: 'Chess', name: 'Kitchen' })`, `() => ({ app: 'Notes', name: 'Hall' })`].map(o => device(o)));
  await scan(b, a);
  for (const [d, app, name] of [[a, 'Notes', 'Hall'], [b, 'Chess', 'Kitchen']]) {
    await d.until(() => happened.some(([t, x]) => t === 'news' && x.kind === 'other-app') && p.state === 'ready');
    const [news] = (await d.all('news')).filter(n => n.kind === 'other-app');
    assert.deepEqual([news.app, news.name, await d.all('device'), await d.run(() => p.known)], [app, name, [], []]);
  }
  await a.close(); await b.close();
});

test('package: who gets in, by name', async () => {
  // `careful`: the number.
  const [a, b] = await Promise.all([device(named('Kitchen', 'policy: \'careful\'')), device(named('Hall'))]);
  await scan(b, a);
  await a.until(() => p.doors[0]?.asks);
  await b.until(() => p.doors[0]?.number);
  assert.deepEqual([await a.run(() => { const [d] = p.doors; return [d.name, d.asks, d.waits, d.number, d.hasCode, p.devices.length, p.pending.length]; }), await b.run(() => { const [d] = p.doors; return [d.name, d.asks, d.waits, d.asked]; })],
    [['Hall', true, false, null, true, 0, 1], ['Kitchen', false, true, null]]);
  assert.equal(await b.run(() => p.send('too early')), 0);
  assert.equal(await a.run(() => p.doors[0].enter('12')), false);
  assert.equal(await a.run(() => p.doors[0].tries), 2);
  assert.equal(await a.run(n => p.doors[0].enter(n), await b.run(() => p.doors[0].number)), true);
  await Promise.all([connected(a), connected(b)]);
  assert.deepEqual([await a.run(() => p.doors), await b.run(() => p.doors)], [[], []]);
  await a.close(); await b.close();

  // `closed`: nobody new, and they hear why.
  const [c, d] = await Promise.all([device(named('Kitchen', 'policy: \'closed\'')), device(named('Hall'))]);
  await scan(d, c);
  await d.until(() => happened.some(([t, x]) => t === 'news' && x.kind === 'refused'));
  assert.deepEqual((await d.all('news')).map(({ kind, ours, why, name }) => ({ kind, ours, why, name })), [{ kind: 'refused', ours: false, why: 'closed', name: 'Kitchen' }]);
  assert.deepEqual([await c.all('device'), await d.all('device')], [[], []]);
  // It can be changed at any time, and then it goes for the next one.
  await c.run(() => { p.policy = 'home'; });
  await c.until(() => p.state === 'ready');
  await d.until(() => p.state === 'ready');
  await pair(c, d);
  await c.close(); await d.close();
});

test('package: guests are on their own, and nobody remembers them', async () => {
  const desk = await device(named('Desk', 'policy: \'exhibit\'')), guests = await Promise.all(['One', 'Two'].map(name => device(named(name))));
  for (const [i, g] of guests.entries()) {
    await desk.until(() => p.state === 'ready');
    await scan(g, desk);
    await connected(g);
    await desk.until(n => p.devices.length === n, i + 1);
  }
  await sleep(1500);         // members would have heard of each other by now
  assert.deepEqual(await Promise.all([desk, ...guests].map(d => d.run(() => [p.devices.map(d => `${d.name} ${d.as} ${d.guest}`).sort(), p.known.length]))),
    [[['One guest false', 'Two guest false'], 0], [['Desk member true'], 0], [['Desk member true'], 0]]);
  await Promise.all([desk, ...guests].map(d => d.close()));
});

test('package: an app decides by itself who gets in', async () => {
  // It gets the name and what else is known. It may take its time, and nothing gets through meanwhile.
  const [a, b] = await Promise.all([
    device(`() => ({ app: 'Test', name: 'Kitchen', policy: ({ device, ...facts }) => { window.asked = facts; return new Promise(resolve => { window.answer = resolve; }); } })`), device(named('Hall'))]);
  await scan(b, a);
  await a.until(() => window.asked);
  assert.deepEqual(await a.run(() => asked), { known: false, checked: false, code: true, read: false, via: false, name: 'Hall' });
  await b.until(() => p.doors[0]?.waits);
  assert.deepEqual([await b.run(() => [p.doors[0].number, p.doors[0].thinks, p.devices.length]), await a.run(() => [p.doors.length, p.devices.length])], [[null, true, 0], [0, 0]], 'the one that waits knows that it does');
  await a.run(() => answer(true));
  await Promise.all([connected(a), connected(b)]);
  assert.equal(await a.run(() => p.devices[0].as), 'member');
  // The next time it's asked again, and it says no.
  await b.run(() => p.disconnect());
  await a.until(() => p.state === 'ready');
  await b.until(() => p.state === 'ready');
  await a.run(() => { window.asked = null; });
  await b.run(() => p.reconnect());
  await a.until(() => window.asked);
  assert.equal(await a.run(() => asked.known), true);
  await a.run(() => answer(false));
  await b.until(() => happened.some(([t, x]) => t === 'news' && x.kind === 'refused' && x.why === 'no'));
  // Or that it takes a number.
  await a.run(() => { p.policy = () => 'ask'; });
  await a.until(() => p.state === 'ready');
  await b.until(() => p.state === 'ready');
  await scan(b, a);
  await b.until(() => p.doors[0]?.number);
  await a.until(() => p.doors[0]?.asks);
  await a.run(n => p.doors[0].enter(n), await b.run(() => p.doors[0].number));
  await Promise.all([connected(a), connected(b)]);
  await a.close(); await b.close();

  // If it fails, nobody gets in.
  const [c, d] = await Promise.all([device(`() => ({ app: 'Test', policy: async () => { throw new Error('oops'); } })`), device(named('Hall'))]);
  await scan(d, c);
  await d.until(() => happened.some(([t, x]) => t === 'news' && x.kind === 'refused'));
  assert.deepEqual(await c.all('device'), []);
  await c.close(); await d.close();
});

test('package: no more than there may be, a break, and the end', async () => {
  const [a, b] = await Promise.all(['Kitchen', 'Hall'].map(name => device(named(name, 'max: 2'))));
  await pair(a, b);
  await a.until(() => p.state === 'full');
  assert.deepEqual(await a.run(() => [p.code, p.max]), [null, 2], 'so there is no code');
  await a.run(() => p.pause());
  assert.deepEqual(await a.run(() => [p.state, p.connected]), ['off', true], 'whoever is here stays');
  await b.run(() => p.stop());
  await a.until(() => !p.connected);
  assert.deepEqual([await b.run(() => [p.state, p.connected, p.code]), await a.run(() => p.state)], [['off', false, null], 'off']);
  await a.run(() => p.resume());
  await a.until(() => p.state === 'ready');
  await b.run(() => p.start());
  await b.until(() => p.state === 'ready');
  await a.close(); await b.close();
});

test('package: over the internet: one scan, only a relay in between, and it takes both to use that. Or nobody is asked', async () => {
  const seen = ({ port }) => ({ address: '203.0.113.7', port }), [mail, relay, google] = await Promise.all([startMail(), startRelay({ open: true, seen }), startRelay({ seen })]);
  const far = (name, more = '') => device(named(name, `internet: true, ${more}`), { as: outThere({ mail, relay, google }, cutOff()) });
  try {
    const [a, b] = await Promise.all([far('Kitchen'), far('Hall')]);
    await Promise.all([a, b].map(d => d.until(() => p.letters.length > 0)));
    assert.deepEqual(await a.run(() => [p.online, p.anywhere]), [true, true]);
    await scan(b, a);
    await Promise.all([a, b].map(d => d.until(() => p.pending.length === 1 && p.pending[0].direct === false && p.pending[0].hello, null, 20000)));
    assert.deepEqual(await a.run(() => [p.devices.length, p.connected, p.pending[0].name, p.pending[0].open, p.pending[0].send('no')]), [0, true, 'Hall', false, false], 'the app can\'t use it yet');
    await a.run(async () => { window.say = (await import('../lib/words.js')).wordsFor({ app: 'Test' }); });
    await a.until(() => say.way(p.pending[0])?.text, null, 20000);
    await a.run(() => p.pending[0].useRelay());
    await b.until(() => p.pending[0].agreed.there);
    assert.deepEqual([await a.run(() => [p.pending[0].agreed, p.devices.length]), await b.run(() => p.devices.length)], [[{ here: true, there: false }, 0], 0]);
    await b.run(() => p.pending[0].useRelay());
    await Promise.all([connected(a), connected(b)]);
    assert.deepEqual(await a.run(() => [p.devices[0].direct, p.pending.length, p.serversFor(p.devices[0]).some(s => /^turn/.test([s.urls].flat()[0]))]), [false, 0, true]);
    // One of them doesn't want that any more. There's still a line between the two, but not for the app.
    await b.run(() => p.devices[0].useRelay(false));
    await a.until(() => p.devices.length === 0);
    assert.deepEqual((await a.all('left')).map(({ name, still }) => [name, still]), [['Hall', true]]);
    assert.equal(await a.run(() => p.connected), true);
    await a.close(); await b.close();

    // A link for somebody who is elsewhere, and an app that takes what there is.
    const c = await far('Kitchen', 'indirect: true');
    await c.until(() => p.letters.length > 0 && p.state === 'ready');
    const link = await c.run(() => p.invite().link);
    assert.match(link, /\/pair2peer\/blank\/#i[\w-]+$/);
    const d = await device(named('Hall', 'internet: true, indirect: true'), { as: outThere({ mail, relay, google }, cutOff()), at: link.slice(link.indexOf('#')) });
    await Promise.all([c, d].map(x => x.until(() => p.devices.length === 1, null, 30000)));
    assert.deepEqual(await d.run(() => [p.devices[0].name, p.devices[0].direct]), ['Kitchen', false]);
    await c.close(); await d.close();

    // Nobody is there who has sent it. The panel says so, and a second tab with the same link that the first one does that already.
    const e = await example(link.slice(link.indexOf('#')), { as: outThere({ mail, relay, google }) });
    await e.until(() => texts('.status')[0]?.startsWith('Waiting for the other device. It connects as soon as Shared note is open there'));
    assert.deepEqual([await e.buttons(), await e.run(() => texts('canvas').length)], [['Stop waiting'], 0]);
    const f = await example(link.slice(link.indexOf('#')), { as: outThere({ mail, relay, google }), context: e.page.browserContext() });
    await f.until(() => texts('.status')[0]?.startsWith('You opened this link before'));
    assert.deepEqual(await f.buttons(), ['Use this tab as well']);
    await f.press('Use this tab as well');
    await f.until(() => texts('.status')[0] === 'Scan this code with the other phone' && texts('canvas').length);
    await f.page.close();
    await e.press('Stop waiting');
    await e.until(() => texts('.status')[0] === 'Scan this code with the other phone' && texts('canvas').length);
    await e.close();
  } finally {
    relay.close(); google.close(); await mail.close();
  }
});

// ---------- the example, with the panel ----------

let reader;
/** The example page, and what is in its panel. `root` is where that is. */
async function example(at = '', { as = null, context = null } = {}) {
  const page = await newPage(context), errors = [];
  if (as) await as(page);
  page.on('pageerror', err => errors.push(String(err)));
  await page.setViewport({ width: 390, height: 844 });
  await page.goto(`${server.url}example/${at}`);
  await page.evaluate(() => { window.root = document.querySelector('#connect').shadowRoot; window.texts = selector => [...root.querySelectorAll(selector)].filter(e => e.checkVisibility()).map(e => e.textContent); });
  return {
    page, run: (fn, arg) => page.evaluate(fn, arg), until: (fn, arg, ms) => until(page, fn, arg, ms), buttons: () => page.evaluate(() => texts('button')),
    press: text => page.evaluate(text => [...root.querySelectorAll('button')].find(b => b.textContent === text).click(), text),
    async type(text) { await page.evaluate(() => root.querySelector('input').focus()); await page.keyboard.type(text); },
    /** What a camera in front of the screen would read. */
    async look() {
      await until(page, () => !root.querySelector('canvas').classList.contains('old') && texts('canvas').length);
      const { size, pixels } = await page.evaluate(() => { const c = root.querySelector('canvas'); return { size: c.width, pixels: [...c.getContext('2d').getImageData(0, 0, c.width, c.height).data] }; });
      const width = size * 5, data = Uint8ClampedArray.from({ length: width * width * 4 }, (_, i) => pixels[(Math.floor(Math.floor(i / 4 / width) / 5) * size + Math.floor((i >> 2) % width / 5)) * 4 + i % 4]);
      reader ??= await QRReader.create(fs.readFileSync(new URL('../../src/qr/zxing/qr.wasm', import.meta.url)));
      return scanToText(reader.read({ data, width, height: width }));
    },
    async close() { assert.deepEqual(errors, []); await page.browserContext().close(); },
  };
}

test('package: the example, from the camera of another phone to a note on both', async () => {
  const a = await example(), link = await a.look();
  assert.match(link, /^HTTP:\/\/LOCALHOST:\d+\/pair2peer\/example\/#k\d+$/);
  assert.deepEqual([await a.run(() => texts('.status')), (await a.buttons()).includes('Scan a code')], [['Scan this code with the other phone'], true]);
  const b = await example(link.slice(link.indexOf('#')));
  assert.equal(await b.run(() => location.hash), '', 'the code doesn\'t stay in the address');

  // Somebody has to make sure. What it's about takes the place of the code.
  await b.until(() => /^\d{4}$/.test(texts('.number')[0]));
  await a.until(() => texts('input').length);
  assert.deepEqual([await a.run(() => texts('h3, canvas, .status')), await a.buttons(), await b.run(() => texts('h3, canvas, .status')), await b.buttons()],
    [['Linux computer wants to connect'], ['Don\'t connect'], ['Show them this number'], ['Cancel']]);
  const [number] = await b.run(() => texts('.number'));
  await a.type(number === '1111' ? '2222' : '1111');
  await a.until(() => texts('.wrong')[0] === 'That\'s not the number. Two tries left.' && root.querySelector('input').value === '');
  await a.type(number);
  for (const d of [a, b]) {
    await d.until(() => texts('.who span')[0] === 'Linux computer');
    assert.deepEqual([await d.run(() => texts('.status, h3, canvas')), await d.buttons()], [['The Linux computer is connected.'], ['Disconnect', 'Add another device']]);
  }

  await a.page.type('#note', 'Milk');
  await b.until(() => document.querySelector('#note').value === 'Milk');
  await b.run(() => { const { now } = Date; Date.now = () => now() - 3600e3; });        // not every clock is right
  await b.page.type('#note', ' and bread');
  await a.until(() => document.querySelector('#note').value === 'Milk and bread');

  // Another one: the code is there again, and what is written comes along.
  await a.press('Add another device');
  const c = await example((await a.look()).replace(/^[^#]+/, ''));
  await a.until(() => texts('input').length);
  await c.until(() => /^\d{4}$/.test(texts('.number')[0]));
  await a.type((await c.run(() => texts('.number')))[0]);
  for (const d of [a, b, c]) await d.until(() => texts('.who span').length === 2);
  await c.until(() => document.querySelector('#note').value === 'Milk and bread');
  await c.press('Disconnect');
  await c.until(() => texts('.who span').length === 1);
  await Promise.all([a, b, c].map(d => d.close()));
});

test('package: the panel says why it didn\'t connect, and starts again', async () => {
  // Two that can't reach each other. Each has the panel, and a camera that sees the other one's screen.
  const [a, b] = await Promise.all(['Kitchen', 'Hall'].map(async name => {
    const d = await device(named(name), { as: cutOff(), start: false });
    await d.run(async () => {
      const { mountPanel } = await import('../lib/panel.js');
      window.away = mountPanel(p, document.body.appendChild(document.createElement('div')));
      window.root = document.querySelector('div').shadowRoot;
      window.texts = selector => [...root.querySelectorAll(selector)].filter(e => e.checkVisibility()).map(e => e.textContent);
      await p.start();
    });
    return d;
  }));
  await scan(b, a);
  await b.until(() => p.code?.kind === 'answer');
  assert.equal(await scan(a, b), 'connecting');
  await a.until(() => p.trouble && texts('h3').length, null, 20000);
  const { title, buttons, kind } = await a.run(() => ({ title: texts('h3')[0], buttons: texts('button'), kind: p.trouble.kind }));
  assert.match(title, /\w+/);
  assert.deepEqual([buttons, await a.run(() => texts('canvas').length), typeof kind], [['Try again'], 0, 'string']);
  assert.equal(await scan(a, b).catch(() => 'nothing to scan'), 'ignored', 'it has to be read first');
  await a.run(() => root.querySelector('button.main').click());
  await a.until(() => !p.trouble && p.state === 'ready' && texts('canvas').length === 1);
  // It can be taken away again, and p goes on without it.
  await a.run(() => away());
  assert.deepEqual(await a.run(() => [root.childElementCount, p.state]), [0, 'ready']);
  await a.close(); await b.close();
});
