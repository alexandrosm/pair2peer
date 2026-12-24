// Rolling names, start to finish: from the scan to an open connection.
//
//   npm run build && node lab/names/fast.mjs [doors] [aiming, ms] [times] [phone slowdown]
//
// While the person aims, Chrome rolls names, keeps those that spell a port, and opens two big sets
// of sockets. After the scan, at the same time:
//   - a stranger per kept name calls the port it spells, over and over. Firefox replaces its doors all
//     the time, so each kept name gets a new chance with each new door;
// The first match only has to say z: the big sets are the first two rolled names, so 15 bits each
// and a check, 47 sockets. Firefox then expects z at two waiting connections whose ports are in the
// code, and the big sets knock the long message (reply credentials, certificate) there. Firefox shows
// calls at once if it knew the name when they came, and seconds later if it didn't. (Here the script hands over what was heard in full; the
// coding is that of src/pairing/knock.js.)

import { firefox } from '../../test/browsers/node_modules/playwright-core/index.mjs';
import { startServer, launchBrowser, sleep } from '../../test/e2e/helpers.mjs';

const [DOORS = 500, AIM = 3000, TIMES = 10, SLOW = 1] = process.argv.slice(2).map(Number);
const lib = () => {
  const ABC = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  window.nameOf = port => { const v = port - 32768; return v < 0 ? 'none' : [18, 12, 6, 0].map(s => ABC[v >> s & 63]).join(''); };
  window.portOf = name => { let v = 0; for (const c of name) v = v * 64 + ABC.indexOf(c); return v < 32768 ? 32768 + v : null; };
  window.wait = ms => new Promise(r => setTimeout(r, ms));
  window.CODE = { ufrag: 'CODE', pwd: 'thePasswordInTheCode1234' };
  window.PWD = 'pair2peerKnocksAtThisDoor';
  window.creds = (s, u, p) => s.replace(/a=ice-ufrag:.*/g, `a=ice-ufrag:${u}`).replace(/a=ice-pwd:.*/g, `a=ice-pwd:${p}`);
  window.unbundled = s => s.replace(/^a=group:BUNDLE.*\r\n/m, '').replace(/^a=bundle-only\r\n/gm, '');
  window.bare = s => s.replace(/^a=(candidate|end-of-candidates).*\r\n/gm, '');
  window.sections = s => s.split(/^(?=m=)/m);
  window.nameIn = s => /a=ice-ufrag:(\S+)/.exec(s)[1];
  window.watch = pc => { pc.got = new Map(); pc.addEventListener('icecandidate', e => {
    const m = / 1 udp \d+ ([\d.]+) (\d+) typ host/i.exec(e.candidate?.candidate); if (m) { pc.got.set(e.candidate.sdpMLineIndex, +m[2]); pc.ip = m[1]; } }); return pc; };
  window.all = async (pc, n) => { for (const end = performance.now() + 6000; pc.got.size < n && performance.now() < end;) await wait(3); };
  window.add = (pc, n) => { window.codec ??= RTCRtpReceiver.getCapabilities('audio').codecs.filter(c => /pcmu/i.test(c.mimeType)).slice(0, 1);
    for (let i = 0; i < n; i++) pc.addTransceiver('audio', { direction: 'inactive' }).setCodecPreferences(codec); };
  // An answer to `sdp` made up here: section i is called `creds(i)` and lives at the ports `at(i)`.
  window.answer = (sdp, who, at = () => [], fp) => { const [head, ...ms] = sections(bare(unbundled(sdp)));
    return head + ms.map((m, i) => { const [u, p] = who(i); let s = creds(m, u, p).replace(/a=setup:.*/g, 'a=setup:active'); if (fp) s = s.replace(/a=fingerprint:.*/g, fp);
      return s + at(i).map(([ip, port]) => `a=candidate:1 1 udp 2122260223 ${ip} ${port} typ host\r\n`).join(''); }).join(''); };
};

