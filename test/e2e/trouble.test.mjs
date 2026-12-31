// When it doesn't work: what the app finds out by itself, what it asks people to do, and the reports they can send. The
// same built app and headless Chrome as in app.test.mjs.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { android17, phone, shyIphone, startServer, launchBrowser, openApp, sleep } from './helpers.mjs';
import { decode, encodeInfo, offerId } from '../../src/codec/sdp-codec-v3.js';
import { codeToLink } from '../../src/codec/link.js';

let server, browser;
before(async () => { [server, browser] = await Promise.all([startServer(), launchBrowser()]); });
after(async () => { await browser?.close(); await server?.close(); });

test('the built-in self-test passes, recognising devices included', async () => {
  const a = await openApp(browser, server.url);
  assert.equal(await a.page.$eval('#debug', el => el.hidden), true);
  await a.page.click('#open-settings');
  await a.page.click('#version');
  await a.page.click('#debug summary');
  await a.page.click('#run-selftest');
  await a.page.waitForFunction(() => document.querySelectorAll('#selftest-results li').length === 7, { timeout: 30000 });
  const results = await a.page.$$eval('#selftest-results li', lis => lis.map(li => ({ ok: li.className === 'pass', text: li.textContent })));
  for (const r of results) assert.ok(r.ok, r.text);
  assert.match(results[3].text, /^Denser code on screen: \d+ bytes, with a password that follows from it; data flowed after \d+ ms/);
  assert.match(results[6].text, /connection without scanning the reply: data flowed after \d+ ms; DTLS 1\.[23]/);
  await a.context.close();
});

test('the browser report runs here, finds nothing broken, and leaves pairing off', async () => {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  await page.goto(server.url + '?test', { waitUntil: 'load' });
  await page.waitForFunction(() => window.pair2peer?.report?.done, { timeout: 60000 });
  const text = await page.evaluate(() => pair2peer.report.text);
  assert.doesNotMatch(text, /FAIL/, text);
  for (const re of [/^pair2peer browser report/, /ok {3}Connection to itself/, /ok {3}Connection without scanning the reply/,
    /Check pacing.*one check every \d+ ms/, /ok {3}Connections a page can open: at least 100/,
    /ok {3}Certificate in IndexedDB/, /Summary\n {2}Pairing: works\n( {2}Reaching other phones: allowed\n)? {2}Recognising a remembered device: works here/]) assert.match(text, re, text);
  assert.equal(await page.evaluate(() => pair2peer.code), null, 'test mode must not start pairing');
  assert.equal(await page.$eval('#view-pair', el => el.hidden), true);
  assert.equal(await page.$eval('#report-copy', el => el.disabled), false);
  assert.deepEqual(errors, []);
  await context.close();
});

test('the test is in the app: from Settings, with what happened before it, and back to pairing', async () => {
  const a = await openApp(browser, server.url);
  await a.page.click('#open-settings');
  await a.page.click('#open-report');
  await a.page.waitForFunction(() => pair2peer.report.done, { timeout: 60000 });
  const text = await a.page.evaluate(() => pair2peer.report.text);
  assert.match(text, /Pairing: works/);
  assert.match(text, /What happened before the test\n[\s\S]*Showing offer code/);
  assert.equal(await a.page.evaluate(() => pair2peer.code), null);
  assert.equal(await a.page.$eval('#view-pair', el => el.hidden), true);
  await a.page.click('#report-back');
  await a.page.waitForFunction(() => pair2peer.code?.length > 0, { timeout: 15000 });
  assert.equal(await a.page.$eval('#view-report', el => el.hidden), true);
  assert.equal(await a.page.$eval('#view-pair', el => el.hidden), false);
  assert.deepEqual(a.errors, []);
  await a.context.close();
});

