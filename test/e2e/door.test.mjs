// Who gets in is another question than how to connect. With "Check new devices" on, the connection comes about as always, and then the one that
// has come shows a number that somebody has to type in.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { enter, hears, launchBrowser, openApp, sleep, startServer } from './helpers.mjs';

let server, browser;
before(async () => { [server, browser] = await Promise.all([startServer(), launchBrowser()]); });
after(async () => { await browser?.close(); await server?.close(); });

const keeps = settings => page => page.evaluateOnNewDocument(s => { try { localStorage['pair2peer.settings'] ??= s; } catch { /* about:blank */ } }, JSON.stringify(settings));
const open = (settings = {}, also = null, options = {}) => openApp(browser, server.url, { as: async page => { await keeps(settings)(page); await also?.(page); }, ...options });
const until = (d, fn, arg, timeout = 10000) => d.page.waitForFunction(fn, { timeout }, arg);
const code = d => until(d, () => pair2peer.phase === 'offering' && pair2peer.code?.length > 0 && [...pair2peer.code]).then(h => h.jsonValue());
const accept = (d, c) => d.page.evaluate(x => pair2peer.accept(x), c);
const members = d => d.page.evaluate(() => pair2peer.members.map(m => m.open));
const inside = (d, n = 1) => until(d, k => pair2peer.members.filter(m => m.open).length === k, n);
const asked = d => until(d, () => document.querySelector('#door').open);
const shows = d => until(d, () => document.querySelector('#door-shown')?.checkVisibility() && document.querySelector('#door-shown').textContent).then(h => h.jsonValue());
const close = (...devs) => Promise.all(devs.map(d => d.context.close()));
const other = number => (number === '1234' ? '4321' : '1234');
const careful = { policy: 'careful' };

