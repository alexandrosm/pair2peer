// Is the relay for everyone, that the app has built in (src/net/relay.js), still there, and how fast is it from here?
//
//   npm run build && node lab/relay/public.mjs        it takes Chrome, and a computer that may send UDP to the internet
//
// Two connections of one browser meet there, once for each of its addresses. That's a megabyte each, and somebody pays for it.

import { launchBrowser, startServer } from '../../test/e2e/helpers.mjs';
import { COMMON_RELAY } from '../../src/net/relay.js';

const SIZE = 1e6, WAIT_MS = 15000;
const server = await startServer(), browser = await launchBrowser(['--host-resolver-rules=']);     // the tests don't get out there
const page = await browser.newPage();
await page.goto(`${server.url}version.json`);
let good = 0;
for (const url of COMMON_RELAY?.urls ?? []) {
  const found = await page.evaluate(async (server, size, ms) => {
    const since = (t => () => Math.round(performance.now() - t))(performance.now()), errors = new Set(), wait = ms => new Promise(r => setTimeout(r, ms, false));
    const [a, b] = [0, 1].map(() => new RTCPeerConnection({ iceServers: [server], iceTransportPolicy: 'relay' })), result = {};
    for (const [from, to] of [[a, b], [b, a]]) {
      from.addEventListener('icecandidateerror', e => errors.add(`${e.errorCode} ${e.errorText}`));
      from.addEventListener('icecandidate', ({ candidate }) => {
        if (!candidate?.candidate) return;
        result.address ??= `${candidate.candidate.split(' ')[4]} after ${since()} ms`;
        to.addIceCandidate(candidate).catch(() => {});
      });
    }
    const channel = a.createDataChannel('x'), there = new Promise(r => { b.addEventListener('datachannel', e => r(e.channel)); }), open = new Promise(r => channel.addEventListener('open', () => r(true)));
    await a.setLocalDescription(await a.createOffer());
    await b.setRemoteDescription(a.localDescription);
    await b.setLocalDescription(await b.createAnswer());
    await a.setRemoteDescription(b.localDescription);
    if (await Promise.race([open, wait(ms)])) {
      result.connected = since();
      const other = await there;
      other.binaryType = 'arraybuffer';
      result.back = Infinity;
      other.addEventListener('message', e => { if (typeof e.data === 'string') other.send(e.data); });
      for (let i = 0; i < 5; i++) {
        const t = performance.now(), back = new Promise(r => channel.addEventListener('message', r, { once: true }));
        channel.send('x');
        await back;
        result.back = Math.min(result.back, Math.round(performance.now() - t));
      }
      let got = 0;
      const t = performance.now(), all = new Promise(r => other.addEventListener('message', e => { got += e.data.byteLength ?? 0; if (got >= size) r(true); }));
      for (let sent = 0; sent < size; sent += 16000) channel.send(new Uint8Array(16000));
      if (await Promise.race([all, wait(ms)])) result.mbits = Math.round(size * 8 / (performance.now() - t) / 100) / 10;
    }
    a.close();
    b.close();
    return { ...result, errors: [...errors].join('; ') };
  }, { ...COMMON_RELAY, urls: [url] }, SIZE, WAIT_MS);
  if (found.connected) good++;
  console.log(`${url.padEnd(46)} ${found.connected ? `connects after ${found.connected} ms, ${found.back} ms there and back, ${found.mbits ?? '?'} Mbit/s` : found.address ? 'gives an address, but nothing gets through' : 'NO ANSWER'}${found.address ? ` (${found.address})` : ''} ${found.errors}`);
}
await browser.close();
await server.close();
process.exit(good ? 0 : 1);
