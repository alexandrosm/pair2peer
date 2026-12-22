// Can the reply travel in the ports of ICE checks? (Chrome; see README.md)
//
// A shows its offer and scans nothing. B scans it, opens many sockets, and picks the subset whose
// ports, each expanded to a fixed pseudo-random bit vector, XOR to B's fingerprint plus check bits.
// B then sends ICE checks to A from just those ports. A's page sees the ports in getStats() before
// it has a remote description, XORs the same vectors, and has the fingerprint.
//
//   npm run build && sudo node lab/knock/knock.mjs [--rounds 3]
import fs from 'node:fs';
import { execFileSync, spawn } from 'node:child_process';
import { build } from 'esbuild';
import puppeteer from 'puppeteer-core';
import { chromePath } from '../../test/e2e/helpers.mjs';

const at = process.argv.indexOf('--rounds');
const rounds = at < 0 ? 5 : Number(process.argv[at + 1]);
const lib = (await build({ stdin: { contents: "export * from './src/codec/sdp-codec-v3.js'", resolveDir: process.cwd() }, bundle: true, format: 'iife', globalName: 'L', write: false })).outputFiles[0].text;

async function show() {
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const BITS = 272;   // 256 fingerprint + 16 check bits
  const sha = async s => new Uint8Array(await crypto.subtle.digest('SHA-256', s));
  const big = bytes => bytes.reduce((n, b) => (n << 8n) | BigInt(b), 0n);
  const vector = async port => big([...await sha(Uint8Array.of(port >> 8, port & 255, 0)), ...(await sha(Uint8Array.of(port >> 8, port & 255, 1))).slice(0, 2)]);
  const gathered = pc => new Promise(r => { const f = () => pc.iceGatheringState === 'complete' && r(); pc.addEventListener('icegatheringstatechange', f); f(); });
  const a = window.a = new RTCPeerConnection();
  window.channel = a.createDataChannel('x');
  await a.setLocalDescription();
  await gathered(a);
  return Array.from(L.encodeSDP(a.localDescription.sdp, 'offer'));
}

async function listen() {
  const out = {};
  const { a, channel } = window;
  const t1 = performance.now();
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const BITS = 272;   // 256 fingerprint + 16 check bits
  const sha = async s => new Uint8Array(await crypto.subtle.digest('SHA-256', s));
  const big = bytes => bytes.reduce((n, b) => (n << 8n) | BigInt(b), 0n);
  const vector = async port => big([...await sha(Uint8Array.of(port >> 8, port & 255, 0)), ...(await sha(Uint8Array.of(port >> 8, port & 255, 1))).slice(0, 2)]);
  const gathered = pc => new Promise(r => { const f = () => pc.iceGatheringState === 'complete' && r(); pc.addEventListener('icegatheringstatechange', f); f(); });
    // --- A listens, knowing nothing but its own offer
    const seen = new Map();
    let learned = null;
    while (!learned && performance.now() - t1 < 20000) {
      await sleep(30);
      for (const s of (await a.getStats()).values()) if (s.type === 'remote-candidate' && !seen.has(s.port)) seen.set(s.port, await vector(s.port));
      let x = 0n;
      for (const v of seen.values()) x ^= v;
      const h = x.toString(16).padStart(BITS / 4, '0');
      const bytes = Uint8Array.from(h.match(/../g), b => parseInt(b, 16));
      const c = await sha(bytes.slice(0, 32));
      if (seen.size && c[0] === bytes[32] && c[1] === bytes[33]) learned = bytes.slice(0, 32);
    }
    out.heard = seen.size;
    out.knockMs = Math.round(performance.now() - t1);
    out.learned = !!learned;
    if (!learned) return out;
    await a.setRemoteDescription({ type: 'answer', sdp: L.toSDP({ type: 'answer', ...L.deriveCreds(learned), fpAlg: 'sha-256', fp: learned, cands: [] }) });
    while (channel.readyState !== 'open' && performance.now() - t1 < 25000) await sleep(10);
    out.channel = channel.readyState;
    out.ice = `${a.iceConnectionState}`;
    return out;
}

