// One scan connects two strangers' phones, also in a browser that no longer lets pages choose their
// own ICE credentials.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { hears, launchBrowser, openApp, phone, sleep, slowIphone, startServer } from './helpers.mjs';
import { decode } from '../../src/codec/sdp-codec-v3.js';

let server;
before(async () => { server = await startServer(); });
after(async () => { await server?.close(); });

const accept = (dev, code) => dev.page.evaluate(c => pair2peer.accept(c), code);
const code = dev => dev.page.evaluate(() => Array.from(pair2peer.code));
const connected = (dev, timeout = 8000) => dev.page.waitForFunction(() => pair2peer.connected, { timeout });
const peer = dev => dev.page.waitForFunction(() => pair2peer.peers[0]?.fp, { timeout: 3000 }).then(h => h.jsonValue());

for (const [name, args] of [['Chrome', []], ['Chrome without credential rewriting', ['--force-fieldtrials=WebRTC-NoSdpMangleUfrag/Enabled/']]]) {
  test(`one scan in ${name}`, async t => {
    const browser = await launchBrowser(args);
    const open = (query = '', opts) => openApp(browser, server.url + query, opts);
    const close = (...devs) => Promise.all(devs.map(d => d.context.close()));
    try {
      await t.test('two strangers connect after one scan, and know each other afterwards', async () => {
        for (let i = 0; i < 4; i++) {
          const [a, b] = [await open(), await open()];
          assert.equal((await accept(b, await code(a))), 'answered');
          await Promise.all([connected(a), connected(b)]);
          const checks = await Promise.all([a, b].map(d => d.page.waitForFunction(() => /^\w{3}-\w{3}$/.exec(document.querySelector('#devices small')?.textContent)?.[0]).then(h => h.jsonValue())));
          assert.equal(checks[0], checks[1]);
          await a.page.evaluate(() => pair2peer.send('hi'));
          await hears(b, 'hi');
          assert.match(await peer(a), /^(\w\w:){31}\w\w$/);
          assert.deepEqual([...a.errors, ...b.errors], []);
          await close(a, b);
        }
      });

      await t.test('once connected, that connection is all each of them has open, apart from those that wait for the next one', async () => {
        for (let i = 0; i < 5; i++) {
          const [a, b] = [await open('', { as: phone() }), await open('', { as: phone() })];
          // It lasts for 2 seconds or so, until there is a code for the next one. So watch both from the start.
          // (Those that wait have many ports, and have made an offer that nobody has answered.)
          const alone = [a, b].map(d => d.page.waitForFunction(() => pair2peer.connected && pcs.filter(pc => pc.signalingState !== 'closed' && !(pc.signalingState === 'have-local-offer' && pc.getTransceivers().length === 9)).map(pc => pc.signalingState).join() === 'stable', { timeout: 10000, polling: 25 })
            .catch(async () => assert.fail(JSON.stringify(await d.page.evaluate(() => pcs.filter(pc => pc.signalingState !== 'closed').map(pc => `${pc.signalingState} ${pc.connectionState} ${pc.getTransceivers().length}`))))));
          await accept(b, await code(a));
          await Promise.all(alone);
          await close(a, b);
        }
      });

      await t.test('with mobile data on, too: sockets that don\'t know their address on the Wi-Fi yet stay out of it', async () => {
        const [a, b] = [await open(), await open('', { as: page => page.evaluateOnNewDocument(() => {
          const { get } = Object.getOwnPropertyDescriptor(RTCPeerConnection.prototype, 'localDescription'), address = /^a=candidate:(\S+) 1 udp \d+ \S+ (\d+) typ host.*\r\n/gm;
          Object.defineProperty(RTCPeerConnection.prototype, 'localDescription', { get() {
            const d = get.call(this), parts = d?.sdp.split(/^(?=m=)/m) ?? [];
            if (parts.length < 9) return d;                // not one of those that wait
            const mobile = (_, id, port) => `a=candidate:${id} 1 udp 2122194687 10.99.98.7 ${port ^ 1} typ host generation 0\r\n`;
            return { type: d.type, sdp: parts.map((part, i) => part.replace(address, (line, ...rest) => (i % 7 === 3 ? '' : line) + mobile(line, ...rest))).join('') };
          } });
        }) })];
        assert.equal(await accept(b, await code(a)), 'answered');
        await Promise.all([connected(a), connected(b)]);
        await close(a, b);
      });

      await t.test('a phone that opens the link needs no scan back', async () => {
        const a = await open();
        const hash = await a.page.evaluate(() => new URL(pair2peer.link).hash);
        const b = await open(hash);
        await Promise.all([connected(a, 15000), connected(b, 15000)]);
        // The link is used up. What follows is a code for the next one, not another reply to the same link.
        await b.page.waitForFunction(() => ['offering', 'answered'].includes(pair2peer.phase), { timeout: 15000 });
        assert.equal(await b.page.evaluate(() => pair2peer.phase), 'offering');
        await close(a, b);
      });

      await t.test('on a phone where some of the sockets have no port yet, more are opened', async () => {
        const busy = page => page.evaluateOnNewDocument(() => {
          const { get } = Object.getOwnPropertyDescriptor(RTCPeerConnection.prototype, 'localDescription'), late = new WeakSet();
          const create = RTCPeerConnection.prototype.createDataChannel;
          let sockets = 0;
          RTCPeerConnection.prototype.createDataChannel = function (name, how) {
            if (how?.negotiated && ++sockets > 2 && sockets <= 5) late.add(this);      // ten each
            return create.call(this, name, how);
          };
          Object.defineProperty(RTCPeerConnection.prototype, 'localDescription', { get() {
            const d = get.call(this);
            return d && late.has(this) ? { type: d.type, sdp: d.sdp.replace(/^a=candidate.*\r\n/gm, '') } : d;
          } });
        });
        const [a, b] = [await open(), await open('', { as: busy })], said = [];
        b.page.on('console', m => said.push(m.text()));
        await accept(b, await code(a));
        await Promise.all([connected(a), connected(b)]);
        if (!args.length) assert.ok(said.some(text => /sockets have a port/.test(text)), said.join('\n'));
        await close(a, b);
      });

      await t.test('both scan at the same moment', async () => {
        for (let i = 0; i < 5; i++) {
          const [a, b] = [await open(), await open()];
          const [ca, cb] = [await code(a), await code(b)];
          await Promise.all([accept(a, cb), accept(b, ca)]);
          await Promise.all([connected(a), connected(b)]);
          await sleep(700);
          assert.deepEqual([await a.page.evaluate(() => pair2peer.connected), await b.page.evaluate(() => pair2peer.connected)], [true, true]);
          await close(a, b);
        }
      });

      await t.test('with two scans required on either side, the second scan is needed and works', async () => {
        for (const [qa, qb] of [[true, false], [false, true]]) {
          const [a, b] = [await open('', { twoScans: qa }), await open('', { twoScans: qb })];
          await accept(b, await code(a));
          await sleep(1500);
          assert.equal(await a.page.evaluate(() => pair2peer.connected), false);
          await accept(a, await code(b));
          await Promise.all([connected(a), connected(b)]);
          await close(a, b);
        }
      });

      await t.test('a phone that remembers another pairs with a stranger, and with the one it knows', async () => {
        const [a, b, c] = [await open(), await open(), await open()];
        await accept(b, await code(a));
        await Promise.all([connected(a), connected(b), peer(a), peer(b)]);
        const again = async d => { await d.page.goto('about:blank'); await d.page.goto(server.url); await d.page.waitForFunction(() => window.pair2peer?.phase === 'offering'); };
        await b.page.goto('about:blank');
        await again(a);
        await accept(c, await code(a));
        await Promise.all([connected(a), connected(c)]);
        await c.page.goto('about:blank');
        await Promise.all([again(a), again(b)]);
        await accept(b, await code(a));   // they may be connecting by themselves already: that's fine too
        await Promise.all([connected(a), connected(b)]);
        await close(a, b, c);
      });

      await t.test('someone who knocks without having read the code is turned away', async () => {
        const a = await open();
        const b = await open('', { as: page => page.evaluateOnNewDocument(() => {
          // Spoils only the proof, which is the long one.
          const sign = SubtleCrypto.prototype.sign;
          SubtleCrypto.prototype.sign = async function (...args) { const mac = new Uint8Array(await sign.apply(this, args)); if (args[2].length > 60) mac[0] ^= 1; return mac.buffer; };
        }) });
        const before = await code(a);
        await accept(b, before);
        await a.page.waitForFunction(old => pair2peer.phase === 'offering' && String(Array.from(pair2peer.code)) !== old, { timeout: 8000 }, String(before));
        assert.equal(await a.page.evaluate(() => pair2peer.connected), false);
        await close(a, b);
      });
    } finally { await browser.close(); }
  });
}

test('an iPhone that is slow to open sockets doesn\'t knock, and its code says where it is', async () => {
  const browser = await launchBrowser();
  try {
    const a = await openApp(browser, server.url), said = [];
    const context = await browser.createBrowserContext(), page = await context.newPage();
    await slowIphone(page);
    page.on('console', m => said.push(m.text()));
    await page.goto(await a.page.evaluate(() => pair2peer.link), { waitUntil: 'load' });
    await page.waitForFunction(() => window.pair2peer?.phase === 'answered' || window.pair2peer?.connected, { timeout: 25000 });
    assert.ok(said.some(text => /no knocking/.test(text)), said.join('\n'));
    const code = await page.evaluate(() => Array.from(pair2peer.code));
    assert.ok(decode(Uint8Array.from(code)).cands.length > 0);
    await accept(a, code);
    await Promise.all([connected(a), page.waitForFunction(() => pair2peer.connected, { timeout: 8000 })]);
  } finally {
    await browser.close();
  }
});