const fox = async count => {
  const own = async () => { const pc = watch(new RTCPeerConnection()); pc.createDataChannel('x'); const o = await pc.createOffer(); await pc.setLocalDescription({ type: 'offer', sdp: creds(o.sdp, CODE.ufrag, CODE.pwd) }); await all(pc, 1); return pc; };
  window.N = await own(); window.S = [await own(), await own()];
  window.doors = new Set(); window.called = new Set(); window.running = true; window.busy = 0;
  const LIFE = 4800;   // without anyone to talk to, Firefox closes them after 5 s
  const certificates = [await RTCPeerConnection.generateCertificate({ name: 'ECDSA', namedCurve: 'P-256' })];
  const open = async () => {
    const pc = watch(new RTCPeerConnection({ certificates })); pc.createDataChannel('x');
    await pc.setLocalDescription({ type: 'offer', sdp: creds((await pc.createOffer()).sdp, CODE.ufrag, CODE.pwd) });
    await new Promise(r => { if (pc.got.size) r(); pc.addEventListener('icecandidate', () => pc.got.size && r()); });
    pc.oniceconnectionstatechange = () => pc.iceConnectionState === 'checking' && called.add(pc);   // someone who fits
    await pc.setRemoteDescription({ type: 'answer', sdp: answer(pc.localDescription.sdp, () => [nameOf(pc.got.get(0)), PWD]) });
    doors.add(pc); setTimeout(() => { if (called.has(pc)) return; doors.delete(pc); pc.close(); }, LIFE);
  };
  const EVERY = 50, perTick = count * EVERY / LIFE; let owed = 0;
  const timer = setInterval(async () => {
    if (!running) return clearInterval(timer);
    owed += perTick; const n = Math.floor(owed); owed -= n; const t = performance.now();
    await Promise.all(Array.from({ length: n }, open)); busy = busy * 0.9 + (performance.now() - t) * 0.1;
  }, EVERY);
  return { ip: N.ip, n: N.got.get(0), s: S.map(p => p.got.get(0)), fp: /a=fingerprint:.*/.exec(N.localDescription.sdp)[0] };
};
const heardAt = pcs => Promise.all(pcs.map(async pc => [...(await pc.getStats()).values()].filter(v => v.type === 'remote-candidate' && v.candidateType === 'prflx').map(v => v.port))).then(a => a.flat());

