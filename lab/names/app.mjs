// The app itself: a Chrome that can't choose its names scans Firefox's code, once.
//
//   npm run build && node lab/names/app.mjs [--rounds 10] [--aim 5000] [--link] [--share 0.5]
//
// --aim: how long the camera looks before it finds the code. --link: the camera app opened the page, so there
// was no time to prepare. --share: how much of a processor core each browser may use, for a slow phone (root).
import fs from 'node:fs';
import { firefox } from '../../test/browsers/node_modules/playwright-core/index.mjs';
import { startServer, launchBrowser, sleep } from '../../test/e2e/helpers.mjs';

const option = (name, otherwise) => { const i = process.argv.indexOf(`--${name}`); return i < 0 ? otherwise : Number(process.argv[i + 1]); };
const rounds = option('rounds', 10), aim = option('aim', 5000), share = option('share', 0), link = process.argv.includes('--link');

// What is started in here gets no more than `share` of a core.
const group = '/sys/fs/cgroup/cpu';
async function slowly(name, launch) {
  if (!share) return launch();
  const dir = `${group}/${name}-${process.pid}`;
  fs.mkdirSync(dir);
  fs.writeFileSync(`${dir}/cpu.cfs_quota_us`, String(Math.round(share * 100000)));
  fs.writeFileSync(`${dir}/cgroup.procs`, String(process.pid));
  try { return await launch(); } finally { fs.writeFileSync(`${group}/cgroup.procs`, String(process.pid)); }
}

const server = await startServer();
const url = `${server.url}?flags=names`;
const F = await slowly('firefox', () => firefox.launch({ firefoxUserPrefs: { 'media.navigator.streams.fake': true, 'media.navigator.permission.disabled': true, 'media.peerconnection.ice.obfuscate_host_addresses': false } }));
const C = await slowly('chrome', () => launchBrowser(['--force-fieldtrials=WebRTC-NoSdpMangleUfrag/Enabled/']));
const ready = p => p.waitForFunction(() => window.pair2peer?.code?.length > 0);
const times = [];
for (let i = 0; i < rounds; i++) {
  const [fc, cc] = [await F.newContext(), await C.createBrowserContext()];
  const [x, y] = [await fc.newPage(), await cc.newPage()];
  const said = [];
  let since = Date.now();
  y.on('console', m => { if (/Said|sockets ready|knocks|stopped|failed|Phase/.test(m.text())) said.push(m.text().replace(/Phase: /, '')); });
  if (process.env.T) for (const [name, p] of [['firefox', x], ['chrome', y]]) p.on('console', m => { if (/^T |connected$/.test(m.text())) console.log(`   ${String(Date.now() - since).padStart(5)} [${name}]`, m.text()); });
  if (process.env.V) for (const [name, p] of [['firefox', x], ['chrome', y]]) { p.on('console', m => console.log(`   [${name}]`, m.text())); p.on('pageerror', e => console.log(`   [${name}] ERROR`, e.message)); }
  await x.goto(url);
  await ready(x);
  await sleep(5000);   // someone has to walk over; and doors take 5 s to be all there
  const code = await x.evaluate(() => Array.from(pair2peer.code));
  if (link) {
    const digits = await x.evaluate(() => document.getElementById('qr').dataset.link.split('#')[1]);
    since = Date.now();
    await y.goto(`${url}#${digits}`);
  } else {
    await y.goto(url);
    await ready(y);
    await sleep(aim);
    since = Date.now();
    await y.evaluate(c => { pair2peer.accept(c); }, code);
  }
  const both = () => Promise.all([x, y].map(p => p.evaluate(() => !!window.pair2peer?.connected).catch(() => false)));
  let ms = null;
  while (Date.now() - since < 20000) { if ((await both()).every(Boolean)) { ms = Date.now() - since; break; } await sleep(10); }
  times.push(ms ?? Infinity);
  console.log(ms === null ? 'NOT CONNECTED' : `${ms} ms`.padStart(8), '|', said.join(' | '));
  await fc.close();
  await cc.close();
}
times.sort((a, b) => a - b);
const under = ms => times.filter(t => t < ms).length;
console.log(`${link ? 'by link' : `aiming ${aim} ms`}${share ? `, ${share} of a core each` : ''}: ${under(Infinity)}/${rounds} connected; median ${times[times.length >> 1]} ms, slowest ${times.at(-1)} ms; under 1 s: ${under(1000)}, 3 s: ${under(3000)}, 5 s: ${under(5000)}`);
await F.close();
await C.close();
await server.close();
process.exit(under(Infinity) < rounds ? 1 : 0);
