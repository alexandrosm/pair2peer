// When does Firefox tell of callers it learns to expect only after they have called? It depends on who leads.
//
//   npm run build && node lab/names/leads.mjs [sockets] [ms before it learns the name] [follows|leads] [even|odd]
//
// Chrome can't choose its name here. `follows`: its connection has first answered an offer that the page made up. `leads`:
// it has made the first offer itself, like Firefox. `even`: whether an even number of its sockets call. TIMES=8
import { firefox } from '../../test/browsers/node_modules/playwright-core/index.mjs';
import { startServer, launchBrowser, sleep } from '../../test/e2e/helpers.mjs';
const s = await startServer();
const F = await firefox.launch({ firefoxUserPrefs: { 'media.navigator.streams.fake': true, 'media.navigator.permission.disabled': true, 'media.peerconnection.ice.obfuscate_host_addresses': false } });
const C = await launchBrowser(['--force-fieldtrials=WebRTC-NoSdpMangleUfrag/Enabled/']);
const lib = () => {
  window.wait = ms => new Promise(r => setTimeout(r, ms));
  window.bare = t => t.replace(/^a=(candidate|end-of-candidates).*\r\n/gm, '');
  window.unbundled = s => s.replace(/^a=group:BUNDLE.*\r\n/m, '').replace(/^a=bundle-only\r\n/gm, '');
  window.f = (t, k) => new RegExp(`^a=${k}:(.*)$`, 'm').exec(t)[1].trim();
  window.host = t => [...t.matchAll(/^a=candidate:\S+ 1 udp \d+ ([\d.]+) (\d+) typ host/gim)].map(m => [m[1], +m[2]]);
  window.gathered = async pc => { for (const end = performance.now() + 6000; performance.now() < end; await wait(5)) if (pc.localDescription.sdp.split(/^m=/m).slice(1).every(m => host('m=' + m).length)) return; };
  window.codec = () => RTCRtpReceiver.getCapabilities('audio').codecs.filter(c => /pcmu/i.test(c.mimeType)).slice(0, 1);
  window.madeUp = (type, { ufrag, pwd, fp, setup }) => ({ type, sdp: ['v=0', 'o=- 1 2 IN IP4 127.0.0.1', 's=-', 't=0 0', 'm=application 9 UDP/DTLS/SCTP webrtc-datachannel', 'c=IN IP4 0.0.0.0', `a=ice-ufrag:${ufrag}`, `a=ice-pwd:${pwd}`, 'a=ice-options:trickle', `a=fingerprint:${fp}`, `a=setup:${setup}`, 'a=mid:0', 'a=sctp-port:5000', 'a=max-message-size:262144', ''].join('\r\n') });
  // our own description turned into what the other side would answer; at(i): [ip, port] or null
  window.theirs = (own, { ufrag, pwd, fp }, at) => { const [head, ...ms] = bare(unbundled(own)).split(/^(?=m=)/m);
    return { type: 'answer', sdp: head + ms.map((m, i) => m.replace(/a=ice-ufrag:.*/, `a=ice-ufrag:${ufrag}`).replace(/a=ice-pwd:.*/, `a=ice-pwd:${pwd}`).replace(/a=fingerprint:.*/, `a=fingerprint:${fp}`).replace(/a=setup:.*/, 'a=setup:active') + (at(i) ? `a=candidate:1 1 udp 2122260223 ${at(i)[0]} ${at(i)[1]} typ host\r\n` : '')).join('') }; };
};
const PWD = 'pair2peerKnocksAtThisDoor';
const open = async (b, path) => { const p = await b.newPage(); await p.goto(s.url + path); await p.evaluate(lib); return p; };
const N = Number(process.argv[2]) || 40;       // sockets
const EARLY = Number(process.argv[3] ?? 500);  // how long before Firefox learns the name
const FOLLOW = process.argv[4] !== 'leads';    // role
const EVEN = process.argv[5] === 'even';
const rows = [];
for (let i = 0; i < (Number(process.env.TIMES) || 8); i++) {
  const x = await open(F, 'icons/'), y = await open(C, '?flags=none');
  await y.evaluate(() => navigator.mediaDevices.getUserMedia({ video: true }).then(() => 1));
  const shown = await x.evaluate(async () => { window.S = new RTCPeerConnection(); S.createDataChannel('x'); await S.setLocalDescription(await S.createOffer()); await wait(250); const t = S.localDescription.sdp; return { ufrag: f(t, 'ice-ufrag'), pwd: f(t, 'ice-pwd'), fp: f(t, 'fingerprint'), at: host(t)[0] }; });
  const set = await y.evaluate(async ({ N, FOLLOW }) => {
    const t0 = performance.now();
    const pc = window.B = new RTCPeerConnection({ bundlePolicy: 'max-compat' });
    const fake = { ufrag: 'fake', pwd: 'fakefakefakefakefakefake', fp: 'sha-256 ' + Array(32).fill('AA').join(':') };
    let rolled = 0, first = null;
    if (FOLLOW) {
      await pc.setRemoteDescription(madeUp('offer', { ...fake, setup: 'actpass' }));
      const names = new Set(); let a; for (; rolled < 20; rolled++) { a = await pc.createAnswer(); names.add(f(a.sdp, 'ice-ufrag')); }
      await pc.setLocalDescription(a); first = f(a.sdp, 'ice-ufrag'); window.distinct = names.size;
    } else pc.createDataChannel('x');
    for (let i = 1; i < N; i++) pc.addTransceiver('audio', { direction: 'inactive' }).setCodecPreferences(codec());
    const o = await pc.createOffer(); await pc.setLocalDescription(o); await gathered(pc);
    const sdp = pc.localDescription.sdp; const names = [...sdp.matchAll(/^a=ice-ufrag:(\S+)/gm)].map(m => m[1]);
    window.ports = sdp.split(/^m=/m).slice(1).map(m => host('m=' + m)[0]?.[1]);
    return { first, name: names[0], same: new Set(names).size === 1, sections: names.length, ports: new Set(ports).size, distinct: window.distinct, ms: Math.round(performance.now() - t0), role: pc.getTransceivers()[0]?.sender.transport?.iceTransport?.role ?? pc.sctp?.transport?.iceTransport?.role };
  }, { N, FOLLOW });
  const called = await y.evaluate(async ({ o, EVEN }) => {
    const t = performance.now(); const calls = ports.map((_, i) => i % 3 !== 2); if ((calls.filter(Boolean).length % 2 === 0) !== EVEN) calls[calls.length - 1] = !calls[calls.length - 1];
    await B.setRemoteDescription(theirs(B.localDescription.sdp, o, i => (calls[i] ? o.at : null)));
    return { ports: ports.filter((_, i) => calls[i]), ms: Math.round(performance.now() - t) };
  }, { o: shown, EVEN });
  await sleep(Math.max(0, EARLY));
  const answered = await y.evaluate(async () => { const st = [...(await B.getStats()).values()]; const pairs = st.filter(v => v.type === 'candidate-pair'); return `${pairs.filter(p => p.responsesReceived > 0).length}/${pairs.length} role ${[...new Set(st.filter(v => v.type === 'transport').map(v => v.iceRole))]}`; });
  const heard = await x.evaluate(async ({ name, PWD, ports }) => {
    const t = performance.now(); const o = S.localDescription.sdp;
    await S.setRemoteDescription(theirs(o, { ufrag: name, pwd: PWD, fp: f(o, 'fingerprint') }, () => null));
    const srd = Math.round(performance.now() - t); const track = []; let last = -1;
    while (performance.now() - t < 5000) {
      const list = new Set([...(await S.getStats()).values()].filter(v => v.type === 'remote-candidate').map(v => v.port)); const n = ports.filter(p => list.has(p)).length;
      if (n !== last) { track.push(`${n}@${Math.round(performance.now() - t)}`); last = n; } if (n === ports.length) break; await wait(5);
    }
    return { srd, track: track.join(' '), all: last === ports.length ? Math.round(performance.now() - t) : null };
  }, { name: set.name, PWD, ports: called.ports });
  rows.push(heard.all);
  console.log(JSON.stringify(set), `| ${called.ports.length} call, set in ${called.ms} ms, answered ${answered} | name set in ${heard.srd} ms, heard ${heard.track}`);
  await x.close(); await y.close();
}
rows.sort((a, b) => (a ?? 1e9) - (b ?? 1e9)); console.log(`N=${N}, ${EARLY} ms before the name, ${FOLLOW ? 'follows' : 'leads'}${FOLLOW ? '' : EVEN ? ', even' : ', odd'}: heard all after`, rows.join(', '));
await F.close(); await C.close(); await s.close(); process.exit();
