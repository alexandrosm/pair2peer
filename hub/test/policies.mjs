// Who gets into a hub under each of its policies, with the app in Chrome, or in Firefox or WebKit (test/browsers has them): BROWSER=firefox. In all of
// these the hub is found on the network, or its code says an address that isn't its own any more.
//
//   npm run build && (cd hub && npm install) && node hub/test/policies.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { enter, startServer, launchBrowser, openApp, sleep } from '../../test/e2e/helpers.mjs';
import { decode, parseSDP, toSDP } from '../../src/codec/sdp-codec-v3.js';
import { encodeMessage } from '../../src/net/protocol.js';
import { encodeWhisper, portsIn } from '../../src/pairing/whisper.js';
import { startHub } from '../hub.mjs';

const which = process.env.BROWSER ?? 'chrome', only = process.argv.slice(2);
const ADDRESS = Object.values(os.networkInterfaces()).flat().find(i => i.family === 'IPv4' && !i.internal).address;
const server = await startServer(), state = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-'));
const browser = which !== 'chrome' ? await (await import('../../test/browsers/node_modules/playwright-core/index.mjs'))[which].launch(which === 'firefox' ? { firefoxUserPrefs: { 'media.navigator.streams.fake': true, 'media.navigator.permission.disabled': true } } : {})
  : await launchBrowser(process.env.STRICT ? ['--force-fieldtrials=WebRTC-NoSdpMangleUfrag/Enabled/'] : []);
let hub, failed = 0;
const start = async (options = {}) => { hub = await startHub({ state, port: 4434, app: server.url, name: 'Spark', log: process.env.V ? console.log : () => {}, ...options }); };
const stop = async () => { hub.close(); await sleep(400); };

// With the camera on, Safari shows real addresses. This one has no camera, so put them in, or two of them don't find each other.
const honest = async page => {
  if (which === 'webkit') await page.addInitScript(ip => {
    const { get } = Object.getOwnPropertyDescriptor(RTCPeerConnection.prototype, 'localDescription');
    Object.defineProperty(RTCPeerConnection.prototype, 'localDescription', { get() { const d = get.call(this); return d && { type: d.type, sdp: d.sdp.replace(/[\w-]+\.local/g, ip) }; } });
  }, ADDRESS);
};
const open = async (context = null, hash = '') => {
  if (which === 'chrome') return openApp(browser, server.url + hash, { context });
  const ctx = context ?? await browser.newContext({ viewport: { width: 390, height: 844 } }), page = await ctx.newPage(), errors = [];
  await honest(page);
  page.on('pageerror', e => errors.push(String(e)));
  await page.goto(server.url + hash);
  await page.waitForFunction(() => window.pair2peer?.code?.length > 0 || window.pair2peer?.connected || ['answered', 'connecting'].includes(window.pair2peer?.phase), null, { timeout: 20000 });
  return { context: ctx, page, errors };
};
const until = (d, fn, arg, timeout = 12000) => (which === 'chrome' ? d.page.waitForFunction(fn, { timeout }, arg) : d.page.waitForFunction(fn, arg, { timeout })).catch(err => { throw new Error(`${fn}: ${err.message.split('\n')[0]}`); });
const ask = (d, fn, arg) => d.page.evaluate(fn, arg);
const close = (...devs) => Promise.all(devs.map(d => d.context.close()));
const found = d => until(d, () => document.querySelector('#nearby button')?.textContent.includes('Spark'));
const join = async d => { await found(d); await d.page.click('#nearby button'); };
const scan = d => ask(d, c => pair2peer.accept(c), Array.from(hub.code));
const isIn = (d, n = 1) => until(d, k => pair2peer.members.filter(m => m.open).length === k, n);
const atHub = d => ask(d, () => pair2peer.members.find(m => m.hub)?.open ?? false);
const shows = async d => { await until(d, () => /^\d{4}$/.test(document.querySelector('#door-shown')?.textContent)); return ask(d, () => document.querySelector('#door-shown').textContent); };
const asked = d => until(d, () => document.querySelector('#door').open);
const type = (d, text) => (which === 'chrome' ? d.page.type('#door-number', text) : d.page.locator('#door-number').pressSequentially(text));
const note = d => ask(d, () => document.querySelector('#gate-about')?.textContent ?? '');
const status = (d, text) => until(d, t => document.querySelector('#status').textContent.includes(t), text);

