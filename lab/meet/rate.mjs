// How many different ports does a browser try per second? Its connections get candidates that all lead
// here, where a socket on every port counts the checks and never answers.
//
//   node lab/meet/rate.mjs [firefox|webkit|chrome] [connections] [ports each]     needs the browsers of
//   test/browsers (npm ci there), and more files open than ports: ulimit -n 10000
import dgram from 'node:dgram';
import http from 'node:http';
import { createRequire } from 'node:module';
import { lanAddress } from '../super-hub/hub.mjs';
const require = createRequire(new URL('../../test/browsers/x.js', import.meta.url));
const { chromium, firefox, webkit } = require('playwright-core');
const [which = 'firefox', connections = 32, each = 64] = process.argv.slice(2).map((a, i) => (i ? Number(a) : a));
const SECONDS = 10, FIRST = 10000, address = lanAddress();

const checks = [], fresh = [], seen = new Set();
let since = null;
for (let i = 0; i < connections * each; i++) {
  const socket = dgram.createSocket('udp4');
  socket.on('message', () => {
    since ??= performance.now();
    const second = Math.floor((performance.now() - since) / 1000);
    checks[second] = (checks[second] ?? 0) + 1;
    if (!seen.has(i)) { seen.add(i); fresh[second] = (fresh[second] ?? 0) + 1; }
  });
  await new Promise((resolve, reject) => { socket.once('error', reject); socket.bind(FIRST + i, address, resolve); });
}
const server = http.createServer((q, r) => r.writeHead(200, { 'Content-Type': 'text/html' }).end('<title>x</title>')).listen(8196, '127.0.0.1');
const browser = await {
  chrome: () => chromium.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome', args: ['--no-sandbox'] }),
  firefox: () => firefox.launch(),
  webkit: () => webkit.launch(),
}[which]();
const page = await browser.newPage();
await page.goto('http://127.0.0.1:8196/');
await page.evaluate(async ({ connections, each, address, first }) => {
  const offer = cands => ['v=0', 'o=- 1 2 IN IP4 127.0.0.1', 's=-', 't=0 0', 'a=group:BUNDLE 0', 'm=application 9 UDP/DTLS/SCTP webrtc-datachannel', 'c=IN IP4 0.0.0.0', 'a=ice-ufrag:abcd', 'a=ice-pwd:aaaaaaaaaaaaaaaaaaaaaaaa', 'a=ice-options:trickle',
    `a=fingerprint:sha-256 ${Array(32).fill('AA').join(':')}`, 'a=setup:actpass', 'a=mid:0', 'a=sctp-port:5000', ...cands].join('\r\n') + '\r\n';
  window.pcs = Array.from({ length: connections }, () => new RTCPeerConnection());
  await Promise.all(pcs.map(async (pc, i) => {
    pc.createDataChannel('x', { negotiated: true, id: 0 });
    await pc.setRemoteDescription({ type: 'offer', sdp: offer(Array.from({ length: each }, (_, k) => `a=candidate:${k} 1 udp ${1700000000 - k} ${address} ${first + i * each + k} typ host`)) });
    await pc.setLocalDescription(await pc.createAnswer());
  }));
}, { connections, each, address, first: FIRST });
await new Promise(r => setTimeout(r, SECONDS * 1000));
const row = list => Array.from({ length: SECONDS }, (_, i) => String(list[i] ?? 0).padStart(5)).join('');
console.log(`${which}, ${connections} connections with ${each} ports each\n  checks per second   ${row(checks)}\n  ports not yet tried ${row(fresh)}   ${seen.size} in all`);
await browser.close();
server.close();
process.exit();