test('two phones that can\'t connect: the camera of one reads the report off the screen of the other', async () => {
  const [a, b] = [await openApp(browser, server.url, { as: phone({ model: 'Pixel 9' }) }), await openApp(browser, server.url)];
  await a.page.evaluate(() => { console.warn('a clue on the other phone'); for (let i = 0; i < 300; i++) console.log(`line ${i} ${Math.random()}`); });
  await a.page.click('#open-settings');
  await a.page.click('#open-report');
  await a.page.waitForFunction(() => pair2peer.report.done, { timeout: 60000 });
  await a.page.click('#report-show');
  await a.page.waitForFunction(() => document.querySelector('#report-codes').open && document.querySelector('#report-code').width > 50);
  const frames = await a.page.evaluate(() => pair2peer.report.frames.map(f => [...f]));
  assert.ok(frames.length > 2 && frames.length <= 20, `${frames.length}`);
  for (const [i, frame] of [...frames.slice(1), frames[1], frames[0]].entries()) {
    assert.equal(await b.page.evaluate(f => pair2peer.accept(f), frame), 'report');
    if (i === 1) assert.match(await b.page.$eval('#status', el => el.textContent), new RegExp(`2 of ${frames.length}`));
  }
  await b.page.waitForFunction(() => pair2peer.report.done && !document.querySelector('#view-report').hidden, { timeout: 60000 });
  const text = await b.page.evaluate(() => pair2peer.report.text);
  assert.match(text, /^pair2peer browser report[\s\S]*========== Pixel 9 · Android 16 · Chrome[^\n]* ==========\n\npair2peer browser report[\s\S]*The older part is left out[\s\S]*line 299/);
  assert.doesNotMatch(text, /line 100 /);
  await a.page.click('#report-codes button');
  await a.page.waitForFunction(() => !document.querySelector('#report-codes').open);
  await Promise.all([a, b].map(d => d.context.close()));
});

test('pairing starts although Chrome still counts hundreds of connections that are gone', async () => {
  const a = await openApp(browser, server.url);
  await a.page.click('#open-settings');
  await a.page.click('#open-report');
  // As many as a page may have, and not by way of the app, so it can't know.
  const left = await a.page.evaluate(() => { let n = 0; try { for (; n < 600; n++) new RTCPeerConnection().close(); } catch { /* that's all of them */ } return n; });
  assert.ok(left < 600, 'Chrome still has a limit');
  await a.page.click('#report-back');
  await a.page.waitForFunction(() => pair2peer.code?.length > 0, { timeout: 15000 });
  assert.equal(await a.page.$eval('#qr-card', el => el.dataset.state), 'ready');
  await a.context.close();
});

test('the report can be copied while a check hangs, and no check hangs for ever; the log survives a reload', async () => {
  const context = await browser.createBrowserContext();
  await context.overridePermissions(new URL(server.url).origin, ['clipboard-read', 'clipboard-write', 'camera']);
  const a = await openApp(browser, server.url, { context, as: page => page.evaluateOnNewDocument(() => {
    const ask = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = c => (c.video?.facingMode?.exact ? new Promise(() => {}) : ask(c));
  }) });
  await a.page.evaluate(() => console.warn('a clue from before'));
  await a.page.reload({ waitUntil: 'load' });
  await a.page.waitForFunction(() => window.pair2peer?.code?.length > 0, { timeout: 15000 });
  await a.page.click('#open-settings');
  await a.page.click('#open-report');
  await a.page.waitForFunction(() => pair2peer.report.text.includes('Cameras:'), { timeout: 30000 });
  await a.page.bringToFront();
  await a.page.click('#report-copy');
  await a.page.waitForFunction(() => document.querySelector('#report-copy').textContent === 'Copied', { timeout: 5000 });
  const early = await a.page.evaluate(() => navigator.clipboard.readText());
  assert.match(early, /Pairing\n[\s\S]*still running[\s\S]*a clue from before[\s\S]*app opened again/);
  // The bar stands at the check that hangs, and says when the test moves on.
  await a.page.waitForFunction(() => /moves on by itself within \d+ s/.test(document.querySelector('#report-wait').textContent), { timeout: 10000 });
  const bar = () => a.page.$eval('#report-progress', el => [el.value, el.max]);
  assert.deepEqual(await bar(), [4, 10]);
  assert.match(await a.page.$eval('#report-status', el => el.textContent), /^Step 5 of 10/);
  await a.page.waitForFunction(() => pair2peer.report.done, { timeout: 40000 });
  assert.deepEqual(await bar(), [10, 10]);
  assert.equal(await a.page.$eval('#report-wait', el => el.hidden), true);
  assert.match(await a.page.evaluate(() => pair2peer.report.text), /Rear camera can be chosen: no answer within 10 s[\s\S]*Summary[\s\S]*a clue from before/);
  await context.close();
});