const BIG = 2, EACH = 168, SMALL = 47;   // z is two names that spell ports, so 15 bits each, and 8 to check
const aim = async ([BIG, EACH]) => {
  window.main = watch(new RTCPeerConnection()); window.bigs = [];
  window.kept = []; window.rolls = 0; window.rolling = true; window.onKept = null;
  for (let i = 0; i < 6; i++) (async () => { let pc = null;
    while (rolling) {
      if (!pc) { pc = watch(new RTCPeerConnection({ bundlePolicy: 'max-compat' })); pc.createDataChannel('x'); }
      const offer = await pc.createOffer(); const i = offer.sdp.indexOf('a=ice-ufrag:') + 12; const name = offer.sdp.slice(i, i + 4), port = portOf(name); rolls++;
      if (port === null) continue;
      const mine = pc; pc = null;
      await mine.setLocalDescription(offer);
      if (bigs.length < BIG) {   // the first ones become the big sets
        bigs.push(mine); mine.name = name; add(mine, EACH - 1);
        await mine.setLocalDescription(await mine.createOffer()); await all(mine, EACH);
        mine.done = true; if (bigs.length === BIG && bigs.every(b => b.done)) window.opened = true;
      } else { const k = { pc: mine, port }; kept.push(k); onKept?.(k); }
    } })();
};
const scan = async (code, limit, [EACH, SMALL]) => {
  const t = performance.now(), at = () => Math.round(performance.now() - t); const fp = code.fp; const to = p => [[code.ip, p]]; const who = () => [CODE.ufrag, CODE.pwd];
  main.ondatachannel = e => { e.channel.onopen = () => { window.openAt = at(); }; if (e.channel.readyState === 'open') window.openAt = at(); };
  await main.setRemoteDescription({ type: 'offer', sdp: bare(code.offer) }); await main.setLocalDescription(await main.createAnswer());
  const names = kept.length;
  const hits = []; let wake = () => {}; const probes = [];
  const probe = async k => { const pc = new RTCPeerConnection(); probes.push(pc); pc.createDataChannel('x'); await pc.setLocalDescription(await pc.createOffer());
    pc.oniceconnectionstatechange = () => { if (/connected|completed/.test(pc.iceConnectionState)) { hits.push(k); wake(); } };
    await pc.setRemoteDescription({ type: 'answer', sdp: answer(pc.localDescription.sdp, who, () => to(k.port), fp) }); };
  onKept = probe; kept.forEach(probe);
  const some = (pc, n) => { const b = Array.from({ length: n }, () => Math.random() < 0.5); b[1] = true; return b; };
  let hit = null, small, found, tries = 0;
  while (!hit && at() < limit) {   // a door may close just as we find it: then on to the next
    if (!hits.length) await Promise.race([new Promise(r => { wake = r; }), wait(200)]);
    const k = hits.shift(); if (!k) continue;
    found = at(); tries++;
    add(k.pc, SMALL - 1); await k.pc.setLocalDescription(await k.pc.createOffer()); await all(k.pc, SMALL);
    small = some(k.pc, SMALL);
    await k.pc.setRemoteDescription({ type: 'answer', sdp: answer(k.pc.localDescription.sdp, who, i => (small[i] ? to(k.port) : []), fp) });
    for (const end = at() + 400; !hit && at() < end;) {   // was any call answered?
      if ([...(await k.pc.getStats()).values()].some(v => v.type === 'candidate-pair' && v.responsesReceived > 0)) hit = k; else await wait(20);
    }
  }
  rolling = false; for (const p of probes) p.close();
  if (!hit) return { names, all: kept.length, rolls, found: null };
  const said = at(); const sets = bigs.map(b => some(b, EACH));
  window.go = async () => {   // Firefox knows the names by now
    await Promise.all(bigs.map((b, j) => b.setRemoteDescription({ type: 'answer', sdp: answer(b.localDescription.sdp, who, i => (sets[j][i] ? to(code.s[j]) : []), fp) })));
    window.knocked = at(); await wait(150);
    main.addIceCandidate({ candidate: `candidate:1 1 udp 2122260223 ${code.ip} ${code.n} typ host`, sdpMid: '0' });
  };
  setTimeout(go, 200);
  await all(main, 1);
  return { names, all: kept.length, rolls, tries, found, said, t0: performance.timeOrigin + t, small: small.map((b, i) => b && hit.pc.got.get(i)).filter(Boolean),
    big: bigs.map((b, j) => sets[j].map((c, i) => c && b.got.get(i)).filter(Boolean)), z: bigs.map(b => b.name), reply: main.localDescription.sdp };
};

