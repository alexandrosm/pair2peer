// One scan, an 18-byte code, no server: both devices send their identity in the ports of ICE checks.
//
// knock.mjs shows that B can send A its fingerprint this way. Here A does the same back, so the code
// doesn't need A's 32-byte fingerprint, only a 14-byte hash to check it against:
//
//   code = hash(A's fingerprint) 14 bytes, address 2 bytes (192.168.x.x), port 2 bytes
//
//   npm run build && sudo node lab/knock/tiny.mjs [--rounds 3]
import fs from 'node:fs';
import { execFileSync, spawn } from 'node:child_process';
import { build } from 'esbuild';
import puppeteer from 'puppeteer-core';
import { chromePath } from '../../test/e2e/helpers.mjs';

const at = process.argv.indexOf('--rounds');
const rounds = at < 0 ? 5 : Number(process.argv[at + 1]);
const lib = (await build({ stdin: { contents: "export * from './src/codec/sdp-codec-v3.js'", resolveDir: process.cwd() }, bundle: true, format: 'iife', globalName: 'L', write: false })).outputFiles[0].text;

// ---------- runs in both pages ----------

const common = () => {
  const K = window.K = {};
  K.sleep = ms => new Promise(r => setTimeout(r, ms));
  K.sha = async (...parts) => new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array(parts.flatMap(p => [...p]))));
  K.big = bytes => bytes.reduce((n, b) => (n << 8n) | BigInt(b), 0n);
  K.bytes = (n, len) => Uint8Array.from(n.toString(16).padStart(len * 2, '0').match(/../g), h => parseInt(h, 16));
  K.port16 = p => [p >> 8, p & 255];
  // A port stands for a fixed vector of `len` bytes.
  K.vector = async (port, len) => K.big([...await K.sha(K.port16(port), [0]), ...await K.sha(K.port16(port), [1])].slice(0, len));
  K.gathered = pc => new Promise(r => { const f = () => pc.iceGatheringState === 'complete' && r(); pc.addEventListener('icegatheringstatechange', f); f(); });
  K.fpOf = async cert => L.hexToBytes(cert.getFingerprints().find(f => f.algorithm === 'sha-256').value);
  K.cert = () => RTCPeerConnection.generateCertificate({ name: 'ECDSA', namedCurve: 'P-256' });
  // ICE credentials that anyone holding the code can work out.
  K.creds = async (role, hash) => L.deriveCreds(await K.sha([role], hash));
  K.offerSdp = (creds, fp, cands = []) => L.toSDP({ type: 'offer', ...creds, fpAlg: 'sha-256', fp, cands });
  K.portOf = pc => Number(pc.localDescription.sdp.match(/a=candidate.*/g).find(l => / udp .* typ host/i.test(l)).split(' ')[5]);
  // Sockets that can send ICE checks with the given credentials. Passive: they never speak DTLS.
  K.doors = async (count, creds) => {
    const cert = await K.cert();
    const pcs = Array.from({ length: count }, () => new RTCPeerConnection({ certificates: [cert] }));
    await Promise.all(pcs.map(async pc => {
      await pc.setRemoteDescription({ type: 'offer', sdp: K.offerSdp(creds, new Uint8Array(32)) });
      const d = await pc.createAnswer();
      await pc.setLocalDescription({ type: 'answer', sdp: d.sdp.replace(/a=setup:active/g, 'a=setup:passive') });
      await K.gathered(pc);
    }));
    return pcs.map(pc => ({ pc, port: K.portOf(pc) }));
  };
  // Which doors to knock from so that the vectors of their ports XOR to the message.
  // Working out the basis is the slow part and doesn't depend on the message.
  K.basis = async (doors, len) => {
    const bits = len * 8;
    const pivots = new Array(bits).fill(null);
    for (let i = 0; i < doors.length; i++) {
      let v = await K.vector(doors[i].port, len), who = 1n << BigInt(i);
      for (let b = bits - 1; b >= 0 && v; b--) {
        if (!((v >> BigInt(b)) & 1n)) continue;
        if (!pivots[b]) { pivots[b] = [v, who]; v = 0n; } else { v ^= pivots[b][0]; who ^= pivots[b][1]; }
      }
    }
    return { doors, pivots, bits };
  };
  K.solve = ({ doors, pivots, bits }, message) => {
    let rest = message, subset = 0n;
    for (let b = bits - 1; b >= 0; b--) if ((rest >> BigInt(b)) & 1n) {
      if (!pivots[b]) throw new Error('no solution');
      rest ^= pivots[b][0]; subset ^= pivots[b][1];
    }
    return doors.filter((_, i) => (subset >> BigInt(i)) & 1n);
  };
  K.knock = (doors, address, port) => doors.forEach(d => d.pc.addIceCandidate({ candidate: `candidate:1 1 udp 2122260223 ${address} ${port} typ host`, sdpMid: '0', sdpMLineIndex: 0 }).catch(e => { window.err = e.message; }));
  // XOR the ports knocking on `pc` until accept(message) says it makes sense.
  K.hear = async (pc, len, accept, until) => {
    const seen = new Map();
    let xor = 0n;
    while (performance.now() < until) {
      for (const s of (await pc.getStats()).values()) if (s.type === 'remote-candidate' && !seen.has(s.port)) { seen.set(s.port, s); xor ^= await K.vector(s.port, len); }
      const message = K.bytes(xor, len);
      if (seen.size && await accept(message)) return { message, knocks: seen.size, address: [...seen.values()].map(s => s.address ?? s.ip).find(Boolean) };
      await K.sleep(20);
    }
    return { knocks: seen.size };
  };
};

