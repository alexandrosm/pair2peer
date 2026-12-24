// What does a Firefox door cost, and how long does it hear without a companion?
//   npm run build && node lab/names/doors.mjs
import { firefox } from '../../test/browsers/node_modules/playwright-core/index.mjs';
import { startServer, launchBrowser, sleep } from '../../test/e2e/helpers.mjs';
const s = await startServer();
const fox = await firefox.launch({ firefoxUserPrefs: { 'media.navigator.streams.fake': true, 'media.navigator.permission.disabled': true, 'media.peerconnection.ice.obfuscate_host_addresses': false } });
const chrome = await launchBrowser();   // may still choose its name, so it can play anyone
const lib = () => {
  window.PWD = 'pair2peerKnocksAtThisDoor'; window.wait = ms => new Promise(r => setTimeout(r, ms));
  window.creds = (t, u, p) => t.replace(/a=ice-ufrag:.*/g, 'a=ice-ufrag:' + u).replace(/a=ice-pwd:.*/g, 'a=ice-pwd:' + p);
  window.batch = async (n, kind, extra) => {
    const t0 = performance.now(); const D = new RTCPeerConnection({ bundlePolicy: 'max-compat', rtcpMuxPolicy: 'require' }); const got = new Map();
    D.addEventListener('icecandidate', e => { const m = / 1 udp \d+ (\S+) (\d+) typ host/i.exec(e.candidate?.candidate); if (m) { got.set(e.candidate.sdpMLineIndex, +m[2]); window.ip = m[1]; } });
    const codec = RTCRtpReceiver.getCapabilities('audio').codecs.filter(c => /pcmu/i.test(c.mimeType)).slice(0, 1);
    if (kind === 'data') D.createDataChannel('x'); else for (let i = 0; i < n; i++) D.addTransceiver('audio', { direction: 'inactive' }).setCodecPreferences(codec);
    const o = await D.createOffer(); const sdp = creds(o.sdp, 'CODE', 'thePasswordInTheCode1234').replace(/^a=group:BUNDLE.*\r\n/m, '').replace(/^a=bundle-only\r\n/gm, '');
    await D.setLocalDescription({ type: 'offer', sdp }); const t1 = performance.now();
    while (got.size < n && performance.now() - t1 < 8000) await wait(2);
    const t2 = performance.now();
    const names = []; const [head, ...ms] = sdp.replace(/^a=(candidate|end-of).*\r\n/gm, '').split(/^(?=m=)/m);
    const answer = head + ms.map((m, i) => { names[i] = 'n' + String(i).padStart(3, '0'); return creds(m, names[i], PWD).replace(/a=setup:.*/g, 'a=setup:active') + (extra ? `a=candidate:1 1 udp 2122260223 ${extra} typ host\r\n` : ''); }).join('');
    await D.setRemoteDescription({ type: 'answer', sdp: answer }); const t3 = performance.now();
    return { D, got, ms: [t1 - t0, t2 - t1, t3 - t2].map(Math.round), ports: got.size };
  };
};
const y = await chrome.newPage(); await y.goto(s.url + '?flags=none'); await y.evaluate(() => navigator.mediaDevices.getUserMedia({ video: true }).then(() => 1)); await y.evaluate(lib);
const x = await fox.newPage(); await x.goto(s.url + 'icons/'); await x.evaluate(lib);
console.log('cost of a batch: [describe, open sockets, name them] in ms');
for (const [n, k] of [[1, 'data'], [50, 'audio'], [100, 'audio'], [200, 'audio'], [400, 'audio']]) console.log(n, k, JSON.stringify(await x.evaluate(async ([n, k]) => { const r = []; for (let i = 0; i < 3; i++) { const b = await batch(n, k); r.push(b.ms); b.D.close(); } return r; }, [n, k])));
console.log('100 batches of 1:', await x.evaluate(async () => { const t = performance.now(); const r = await Promise.all(Array.from({ length: 100 }, () => batch(1, 'data'))); const ms = Math.round(performance.now() - t); r.forEach(b => b.D.close()); return ms + ' ms'; }));
for (const [label, extra] of [['no candidate', ''], ['dead address', '192.0.2.1 9'], ['own closed port', 'IP 9']]) {
  const info = await x.evaluate(async extra => { window.b = await batch(20, 'audio', extra.replace('IP', window.ip)); window.ev = []; const t = performance.now(); b.D.oniceconnectionstatechange = () => ev.push(Math.round(performance.now() - t) + b.D.iceConnectionState); return { sdp: b.D.localDescription.sdp, ports: [...b.got.entries()], ip: window.ip }; }, extra);
  const at = new Map(info.ports); const t0 = Date.now(); const out = [];
  for (const [i, when] of [500, 3000, 4500, 6000, 9000, 13000, 20000].entries()) {
    await sleep(Math.max(0, when - (Date.now() - t0)));
    const p = await y.evaluate(async ([ip, port, name, fp]) => { const c = new RTCPeerConnection(); (window.Q ??= []).push(c); c.createDataChannel('k'); const f = await c.createOffer(); await c.setLocalDescription({ type: 'offer', sdp: creds(f.sdp, name, PWD) }); await wait(200);
      const mine = +/ udp \d+ [\d.]+ (\d+) typ host/i.exec(c.localDescription.sdp)[1];
      await c.setRemoteDescription({ type: 'answer', sdp: creds(c.localDescription.sdp.replace(/^a=(candidate|end-of).*\r\n/gm, ''), 'CODE', 'thePasswordInTheCode1234').replace(/a=setup:.*/g, 'a=setup:active') + `a=candidate:1 1 udp 2122260223 ${ip} ${port} typ host\r\n` }); return mine; }, [info.ip, at.get(i), 'n' + String(i).padStart(3, '0'), '']);
    await sleep(300); const h = await x.evaluate(async () => [...(await b.D.getStats()).values()].filter(v => v.type === 'remote-candidate').map(v => v.port)); out.push(`${when / 1000}s:${h.includes(p) ? 'heard' : '-'}`);
  }
  console.log(label.padEnd(16), out.join(' '), '|', await x.evaluate(() => ev.join(' ')));
}
await fox.close(); await chrome.close(); await s.close(); process.exit();