const server = await startServer();
const F = await firefox.launch({ firefoxUserPrefs: { 'media.navigator.streams.fake': true, 'media.navigator.permission.disabled': true, 'media.peerconnection.ice.obfuscate_host_addresses': false } });
const C = await launchBrowser(['--force-fieldtrials=WebRTC-NoSdpMangleUfrag/Enabled/']);
const totals = [];
let stage, page, other;
const once = async () => {
  stage = 'opening Firefox'; const x = page = await F.newPage(); await x.goto(server.url + 'icons/'); await x.evaluate(lib); await x.evaluate(`window.heardAt = ${heardAt}`);
  const code = await x.evaluate(fox, DOORS); code.offer = await x.evaluate(() => N.localDescription.sdp);
  stage = 'aiming'; const y = other = await C.newPage(); await y.goto(server.url + '?flags=none'); if (SLOW > 1) await y.emulateCPUThrottling(SLOW);
  await y.evaluate(() => navigator.mediaDevices.getUserMedia({ video: true }).then(() => 1)); await y.evaluate(lib);
  y.evaluate(aim, [BIG, EACH]).catch(() => {}); await sleep(Math.max(AIM, 200)); stage = 'opening the big sets'; await y.waitForFunction(() => window.opened, { timeout: 20000 }); stage = 'after the scan';
  const before = await x.evaluate(() => `${doors.size} doors, ${Math.round(busy)} ms in every 50`);
  const r = await y.evaluate(scan, code, 20000, [EACH, SMALL]).catch(e => ({ error: e.message }));
  let line = `${before} | ${r.error ?? `${r.names} names at the scan`}`;
  if (r.found === null) { totals.push(Infinity); line += `, no match in 20 s (${r.all} names)`; }
  else if (!r.error) {
    const now = () => Math.round(Date.now() - r.t0);
    const until = async (f, ms) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(10)) if (await f()) return now(); return null; };
    if (process.env.V) console.log(JSON.stringify({ ...r, reply: 0, big: r.big.map(b => b.length), small: r.small.length }), before);
    let got1 = 0, got2 = 0; const track = [];
    const heard1 = await until(async () => { const h = new Set(await x.evaluate(() => heardAt([...called]))); got1 = r.small.filter(p => h.has(p)).length; if (track.at(-1)?.[1] !== got1) track.push([now(), got1]); return got1 === r.small.length; }, 3000);
    if (!heard1) console.log('   z incomplete:', JSON.stringify(track), 'of', r.small.length, await x.evaluate(() => [...called].map(p => p.iceConnectionState + ' ' + p.connectionState).join(', ')), await y.evaluate(() => { const h = kept.find(k => k.pc.getTransceivers().length > 5)?.pc; return h && h.iceConnectionState; }));
    await x.evaluate(async z => { running = false; for (const pc of doors) pc.close(); await Promise.all(S.map((pc, i) => pc.setRemoteDescription({ type: 'answer', sdp: answer(pc.localDescription.sdp, () => [z[i], PWD]) }))); }, r.z);
    if (process.env.V) console.log('heard z', heard1);
    const heard2 = heard1 && await until(async () => { const h = new Set(await x.evaluate(() => heardAt(S))); got2 = r.big.map(b => b.filter(p => h.has(p)).length + '/' + b.length).join(' '); if (track.at(-1)?.[1] !== got2) track.push([now(), got2]); return r.big.flat().every(p => h.has(p)); }, 6000);
    if (heard1 && !heard2) console.log('   message incomplete:', JSON.stringify(track));
    if (heard2) await x.evaluate(async sdp => { for (const pc of S) pc.close(); await N.setRemoteDescription({ type: 'answer', sdp: sdp.replace(/^a=(candidate|end-of).*\r\n/gm, '') }); }, r.reply);
    const open = heard2 && await until(() => y.evaluate(() => window.openAt), 5000);
    totals.push(open || Infinity);
    line += `, match at ${r.found} ms (${r.all} names${r.tries > 1 ? `, try ${r.tries}` : ''}), said z at ${r.said}, heard ${heard1}, message ${heard2}, CONNECTED ${open} ms`;
  }
  return line;
};
for (let i = 0; i < TIMES; i++) {
  const n = totals.length;
  const line = await Promise.race([once().catch(e => `stopped while ${stage}: ${e.message.slice(0, 120)}`), sleep(60000).then(() => `stuck while ${stage}`)]);
  if (totals.length === n) totals.push(Infinity);
  console.log(line);
  for (const p of [page, other]) await Promise.race([p?.close().catch(() => {}), sleep(3000)]);
}
totals.sort((a, b) => a - b); const under = ms => totals.filter(t => t < ms).length;
console.log(`doors ${DOORS}, aiming ${AIM} ms: median ${totals[totals.length >> 1]} ms; of ${TIMES}, ${under(1000)} under 1 s, ${under(2000)} under 2 s, ${under(3000)} under 3 s, ${under(5000)} under 5 s, ${under(1e9)} at all`);
await F.close(); await C.close(); await server.close(); process.exit();
