// Three phones in the hands of three very impatient people, who tap whatever is there. Whatever they do, once all of them
// are back at the start nothing may be left on, and nobody may have been disconnected.
//
//   npm run build && node test/stress/fingers.mjs [seed] [seconds]      PHONES=2

import { startServer, launchBrowser, openApp, sleep, phone } from '../e2e/helpers.mjs';

const [seed = 1, seconds = 60] = process.argv.slice(2).map(Number);
const CHECK_MS = 10000;
let s = seed;
const rnd = n => { s = (s * 1103515245 + 12345) & 0x7fffffff; return Math.floor(s / 0x7fffffff * n) % n; };
const pick = list => list[rnd(list.length)];

const server = await startServer(process.env.DIST), browser = await launchBrowser();
const phones = [];
for (const model of ['Pixel 9', 'SM-S921B', 'moto g84 5G', 'Nothing Phone'].slice(0, Number(process.env.PHONES ?? 3))) {
  const d = await openApp(browser, server.url, { as: phone({ model }), viewport: { width: 390, height: 780, isMobile: true, hasTouch: true } });
  await d.context.overridePermissions(server.url, ['geolocation', 'clipboard-read', 'clipboard-write', 'accelerometer', 'gyroscope', 'magnetometer', 'camera', 'microphone']);
  d.name = 'ABCD'[phones.length];
  if (phones.length) {
    const code = await phones[0].page.waitForFunction(() => pair2peer.phase === 'offering' && pair2peer.code?.length > 0 && [...pair2peer.code], { timeout: 15000 });
    await d.page.evaluate(c => pair2peer.accept(c), await code.jsonValue());
  }
  phones.push(d);
  for (const p of phones) await p.page.waitForFunction(n => pair2peer.members.length === n && pair2peer.members.every(m => m.has.length), { timeout: 20000 }, phones.length - 1);
}

// Taps the way a finger would: nothing hidden, nothing covered by a question.
const tap = (d, selector, nth = 0) => d.page.evaluate((selector, nth) => {
  const modal = document.querySelector('dialog[open]');
  const all = [...document.querySelectorAll(selector)].filter(node => node.offsetParent && !node.disabled && (!modal || modal.contains(node)));
  if (!all.length) return null;
  const node = all[nth % all.length], name = node.getAttribute('aria-label') ?? node.dataset.app ?? node.textContent.trim().slice(0, 24);
  node.click();
  return name;
}, selector, nth);
const often = 3, NOT = ':not(#disconnect)';
const moves = {
  ...Object.fromEntries(Array.from({ length: often }, (_, i) => [`open${i}`, d => tap(d, '#devices button, #room-apps button, #parts button, #owners button', rnd(20))])),
  ...Object.fromEntries(Array.from({ length: often }, (_, i) => [`inside${i}`, d => tap(d, `#screen-body button${NOT}`, rnd(20))])),
  back: d => tap(d, '#screen-back'),
  phoneBack: d => d.page.evaluate(() => { if (!pair2peer.screens.length) return null; history.back(); return 'phone back'; }),
  notice: d => tap(d, '#notices button', rnd(3)),
  allow: d => tap(d, '#lend-yes'),
  allow2: d => tap(d, '#lend-yes'),
  refuse: d => (rnd(4) ? null : tap(d, '#lend-no')),
  stop: d => (rnd(3) ? null : tap(d, '#lending button, .cover button')),
  photo: d => tap(d, '.photo button'),
  draw: d => d.page.evaluate(() => { const c = document.querySelector('#board'); if (!c?.offsetParent) return null; const r = c.getBoundingClientRect(), at = (type, i) => c.dispatchEvent(new PointerEvent(type, { pointerId: 1, clientX: r.left + 20 + 9 * i, clientY: r.top + 30 + (i * i) % 90, bubbles: true })); at('pointerdown', 0); for (let i = 1; i < 25; i++) setTimeout(at, 9 * i, 'pointermove', i); setTimeout(at, 240, 'pointerup', 25); return 'draws'; }),
  hold: d => d.page.evaluate(() => { const node = document.querySelector('.app .hold'); if (!node) return null; node.dispatchEvent(new KeyboardEvent('keydown', { key: ' ' })); setTimeout(() => node.dispatchEvent(new KeyboardEvent('keyup', { key: ' ' })), Math.random() * 700); return 'hold'; }),
  type: d => d.page.evaluate(() => { const node = document.querySelector('#screen-body input:not([type=file])'); if (!node?.offsetParent) return null; node.value = 'Hello'; return 'type'; }),
  sleepy: d => (rnd(6) ? null : d.page.evaluate(async () => {
    const set = h => { for (const [k, v] of [['hidden', h], ['visibilityState', h ? 'hidden' : 'visible']]) Object.defineProperty(document, k, { configurable: true, value: v }); document.dispatchEvent(new Event('visibilitychange')); };
    set(true); setTimeout(set, 100 + Math.random() * 900, false); return 'sleeps for a moment';
  })),
};

const look = d => d.page.evaluate(() => ({
  members: pair2peer.members.length, lending: pair2peer.lending.join(), live: tracks.filter(t => t.readyState === 'live').map(t => t.kind).join(),
  links: pcs.filter(p => p.connectionState === 'connected').length, sheet: !!document.querySelector('dialog[open]'), screens: pair2peer.screens.join(),
  bar: document.querySelector('#lending').hidden, cover: document.querySelectorAll('.cover').length, state: JSON.stringify(history.state),
}));
const story = [];
let bad = 0;
async function check(when) {
  for (const d of phones) {
    while (await tap(d, '.photo button')) await sleep(100);
    for (let i = 0; i < 8 && await d.page.evaluate(() => pair2peer.screens.length); i++) { await d.page.evaluate(() => history.back()); await sleep(150); }
  }
  await sleep(300);
  for (const d of phones) while (await tap(d, '#lend-no')) await sleep(100);
  let views;
  for (let i = 0; i < 40; i++) {
    views = await Promise.all(phones.map(look));
    if (views.every(v => v.members === phones.length - 1 && v.links === v.members && !v.lending && !v.live && !v.sheet && !v.screens && v.bar && !v.cover && v.state === 'null')) return;
    await sleep(150);
  }
  bad++;
  console.log(`seed ${seed}, ${when}: something is left`, JSON.stringify(views), '\n  before that:', story.slice(-30).join(' | '));
}
const t0 = Date.now(), seen = new Set();
let steps = 0, next = CHECK_MS;
while (Date.now() - t0 < seconds * 1000) {
  const d = pick(phones), move = pick(Object.keys(moves));
  const did = await Promise.resolve(moves[move](d)).catch(e => `ERROR ${e.message.slice(0, 80)}`);
  if (did) { story.push(`${d.name} ${move}: ${did}`); steps++; await sleep(rnd(4) ? rnd(150) : rnd(900)); }
  seen.add(await d.page.evaluate(() => pair2peer.screens.join(' > ')));
  if (Date.now() - t0 > next) { next += CHECK_MS; await check(`${((Date.now() - t0) / 1000).toFixed(0)} s`); }
}
await check('end');
const errors = [...new Set(phones.flatMap(d => d.errors))];
console.log(`seed ${seed}: ${steps} moves on ${seen.size} different screens, ${bad} times something was left, page errors: ${JSON.stringify(errors)}`);
if (process.env.V) console.log([...seen].sort().join('\n'));
await browser.close();
await server.close();
process.exit(bad || errors.length ? 1 : 0);
