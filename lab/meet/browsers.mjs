// Can a waiting connection (an offer nobody has answered) be found, and does its page notice? For each
// browser as the one waiting and as the one calling.
//
//   node lab/meet/browsers.mjs        needs the browsers of test/browsers (npm ci there)
import http from 'node:http';
import { createRequire } from 'node:module';
const require = createRequire(new URL('../../test/browsers/x.js', import.meta.url));
const { chromium, firefox, webkit } = require('playwright-core');
const srv = http.createServer((q, r) => r.writeHead(200, { 'Content-Type': 'text/html' }).end('<title>x</title>')).listen(8198, '127.0.0.1');
const engines = {
  chrome: () => chromium.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome', args: ['--no-sandbox', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] }),
  firefox: () => firefox.launch({ firefoxUserPrefs: { 'media.navigator.permission.disabled': true, 'media.navigator.streams.fake': true, 'media.peerconnection.ice.obfuscate_host_addresses': false } }),
  webkit: () => webkit.launch(),
};
const lib = () => {
  window.gathered = pc => new Promise(r => { const t = setTimeout(r, 1500); pc.addEventListener('icegatheringstatechange', () => { if (pc.iceGatheringState === 'complete') { clearTimeout(t); r(); } }); });
  window.munge = (sdp, c) => sdp.replace(/^a=ice-ufrag:.*$/gm, `a=ice-ufrag:${c.ufrag}`).replace(/^a=ice-pwd:.*$/gm, `a=ice-pwd:${c.pwd}`);
  window.openMany = async (n, creds) => Promise.all(Array.from({ length: n }, async () => {
    const pc = new RTCPeerConnection({ certificates: [cert] });
    pc.dc = pc.createDataChannel('meet', { negotiated: true, id: 0 });
    const o = await pc.createOffer();
    const g = gathered(pc);
    await pc.setLocalDescription({ type: 'offer', sdp: munge(o.sdp, creds) });
    await g;
    return pc;
  }));
  window.host = pc => [...pc.localDescription.sdp.matchAll(/^a=candidate:\S+ 1 udp \d+ (\S+) (\d+) typ host/gim)].map(m => [m[1], Number(m[2])]).filter(([a]) => !a.includes(':'))[0];
  window.theirs = (creds, fp, setup, cands = []) => ['v=0', 'o=- 1 2 IN IP4 127.0.0.1', 's=-', 't=0 0', 'a=group:BUNDLE 0', 'a=msid-semantic: WMS', 'm=application 9 UDP/DTLS/SCTP webrtc-datachannel', 'c=IN IP4 0.0.0.0', `a=ice-ufrag:${creds.ufrag}`, `a=ice-pwd:${creds.pwd}`, 'a=ice-options:trickle', `a=fingerprint:sha-256 ${fp}`, `a=setup:${setup}`, 'a=mid:0', 'a=sctp-port:5000', 'a=max-message-size:262144', ...cands.map(([ip, p]) => `a=candidate:1 1 udp 2122260223 ${ip} ${p} typ host`)].join('\r\n') + '\r\n';
};
const creds = { A: { ufrag: 'knck', pwd: 'aaaaaaaaaaaaaaaaaaaaaaaa' }, B: { ufrag: 'knck', pwd: 'bbbbbbbbbbbbbbbbbbbbbbbb' } };
const only = process.argv.slice(2);
const running = {};
for (const n of Object.keys(engines)) running[n] = await engines[n]();
const open = async n => { const c = await running[n].newContext(n === 'chrome' ? { permissions: ['camera'] } : {}); const p = await c.newPage(); p.on('pageerror', e => console.log('  ERR', n, e.message)); if (process.env.V) p.on('console', m => console.log(`  [${n}]`, m.text())); await p.goto('http://127.0.0.1:8198/'); await p.evaluate(lib); const ok = await p.evaluate(() => navigator.mediaDevices?.getUserMedia({ video: true }).then(() => true, e => e.name)); const fp = await p.evaluate(async () => { window.cert = await RTCPeerConnection.generateCertificate({ name: 'ECDSA', namedCurve: 'P-256' }); return cert.getFingerprints?.()[0].value; }); return { p, c, fp, ok }; };
const M = Number(process.env.M) || 100, CALLERS = Number(process.env.CALLERS) || 32, N = Number(process.env.N) || 2048;
for (const waiting of Object.keys(engines)) for (const calling of Object.keys(engines)) {
  if (only.length && !only.includes(`${waiting}<-${calling}`)) continue;
  const A = await open(waiting), B = await open(calling);
  const a = await A.p.evaluate(async ({ M, creds, fpB }) => {
    const t = performance.now(); window.pcs = await openMany(M, creds.A); const ms = performance.now() - t;
    window.noticed = []; window.opened = null;
    pcs.forEach((pc, i) => {
      const go = why => { if (pc.done) return; pc.done = true; noticed.push([i, why, performance.now()]); pc.setRemoteDescription({ type: 'answer', sdp: theirs(creds.B, fpB, 'passive') }).catch(e => console.log('answer failed', e.message)); };
      pc.addEventListener('iceconnectionstatechange', () => { console.log(i, pc.iceConnectionState); if (pc.iceConnectionState === 'checking') go('event'); });
      pc.dc.onopen = () => { opened ??= performance.now(); };
    });
    return { ms, ports: pcs.map(host) };
  }, { M, creds, fpB: B.fp });
  const ports = a.ports.filter(Boolean);
  const range = ports.length ? [Math.min(...ports.map(p => p[1])), Math.max(...ports.map(p => p[1]))] : null;
  const r = ports.length ? await B.p.evaluate(async ({ ip, real, creds, fpA, CALLERS, N }) => {
    const t0 = performance.now(); const mine = await openMany(CALLERS, creds.B); const t1 = performance.now();
    const lo = real[0] < 49152 ? 32768 : 49152, hi = real[0] < 49152 ? 60999 : 65535;
    const guess = new Set(); while (guess.size < N) guess.add(lo + Math.floor(Math.random() * (hi - lo + 1)));
    const list = [...guess]; let hit = null, open = null; const t2 = performance.now();
    const done = new Promise(res => { mine.forEach((pc, i) => { pc.addEventListener('iceconnectionstatechange', () => { if (/connected|completed/.test(pc.iceConnectionState) && hit === null) { hit = performance.now() - t2; for (const o of mine) if (o !== pc) o.close(); } }); pc.dc.onopen = () => { open = performance.now() - t2; res(); }; }); setTimeout(res, 9000); });
    await Promise.all(mine.map((pc, i) => pc.setRemoteDescription({ type: 'answer', sdp: theirs(creds.A, fpA, 'active', list.filter((_, k) => k % CALLERS === i).map(p => [ip, p])) })));
    const srd = performance.now() - t2; await done;
    return { openMs: Math.round(t1 - t0), srd: Math.round(srd), hit: hit && Math.round(hit), open: open && Math.round(open), expected: +(N * 100 / (hi - lo)).toFixed(1) };
  }, { ip: ports[0][0], real: range, creds, fpA: A.fp, CALLERS, N }) : null;
  const n = await A.p.evaluate(() => ({ noticed: noticed.length, why: noticed[0]?.[1] }));
  console.log(`${waiting.padEnd(8)} waits (${ports.length} ports ${range?.join('-')}, ${Math.round(a.ms)} ms), ${calling.padEnd(8)} calls:`, r ? `ready ${r.openMs} ms, calling took ${r.srd} ms, ${r.hit === null ? 'NOT found' : `found after ${r.hit} ms`}, ${r.open === null ? 'not connected' : `connected after ${r.open} ms`}; the one waiting noticed ${n.noticed}` : 'no address');
  await A.c.close(); await B.c.close();
}
for (const b of Object.values(running)) await b.close();
srv.close(); process.exit();
