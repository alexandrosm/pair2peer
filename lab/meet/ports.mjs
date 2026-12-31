// What does a port cost, one that waits or one that calls, with how many of them in a connection? How long until all are at it, and how long is the page busy with it?
//
//   node lab/meet/ports.mjs [slowdown]        CHROME_PATH=… for another Chrome
import { ROOT, launchBrowser, startServer } from '../../test/e2e/helpers.mjs';
const rate = Number(process.argv[2] ?? 6), server = await startServer(ROOT, { pages: { 'blank/': '<!doctype html><title>t</title>' } });
async function run(what, total, count, each = 0) {
  const browser = await launchBrowser(), page = await browser.newPage(), cdp = await page.createCDPSession(), out = [];
  await page.goto(`${server.url}blank/`);
  await cdp.send('Performance.enable');
  await cdp.send('Emulation.setCPUThrottlingRate', { rate });
  await page.evaluate(async () => { window.P = await import(new URL('../src/pairing/ports.js', location.href).href); window.cert = await RTCPeerConnection.generateCertificate({ name: 'ECDSA', namedCurve: 'P-256' }); });
  const busy = async () => (await cdp.send('Performance.getMetrics')).metrics.find(m => m.name === 'TaskDuration').value * 1000;
  for (let i = 0; i < 4; i++) {
    const before = await busy();
    const all = await page.evaluate(async (what, total, count, each) => {
      const names = { ufrag: 'knck', pwd: 'pair2peerKnocksAtThisDoor' }, t0 = performance.now(), somewhere = () => ({ kind: 'host', addr: '192.168.77.7', port: 33000 + Math.random() * 27000 | 0 });
      window.list = [];
      for (let n = 0; n < total; n += count) {
        if (what === 'wait') { list.push(await P.openSocket({ certificates: [cert] }, names, count)); continue; }
        list.push(P.newSocket({ certificates: [cert] }));
        await P.callFrom(list.at(-1), Array.from({ length: count }, () => Array.from({ length: each }, somewhere)), { fp: new Uint8Array(32), theirs: names, ours: names });
      }
      const took = performance.now() - t0;
      await new Promise(r => setTimeout(r, 1500));       // it goes on for a while
      return took;
    }, what, total, count, each);
    out.push([all, await busy() - before]);
    await page.evaluate(async () => { for (const { pc } of list) pc.close(); await new Promise(r => setTimeout(r, 500)); });
  }
  const mid = k => Math.round(out.map(o => o[k]).sort((a, b) => a - b)[1]);
  console.log(`${total} ports ${what}, ${String(count).padStart(2)} in a connection${each ? `, ${String(each).padStart(2)} to try` : ''}: at it after ${mid(0)} ms, busy for ${mid(1)}`);
  await browser.close();
}
console.log(`${rate}x slower`);
for (const count of [1, 5, 10, 20, 50]) await run('wait', 100, count);
for (const [count, each] of [[1, 12], [4, 12], [8, 12], [16, 12], [32, 12], [64, 12], [8, 6], [8, 24], [8, 48]]) await run('call', 64, count, each);
await server.close();
