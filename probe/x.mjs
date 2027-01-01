// Two phones in Chrome with its coming ban, one scan, and how long each step takes.
import { startServer, launchBrowser, openApp, sleep } from '../test/e2e/helpers.mjs';
const server = await startServer(), browser = await launchBrowser(['--force-fieldtrials=WebRTC-NoSdpMangleUfrag/Enabled/']);
for (let i = 0; i < 4; i++) {
  const t0 = Date.now(), logs = [], open = async name => { const d = await openApp(browser, server.url, { as: async p => { p.on('console', m => logs.push([Date.now(), name, m.text().slice(0, 170)])); } }); return d; };
  const [a, b] = [await open('A'), await open('B')];
  await sleep(1500);
  const t = Date.now();
  await b.page.evaluate(x => pair2peer.accept(x), await a.page.evaluate(() => Array.from(pair2peer.code)));
  await Promise.all([a, b].map(d => d.page.waitForFunction(() => pair2peer.members.length === 1, { timeout: 40000 }))).then(() => console.log(`== try ${i + 1}: linked after ${Date.now() - t} ms`), () => console.log(`== try ${i + 1}: not linked after ${Date.now() - t} ms`));
  await sleep(300);
  for (const [at, who, text] of logs) console.log(`${String(at - t).padStart(7)} ${who} ${text}`);
  await Promise.all([a, b].map(d => d.context.close()));
}
// How long does it take to open sockets here?
const page = await browser.newPage();
await page.goto(server.url);
console.log(await page.evaluate(async () => {
  const out = [];
  for (const n of [1, 8, 32, 64]) {
    const t = performance.now(), pcs = Array.from({ length: n }, () => new RTCPeerConnection());
    await Promise.all(pcs.map(async pc => { pc.createDataChannel('x'); const done = new Promise(r => { pc.onicegatheringstatechange = () => pc.iceGatheringState === 'complete' && r(); }); await pc.setLocalDescription(); await done; }));
    out.push(`${n} connections with sockets: ${Math.round(performance.now() - t)} ms`);
    pcs.forEach(pc => pc.close()); await new Promise(r => setTimeout(r, 500));
  }
  return out;
}));
await browser.close(); await server.close(); process.exit();