const check = async (name, fn) => {
  if (only.length && !only.some(o => name.includes(o))) return;
  const t = Date.now();
  try { await fn(); console.log(`ok   ${name} (${Date.now() - t} ms)`); } catch (err) {
    failed++;
    console.log(`FAIL ${name}: ${err.stack.split('\n').slice(0, 3).join(' ')}`);
    for (const context of which === 'chrome' ? browser.browserContexts() : browser.contexts()) for (const page of await context.pages()) {
      console.log('     ', await page.evaluate(() => JSON.stringify([pair2peer.phase, document.querySelector('#status').textContent, pair2peer.members, document.querySelector('#gate-title')?.textContent, document.querySelector('#door').open])).catch(() => 'gone'));
    }
  }
  await stop().catch(() => {});
  fs.rmSync(state, { recursive: true, force: true });
};

await check('home: who has the code is in, and lets in someone who has only found it', async () => {
  await start();
  const [a, b] = [await open(), await open()];
  await scan(a);
  await isIn(a);
  await join(b);
  const number = await shows(b);
  await asked(a);
  assert.match(await ask(a, () => document.querySelector('#door-title').textContent), /^(Linux computer|Mac|Windows PC) wants to join Spark$/);
  await until(b, () => /^Someone who's connected to Spark types it in/.test(document.querySelector('#gate-about').textContent));
  assert.deepEqual([await atHub(b), hub.group.size, hub.visitors.size], [false, 1, 1]);
  await type(a, number === '0000' ? '0001' : '0000');
  await until(a, () => /Two tries left/.test(document.querySelector('#door-wrong').textContent));
  await type(a, number);
  await Promise.all([a, b].map(d => isIn(d, 2)));
  assert.deepEqual([hub.group.size, hub.visitors.size, hub.people.list.length], [2, 0, 2]);
  assert.equal(await ask(a, () => document.querySelector('#door').open), false);
  // It's one of them now, and gets in without anything. Also if the hub has been started again.
  await b.page.goto('about:blank');
  await stop();
  await start();
  await sleep(500);
  await b.page.goto(server.url);
  await until(b, () => pair2peer.members.some(m => m.hub && m.open));
  assert.deepEqual([a.errors, b.errors], [[], []]);
  await close(a, b);
});

await check('home: with nobody there it says so, and goes on once somebody is. A no is a no', async () => {
  await start();
  const b = await open();
  await join(b);
  await until(b, () => document.querySelector('#gate-title')?.textContent === 'Nobody is there who could let you in to Spark');
  assert.match(await note(b), /you can also scan that/);
  const a = await open();
  await scan(a);
  await asked(a);
  await shows(b);
  await a.page.click('#door-no');
  await status(b, "didn't let this device in");
  assert.deepEqual([hub.group.size, hub.visitors.size], [1, 0]);
  await join(b);                                       // and it's no use to go on asking
  await status(b, "didn't let this device in");
  assert.equal(await ask(a, () => document.querySelector('#door').open), false);
  await close(a, b);
});

await check('party: anyone who finds it is in as a guest, sees the others, and is forgotten afterwards', async () => {
  await start();
  hub.people.policy = 'party';
  const [a, b] = [await open(), await open()];
  await scan(a);
  await isIn(a);
  await join(b);
  await Promise.all([a, b].map(d => isIn(d, 2)));
  assert.deepEqual(hub.group.links.map(l => l.as).sort(), ['guest', 'member']);
  assert.equal(hub.people.list.length, 1);
  assert.notEqual(await ask(b, () => pair2peer.link), hub.link, 'a guest can\'t pass on the code');
  assert.deepEqual(await ask(b, () => pair2peer.peers.length), 0, 'and doesn\'t come back by itself');
  await close(a, b);
});

// The example of the package (docs/package.md). Its screen is in a shadow root.
await check('another app: it finds the hub as well, and there only its own kind', async () => {
  await start();
  hub.people.policy = 'party';
  const note = async () => {
    const context = which === 'chrome' ? await browser.createBrowserContext() : await browser.newContext(), page = await context.newPage(), errors = [];
    await honest(page);
    page.on('pageerror', e => errors.push(String(e)));
    await page.goto(`${server.url}example/`);
    await page.evaluate(() => { window.press = text => { const button = [...document.querySelector('#connect').shadowRoot.querySelectorAll('button')].find(b => b.textContent === text && b.checkVisibility()); button?.click(); return !!button; };
      window.who = () => [...document.querySelectorAll('#connect')].flatMap(e => [...e.shadowRoot.querySelectorAll('.who span')]).map(e => e.textContent); });
    return { context, page, errors };
  };
  const demo = await open();
  await scan(demo);
  await isIn(demo);
  const [a, b] = [await note(), await note()];
  for (const d of [a, b]) await until(d, () => press('Join Spark'), null, 15000);
  await Promise.all([a, b].map(d => until(d, () => who().length === 2 && who().includes('Spark'), null, 15000)));
  await a.page.click('#note');
  await a.page.keyboard.type('Milk');
  await until(b, () => document.querySelector('#note').value === 'Milk');
  await sleep(1500);
  assert.deepEqual([hub.group.size, await ask(demo, () => pair2peer.members.length), await ask(a, () => who().length), await ask(b, () => who().length)], [3, 1, 2, 2]);
  assert.deepEqual([a, b, demo].flatMap(d => d.errors).filter(e => !/WebSocket|404/.test(e)), []);
  await close(demo, a, b);
});

await check('exhibit: everyone is on their own, and what they leave behind goes with them', async () => {
  await start();
  hub.people.policy = 'exhibit';
  const devs = [await open(), await open(), await open()];
  await scan(devs[0]);
  for (const d of devs.slice(1)) await join(d);
  await Promise.all(devs.map(d => isIn(d)));
  await sleep(2500);
  assert.deepEqual(await Promise.all(devs.map(d => ask(d, () => pair2peer.members.length))), [1, 1, 1]);
  assert.deepEqual([hub.group.size, hub.people.list.length], [3, 0]);
  if (which === 'chrome') {
    await enter(devs[1], 'draw');
    const box = await (await devs[1].page.$('#board')).boundingBox();
    await devs[1].page.mouse.move(box.x + 20, box.y + 20);
    await devs[1].page.mouse.down();
    await devs[1].page.mouse.move(box.x + 90, box.y + 60, { steps: 3 });
    await devs[1].page.mouse.up();
    await sleep(500);
    const drawn = () => hub.group.links.reduce((n, l) => n + hub.store.strokesIn(l.id), 0);
    assert.equal(drawn(), 1);
    const { id } = hub.group.links.find(l => hub.store.strokesIn(l.id));
    await devs[1].context.close();
    for (let i = 0; i < 100 && hub.store.strokesIn(id); i++) await sleep(100);
    assert.equal(hub.store.strokesIn(id), 0);
    await close(devs[0], devs[2]);
  } else await close(...devs);
});

await check('careful: the code alone isn\'t enough either', async () => {
  await start();
  hub.people.policy = 'careful';
  const a = await open();
  await scan(a);                                       // the first one, who has set it up
  await isIn(a);
  await sleep(300);
  const b = await open();
  await scan(b);
  await asked(a);
  await type(a, await shows(b));
  await Promise.all([a, b].map(d => isIn(d, 2)));
  // Once somebody has made sure of b, it's in. Nobody has of a, so b does.
  await b.page.reload();
  await Promise.all([a, b].map(d => isIn(d, 2)));
  await a.page.reload();
  await asked(b);
  await type(b, await shows(a));
  await Promise.all([a, b].map(d => isIn(d, 2)));
  assert.deepEqual(hub.people.list.map(p => hub.people.known(p.id)), ['checked', 'checked']);
  await close(a, b);
});

await check('closed: nobody finds it, the code gets nobody in, and those that know it are in', async () => {
  await start();
  const a = await open();
  await scan(a);
  await isIn(a);
  await sleep(500);
  hub.people.policy = 'closed';
  const b = await open();
  await sleep(5000);
  assert.equal(await ask(b, () => document.querySelector('#nearby').hidden), true);
  await scan(b);
  await status(b, 'lets nobody new in');
  await a.page.reload();
  await until(a, () => pair2peer.members.some(m => m.hub && m.open));
  // Somebody opens it up again while others wait.
  hub.people.policy = 'home';
  await scan(b);
  await Promise.all([a, b].map(d => isIn(d, 2)));
  await close(a, b);
});

await check('thrown out: it is gone at once, and doesn\'t get in again, whatever it has', async () => {
  await start();
  const a = await open();
  await scan(a);
  await isIn(a);
  await sleep(500);
  const [{ id }] = hub.people.list;
  hub.people.throwOut(id);
  await until(a, () => !pair2peer.members.length);
  hub.people.policy = 'party';
  await sleep(1500);
  await scan(a);
  await status(a, "didn't let this device in");
  assert.equal(hub.group.size, 0);
  // It finds the hub, and shows it, but doesn't try by itself again and again.
  let tries = 0;
  const { set } = hub.visitors;
  hub.visitors.set = function (...args) { tries++; return set.apply(this, args); };
  await found(a);
  await sleep(4000);
  assert.equal(tries, 0);
  await close(a);
});

await check('its owner: the first one says who gets in, throws somebody out, takes that back and shares it. Nobody else can', async () => {
  await start();
  const [a, b] = [await open(), await open()], tap = async (d, css) => { await until(d, x => document.querySelector(x), css); await ask(d, x => document.querySelector(x).click(), css); };
  const rows = d => ask(d, () => [...document.querySelectorAll('#room-apps [data-key]')].map(r => r.dataset.key)), back = async d => { await ask(d, () => history.back()); await sleep(200); };
  const enterHub = async d => { await tap(d, '#devices [data-kind=one]:has(small)'); await until(d, () => document.querySelector('#room-apps [data-key=draw]')); };
  await scan(a);
  await isIn(a);
  await status(a, 'You were the first one at Spark');
  await scan(b);
  await Promise.all([a, b].map(d => isIn(d, 2)));
  for (const d of [a, b]) await enterHub(d);
  await until(a, () => document.querySelector('[data-key=people] small')?.textContent === '2, and all of them are here');
  assert.deepEqual([await rows(a), await rows(b)], [['draw', 'print', 'policy', 'people', 'name'], ['draw', 'print']]);
  // Whatever its app says.
  const [first, second] = hub.people.list.map(p => p.id).reverse(), linkOf = id => hub.group.links.find(l => l.id === id), says = (id, owner) => hub.group.dispatchEvent(new CustomEvent('message', { detail: { link: linkOf(id), msg: { type: 'door', owner } } }));
  for (const wish of [{ policy: 'closed' }, { out: first }, { own: second }, { name: 'Mine' }]) says(second, wish);
  says(first, { policy: 'whatever' });
  assert.deepEqual([hub.people.policy, hub.name, hub.people.owners.map(p => p.id), hub.group.size], ['home', 'Spark', [first], 2]);

  await tap(a, '[data-key=policy]');
  await tap(a, '#policies [data-key=party]');
  await until(a, () => document.querySelector('#policies [aria-checked=true]')?.dataset.key === 'party');
  assert.equal(hub.people.policy, 'party');
  const c = await open();
  await join(c);
  await isIn(c, 3);
  const third = hub.group.links.find(l => ![first, second].includes(l.id));
  assert.equal(third.as, 'guest');
  await back(a);

  await tap(a, '[data-key=people]');
  await until(a, () => /Here now, guest/.test(document.querySelector('#people')?.textContent));
  await tap(a, `#people [data-key="${third.id}"]`);
  await until(a, () => document.querySelector('#person-about').textContent === 'Here now, as a guest.' && !document.querySelector('#share').checkVisibility());
  await tap(a, '#throw-out');
  await until(c, () => !pair2peer.members.length);
  await until(a, () => document.querySelector('#person-about').textContent === 'It has been thrown out.');
  await close(c);
  await back(a);
  await tap(a, `#people [data-key="${second}"]`);
  await tap(a, '#throw-out');
  await until(b, () => !pair2peer.members.length);
  await until(a, () => document.querySelector('#person-about').textContent === 'It has been thrown out.');
  await until(b, () => pair2peer.phase === 'offering');
  await scan(b);
  await status(b, "didn't let this device in");
  await tap(a, '#throw-out');                          // now it takes that back, and there's nothing more to say about a stranger
  await until(a, () => document.querySelector('#people') && !document.querySelector('#person-about'));
  await sleep(500);
  await scan(b);
  await isIn(b, 2);
  await tap(a, `#people [data-key="${second}"]`);
  await tap(a, '#share');
  await enterHub(b);
  await until(b, () => document.querySelector('[data-key=policy]'));
  assert.deepEqual(hub.people.owners.map(p => p.id).sort(), [first, second].sort());
  await back(a);
  await back(a);

  await tap(a, '[data-key=name]');
  await until(a, () => document.querySelector('#hub-name')?.value === 'Spark');
  await ask(a, () => { document.querySelector('#hub-name').value = 'Küche'; document.querySelector('.person button').click(); });
  await until(a, () => document.querySelector('#screen-title').textContent === 'Küche' && document.querySelector('#room-apps'));
  await until(b, () => document.querySelector('#screen-title').textContent === 'Küche');
  const d = await open();
  await until(d, () => document.querySelector('#nearby button')?.textContent.includes('Küche'));
  // Somebody types it on that computer meanwhile.
  hub.people.setOwner(second, false);
  await until(b, () => !document.querySelector('[data-key=policy]'));
  assert.deepEqual([a, b, c, d].map(x => x.errors), [[], [], [], []]);
  await close(a, b, d);
});

await check('moved: a code with an old address finds it all the same, closed or not', async () => {
  for (const [policy, address] of [['home', ADDRESS.replace(/\d+$/, n => (Number(n) + 77) % 250)], ['closed', '10.77.1.5']]) {
    await start({ address });
    if (policy === 'closed') hub.people.policy = 'party';
    const a = await open(null, new URL(hub.link).hash), t = Date.now();
    await until(a, () => pair2peer.members.some(m => m.hub && m.open));
    console.log(`     found after ${Date.now() - t} ms with the page open`);
    if (policy === 'closed') {      // and somebody who has been in before finds it there, although it hides
      await sleep(500);
      hub.people.policy = 'closed';
      await a.page.goto('about:blank');
      await sleep(500);
      await a.page.goto(server.url + new URL(hub.link).hash);
      await until(a, () => pair2peer.members.some(m => m.hub && m.open));
    }
    await close(a);
    await stop();
  }
});

await check('one that knows the hub finds it again by itself, wherever that is by now', async () => {
  await start();
  const a = await open();
  await scan(a);
  await isIn(a);
  await sleep(700);
  await a.page.goto('about:blank');
  await stop();
  await start({ port: 4440 });                          // as if the router had given it another address
  await a.page.goto(server.url);
  await until(a, () => pair2peer.members.some(m => m.hub && m.open), null, 20000);
  await close(a);
});

await check('one that knows the hub calls it once, even if that takes longer than finding it', async () => {
  await start();
  const a = await open();
  await scan(a);
  await isIn(a);
  await sleep(300);
  await a.page[which === 'chrome' ? 'evaluateOnNewDocument' : 'addInitScript'](() => {
    const { setLocalDescription } = RTCPeerConnection.prototype;
    let calls = 0;
    RTCPeerConnection.prototype.setLocalDescription = async function (...args) {
      if (this.getConfiguration().iceServers?.[0]?.credential === 'pair2peer' && ++calls === 1) await new Promise(r => setTimeout(r, 1400));
      return setLocalDescription.apply(this, args);
    };
  });
  let joins = 0;
  hub.group.addEventListener('join', () => joins++);
  await a.page.reload();
  await isIn(a);
  await sleep(2500);
  assert.deepEqual([joins, hub.group.size, await ask(a, () => pair2peer.members.length)], [1, 1, 1]);
  await close(a);
});

await check('a second connection counts from its first word on, and then the first one is over', async () => {
  await start();
  const a = await open();
  await sleep(2000);                                   // just after a page has opened, Chrome is busy, and may refuse (src/pairing/room.js)
  const to = decode(hub.code), hello = encodeMessage({ type: 'hello', app: 'pair2peer', device: 'Phone', kind: 'browser', can: [], door: true });
  await a.page.exposeFunction('whisperOf', sdp => { const reply = parseSDP(sdp); return encodeWhisper({ ...reply, ports: portsIn(reply) }, to.pwd, to.fp); });
  const call = () => ask(a, async ([sdp, urls]) => {
    window.certificate ??= await RTCPeerConnection.generateCertificate({ name: 'ECDSA', namedCurve: 'P-256' });
    const pc = new RTCPeerConnection({ certificates: [certificate] }), opened = new Promise(r => { pc.ondatachannel = ({ channel }) => { if (channel.readyState === 'open') r(channel); else channel.onopen = () => r(channel); }; });
    await pc.setRemoteDescription({ type: 'offer', sdp });
    await pc.setLocalDescription(await pc.createAnswer());
    for (let i = 0; i < 25 && pc.iceGatheringState !== 'complete'; i++) await new Promise(r => setTimeout(r, 20));       // (WebKit never says so.)
    const whisper = new RTCPeerConnection({ iceServers: [{ urls, username: await whisperOf(pc.localDescription.sdp), credential: 'pair2peer' }], iceTransportPolicy: 'relay' });
    whisper.createDataChannel('x');
    await whisper.setLocalDescription();
    (window.lines ??= []).push({ pc, channel: await opened });
    whisper.close();
  }, [toSDP(to), `turn:${to.cands[0].addr}:${to.cands[0].port}?transport=udp`]);
  const say = i => ask(a, ([n, text]) => lines[n].channel.send(text), [i, hello]), state = i => ask(a, n => lines[n].channel.readyState, i);
  const over = i => until(a, n => lines[n].channel.readyState === 'closed', i, 2000);
  await call();
  await sleep(300);
  assert.equal(hub.group.size, 0);
  await say(0);
  await sleep(300);
  const [first] = hub.group.links;
  await call();
  await sleep(300);
  await ask(a, () => lines[1].pc.close());
  await sleep(600);
  assert.deepEqual([hub.group.size, hub.group.links[0] === first, await state(0)], [1, true, 'open']);
  await call();
  await say(2);
  await over(0);                                       // it has been told
  assert.deepEqual([hub.group.size, hub.group.links[0] === first], [1, false]);
  // The same at the door.
  hub.people.policy = 'careful';
  await ask(a, () => lines[2].pc.close());
  await sleep(600);
  await call();
  await say(3);
  await sleep(300);
  const [waiting] = hub.visitors.values();
  await call();
  await ask(a, () => lines[4].pc.close());
  await sleep(600);
  assert.deepEqual([hub.group.size, hub.visitors.size, [...hub.visitors.values()][0] === waiting, await state(3)], [0, 1, true, 'open']);
  await call();
  await say(5);
  await over(3);
  assert.deepEqual([hub.visitors.size, [...hub.visitors.values()][0] === waiting], [1, false]);
  await close(a);
});

await browser.close();
await server.close();
console.log(failed ? `${failed} FAILED` : 'All as expected');
setTimeout(() => process.exit(failed ? 1 : 0), 300);
