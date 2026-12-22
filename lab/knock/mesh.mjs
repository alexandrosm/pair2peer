// Like tiny.mjs (one scan, an 18-byte code, no server) with 57 sockets on each side instead of 308.
//
// There, each socket carries one bit: knock or don't. Here a socket carries a byte: it knocks on two
// of the other side's 24 ears, and which two is the byte. The ports needn't be in the code, because
// a knock shows its port: B's sockets all knock on A's door, then A's all ring one of B's.
//
//   npm run build && sudo node lab/knock/mesh.mjs [--rounds 3]
import fs from 'node:fs';
import { execFileSync, spawn } from 'node:child_process';
import { build } from 'esbuild';
import puppeteer from 'puppeteer-core';
import { chromePath } from '../../test/e2e/helpers.mjs';

const arg = name => { const i = process.argv.indexOf(name); return i < 0 ? null : process.argv[i + 1]; };
const rounds = Number(arg('--rounds') ?? 3);
const lib = (await build({ stdin: { contents: "export * from './src/codec/sdp-codec-v3.js'", resolveDir: process.cwd() }, bundle: true, format: 'iife', globalName: 'L', write: false })).outputFiles[0].text;

// ---------- runs in both pages ----------

const common = (EARS, KNOCKS) => {
  const K = window.K = {};
  K.sleep = ms => new Promise(r => setTimeout(r, ms));
  K.sha = async (...parts) => new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array(parts.flatMap(p => [...p]))));
  K.port16 = p => [p >> 8, p & 255];
  K.gathered = pc => new Promise(r => { const f = () => pc.iceGatheringState === 'complete' && r(); pc.addEventListener('icegatheringstatechange', f); f(); });
  K.fpOf = async cert => L.hexToBytes(cert.getFingerprints().find(f => f.algorithm === 'sha-256').value);
  K.cert = () => RTCPeerConnection.generateCertificate({ name: 'ECDSA', namedCurve: 'P-256' });
  // ICE credentials that anyone holding the code can work out.
  K.creds = async (role, hash) => L.deriveCreds(await K.sha([role], hash));
  K.offerSdp = (creds, fp, cands = []) => L.toSDP({ type: 'offer', ...creds, fpAlg: 'sha-256', fp, cands });
  K.portOf = pc => Number(pc.localDescription.sdp.match(/a=candidate.*/g).find(l => / udp .* typ host/i.test(l)).split(' ')[5]);
  // ICE wants one side to lead. Speakers lead (they think the other side is ice-lite), ears follow;
  // otherwise a socket that meets many others keeps arguing about it.
  // Sockets that can send ICE checks with the given credentials. Passive: they never speak DTLS.
  K.doors = async (count, creds, own, leads) => {
    const cert = await K.cert();
    const pcs = Array.from({ length: count }, () => new RTCPeerConnection({ certificates: [cert] }));
    await Promise.all(pcs.map(async pc => {
      await pc.setRemoteDescription({ type: 'offer', sdp: K.offerSdp(creds, new Uint8Array(32)).replace('t=0 0\r\n', leads ? 't=0 0\r\na=ice-lite\r\n' : 't=0 0\r\n') });
      const d = await pc.createAnswer();
      await pc.setLocalDescription({ type: 'answer', sdp: L.withIceCreds(d.sdp, own).replace(/a=setup:active/g, 'a=setup:passive') });
      await K.gathered(pc);
    }));
    return pcs.map(pc => ({ pc, port: K.portOf(pc) }));
  };
  // A later knock outranks earlier ones: once one is answered, Chrome drops those ranked lower.
  K.knock = (doors, address, port) => doors.forEach(d => {
    d.rank = (d.rank ?? 1000000) + 256;
    d.pc.addIceCandidate({ candidate: `candidate:1 1 udp ${d.rank} ${address} ${port} typ host`, sdpMid: '0', sdpMLineIndex: 0 }).catch(e => { window.err = e.message; });
  });
  K.portsAt = async pc => new Set([...(await pc.getStats()).values()].filter(s => s.type === 'remote-candidate').map(s => s.port));
  // A speaker knocks on KNOCKS of the EARS. Which ones is a digit, and the message a number in that base.
  K.EARS = EARS;
  K.digits = [[]];
  for (let k = 0; k < KNOCKS; k++) K.digits = K.digits.flatMap(d => Array.from({ length: EARS }, (_, e) => e).filter(e => !d.length || e > d.at(-1)).map(e => [...d, e]));
  K.SPEAKERS = Math.ceil(256 / Math.log2(K.digits.length));
  K.encode = bytes => {
    let n = bytes.reduce((x, b) => (x << 8n) | BigInt(b), 0n);
    const base = BigInt(K.digits.length);
    return Array.from({ length: K.SPEAKERS }, () => { const d = Number(n % base); n /= base; return K.digits[d]; });
  };
  K.decode = digits => {
    let n = 0n;
    for (const d of digits.toReversed()) n = n * BigInt(K.digits.length) + BigInt(d);
    return n >> 256n ? null : Uint8Array.from(n.toString(16).padStart(64, '0').match(/../g), h => parseInt(h, 16));
  };
  K.sorted = doors => doors.sort((a, b) => a.port - b.port);
  // A socket knocks on one port at a time. Once one is answered, Chrome drops those ranked lower, so
  // each knock outranks the last and waits for its answer, which the socket's own stats show.
  K.round = async (d, address, ports) => {
    for (const port of ports) {
      K.knock([d], address, port);
      for (let answered = false; !answered;) {
        await K.sleep(8);
        const st = await d.pc.getStats();
        for (const x of st.values()) if (x.type === 'candidate-pair' && x.state === 'succeeded' && st.get(x.remoteCandidateId)?.port === port) answered = true;
        if (d.pc.signalingState === 'closed') return;
      }
    }
  };
  K.speak = (speakers, address, earPorts, bytes) => { const d = K.encode(bytes); K.sorted(speakers).forEach((sp, i) => K.round(sp, address, d[i].map(e => earPorts[e]))); };
  // Every speaker shows up at exactly KNOCKS ears, so we can tell when the message is complete, and
  // their ports, in order, say which digit is whose. `known` ports are not speakers.
  K.hear = async (ears, known) => {
    const heard = new Map();
    const at = await Promise.all(ears.map(d => K.portsAt(d.pc)));
    at.forEach((ports, e) => ports.forEach(p => { if (!known.has(p)) heard.set(p, [...(heard.get(p) ?? []), e]); }));
    if (heard.size !== K.SPEAKERS || [...heard.values()].some(on => on.length !== KNOCKS)) return null;
    return K.decode([...heard].sort((a, b) => a[0] - b[0]).map(([, on]) => K.digits.findIndex(d => d.every((e, i) => e === on[i]))));
  };
};

