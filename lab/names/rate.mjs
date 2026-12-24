// How many names a second can Chrome make?   node lab/names/rate.mjs
import { startServer, launchBrowser } from '../../test/e2e/helpers.mjs';
const s = await startServer();
const c = await launchBrowser(['--force-fieldtrials=WebRTC-NoSdpMangleUfrag/Enabled/']);
const ways = {
  'data channel': { data: 1 }, 'data channel, 2 at once': { data: 1, par: 2 }, 'data channel, 32 at once': { data: 1, par: 32 },
  'data channel, shared RSA-free certificate': { data: 1, cert: 1 }, 'audio, one codec': { audio: 1 }, 'audio, one codec, one certificate': { audio: 1, cert: 1 },
  'a frame of its own process': { data: 1, frames: 1 }, 'two frames': { data: 1, frames: 2 }, 'page and one frame': { data: 1, frames: 1, also: 1 },
};
const roller = async (o, ms) => {
  const codec = RTCRtpReceiver.getCapabilities('audio').codecs.filter(c => /pcmu/i.test(c.mimeType)).slice(0, 1);
  const certificates = o.cert ? [await RTCPeerConnection.generateCertificate({ name: 'ECDSA', namedCurve: 'P-256' })] : undefined;
  const t = performance.now(); let n = 0; const seen = new Set();
  await Promise.all(Array.from({ length: o.par ?? 8 }, async () => {
    const pc = new RTCPeerConnection({ certificates });
    if (o.audio) pc.addTransceiver('audio', { direction: 'inactive' }).setCodecPreferences(codec); else pc.createDataChannel('x');
    while (performance.now() - t < ms) { const { sdp } = await pc.createOffer(); const i = sdp.indexOf('a=ice-ufrag:'); seen.add(sdp.slice(i + 12, i + 16)); n++; }
    pc.close();
  }));
  return Math.round(seen.size / (performance.now() - t) * 1000);
};
for (const [label, o] of Object.entries(ways)) {
  const p = await c.newPage(); await p.goto(s.url + '?flags=none');
  const r = await p.evaluate(async (o, src) => {
    const roller = eval(`(${src})`); const jobs = [];
    for (let i = 0; i < (o.frames ?? 0); i++) jobs.push(new Promise(res => {
      const f = document.createElement('iframe'); f.sandbox = 'allow-scripts'; f.srcdoc = `<script>(${src})(${JSON.stringify(o)},2500).then(n=>parent.postMessage({f:${i},n},'*'))<\/script>`;
      addEventListener('message', e => e.data.f === i && res(e.data.n)); document.body.append(f); }));
    if (!o.frames || o.also) jobs.push(roller(o, 2500));
    return Promise.race([Promise.all(jobs), new Promise(r => setTimeout(() => r('blocked'), 9000))]);
  }, o, roller.toString()).catch(e => e.message.slice(0, 100));
  console.log(label.padEnd(44), Array.isArray(r) ? `${r.reduce((a, b) => a + b)} names/s ${r.length > 1 ? r : ''}` : r); await p.close();
}
await c.close(); await s.close(); process.exit();