async function answer(code, { spare, how, per }) {
  const out = {};
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const BITS = 272;   // 256 fingerprint + 16 check bits
  const sha = async s => new Uint8Array(await crypto.subtle.digest('SHA-256', s));
  const big = bytes => bytes.reduce((n, b) => (n << 8n) | BigInt(b), 0n);
  const vector = async port => big([...await sha(Uint8Array.of(port >> 8, port & 255, 0)), ...(await sha(Uint8Array.of(port >> 8, port & 255, 1))).slice(0, 2)]);
  const gathered = pc => new Promise(r => { const f = () => pc.iceGatheringState === 'complete' && r(); pc.addEventListener('icegatheringstatechange', f); f(); });
  const offer = L.decode(Uint8Array.from(code));
  const cert = await RTCPeerConnection.generateCertificate({ name: 'ECDSA', namedCurve: 'P-256' });
  // --- B has scanned it. `main` will be the real connection; the rest only knock.
  const t0 = performance.now();
  const n = BITS + spare;
  const main = new RTCPeerConnection({ certificates: [cert] });
  const pcs = [main];
  try {
    await main.setRemoteDescription({ type: 'offer', sdp: L.toSDP({ ...offer, cands: [] }) });
    const answer = await main.createAnswer();
    const fp = L.parseSDP(answer.sdp).fp;
    await main.setLocalDescription({ type: 'answer', sdp: L.withDerivedCreds(answer.sdp, fp) });
    const portOf = lines => Number(lines.find(l => / udp .* typ host/i.test(l)).split(' ')[5]);
    // Passive: a knocker that started its own DTLS handshake would be mistaken for the real one.
    const silent = async pc => { const d = await pc.createAnswer(); await pc.setLocalDescription({ type: 'answer', sdp: d.sdp.replace(/a=setup:active/g, 'a=setup:passive') }); };
    const doors = [];   // { port, knock() }
    const line = L.toSDP(offer).match(/a=(candidate:.*)/)[1];
    if (how === 'connections') {
      const extra = Array.from({ length: n }, () => new RTCPeerConnection({ certificates: [cert] }));
      pcs.push(...extra);
      await Promise.all(extra.map(async pc => {
        await pc.setRemoteDescription({ type: 'offer', sdp: L.toSDP({ ...offer, cands: [] }) });
        await silent(pc);
        await gathered(pc);
        doors.push({ port: portOf(pc.localDescription.sdp.match(/a=candidate.*/g)), knock: () => pc.addIceCandidate({ candidate: line, sdpMid: '0', sdpMLineIndex: 0 }) });
      }));
    } else {   // a few connections, each with many unbundled media sections: one socket per section
      for (let made = 0; made < n; made += per) {
        const count = Math.min(per, n - made);
        const pc = new RTCPeerConnection({ certificates: [cert], bundlePolicy: 'max-compat' });
        pcs.push(pc);
        const head = L.toSDP({ ...offer, cands: [] });
        const get = k => head.match(new RegExp(`a=${k}:.*`))[0];
        const section = m => ['m=audio 9 UDP/TLS/RTP/SAVPF 0', 'c=IN IP4 0.0.0.0', get('ice-ufrag'), get('ice-pwd'), get('fingerprint'), 'a=setup:actpass', `a=mid:${m}`, 'a=sendrecv', 'a=rtcp-mux', 'a=rtpmap:0 PCMU/8000'].join('\r\n');
        await pc.setRemoteDescription({ type: 'offer', sdp: ['v=0', 'o=- 1 2 IN IP4 127.0.0.1', 's=-', 't=0 0', ...Array.from({ length: count }, (_, m) => section(m))].join('\r\n') + '\r\n' });
        await silent(pc);
        await gathered(pc);
        pc.localDescription.sdp.split(/^m=/m).slice(1).forEach((sec, m) => {
          doors.push({ port: portOf(sec.match(/a=candidate.*/g)), knock: () => pc.addIceCandidate({ candidate: line, sdpMid: String(m), sdpMLineIndex: m }) });
        });
      }
    }
    await gathered(main);
    out.sockets = n;
    out.openMs = Math.round(performance.now() - t0);
    const mainPort = portOf(main.localDescription.sdp.match(/a=candidate.*/g));
    const check = (await sha(fp)).slice(0, 2);
    const target = big([...fp, ...check]) ^ await vector(mainPort);   // main knocks too
    const ports = doors.map(d => d.port);

    // Solve for the subset over GF(2).
    const pivots = new Array(BITS).fill(null);
    for (let i = 0; i < n; i++) {
      let v = await vector(ports[i]);
      let who = 1n << BigInt(i);
      for (let b = BITS - 1; b >= 0 && v; b--) {
        if (!((v >> BigInt(b)) & 1n)) continue;
        if (!pivots[b]) { pivots[b] = [v, who]; v = 0n; } else { v ^= pivots[b][0]; who ^= pivots[b][1]; }
      }
    }
    let rest = target;
    let subset = 0n;
    for (let b = BITS - 1; b >= 0; b--) {
      if (!((rest >> BigInt(b)) & 1n)) continue;
      if (!pivots[b]) { out.error = 'no solution'; return out; }
      rest ^= pivots[b][0];
      subset ^= pivots[b][1];
    }
    const chosen = doors.filter((_, i) => (subset >> BigInt(i)) & 1n);
    out.knocks = chosen.length + 1;
    const t1 = performance.now();
    for (const knock of [...chosen.map(d => d.knock), () => main.addIceCandidate({ candidate: line, sdpMid: '0', sdpMLineIndex: 0 })]) knock().catch(e => { out.error = e.message; });
    window.keep = pcs;   // garbage collection would close them
    return out;

  } catch (e) { out.error = e.message; return out; }
}