// Someone who can't be reached: their codes name an address where nobody is.
const FAR = [{ kind: 'host', addr: '10.99.99.99', port: 40000 }];
const stranger = Uint8Array.from({ length: 32 }, (_, i) => i * 7 + 1);

test('a reply stays on screen, made anew, until the other phone has scanned it', async () => {
  const a = await openApp(browser, server.url);
  const offer = encodeInfo({ type: 'offer', ufrag: 'abcd', pwd: 'abcdefghijklmnopqrstuvwx', fpAlg: 'sha-256', fp: stranger, cands: FAR }, 'offer');
  assert.equal(await a.page.evaluate(c => pair2peer.accept(c), [...offer]), 'answered');
  const first = await a.page.evaluate(() => pair2peer.codeText);
  await a.page.waitForFunction(old => pair2peer.codeText !== old, { timeout: 30000 }, first);
  await sleep(500);
  assert.equal(await a.page.evaluate(() => pair2peer.phase), 'answered');
  assert.equal(await a.page.$eval('#qr-card', el => el.dataset.kind), 'answer');
  await a.context.close();
});

test('both codes scanned and no way through: the app says why, and stops scanning until asked', async () => {
  const a = await openApp(browser, server.url);
  const mine = decode(Uint8Array.from(await a.page.evaluate(() => [...pair2peer.code])));
  const reply = encodeInfo({ type: 'answer', ufrag: 'wxyz', pwd: 'zyxwvutsrqponmlkjihgfedc', fpAlg: 'sha-256', fp: stranger, cands: FAR }, 'answer', { replyTo: offerId(mine) });
  assert.equal(await a.page.evaluate(c => pair2peer.accept(c), [...reply]), 'connecting');
  await a.page.waitForFunction(() => document.querySelector('#trouble').open, { timeout: 40000 });
  assert.match(await a.page.$eval('#trouble-title', el => el.textContent), /different networks|can't reach each other|blocking/);
  assert.ok(await a.page.$$eval('#trouble-steps li', lis => lis.length) >= 2);
  assert.equal(await a.page.evaluate(c => pair2peer.accept(c), [...reply]), 'ignored');
  const old = await a.page.evaluate(() => pair2peer.codeText);
  await a.page.click('#trouble-again');
  await a.page.waitForFunction(old => pair2peer.phase === 'offering' && pair2peer.codeText && pair2peer.codeText !== old, { timeout: 15000 }, old);
  assert.equal(await a.page.evaluate(c => pair2peer.accept(c), [...reply]), 'stale');
  assert.match(await a.page.$eval('#status', el => el.textContent), /older one/);
  await a.context.close();
});

// ---------- Android 17 keeps Chrome off the Wi-Fi until someone allows it ----------

const troubleTitle = a => a.page.$eval('#trouble-title', el => el.textContent);
const troubleSteps = a => a.page.$eval('#trouble-steps', el => el.textContent);
const troubleOpen = (a, open = true, timeout = 5000) => a.page.waitForFunction(open => document.querySelector('#trouble').open === open, { timeout }, open);
const shot = (a, name) => process.env.SHOTS && a.page.screenshot({ path: `${process.env.SHOTS}/${name}.png` });

test('on Android 17 it asks before anyone scans, and carries on once allowed', async () => {
  const a = await openApp(browser, server.url, { as: android17({ keeps: true }) });
  await troubleOpen(a);
  assert.equal(await troubleTitle(a), 'Let Chrome reach the other phone');
  assert.match(await a.page.$eval('#trouble-text', el => el.textContent), /Two questions follow, one from Chrome and one from Android\. Choose Allow both times/);
  await shot(a, 'android-early');
  const old = await a.page.evaluate(() => pair2peer.codeText);
  await a.page.click('#trouble-allow');
  await troubleOpen(a, false);
  // Connections that Android has refused may be of no use any more, so there are new ones.
  await a.page.waitForFunction(old => pair2peer.phase === 'offering' && pair2peer.codeText && pair2peer.codeText !== old, { timeout: 10000 }, old);
  await sleep(2000);
  assert.deepEqual(await a.page.evaluate(() => [window.android.asked, document.querySelector('#trouble').open]), [1, false]);
  await a.context.close();
});

test('refused, it says where the setting is, and notices when that has changed', async () => {
  const a = await openApp(browser, server.url, { as: android17({ keeps: true, allows: false }) });
  await troubleOpen(a);
  await a.page.click('#trouble-allow');
  await a.page.waitForFunction(() => document.querySelector('#trouble-title').textContent === 'Chrome isn\'t allowed yet', { timeout: 5000 });
  assert.match(await troubleSteps(a), /Open Settings → Apps → Chrome → Permissions → Nearby devices, and choose Allow\.Come back here/);
  await shot(a, 'android-refused');
  await a.page.evaluate(() => { window.android.keeps = false; });
  await troubleOpen(a, false, 8000);
  await a.context.close();
});

// They point the camera app at the code, and open the link. The page hasn't had the camera yet, so Chrome hides our
// addresses from it, and with them all that could tell whether Android lets it onto the Wi-Fi.
test('on Android 17, someone who came by a link is asked once the other phone doesn\'t react', async () => {
  const offer = encodeInfo({ type: 'offer', ufrag: 'abcd', pwd: 'abcdefghijklmnopqrstuvwx', fpAlg: 'sha-256', fp: stranger, cands: [{ kind: 'host', addr: '192.168.77.105', port: 40000 }] }, 'offer');
  const a = await openApp(browser, codeToLink(offer, server.url), { as: android17({ keeps: true }) });
  await a.page.waitForFunction(() => pair2peer.phase === 'answered', { timeout: 10000 });
  assert.equal(await a.page.$eval('#trouble', el => el.open), false, 'it may work, so there is no need to ask yet');
  await troubleOpen(a, true, 10000);
  assert.equal(await troubleTitle(a), 'Let Chrome reach the other phone');
  await a.page.click('#trouble-allow');
  await troubleOpen(a, false);
  assert.equal(await a.page.evaluate(() => window.android.asked), 1);
  await a.page.waitForFunction(() => pair2peer.phase === 'answered', { timeout: 10000 });   // the link still counts
  await sleep(5000);
  assert.equal(await a.page.$eval('#trouble', el => el.open), false, 'once is enough');
  await a.context.close();
});

test('an iPhone that came by a link is asked for the camera once the other phone doesn\'t react, and then says where it is', async () => {
  const offer = encodeInfo({ type: 'offer', ufrag: 'abcd', pwd: 'abcdefghijklmnopqrstuvwx', fpAlg: 'sha-256', fp: stranger, cands: [{ kind: 'host', addr: '192.168.77.105', port: 40000 }] }, 'offer');
  const a = await openApp(browser, codeToLink(offer, server.url), { as: shyIphone });
  const where = async () => {
    const code = await a.page.waitForFunction(() => pair2peer.code?.length > 0 && [...pair2peer.code], { timeout: 5000 });   // it's drawn a moment later
    return decode(Uint8Array.from(await code.jsonValue())).cands.map(c => c.addr);
  };
  await a.page.waitForFunction(() => pair2peer.phase === 'answered', { timeout: 10000 });
  assert.equal((await where()).filter(addr => /^[\d.]+$/.test(addr)).length, 0, 'at most a name that only this phone can read');
  await troubleOpen(a, true, 15000);
  assert.equal(await troubleTitle(a), 'The other phone doesn\'t react yet');
  await a.page.click('#trouble-allow');
  await troubleOpen(a, false);
  await a.page.waitForFunction(() => pair2peer.phase === 'answered' && document.querySelector('#camera').srcObject, { timeout: 15000 });
  assert.match((await where())[0], /^\d+\.\d+\.\d+\.\d+$/);
  await sleep(4000);
  assert.equal(await a.page.$eval('#trouble', el => el.open), false, 'once is enough');
  await a.context.close();
});

test('a browser that sees no network says so, and goes on as soon as there is one', async () => {
  // As on a phone that shares its hotspot with its mobile data off: Chrome looks for addresses, and there's none.
  const a = await openApp(browser, server.url, { as: page => page.evaluateOnNewDocument(() => {
    const all = [], Real = RTCPeerConnection, { get } = Object.getOwnPropertyDescriptor(Real.prototype, 'localDescription'), listen = Real.prototype.addEventListener;
    window.network = false;
    window.joinWifi = () => { network = true; for (const pc of all) if (pc.signalingState !== 'closed') pc.dispatchEvent(new RTCPeerConnectionIceEvent('icecandidate', { candidate: new RTCIceCandidate({ candidate: 'candidate:1 1 udp 1 192.168.1.9 9 typ host', sdpMid: '0' }) })); };
    window.RTCPeerConnection = new Proxy(Real, { construct(it, args, as) { const pc = Reflect.construct(it, args, as); all.push(pc); return pc; } });
    Object.defineProperty(Real.prototype, 'localDescription', { get() { const d = get.call(this); return d && !network ? { type: d.type, sdp: d.sdp.replace(/a=candidate.*\r\n/g, '') } : d; } });
    Real.prototype.addEventListener = function (type, fn, ...rest) { return listen.call(this, type, type === 'icecandidate' ? e => { if (network) fn(e); } : fn, ...rest); };
  }) });
  await a.page.waitForFunction(() => document.querySelector('#status').textContent === 'This browser doesn\'t see any network', { timeout: 12000 });
  assert.match(await a.page.$eval('#hint', el => el.textContent), /shares its own as a hotspot, turn on its mobile data/);
  await shot(a, 'no-network');
  // The same if it has scanned someone.
  const b = await openApp(browser, server.url);
  await a.page.evaluate(c => pair2peer.accept(c), await b.page.evaluate(() => [...pair2peer.code]));
  await a.page.waitForFunction(() => pair2peer.phase === 'answered' && /^This browser doesn't see any network\. Join a Wi-Fi/.test(document.querySelector('#status').textContent), { timeout: 12000 });
  await b.context.close();
  await a.page.reload({ waitUntil: 'load' });
  await a.page.waitForFunction(() => document.querySelector('#status').textContent === 'This browser doesn\'t see any network', { timeout: 12000 });
  await a.page.evaluate(() => joinWifi());
  await a.page.waitForFunction(() => document.querySelector('#status').textContent === 'Scan this code with the other phone', { timeout: 5000 });
  assert.doesNotMatch(await a.page.$eval('#hint', el => el.textContent), /hotspot/);
  assert.deepEqual(a.errors, []);
  await a.context.close();
});

for (const [name, phone, title, step] of [
  ['someone who won\'t allow it now can go on, and hears it again when nothing gets through', { keeps: true }, 'Android is blocking Chrome', /The other phone may need the same/],
  ['if this phone may, and the other one answers, the browser there may not', { there: '192.168.77.105' }, 'The other phone blocks its browser', /open Settings → Apps → the browser with pair2peer → Permissions → Nearby devices.*Local Network/],
  ['if the other phone doesn\'t answer at all, it\'s the Wi-Fi', {}, 'This Wi-Fi keeps the phones apart', /same Wi-Fi name.*hotspot/],
  ['it says so if Android sends everything over mobile data', { via: 'cellular' }, 'This phone is using mobile data', /Turn off mobile data on this phone/],
]) {
  test(`on Android 17: ${name}`, async () => {
    const a = await openApp(browser, server.url, { as: android17(phone) });
    if (phone.keeps) {
      await troubleOpen(a);
      await a.page.click('#trouble-again');
      await troubleOpen(a, false);
      await a.page.waitForFunction(() => pair2peer.phase === 'offering' && pair2peer.code?.length > 0, { timeout: 15000 });
    }
    await sleep(1500);
    assert.equal(await a.page.$eval('#trouble', el => el.open), false);
    const mine = decode(Uint8Array.from(await a.page.evaluate(() => [...pair2peer.code])));
    const nobody = { kind: 'host', addr: '192.168.77.105', port: 40000 };
    const reply = encodeInfo({ type: 'answer', ufrag: 'wxyz', pwd: 'zyxwvutsrqponmlkjihgfedc', fpAlg: 'sha-256', fp: stranger, cands: [nobody] }, 'answer', { replyTo: offerId(mine) });
    assert.equal(await a.page.evaluate(c => pair2peer.accept(c), [...reply]), 'connecting');
    await troubleOpen(a, true, 40000);
    assert.equal(await troubleTitle(a), title);
    assert.match(await troubleSteps(a), step);
    await shot(a, `android-${phone.via ?? (phone.keeps ? 'late' : phone.there ? 'theirs' : 'apart')}`);
    await a.context.close();
  });
}