const [DOOR, EAR] = [1, 2];
const HASH = 14;

// A: open everything while the code is on screen. The code is 14 bytes of hash, address and port.
async function show(DOOR, EAR, HASH) {
  const t = performance.now();
  const cert = await K.cert();
  const fp = await K.fpOf(cert);
  const hash = (await K.sha(fp)).slice(0, HASH);
  const door = new RTCPeerConnection({ certificates: [cert] });
  const channel = door.createDataChannel('x');
  const o = await door.createOffer();
  await door.setLocalDescription({ type: 'offer', sdp: L.withIceCreds(o.sdp, await K.creds(DOOR, hash)) });
  await K.gathered(door);
  const { port, addr } = L.parseSDP(door.localDescription.sdp).cands[0];
  const all = await K.doors(256 + 20 + 32, await K.creds(EAR, hash));
  const [finders, doors] = [all.slice(0, 32), all.slice(32)];
  window.A = { door, channel, fp, all, finders, basis: await K.basis(doors, 32), subnet: addr.split('.').slice(0, 3).join('.'), own: addr };
  const ip = addr.split('.').map(Number);
  return { code: [...hash, ip[2], ip[3], ...K.port16(port)], readyMs: Math.round(performance.now() - t) };   // 192.168.x.x assumed
}

async function wait() {
  const { door, channel, fp, all, finders, basis, subnet, own } = window.A;
  const t = performance.now();
  const until = t + 40000;
  // B's fingerprint, the port where it listens, and 2 check bytes
  const heard = await K.hear(door, 36, async m => { const c = await K.sha(m.slice(0, 34)); return c[0] === m[34] && c[1] === m[35]; }, until);
  if (!heard.message) return { failed: 'heard nothing usable', knocks: heard.knocks };
  const out = { heardMs: Math.round(performance.now() - t), heard: heard.knocks };
  const fpB = heard.message.slice(0, 32);
  const earPort = heard.message[32] * 256 + heard.message[33];
  await door.setRemoteDescription({ type: 'answer', sdp: L.toSDP({ type: 'answer', ...L.deriveCreds(fpB), fpAlg: 'sha-256', fp: fpB, cands: [] }) });
  // The browser doesn't say where the knocks came from, so ask every address on this network. Only
  // B's ear knows the credentials to answer.
  const t2 = performance.now();
  const addresses = Array.from({ length: 254 }, (_, i) => `${subnet}.${i + 1}`).filter(a => a !== own);
  addresses.forEach((a, i) => { const f = finders[i % 32]; (f.tries ??= []).push(a); K.knock([f], a, earPort); });
  let found = null;
  while (!found && performance.now() < until) {
    await K.sleep(10);
    for (const f of finders) {
      if (found || !['connected', 'completed'].includes(f.pc.iceConnectionState)) continue;
      const st = await f.pc.getStats();
      const pair = [...st.values()].find(x => x.type === 'candidate-pair' && x.state === 'succeeded');
      const address = pair && st.get(pair.remoteCandidateId)?.address;
      if (address) found = { f, address };
    }
  }
  if (!found) return { ...out, failed: 'address not found' };
  out.findMs = Math.round(performance.now() - t2);
  // The finder's own check reached the ear too, so it is part of the pattern.
  K.knock(K.solve(basis, K.big(fp) ^ await K.vector(found.f.port, 32)), found.address, earPort);
  while (channel.readyState !== 'open' && performance.now() < until) await K.sleep(10);
  out.channel = channel.readyState;
  all.forEach(d => d.pc.close());
  return out;
}

