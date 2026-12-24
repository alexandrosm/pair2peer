// Can the connection that knocks become the real one? Then its ufrag, which the door already knows,
// needn't be in the message: 24 bits less. Both sides have made an offer, so each makes up an answer.
import { firefox, webkit } from '../../test/browsers/node_modules/playwright-core/index.mjs';
import { startServer, launchBrowser, sleep } from '../../test/e2e/helpers.mjs';
const s = await startServer();
const F = await firefox.launch({ firefoxUserPrefs: { 'media.navigator.streams.fake': true, 'media.navigator.permission.disabled': true, 'media.peerconnection.ice.obfuscate_host_addresses': false } });
const C = await launchBrowser(['--force-fieldtrials=WebRTC-NoSdpMangleUfrag/Enabled/']);
const lib = () => {
  window.wait = ms => new Promise(r => setTimeout(r, ms));
  window.bare = t => t.replace(/^a=(candidate|end-of).*\r\n/gm, ''); window.f = (t, k) => new RegExp(`^a=${k}:(.*)$`, 'm').exec(t)[1].trim();
  window.port = t => / 1 udp \d+ ([\d.]+) (\d+) typ host/i.exec(t).slice(1);
};
let ok = 0; const ms = [];
for (let i = 0; i < 8; i++) {
  const x = await F.newPage(); await x.goto(s.url + 'icons/'); await x.evaluate(lib);
  const y = await C.newPage(); await y.goto(s.url + '?flags=none'); await y.evaluate(() => navigator.mediaDevices.getUserMedia({ video: true }).then(() => 1)); await y.evaluate(lib);
  const shown = await x.evaluate(async () => { window.N = new RTCPeerConnection(); window.ch = N.createDataChannel('pair', { negotiated: true, id: 0 }); await N.setLocalDescription(await N.createOffer()); await wait(300); const t = N.localDescription.sdp; return { ufrag: f(t, 'ice-ufrag'), pwd: f(t, 'ice-pwd'), fp: f(t, 'fingerprint'), at: port(t) }; });
  const said = await y.evaluate(async o => {
    const pc = window.B = new RTCPeerConnection({ bundlePolicy: 'max-compat' }); window.ch = pc.createDataChannel('pair', { negotiated: true, id: 0 });
    for (let i = 0; i < 40; i++) pc.addTransceiver('audio', { direction: 'inactive' });
    await pc.setLocalDescription(await pc.createOffer()); await wait(700); const mine = pc.localDescription.sdp;
    const [head, ...ms] = bare(mine).replace(/^a=group:BUNDLE.*\r\n/m, '').replace(/^a=bundle-only\r\n/gm, '').split(/^(?=m=)/m);
    const sdp = head + ms.map((m, i) => m.replace(/a=ice-ufrag:.*/, 'a=ice-ufrag:' + o.ufrag).replace(/a=ice-pwd:.*/, 'a=ice-pwd:' + o.pwd).replace(/a=fingerprint:.*/, 'a=fingerprint:' + o.fp).replace(/a=setup:.*/, 'a=setup:active')
      + (m.startsWith('m=application') ? `a=candidate:1 1 udp 2122260223 ${o.at[0]} ${o.at[1]} typ host\r\n` : '')).join('');
    window.T = performance.now(); await pc.setRemoteDescription({ type: 'answer', sdp }); return { ufrag: f(mine, 'ice-ufrag'), pwd: f(mine, 'ice-pwd'), fp: f(mine, 'fingerprint') }; }, shown);
  await x.evaluate(async o => { const t = bare(N.localDescription.sdp).replace(/a=ice-ufrag:.*/, 'a=ice-ufrag:' + o.ufrag).replace(/a=ice-pwd:.*/, 'a=ice-pwd:' + o.pwd).replace(/a=fingerprint:.*/, 'a=fingerprint:' + o.fp).replace(/a=setup:.*/, 'a=setup:passive'); await N.setRemoteDescription({ type: 'answer', sdp: t }); ch.onmessage = e => { window.got = e.data; }; }, said);
  const t = Date.now(); let r = null; while (Date.now() - t < 6000 && !r) { r = await y.evaluate(() => { if (ch.readyState === 'open') { ch.send('hi'); return true; } return false; }) && await x.evaluate(() => window.got ?? null); await sleep(20); }
  if (r) { ok++; ms.push(Date.now() - t); } else console.log('no:', await x.evaluate(() => N.iceConnectionState + ' ' + N.connectionState), await y.evaluate(() => B.iceConnectionState + ' ' + ch.readyState));
  await x.close(); await y.close();
}
console.log(`${ok}/8 connected and passed a message, median ${ms.sort((a, b) => a - b)[ms.length >> 1]} ms`);
await F.close(); await C.close(); await s.close(); process.exit();
