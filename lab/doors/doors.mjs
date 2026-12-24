// Can one socket say several bits, by its choice of door? With 3 doors: none, A, B or C, 2 bits. With 7: 3.
// (Calling combinations of doors doesn't work: once one answers, browsers mostly stop calling the rest.)
//   npm run build && node lab/doors/doors.mjs [doors] [sockets] [times]
import { createRequire } from 'node:module';
import path from 'node:path';
import os from 'node:os';
import esbuild from 'esbuild';
import * as current from '../../test/browsers/node_modules/playwright-core/index.mjs';
import { startServer, launchBrowser, sleep } from '../../test/e2e/helpers.mjs';
import { lanAddress } from '../super-hub/hub.mjs';

const [DOORS = 3, SOCKETS = 100, TIMES = 5] = process.argv.slice(2).map(Number);
const require = createRequire(import.meta.url);
const cache = path.join(os.homedir(), '.cache', 'pair2peer-browsers');
const usual = process.env.PLAYWRIGHT_BROWSERS_PATH;
const prefs = { 'media.navigator.streams.fake': true, 'media.navigator.permission.disabled': true, 'media.peerconnection.ice.obfuscate_host_addresses': false };
const launch = name => {
  const [engine, version] = name.split('@');
  if (engine === 'chrome') return launchBrowser();
  if (engine === 'strict') return launchBrowser(['--force-fieldtrials=WebRTC-NoSdpMangleUfrag/Enabled/']);
  if (version) process.env.PLAYWRIGHT_BROWSERS_PATH = path.join(cache, `playwright-${version}`, 'browsers');
  else if (usual === undefined) delete process.env.PLAYWRIGHT_BROWSERS_PATH; else process.env.PLAYWRIGHT_BROWSERS_PATH = usual;
  const pw = version ? require(path.join(cache, `playwright-${version}`, 'node_modules', 'playwright-core')) : current;
  return pw[engine].launch(engine === 'firefox' ? { firefoxUserPrefs: prefs } : {});
};
const { outputFiles: [bundle] } = await esbuild.build({ stdin: { contents: "export * from './src/pairing/knock.js'; export { waitForGathering } from './src/pairing/session.js'; export { parseSDP, withIceCreds } from './src/codec/sdp-codec-v3.js'", resolveDir: process.cwd() }, bundle: true, format: 'iife', globalName: 'P', write: false });
const server = await startServer();
const open = async (b, name) => {
  const p = await (await (b.newContext ?? b.createBrowserContext).call(b)).newPage();
  if (name.startsWith('webkit')) await p.addInitScript(ip => { const { get } = Object.getOwnPropertyDescriptor(RTCPeerConnection.prototype, 'localDescription');
    Object.defineProperty(RTCPeerConnection.prototype, 'localDescription', { get() { const d = get.call(this); return d && { type: d.type, sdp: d.sdp.replace(/\S+\.local/g, ip) }; } }); }, lanAddress());
  await p.goto(server.url + '?flags=none');
  if (/chrome|strict/.test(name)) await p.evaluate(() => navigator.mediaDevices.getUserMedia({ video: true }).then(() => 1));
  await p.addScriptTag({ content: bundle.text + ';window.P=P' });
  return p;
};
const listen = async n => {   // doors as in the app; Chrome needs no companion
  const offer = new RTCPeerConnection(); offer.createDataChannel('x'); await offer.setLocalDescription(await offer.createOffer()); await P.waitForGathering(offer);
  window.doors = [];
  const ports = [];
  for (let i = 0; i < n; i++) {
    const cands = P.parseSDP(offer.localDescription.sdp).cands;
    const d = new P.Door(); await d.open(offer, P.waitForGathering); doors.push(d); ports.push(d.addresses(cands)[0]);
  }
  return { sdp: offer.localDescription.sdp, ports };
};
const knock = async ({ sdp, ports }, n) => {
  const t = performance.now(); const { ufrag, pwd } = P.parseSDP(sdp); window.Q?.forEach(q => q.close());
  const Q = window.Q = await Promise.all(Array.from({ length: n }, async () => { const pc = new RTCPeerConnection(); pc.createDataChannel('k'); const o = await pc.createOffer();
    try { await pc.setLocalDescription({ type: 'offer', sdp: P.withIceCreds(o.sdp, { ufrag: 'knck', pwd: 'pair2peerKnocksAtThisDoor' }) }); } catch { await pc.setLocalDescription(o); }
    await P.waitForGathering(pc, 2500, 60); return pc; }));
  const opened = Math.round(performance.now() - t);
  const said = Q.map(() => { const pick = Math.floor(Math.random() * (ports.length + 1)); return ports.map((_, j) => j + 1 === pick); });
  const mine = Q.map(pc => P.parseSDP(pc.localDescription.sdp).cands.find(c => c.kind === 'host')?.port);
  await Promise.all(Q.map((pc, i) => { const call = ports.filter((_, j) => said[i][j]); if (!call.length) return null;
    const bare = sdp.replace(/^a=(candidate|end-of).*\r\n/gm, '').replace(/a=setup:.*/g, 'a=setup:active');
    return pc.setRemoteDescription({ type: 'answer', sdp: bare + call.map(c => `a=candidate:1 1 udp 2122260223 ${c.addr} ${c.port} typ host\r\n`).join('') }); }));
  return { opened, said: ports.map((_, j) => mine.filter((_, i) => said[i][j])) };
};
const names = (process.env.WHO || 'chrome,firefox,webkit,webkit@1.58.0,webkit@1.52.0,webkit@1.46.0').split(',');
for (const at of (process.env.AT || 'firefox,webkit').split(',')) for (const by of names) {
  const A = await launch(at), B = await launch(by); let ok = 0; const ms = [], opened = [], bad = [];
  try {
    for (let i = 0; i < TIMES; i++) {
      const x = await open(A, at), y = await open(B, by);
      const code = await x.evaluate(listen, DOORS); const r = await y.evaluate(knock, code, SOCKETS).catch(async () => y.evaluate(([f, a, b]) => eval(`(${f})`)(a, b), [knock.toString(), code, SOCKETS]));
      opened.push(r.opened); const t = Date.now(); let done = null, h;
      while (Date.now() - t < 3000 && done === null) { h = await x.evaluate(async () => Promise.all(doors.map(async d => (await d.callers()).map(c => c.port)))); if (h.every((ports, j) => ports.length === r.said[j].length && r.said[j].every(p => ports.includes(p)))) done = Date.now() - t; else await sleep(20); }
      if (done !== null) { ok++; ms.push(done); } else bad.push(h.map((p, j) => `${r.said[j].filter(q => p.includes(q)).length}/${r.said[j].length}`).join(' '));
      await x.close(); await y.close();
    }
  } catch (e) { bad.push(e.message.slice(0, 160)); }
  ms.sort((a, b) => a - b); opened.sort((a, b) => a - b);
  console.log(`${at.padEnd(8)} hears ${by.padEnd(14)} ${ok}/${TIMES} complete: ${Math.round(Math.log2(DOORS + 1) * SOCKETS)} bits from ${SOCKETS} sockets, opened in ${opened[opened.length >> 1]} ms, heard ${ms[ms.length >> 1] ?? '-'} ms later ${bad.length ? '| ' + bad.slice(0, 2).join(' | ') : ''}`);
  for (const b of [A, B]) await Promise.race([b.close().catch(() => {}), sleep(3000)]);
}
await server.close(); process.exit();