async function scan(code, DOOR, EAR, HASH) {
  const t = performance.now();
  const out = {};
  const hash = Uint8Array.from(code.slice(0, HASH));
  const [x, y, p, q] = code.slice(HASH);
  const [address, port] = [`192.168.${x}.${y}`, p * 256 + q];
  const doorCreds = await K.creds(DOOR, hash);
  const cert = await K.cert();
  const fp = await K.fpOf(cert);
  // Where A will knock back.
  const ear = new RTCPeerConnection();
  await ear.setRemoteDescription({ type: 'offer', sdp: K.offerSdp(doorCreds, new Uint8Array(32)) });
  const d = await ear.createAnswer();
  await ear.setLocalDescription({ type: 'answer', sdp: L.withIceCreds(d.sdp, await K.creds(EAR, hash)).replace(/a=setup:active/g, 'a=setup:passive') });
  await K.gathered(ear);
  const doors = await K.doors(288 + 20, doorCreds);
  const body = [...fp, ...K.port16(K.portOf(ear))];
  const chosen = K.solve(await K.basis(doors, 36), K.big(Uint8Array.from([...body, ...(await K.sha(body)).slice(0, 2)])));
  out.openMs = Math.round(performance.now() - t);
  K.knock(chosen, address, port);
  out.sent = chosen.length;
  // A's full fingerprint arrives in its knocks. The code's hash says when it is right.
  const heard = await K.hear(ear, 32, async m => (await K.sha(m)).slice(0, HASH).every((b, i) => b === hash[i]), t + 40000);
  out.heard = heard.knocks;
  if (!heard.message) return { ...out, failed: 'no answer', err: window.err };
  out.heardMs = Math.round(performance.now() - t);
  const pc = window.B = new RTCPeerConnection({ certificates: [cert] });
  const opened = new Promise(r => { pc.ondatachannel = e => r(e.channel); });
  await pc.setRemoteDescription({ type: 'offer', sdp: K.offerSdp(doorCreds, heard.message) });
  const answer = await pc.createAnswer();
  await pc.setLocalDescription({ type: 'answer', sdp: L.withDerivedCreds(answer.sdp, fp) });
  await pc.addIceCandidate({ candidate: `candidate:1 1 udp 2122260223 ${address} ${port} typ host`, sdpMid: '0', sdpMLineIndex: 0 });
  await Promise.race([opened, K.sleep(20000)]);
  out.totalMs = Math.round(performance.now() - t);
  ear.close();
  doors.forEach(d => d.pc.close());
  return out;
}

const quiet = (...a) => { try { execFileSync(a[0], a.slice(1), { stdio: 'pipe' }); } catch { /* not there */ } };

// Two network namespaces: separate network stacks joined by a cable, optionally dropping packets.
async function phones(loss) {
  const children = [];
  quiet('ip', 'netns', 'del', 'p2pkA'); quiet('ip', 'netns', 'del', 'p2pkB');
  const ip = (...a) => execFileSync('ip', a, { stdio: 'pipe' });
  ip('netns', 'add', 'p2pkA'); ip('netns', 'add', 'p2pkB');
  ip('link', 'add', 'wlan0', 'netns', 'p2pkA', 'type', 'veth', 'peer', 'name', 'wlan0', 'netns', 'p2pkB');
  const out = [];
  for (const [ns, addr] of [['p2pkA', '192.168.78.5/24'], ['p2pkB', '192.168.78.6/24']]) {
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
    await page.evaluate(`${lib};window.L=L;(${common})()`);
    out.push({ page, browser });
  }
  return { a: out[0], b: out[1], async close() { await Promise.all(out.map(o => o.browser.close())); children.forEach(c => c.kill()); quiet('ip', 'netns', 'del', 'p2pkA'); quiet('ip', 'netns', 'del', 'p2pkB'); } };
}

for (const [label, loss, slow] of [['clean', 0, 1], ['5% loss', 0.05, 1], ['5% loss, 6x slower', 0.05, 6]]) {
  for (let r = 0; r < (slow > 1 ? Math.ceil(rounds / 3) : rounds); r++) {
    const p = await phones(loss);
    try {
      for (const d of [p.a, p.b]) await d.page.emulateCPUThrottling(slow);
      const { code, readyMs } = await p.a.page.evaluate(show, DOOR, EAR, HASH);
      const [a, b] = await Promise.all([p.a.page.evaluate(wait), p.b.page.evaluate(scan, code, DOOR, EAR, HASH)]);
      console.log(`${label}: ${code.length}-byte code, ${a.channel === 'open' ? `connected ${b.totalMs} ms after the scan` : 'FAILED'} (A ready in ${readyMs} ms) A ${JSON.stringify(a)} B ${JSON.stringify(b)}`);
    } finally { await p.close(); }
  }
}
