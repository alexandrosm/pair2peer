// Measures the search in headless Chrome against the stand-in hub in the test LAN made by
// setup-netns.sh. Needs root (to start the hub inside the namespace).
//
//   sudo lab/rediscovery/setup-netns.sh && sudo npm run lab:rediscovery
//   sudo npm run lab:rediscovery -- --order    # also show the order Chrome checks pairs in
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { HUB, HUB_PORT } from './stand-in-hub.mjs';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const FIND_HUB = path.join(DIR, '../../src/net/find-hub.js');   // the search, shared with the app's browser report
const CHROME = process.env.CHROME_PATH || '/usr/bin/google-chrome';
const HUB_ADDRESS = '10.77.0.77';
const RUNS = Number(process.env.RUNS || 3);

const hub = spawn('ip', ['netns', 'exec', 'p2plab', process.execPath, path.join(DIR, 'stand-in-hub.mjs'), '--address', HUB_ADDRESS], { stdio: ['ignore', 'pipe', 'inherit'] });
process.on('exit', () => hub.kill());
await new Promise((resolve, reject) => {
  hub.stdout.on('data', d => { if (String(d).includes('stand-in hub')) resolve(); });
  hub.on('exit', code => reject(new Error(`stand-in hub exited (${code}): did you run setup-netns.sh as root?`)));
});

// A localhost page is a secure context, so the camera can be granted (as in the app).
const server = http.createServer((req, res) => {
  if (req.url === '/find-hub.js') { res.writeHead(200, { 'content-type': 'text/javascript' }); fs.createReadStream(FIND_HUB).pipe(res); return; }
  res.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><title>find hub</title>');
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
// Chrome sends from every network interface only when the page has camera or microphone permission
// (the fake-UI flag counts as permission); otherwise from its default interface alone.
const launch = camera => puppeteer.launch({ executablePath: CHROME,
  args: ['--headless=new', '--no-sandbox', ...(camera ? ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] : [])] });

// A fresh browser context per measurement: Chrome refuses more than about 500 RTCPeerConnections
// per page, and closed ones count until they are garbage-collected.
async function freshPage(browser, camera) {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  if (camera) await page.evaluate(async () => { window.cam = await navigator.mediaDevices.getUserMedia({ video: true }); });
  return page;
}

async function measure(browser, camera, { label, addresses, connections, firstOnItsOwn, rankBelowLocal }) {
  const page = await freshPage(browser, camera);
  const times = [];
  let last = null;
  for (let r = 0; r < RUNS; r++) {
    last = await page.evaluate(async o => (await import('/find-hub.js')).findHub(o),
      { addresses, port: HUB_PORT, hub: HUB, connections, firstOnItsOwn, rankBelowLocal, timeoutMs: 40000 });
    times.push(last.address ? `${last.ms}` : `>${last.ms}`);
    await new Promise(r => setTimeout(r, 300));
  }
  const at = addresses.indexOf(HUB_ADDRESS) + 1;
  console.log(`${label.padEnd(44)} hub #${String(at).padStart(3)} of ${addresses.length}, ${String(last.connections).padStart(2)} conn: ${times.join(', ').padEnd(22)} ms` +
    `  (${last.interfaces ?? '?'} interface${last.interfaces === 1 ? '' : 's'})`);
  await page.browserContext().close();
}

const { searchOrder } = await import(FIND_HUB);
const all = searchOrder(HUB_ADDRESS, ['10.77.0.2']);   // .2 is this machine
const hubLast = last => [...searchOrder(last, ['10.77.0.2', HUB_ADDRESS]), HUB_ADDRESS];
const moved = searchOrder('10.77.0.72', ['10.77.0.2']);  // the hub was at .72, now at .77

let browser;
for (const camera of [false, true]) {
  await browser?.close();
  browser = await launch(camera);
  console.log(camera ? '\nCamera granted (as in the app): Chrome sends from every interface' : 'No camera permission: Chrome sends from its default interface');
  await measure(browser, camera, { label: 'last-known address right, own connection', addresses: all, connections: 32, firstOnItsOwn: true, rankBelowLocal: true });
  await measure(browser, camera, { label: 'hub moved 5 addresses', addresses: moved, connections: 32, firstOnItsOwn: true, rankBelowLocal: true });
  for (const n of [8, 32, 64]) await measure(browser, camera, { label: 'hub tried last', addresses: hubLast('10.77.0.154'), connections: n, firstOnItsOwn: false, rankBelowLocal: true });
  await measure(browser, camera, { label: 'right address first, ONE connection, low rank', addresses: all, connections: 1, firstOnItsOwn: false, rankBelowLocal: true });
  await measure(browser, camera, { label: 'right address first, ONE connection, host rank', addresses: all, connections: 1, firstOnItsOwn: false, rankBelowLocal: false });
}

if (process.argv.includes('--order')) {
  // First check on each pair, in order: 6 empty addresses, then the hub (camera granted, so every
  // interface is used).
  for (const rankBelowLocal of [false, true]) {
    const page = await freshPage(browser, true);
    const order = await page.evaluate(async ({ hub, port, rankBelowLocal }) => {
      const pc = new RTCPeerConnection();
      pc.createDataChannel('x');
      await pc.setLocalDescription(await pc.createOffer());
      const mid = /a=mid:(\S+)/.exec(pc.localDescription.sdp)[1];
      const octets = [101, 102, 103, 104, 105, 106, 77];
      const pref = rankBelowLocal ? 100 : 126;
      const sdp = ['v=0', 'o=- 1 2 IN IP4 0.0.0.0', 's=-', 't=0 0', `a=group:BUNDLE ${mid}`, 'a=ice-lite', 'm=application 9 UDP/DTLS/SCTP webrtc-datachannel',
        'c=IN IP4 0.0.0.0', `a=mid:${mid}`, `a=ice-ufrag:${hub.ufrag}`, `a=ice-pwd:${hub.pwd}`, `a=fingerprint:sha-256 ${hub.fingerprint}`, 'a=setup:passive', 'a=sctp-port:5000',
        ...octets.map((o, j) => `a=candidate:${j + 1} 1 udp ${pref * 2 ** 24 + ((65535 - j) << 8) + 255} 10.77.0.${o} ${port} typ host`)].join('\r\n') + '\r\n';
      const t0 = performance.now();
      await pc.setRemoteDescription({ type: 'answer', sdp });
      const first = new Map();
      const locals = [];
      while (performance.now() - t0 < 1500) {
        const stats = await pc.getStats();
        for (const s of stats.values()) {
          if (s.type === 'local-candidate' && s.protocol === 'udp' && !locals.includes(s.id)) locals.push(s.id);
          if (s.type === 'candidate-pair' && s.requestsSent > 0 && !first.has(s.id)) first.set(s.id, { ms: Math.round(performance.now() - t0), local: s.localCandidateId, remote: stats.get(s.remoteCandidateId)?.address });
        }
        await new Promise(r => setTimeout(r, 4));
      }
      pc.close();
      return [...first.values()].sort((a, b) => a.ms - b.ms).map(f => `.${f.remote.split('.').pop()}/if${locals.indexOf(f.local) + 1}@${f.ms}`).join(' ');
    }, { hub: HUB, port: HUB_PORT, rankBelowLocal });
    console.log(`\nfirst checks, hub candidates ${rankBelowLocal ? 'ranked below local' : 'at host rank'} (address/interface@ms):\n  ${order}`);
    await page.browserContext().close();
  }
}

await browser.close();
server.close();
hub.kill();