const [SIDE_A, SIDE_B] = [1, 2];
const HASH = 14;

// A, while the code is on screen: the connection B will get, ears and speakers.
async function show(SIDE_A, SIDE_B, HASH) {
  const t = performance.now();
  const cert = await K.cert();
  const fp = await K.fpOf(cert);
  const hash = (await K.sha(fp)).slice(0, HASH);
  const [mine, theirs] = [await K.creds(SIDE_A, hash), await K.creds(SIDE_B, hash)];
  const door = new RTCPeerConnection({ certificates: [cert] });
  const channel = door.createDataChannel('x');
  const o = await door.createOffer();
  await door.setLocalDescription({ type: 'offer', sdp: L.withIceCreds(o.sdp, mine) });
  await K.gathered(door);
  const { port, addr } = L.parseSDP(door.localDescription.sdp).cands[0];
  const [ears, speakers] = await Promise.all([K.doors(K.EARS, theirs, mine, false), K.doors(K.SPEAKERS, theirs, mine, true)]);
  window.A = { door, channel, fp, ears: K.sorted(ears), speakers, addr };
  const ip = addr.split('.').map(Number);
  return { code: [...hash, ip[2], ip[3], ...K.port16(port)], readyMs: Math.round(performance.now() - t) };   // 192.168.x.x assumed
}

async function wait() {
  const { door, channel, fp, ears, speakers, addr } = window.A;
  const t = performance.now(), until = t + 15000, out = {};
  const at = () => Math.round(performance.now() - t);
  const timeUp = () => performance.now() > until;
  // 1. B's ears and its bell knock on the door. The bell has the highest port.
  let ports = [];
  while (ports.length <= K.EARS && !timeUp()) { await K.sleep(8); ports = [...await K.portsAt(door)].sort((a, b) => a - b); }
  if (ports.length !== K.EARS + 1) return { ...out, failed: `${ports.length} sockets met` };
  const bell = ports.pop(), earPorts = ports;
  out.metMs = at();
  // 2. The browser hides B's address, so our ears ring the bell at every address on this network.
  const subnet = addr.split('.').slice(0, 3).join('.');
  Array.from({ length: 254 }, (_, i) => `${subnet}.${i + 1}`).filter(a => a !== addr).forEach((a, i) => K.knock([ears[i % ears.length]], a, bell));
  let address = null;
  while (!address && !timeUp()) {
    await K.sleep(8);
    for (const s of ears) {
      if (address || !['connected', 'completed'].includes(s.pc.iceConnectionState)) continue;
      const st = await s.pc.getStats();
      const pair = [...st.values()].find(x => x.type === 'candidate-pair' && x.state === 'succeeded');
      address = (pair && st.get(pair.remoteCandidateId)?.address) || null;
    }
  }
  if (!address) return { ...out, failed: 'address not found' };
  out.foundMs = at();
  // 3. All our ears ring it, so B learns their ports, and our speakers say our fingerprint.
  ears.forEach(d => K.round(d, address, [bell]));
  K.speak(speakers, address, earPorts, fp);
  // 4. B says its own. A wrong one couldn't connect.
  let fpB;
  while (!(fpB = await K.hear(ears, new Set([bell]))) && !timeUp()) await K.sleep(8);
  if (!fpB) return { ...out, failed: 'reply not heard' };
  out.heardMs = at();
  await door.setRemoteDescription({ type: 'answer', sdp: L.toSDP({ type: 'answer', ...L.deriveCreds(fpB), fpAlg: 'sha-256', fp: fpB, cands: [] }) });
  while (channel.readyState !== 'open' && !timeUp()) await K.sleep(8);
  out.channel = channel.readyState;
  return out;
}