const variants = [['connections'], ['sections', 50]];
const quiet = (...a) => { try { execFileSync(a[0], a.slice(1), { stdio: 'pipe' }); } catch { /* not there */ } };

// Two network namespaces: separate network stacks joined by a cable, optionally dropping packets.
async function phones(loss) {
  const children = [];
  quiet('ip', 'netns', 'del', 'p2pkA'); quiet('ip', 'netns', 'del', 'p2pkB');
  const ip = (...a) => execFileSync('ip', a, { stdio: 'pipe' });
  ip('netns', 'add', 'p2pkA'); ip('netns', 'add', 'p2pkB');
  ip('link', 'add', 'wlan0', 'netns', 'p2pkA', 'type', 'veth', 'peer', 'name', 'wlan0', 'netns', 'p2pkB');
  const out = [];
  for (const [ns, addr] of [['p2pkA', '10.78.0.5/24'], ['p2pkB', '10.78.0.6/24']]) {
    ip('-n', ns, 'link', 'set', 'lo', 'up'); ip('-n', ns, 'addr', 'add', addr, 'dev', 'wlan0'); ip('-n', ns, 'link', 'set', 'wlan0', 'up');
    if (loss) ip('netns', 'exec', ns, 'iptables', '-A', 'INPUT', '-i', 'wlan0', '-m', 'statistic', '--mode', 'random', '--probability', String(loss), '-j', 'DROP');
    const srv = spawn('ip', ['netns', 'exec', ns, process.execPath, 'lab/network-switch/switch.mjs', '--serve']);
    children.push(srv);
    const url = await new Promise(r => srv.stdout.once('data', d => r(String(d).trim())));
    const wrapper = `/tmp/chrome-${ns}`;
    fs.writeFileSync(wrapper, `#!/bin/sh\nexec ip netns exec ${ns} "${chromePath()}" "$@"\n`, { mode: 0o755 });
    const browser = await puppeteer.launch({ executablePath: wrapper, pipe: true, args: ['--headless=new', '--no-sandbox', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
    const page = await browser.newPage();
    await page.goto(url);
    await page.waitForFunction(() => window.pair2peer?.code?.length > 0);
    await page.evaluate(`${lib};window.L=L`);
    out.push({ page, browser });
  }
  return { a: out[0], b: out[1], async close() { await Promise.all(out.map(o => o.browser.close())); children.forEach(c => c.kill()); quiet('ip', 'netns', 'del', 'p2pkA'); quiet('ip', 'netns', 'del', 'p2pkB'); } };
}

for (const [label, loss, slow] of [['clean', 0, 1], ['5% loss', 0.05, 1], ['5% loss, 6x slower', 0.05, 6]]) {
  for (const [how, per] of variants) {
    for (let r = 0; r < rounds; r++) {
      const p = await phones(loss);
      try {
        for (const d of [p.a, p.b]) await d.page.emulateCPUThrottling(slow);
        const code = await p.a.page.evaluate(show);
        const t0 = Date.now();
        const [heard, sent] = await Promise.all([p.a.page.evaluate(listen), p.b.page.evaluate(answer, code, { spare: 20, how, per })]);
        console.log(`${label}, ${how}: ${heard.channel === 'open' ? 'connected' : 'FAILED'} in ${Date.now() - t0} ms; opened ${sent.sockets} sockets in ${sent.openMs} ms, ${sent.knocks} knocks, ${heard.heard} heard ${heard.error || sent.error || ''}`);
      } finally { await p.close(); }
    }
  }
}