test('a new device shows a number, and gets in once somebody has typed that in', async () => {
  const [a, b] = [await open(careful), await open()];
  await accept(b, await code(a));
  const number = await shows(b);
  await asked(a);
  assert.match(number, /^\d{4}$/);
  assert.deepEqual([await members(a), await members(b)], [[false], [false]], 'they are connected, and that is all');
  assert.equal(await a.page.$eval('#door-title', el => el.textContent), 'Linux computer wants to connect');
  assert.deepEqual(await Promise.all([a, b].map(d => d.page.evaluate(() => [pair2peer.rooms.length, pair2peer.send('too early')]))), [[0, false], [0, false]]);
  assert.match(await a.page.$eval('#devices', el => el.textContent), /Waiting here\. What number does it show\?/);
  await a.page.type('#door-number', other(number));
  await until(a, () => /That's not the number\. Two tries left\./.test(document.querySelector('#door-wrong').textContent) && document.querySelector('#door-number').value === '');
  await a.page.type('#door-number', number);
  await Promise.all([a, b].map(d => inside(d)));
  assert.equal(await a.page.$eval('#door', el => el.open), false);
  await enter(a, 'chat');
  await a.page.evaluate(() => pair2peer.send('hello there'));
  await hears(b, 'hello there');
  assert.deepEqual([a.errors, b.errors], [[], []]);
  // From now on they know each other. Nobody asks again. (It takes a moment to write that down.)
  await Promise.all([a, b].map(d => until(d, () => pair2peer.peers.length === 1)));
  await sleep(300);
  await Promise.all([a, b].map(d => d.page.goto('about:blank')));
  await sleep(500);
  await Promise.all([a, b].map(d => d.page.goto(server.url, { waitUntil: 'load' })));
  await Promise.all([a, b].map(d => inside(d)));
  await close(a, b);
});

test('the wrong number three times, or a no, and it is out', async () => {
  for (const how of ['wrong', 'no']) {
    const [a, b] = [await open(careful), await open()], before = await code(a);
    await accept(b, before);
    const number = await shows(b);
    await asked(a);
    if (how === 'no') await a.page.click('#door-no');
    else for (let i = 0; i < 3; i++) { await a.page.type('#door-number', other(number)); await sleep(100); }
    await until(b, how === 'no' ? () => /didn't let this device in/.test(document.querySelector('#status').textContent) : () => /wrong number too often/.test(document.querySelector('#status').textContent));
    await until(a, () => /didn't get in/.test(document.querySelector('#status').textContent) && !document.querySelector('#door').open);
    await until(a, old => pair2peer.phase === 'offering' && String([...pair2peer.code]) !== old, String(before));
    assert.deepEqual([await members(a), await members(b)], [[], []]);
    await accept(b, await code(a));     // and it can try again
    await shows(b);
    await close(a, b);
  }
});

test('whether new devices are checked is a setting that leaves the code alone. Before 4.11 both phones had to scan instead', async () => {
  const a = await open(), before = String(await code(a)), checked = d => d.page.$eval('#check-new', el => el.checked);
  assert.equal(await checked(a), false);
  await a.page.evaluate(() => document.querySelector('#check-new').click());
  await sleep(1000);
  assert.equal(String(await code(a)), before);
  await a.page.reload({ waitUntil: 'load' });
  await code(a);
  assert.equal(await checked(a), true);
  const b = await open({ bothScan: true });
  assert.equal(await checked(b), true);
  await close(a, b);
});

test('someone we know but have never checked is asked once. Someone whose code we have read isn\'t', async () => {
  const [a, b] = [await open(), await open()];
  await accept(b, await code(a));                       // so b knows whose code that was, and a only that b has read it
  await Promise.all([a, b].map(d => inside(d)));
  await sleep(500);
  for (const [round, asks] of [[1, a], [2, null]]) {
    await Promise.all([a, b].map(d => d.page.evaluate(() => { localStorage['pair2peer.settings'] = JSON.stringify({ ...JSON.parse(localStorage['pair2peer.settings']), policy: 'careful' }); })));
    await Promise.all([a, b].map(d => d.page.goto('about:blank')));
    await sleep(500);
    await Promise.all([a, b].map(d => d.page.goto(server.url, { waitUntil: 'load' })));
    if (asks) {
      const number = await shows(b);
      await asked(a);
      assert.match(await a.page.$eval('#door-text', el => el.textContent), /has been here before/);
      await a.page.type('#door-number', number);
    }
    await Promise.all([a, b].map(d => inside(d)));
    assert.equal(await b.page.$eval('#door', el => el.open), false, `round ${round}`);
    await sleep(700);                                   // it has to be written down
  }
  await close(a, b);
});

test('one that can\'t show a number isn\'t let in, and it says why', async () => {
  // What 4.10 would do.
  const older = page => page.evaluateOnNewDocument(() => {
    const { send } = RTCDataChannel.prototype;
    RTCDataChannel.prototype.send = function (data) {
      const msg = typeof data === 'string' && data.startsWith('{') ? JSON.parse(data) : {};
      if (msg.type === 'door') return;
      return send.call(this, msg.type === 'hello' ? JSON.stringify({ ...msg, door: undefined, version: '4.10.0' }) : data);
    };
  });
  const [a, b] = [await open(careful), await open({}, older)];
  await accept(b, await code(a));
  await asked(a);
  assert.match(await a.page.$eval('#door-text', el => el.textContent), /^It runs pair2peer 4\.10\.0, which can't show a number yet/);
  assert.equal(await a.page.$eval('#door-form', el => el.checkVisibility()), false);
  await a.page.click('#door-no');
  await until(a, () => pair2peer.members.length === 0);
  await close(a, b);
});

test('in a group, the others hear of someone new only once that one is in', async () => {
  const [a, b, c] = [await open(careful), await open(), await open()];
  await accept(b, await code(a));
  await a.page.type('#door-number', await asked(a).then(() => shows(b)));
  await Promise.all([a, b].map(d => inside(d)));
  await accept(c, await code(a));
  const number = await shows(c);
  await sleep(1500);
  assert.deepEqual([await members(b), await members(c)], [[true], [false]]);
  // Without an answer, the question goes away for now, and the list brings it back.
  await asked(a);
  await a.page.keyboard.press('Escape');
  await until(a, () => !document.querySelector('#door').open);
  await a.page.click('#devices [data-kind="shut"]');
  await asked(a);
  await a.page.type('#door-number', number);
  await Promise.all([a, b, c].map(d => inside(d, 2)));
  await close(a, b, c);
});