async function scan(code, SIDE_A, SIDE_B, HASH) {
  const t = performance.now(), until = t + 15000, out = {};
  const at = () => Math.round(performance.now() - t);
  const timeUp = () => performance.now() > until;
  const hash = Uint8Array.from(code.slice(0, HASH));
  const [x, y, p, q] = code.slice(HASH);
  const [address, port] = [`192.168.${x}.${y}`, p * 256 + q];
  const [mine, theirs] = [await K.creds(SIDE_B, hash), await K.creds(SIDE_A, hash)];
  const cert = await K.cert();
  const fp = await K.fpOf(cert);
  // A tells the bell from the ears by its port, the highest, so open a few ears to spare.
  const [earList, leaders] = await Promise.all([K.doors(K.EARS + 8, theirs, mine, false), K.doors(K.SPEAKERS + 1, theirs, mine, true)]);
  const bell = K.sorted(leaders).pop(), speakers = leaders;
  const ears = K.sorted(earList).filter(d => d.port < bell.port).slice(0, K.EARS);
  if (ears.length < K.EARS) return { failed: 'unlucky ports' };   // about 1 in 10,000: open more
  out.sockets = earList.length + leaders.length + 1;
  out.openMs = at();
  [...ears, bell].forEach(d => K.round(d, address, [port]));
  let ports = [];
  while (ports.length < K.EARS && !timeUp()) {
    await K.sleep(8);
    ports = [...await K.portsAt(bell.pc)].filter(x => x !== port).sort((a, b) => a - b);
  }
  if (ports.length !== K.EARS) return { ...out, failed: `${ports.length} ears found` };
  out.metMs = at();
  K.speak(speakers, address, ports, fp);
  let fpA;
  while (!(fpA = await K.hear(ears, new Set([port]))) && !timeUp()) await K.sleep(8);
  if (!fpA) return { ...out, failed: 'fingerprint not heard' };
  if (!(await K.sha(fpA)).slice(0, HASH).every((b, i) => b === hash[i])) return { ...out, failed: 'fingerprint does not match the code' };
  out.heardMs = at();
  const pc = window.B = new RTCPeerConnection({ certificates: [cert] });
  const opened = new Promise(r => { pc.ondatachannel = e => r(e.channel); });
  await pc.setRemoteDescription({ type: 'offer', sdp: K.offerSdp(theirs, fpA) });
  const answer = await pc.createAnswer();
  await pc.setLocalDescription({ type: 'answer', sdp: L.withDerivedCreds(answer.sdp, fp) });
  await pc.addIceCandidate({ candidate: `candidate:1 1 udp 2122260223 ${address} ${port} typ host`, sdpMid: '0', sdpMLineIndex: 0 });
  await Promise.race([opened, K.sleep(8000)]);
  out.totalMs = at();
  return out;
}

const quiet = (...a) => { try { execFileSync(a[0], a.slice(1), { stdio: 'pipe' }); } catch { /* not there */ } };

// Two network namespaces: separate network stacks joined by a cable, optionally dropping packets.
async function phones(loss, EARS, KNOCKS) {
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
    await page.evaluate(`${lib};window.L=L;(${common})(${EARS}, ${KNOCKS})`);
    out.push({ page, browser });
  }
  return { a: out[0], b: out[1], async close() { await Promise.all(out.map(o => o.browser.close())); children.forEach(c => c.kill()); quiet('ip', 'netns', 'del', 'p2pkA'); quiet('ip', 'netns', 'del', 'p2pkB'); } };
}

const only = arg('--loss'), shapes = (arg('--shapes') ?? '16x1,13x2,15x3,13x4').split(',').map(x => x.split('x').map(Number));
for (const [EARS, KNOCKS] of shapes) for (const [label, loss, slow] of [['clean', 0, 1], ['5% loss', 0.05, 1], ['5% loss, 6x slower', 0.05, 6]].filter(c => only === null || String(c[2] === 6 ? 'slow' : c[1]) === only)) {
  for (let r = 0; r < (slow > 1 ? Math.ceil(rounds / 3) : rounds); r++) {
    const p = await phones(loss, EARS, KNOCKS);
    try {
      for (const d of [p.a, p.b]) await d.page.emulateCPUThrottling(slow);
      const { code, readyMs } = await p.a.page.evaluate(show, SIDE_A, SIDE_B, HASH);
      const [a, b] = await Promise.all([p.a.page.evaluate(wait), p.b.page.evaluate(scan, code, SIDE_A, SIDE_B, HASH)]);
      console.log(`${EARS} ears, ${KNOCKS} knocks, ${label}: ${code.length}-byte code, ${a.channel === 'open' ? `connected ${b.totalMs} ms after the scan` : 'FAILED'} (A ready in ${readyMs} ms) A ${JSON.stringify(a)} B ${JSON.stringify(b)}`);
    } finally { await p.close(); }
  }
}
