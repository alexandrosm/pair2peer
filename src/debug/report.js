// The browser report (?test): what pair2peer needs from this browser, checked on this device and
// written up as plain text to copy or share. Each section answers a question on the roadmap: can
// it pair, can it recognise a device it has met, how fast could it find the hub, can it remember a pairing,
// which permissions apply, and which camera and feedback features it has.
//
// Everything runs on the device: connections to itself, and checks sent to ports on its own address
// that nothing listens on. Only a few packets to addresses where nobody is, a question to hubs, and the optional hub search go
// out to the local network. And it asks the servers on the internet that pairing may take, unless that is switched off.

import { VERSION, COMMIT } from '../build-info.js';
import { runSelfTest } from './selftest.js';
import { PairingSession, makeCertificate, waitForGathering } from '../pairing/session.js';
import { canDerive } from '../pairing/identity.js';
import { goesQuiet } from '../pairing/knock.js';
import { findNearby } from '../pairing/nearby.js';
import { counted, roomFor } from '../pairing/room.js';
import { deriveCreds, bytesToFp, parseSDP } from '../codec/sdp-codec-v3.js';
import { describeFlags } from '../flags.js';
import { findHub, searchOrder, LAB_HUB_FINGERPRINT, LAB_HUB_PORT } from '../net/find-hub.js';
import { askAll, canMail } from '../net/mail.js';
import { hostOf, lookFromOutside, relayInWords, tryRelay } from '../net/relay.js';
import { aboutDevice, answers, describeDevice, homeNetworks, near, needsNearbyDevices, sendsVia, tryNetwork } from '../net/trouble.js';
import { PARTS, partsHere } from '../parts/catalogue.js';
import { findLight } from '../parts/drivers.js';

const MARK = { ok: ' ok ', no: ' no ', fail: 'FAIL', info: '    ' };
const fmt = (mark, name, detail) => `  ${MARK[mark]}  ${name}${detail ? `: ${detail}` : ''}`;
const errName = err => err?.name && err.name !== 'Error' ? `${err.name}${err.message ? `: ${err.message}` : ''}` : (err?.message || String(err));
const yes = v => (v ? 'yes' : 'no');
const ifaces = n => `${n} interface${n === 1 ? '' : 's'}`;
const rowName = name => { const n = name.replace(/^Recognising:\s*/, ''); return n[0].toUpperCase() + n.slice(1); };

function withTimeout(promise, ms, what) {
  let timer;
  const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${what} within ${ms / 1000} s`)), ms); });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

async function permission(name) {
  try { return (await navigator.permissions.query({ name })).state; } catch { return 'not supported'; }
}

// Two connections on this page, connected to each other with trickled candidates.
async function selfConnect(config = {}, timeoutMs = 10000) {
  const a = counted(new RTCPeerConnection(config));
  const b = counted(new RTCPeerConnection());
  try {
    const channel = a.createDataChannel('report');
    const got = new Promise(resolve => { b.ondatachannel = e => { e.channel.onmessage = m => resolve(m.data); }; });
    channel.onopen = () => channel.send('ping');
    a.onicecandidate = e => { if (e.candidate) b.addIceCandidate(e.candidate).catch(() => {}); };
    b.onicecandidate = e => { if (e.candidate) a.addIceCandidate(e.candidate).catch(() => {}); };
    await a.setLocalDescription(await a.createOffer());
    await b.setRemoteDescription(a.localDescription);
    await b.setLocalDescription(await b.createAnswer());
    await a.setRemoteDescription(b.localDescription);
    if ((await withTimeout(got, timeoutMs, 'no connection')) !== 'ping') throw new Error('wrong data received');
    return a.localDescription.sdp;
  } finally {
    a.close();
    b.close();
  }
}

const sdpFingerprint = sdp => /a=fingerprint:\S+ (\S+)/.exec(sdp)?.[1]?.toUpperCase() ?? null;

// How often this browser sends connectivity checks, which sets how long a hub search takes. One
// connection to itself is timed twice: once plainly, once with `silent` extra candidates ranked
// first that point at ports on its own address where nothing listens. The other side gets no
// candidates of ours, so it can only answer our checks, never jump the queue with its own. Nothing
// waits for ICE gathering to finish (without camera permission it can take seconds): the first host
// candidate of the answering side is all this needs.
function firstHostCandidate(pc, timeoutMs) {
  const match = text => /candidate:\S+ 1 udp \d+ (\S+) (\d+) typ host/i.exec(text || '');
  const inSdp = (pc.localDescription?.sdp || '').split('\r\n').map(match).find(Boolean);
  if (inSdp) return Promise.resolve(inSdp);
  return new Promise((resolve, reject) => {
    const done = (fn, value) => { clearTimeout(timer); pc.removeEventListener('icecandidate', on); fn(value); };
    const on = e => { const m = match(e.candidate?.candidate); if (m) done(resolve, m); };
    const timer = setTimeout(() => done(reject, new Error('no host candidate to measure against')), timeoutMs);
    pc.addEventListener('icecandidate', on);
  });
}

async function connectWithSilent(silent, timeoutMs = 20000) {
  const a = counted(new RTCPeerConnection());
  const b = counted(new RTCPeerConnection());
  try {
    a.createDataChannel('pacing');
    await a.setLocalDescription(await a.createOffer());
    const offer = a.localDescription.sdp.split('\r\n').filter(l => !l.startsWith('a=candidate:')).join('\r\n');
    await b.setRemoteDescription({ type: 'offer', sdp: offer });
    await b.setLocalDescription(await b.createAnswer());
    const [, address, port] = await firstHostCandidate(b, 5000);
    // Ports 20000+ are below every common ephemeral range, so nothing should be listening there.
    const prio = j => 126 * 2 ** 24 + ((65535 - j) << 8) + 255;
    const candidates = [
      ...Array.from({ length: silent }, (_, j) => `a=candidate:s${j} 1 udp ${prio(j)} ${address} ${20000 + j} typ host`),
      `a=candidate:r0 1 udp ${prio(silent)} ${address} ${port} typ host`,
    ];
    const answer = b.localDescription.sdp.split('\r\n').filter(l => l && !l.startsWith('a=candidate:') && l !== 'a=end-of-candidates');
    const t0 = performance.now();
    const connected = new Promise(resolve => a.addEventListener('iceconnectionstatechange', () => {
      if (a.iceConnectionState === 'connected' || a.iceConnectionState === 'completed') resolve();
    }));
    await a.setRemoteDescription({ type: 'answer', sdp: [...answer, ...candidates].join('\r\n') + '\r\n' });
    await withTimeout(connected, timeoutMs, 'no connection');
    const ms = performance.now() - t0;
    const hosts = [...(await a.getStats()).values()].filter(s => s.type === 'local-candidate' && /udp/i.test(s.protocol || '') && s.candidateType === 'host');
    return { ms, interfaces: hosts.length, hidden: hosts.length > 0 && hosts.every(h => !h.address || /\.local$/i.test(h.address)) };
  } finally {
    a.close();
    b.close();
  }
}

export async function measurePacing(silent = 16) {
  const base = await connectWithSilent(0);
  const loaded = await connectWithSilent(silent);
  const perCheck = (loaded.ms - base.ms) / silent;
  return { perCheck, measured: perCheck >= 5, interfaces: loaded.interfaces, hidden: loaded.hidden };
}

function connectionLimit(max) {
  const pcs = [];
  try {
    for (let i = 0; i < max; i++) pcs.push(counted(new RTCPeerConnection()));
    return { opened: max, error: null };
  } catch (err) {
    return { opened: pcs.length, error: err?.name || String(err) };
  } finally {
    for (const pc of pcs) pc.close();
  }
}

async function ownAddresses() {
  const pc = counted(new RTCPeerConnection());
  try {
    pc.createDataChannel('report');
    await pc.setLocalDescription(await pc.createOffer());
    await waitForGathering(pc);
    return [...new Set(parseSDP(pc.localDescription.sdp).cands.filter(c => c.kind === 'host').map(c => c.addr))];
  } finally {
    pc.close();
  }
}

// Two sessions on this page, one scan: the reply has to arrive in the ports of the checks (knock.js).
async function knockCheck(certificates) {
  const sessions = [];
  try {
    for (const [i, certificate] of certificates.entries()) sessions.push(new PairingSession({ certificate, useDerivedCreds: false, knock: true,
      scanning: i === 1 }));   // sockets for one of them: Safari's engine stalls with twice as many on a page
    const [a, b] = sessions;
    const open = Promise.all(sessions.map(opens));
    await Promise.all([a.start(), b.start()]);
    const t0 = performance.now();
    const { result } = await b.accept(a.code);
    if (result !== 'answered') return ['no', `the code was not accepted (${result})`];
    await withTimeout(open, 20000, 'no connection');
    return ['ok', `connected in ${((performance.now() - t0) / 1000).toFixed(1)} s, including opening the sockets`, { place: a.place, fps: sessions.map(s => s.fingerprint) }];
  } catch (err) {
    return ['no', errName(err)];
  } finally {
    for (const s of sessions) s.close();
  }
}
const opens = session => new Promise(resolve => session.addEventListener('open', resolve, { once: true }));

// The same two as above, now that they know each other: one waits, the other one calls.
async function meetCheck(certificates, { place, fps }) {
  if (!place) return ['info', goesQuiet() ? 'not in this version of Safari\'s engine: calling would make it deaf' : 'not here: this browser hides its address or makes up its own connection names'];
  if (!place.ports) return ['info', 'this browser finds the other device if that one uses Chrome; it can\'t be found itself'];
  const [from] = place.at;
  const friends = [{ fp: fps[1], places: [] }, { fp: fps[0], places: [{ from, at: from, ports: place.ports }] }];
  const sessions = certificates.map((certificate, i) => new PairingSession({ certificate, friends: () => [friends[i]], scanning: i === 0 }));
  try {
    const open = Promise.all(sessions.map(opens));
    await sessions[0].start();
    await new Promise(r => setTimeout(r, 1500));   // for its sockets to open
    const t0 = performance.now();
    await sessions[1].start();
    await withTimeout(open, 8000, 'not found');
    return ['ok', `found among ${place.ports[1] - place.ports[0] + 1} ports, and connected, in ${((performance.now() - t0) / 1000).toFixed(1)} s`];
  } catch (err) {
    return ['no', errName(err)];
  } finally {
    for (const s of sessions) s.close();
  }
}

const idb = request => new Promise((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

// Remembering a pairing needs this device's certificate to survive in storage, private key included.
async function certificateCheck() {
  const asked = 365;
  const cert = await RTCPeerConnection.generateCertificate({ name: 'ECDSA', namedCurve: 'P-256', expires: asked * 864e5 });
  const days = Math.round((cert.expires - Date.now()) / 864e5);
  const valid = `valid for ${days} days (asked for ${asked})`;
  if (!globalThis.indexedDB) return ['no', `no IndexedDB; a new certificate is ${valid}`];
  const name = 'pair2peer-browser-report';
  let restored;
  try {
    const open = indexedDB.open(name, 1);
    open.onupgradeneeded = () => open.result.createObjectStore('certs');
    const db = await idb(open);
    try {
      await idb(db.transaction('certs', 'readwrite').objectStore('certs').put(cert, 'test'));
      restored = await idb(db.transaction('certs').objectStore('certs').get('test'));
    } finally {
      db.close();
    }
  } catch (err) {
    return ['no', `can't be stored (${errName(err)}), so a reload would forget every pairing`];
  } finally {
    indexedDB.deleteDatabase(name);
  }
  if (!(restored instanceof RTCCertificate)) return ['no', 'came back from storage as something other than a certificate'];
  const original = counted(new RTCPeerConnection({ certificates: [cert] }));
  original.createDataChannel('fp');
  const fp = sdpFingerprint((await original.createOffer()).sdp);
  original.close();
  const usedFp = sdpFingerprint(await selfConnect({ certificates: [restored] }));   // proves the private key came back
  if (!fp || usedFp !== fp) return ['fail', 'the restored certificate connected with a different fingerprint'];
  return ['ok', `stored, read back and connected with it; ${valid}`];
}

function header(flags, device) {
  const now = new Date().toISOString().slice(0, 16).replace('T', ' ');
  return [
    'pair2peer browser report',
    `${VERSION} (${COMMIT}) · ${now} UTC · experiments: ${describeFlags(flags) || 'none'}`,
    describeDevice(device) || 'unknown device',
    navigator.userAgent,
    `${screen.width}×${screen.height} @${devicePixelRatio}x · ${navigator.language} · ${location.origin}${location.pathname}`,
  ];
}

const SECTIONS = 9;            // how many checks there are, for the progress bar. One more if we may use the internet
const MEETING = 240;           // connections that two devices need to find each other again
const SECTION_MS = 45000;
const ASK_MS = 5000;           // for a question the browser should answer at once

/**
 * `onProgress(text, step, { done, total, until })`: `until` is when this check is given up, in performance.now() time.
 * `missed`: the addresses of a device that we couldn't reach. `relay`: the one we use, if any. `outside`: may we ask servers on the
 * internet, too?
 */
export async function runReport({ flags = new Set(), missed = [], relay = null, outside = false, onProgress = () => {} } = {}) {
  const device = await aboutDevice();
  const lines = header(flags, device);
  const facts = {};
  let failures = 0;
  let current = '';
  const progress = { done: 0, total: SECTIONS + Number(outside || !!relay), until: 0 };
  const add = (mark, name, detail) => {
    if (mark === 'fail') failures++;
    lines.push(fmt(mark, name, detail));
    onProgress(lines.join('\n'), current, progress);
  };
  // No check may hold up the rest: some browsers never answer some questions.
  const section = async (title, fn, ms = SECTION_MS) => {
    current = title.toLowerCase();
    lines.push('', title);
    progress.until = performance.now() + ms;
    onProgress(lines.join('\n'), current, progress);
    let over = false;
    const here = (...args) => { if (!over) add(...args); };
    try { await withTimeout(fn(here), ms, 'no answer'); } catch (err) { add('fail', 'stopped', errName(err)); }
    over = true;
    progress.done++;
    onProgress(lines.join('\n'), current, progress);
  };

  const isCompact = r => r.name === 'Denser code on screen';
  await section('Pairing', async add => {
    const { results } = await runSelfTest();
    const required = results.filter(r => !r.optional);
    for (const r of required) add(r.ok ? 'ok' : 'fail', r.name, r.detail);
    for (const r of results.filter(isCompact)) add(r.ok ? 'ok' : 'no', r.name, r.detail);
    facts.pairing = required.length === 3 && required.every(r => r.ok);
    facts.recogniseRows = results.filter(r => r.optional && !isCompact(r));
  });

  await section('Recognising a remembered device', async add => {
    const rows = facts.recogniseRows || [];
    for (const r of rows) add(r.ok ? 'ok' : 'no', rowName(r.name), r.detail);
    facts.recognise = rows.length > 0 && rows.every(r => r.ok);
    add('info', 'Used by this browser', canDerive() ? 'yes' : 'not yet: this result decides');
  });

  await section('Permissions', async add => {
    facts.cameraBefore = await permission('camera');
    add('info', 'Secure context', yes(globalThis.isSecureContext));
    add('info', 'crypto.subtle', yes(globalThis.crypto?.subtle));
    add('info', 'Local network permission', await permission('local-network'));
    add('info', 'Camera permission', facts.cameraBefore);
    add('info', 'Home-screen app', yes(matchMedia('(display-mode: standalone)').matches || navigator.standalone === true));
  });

  await section('Finding the hub', async add => {
    const already = facts.cameraBefore === 'granted';
    const p = await measurePacing();
    facts.pacing = p;
    add('info', already ? 'Check pacing (camera already allowed)' : 'Check pacing without camera permission',
      p.measured ? `one check every ${Math.round(p.perCheck)} ms; ${ifaces(p.interfaces)}${p.hidden ? ', addresses hidden' : ''}`
        : `couldn't measure (${ifaces(p.interfaces)}${p.hidden ? ', addresses hidden' : ''})`);
    await roomFor(100);
    const c = connectionLimit(100);
    facts.connections = c;
    add(c.error ? 'no' : 'ok', 'Connections a page can open', c.error ? `stopped at ${c.opened} (${c.error})` : 'at least 100');
  });

  await section('Camera', async add => {
    if (!navigator.mediaDevices?.getUserMedia) { add('no', 'Camera', 'not available on this page'); return; }
    onProgress(lines.join('\n'), 'waiting for camera permission', progress);
    let stream;
    try {
      stream = await withTimeout(navigator.mediaDevices.getUserMedia({ video: true }), 60000, 'no answer to the camera prompt');
    } catch (err) {
      add('no', 'Camera', `${errName(err)}; skipped the checks that need it`);
      return;
    }
    try {
      add('ok', 'Camera', 'allowed');
      if (facts.cameraBefore !== 'granted') {
        const p = await measurePacing();
        facts.pacing = p.measured ? p : facts.pacing;
        add('info', 'Check pacing with camera allowed', p.measured
          ? `one check every ${Math.round(p.perCheck)} ms; ${ifaces(p.interfaces)}${p.hidden ? ', addresses hidden' : ''}`
          : `couldn't measure (${ifaces(p.interfaces)})`);
      }
    } finally {
      for (const t of stream.getTracks()) t.stop();
    }
    const cams = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'videoinput');
    add('info', 'Cameras', String(cams.length));
    try {
      const asked = navigator.mediaDevices.getUserMedia({ video: { facingMode: { exact: 'environment' } } });
      const rear = await withTimeout(asked, ASK_MS * 2, 'no answer').catch(err => {
        asked.then(late => { for (const t of late.getTracks()) t.stop(); }).catch(() => {});
        throw err;
      });
      add('ok', 'Rear camera can be chosen', 'yes');
      add('info', 'Its light can be switched on', yes(await findLight(rear.getVideoTracks()[0])));
      for (const t of rear.getTracks()) t.stop();
    } catch (err) {
      add('no', 'Rear camera can be chosen', err?.name === 'OverconstrainedError' ? 'no rear camera' : errName(err));
    }
  }, 60000 + SECTION_MS);

  // After the camera, so that addresses aren't hidden.
  await section('This Wi-Fi', async add => {
    const ours = await ownAddresses();
    const via = facts.via = sendsVia(), tried = await tryNetwork(ours);
    const kept = facts.kept = tried?.refused ?? null;
    if (via) add(via === 'cellular' ? 'no' : 'info', 'Android sends everything over', via === 'cellular' ? 'mobile data. Turn it off to reach phones on the Wi-Fi' : via === 'wifi' ? 'the Wi-Fi' : via);
    add(kept ? 'no' : kept === false ? 'ok' : 'info', `${device.android ? 'Android' : 'This device'} lets ${device.browser ?? 'the browser'} onto it`, kept ? 'no' : kept === false ? 'yes' : 'can\'t tell');
    for (const what of tried ? ['sending', 'connecting'] : []) {
      const { failed, over, ms } = tried[what];
      add('info', `Nobody there: ${what}`, `${failed.length} refused${over ? ', all done' : ''} after ${ms} ms${failed.length ? ` (${[...new Set(failed)].join(', ')})` : ''}`);
    }
    const router = homeNetworks(ours).map(n => `${n}.1`).filter(a => !ours.includes(a))[0], other = near(ours, missed);
    const [routerThere, otherThere] = kept ? [] : await Promise.all([router, other].map(a => (a ? answers(a) : null)));
    if (typeof routerThere === 'boolean') add('info', `The router, ${router}`, routerThere ? 'answers' : 'doesn\'t answer, which some don\'t');
    if (typeof otherThere === 'boolean') add('info', `The one that didn't connect, ${other}`, otherThere ? 'answers now. If pair2peer still can\'t reach it, its browser is blocked there' : 'doesn\'t answer: it\'s off, on another Wi-Fi, or the Wi-Fi keeps the two apart');
    const since = performance.now(), found = [];
    await findNearby({ gathered: waitForGathering, onFound: hub => found.push(`${hub.name || 'one without a name'} after ${Math.round(performance.now() - since)} ms`) }).catch(err => found.push(errName(err)));
    add(found.length ? 'ok' : 'info', 'Hubs on it', found.join(', ') || 'none answers');
    if (kept !== false && needsNearbyDevices(device)) add('info', 'To allow it', `Settings → Apps → ${device.browser} → Permissions → Nearby devices`);
  });

  if (outside || relay) await section('Over the internet', async add => {
    if (outside && canMail()) {
      const all = await askAll(), there = all.filter(s => s.ms !== null), gone = all.filter(s => s.ms === null).map(s => s.host);
      add(there.length ? 'ok' : 'no', 'Letters to other devices', there.length ? `${there.length} of ${all.length} servers pass them on, the quickest within ${there[0].ms} ms (${there[0].host})` : `none of ${all.length} servers passes them on`);
      if (there.length && gone.length) add('info', 'No answer from', gone.join(', '));
    }
    if (outside) {
      const { v4, v6, moves, sure } = await lookFromOutside(relay), by = [v4 && 'IPv4', v6 && 'IPv6'].filter(Boolean).join(' and ');
      add(by ? 'ok' : 'no', 'Seen from outside', by ? `by ${by}` : 'no server answers');
      if (v4 && (moves || sure)) add('info', 'Its router, or the mobile network', !moves ? 'keeps one port for everyone, so others can find it'
        : `uses another port for every address, so ${v6 ? 'others find it only by IPv6 or through a relay' : 'it takes a relay'}`);
    }
    if (!relay) return;
    const result = await tryRelay(relay);
    add(result.ok ? 'ok' : 'no', hostOf(relay), relayInWords(result, relay));
  });

  // This is how a phone that scans has it.
  await section('Pairing with one scan', async add => {
    for (let i = 0; i < 5 && !await roomFor(MEETING); i++);   // it takes hundreds, and those of the checks before may still count
    const two = await Promise.all([makeCertificate(), makeCertificate()]);
    const [mark, detail, known] = await knockCheck(two);
    add(mark, 'A reply sent by knocking', detail);
    if (known) add(...await meetCheck(two, known).then(([m, d]) => [m, 'Meeting again without a scan', d]));
  });

  await section('Remembered pairings', async add => {
    const [mark, detail] = await certificateCheck();
    facts.certificate = mark === 'ok';
    add(mark, 'Certificate in IndexedDB', detail);
    const persisted = await navigator.storage?.persisted?.();
    const estimate = await navigator.storage?.estimate?.().catch(() => null);
    add('info', 'Persistent storage', `${persisted === undefined ? 'not supported' : persisted ? 'granted' : 'not granted yet'}${estimate?.quota ? `; quota ${Math.round(estimate.quota / 1048576)} MB` : ''}`);
  });

  await section('Feedback and sharing', async add => {
    let qr = 'no';
    if ('BarcodeDetector' in globalThis) {
      try { qr = (await globalThis.BarcodeDetector.getSupportedFormats()).includes('qr_code') ? 'yes' : 'no QR format'; } catch (err) { qr = errName(err); }
    }
    add('info', 'Built-in QR detection (BarcodeDetector)', qr);
    add('info', 'What connected devices can ask to use', partsHere().map(part => PARTS[part].label.toLowerCase()).join(', '));
    let wake = 'no';
    if (navigator.wakeLock) {
      try { await (await withTimeout(navigator.wakeLock.request('screen'), ASK_MS, 'no answer')).release(); wake = 'yes'; } catch (err) { wake = `no (${errName(err)})`; }
    }
    add('info', 'Keep screen on (Wake Lock)', wake);
    let files = false;
    try { files = !!navigator.canShare?.({ files: [new File(['x'], 'x.txt', { type: 'text/plain' })] }); } catch { files = false; }
    add('info', 'Share sheet', navigator.share ? `yes; files ${yes(files)}` : 'no');
  });

  lines.push('', 'Summary');
  lines.push(`  Pairing: ${facts.pairing ? 'works' : 'FAILED, see above'}`);
  const reach = facts.kept ? 'NOT ALLOWED, see "This Wi-Fi"' : facts.via === 'cellular' ? 'turn off mobile data, see "This Wi-Fi"'
    : facts.kept === false ? 'allowed' : needsNearbyDevices(device) ? `make sure ${device.browser} may use nearby devices, see "This Wi-Fi"` : '';
  if (reach) lines.push(`  Reaching other phones: ${reach}`);
  const firstNo = (facts.recogniseRows || []).find(r => !r.ok);
  lines.push(`  Recognising a remembered device: ${facts.recognise ? 'works here' : `not here (${firstNo ? rowName(firstNo.name).toLowerCase() : 'not checked'})`}`);
  const p = facts.pacing;
  if (p?.measured) {
    const whole = (253 * p.perCheck * Math.max(1, p.interfaces)) / 32 / 1000;
    lines.push(`  Hub search: about ${whole.toFixed(1)} s for a whole /24 with 32 connections (${Math.round(p.perCheck)} ms per check, ${ifaces(p.interfaces)})`);
  }
  lines.push(`  Remembered pairings: ${facts.certificate ? 'a certificate can be stored and reused' : 'not possible here yet'}`);
  return { text: lines.join('\n'), failures };
}

// An optional real search for the lab's stand-in hub (npm run lab:hub on a computer on this Wi-Fi).
export async function runHubSearch(address) {
  const hub = { ...deriveCreds(LAB_HUB_FINGERPRINT), fingerprint: bytesToFp(LAB_HUB_FINGERPRINT) };
  const out = ['', `Hub search (stand-in hub at ${address}, UDP ${LAB_HUB_PORT})`];
  const describe = r => `${r.address ? `found in ${r.ms} ms` : `not found within ${(r.ms / 1000).toFixed(1)} s`}; ${r.connections} connections${r.interfaces ? `, ${ifaces(r.interfaces)}` : ''}`;
  const first = await findHub({ addresses: searchOrder(address), port: LAB_HUB_PORT, hub, connections: 32, firstOnItsOwn: true, timeoutMs: 8000 });
  out.push(fmt(first.address ? 'ok' : 'no', 'Last-known address right', first.address ? describe(first) : `${describe(first)}. Is the stand-in hub running, on this Wi-Fi, with UDP ${LAB_HUB_PORT} allowed?`));
  if (!first.address) return out.join('\n');
  // Worst case: pretend the hub used to be 77 addresses away, so its real address is tried last.
  const [p1, p2, p3, last] = address.split('.');
  const pretend = `${p1}.${p2}.${p3}.${((Number(last) + 76) % 254) + 1}`;
  const addresses = [...searchOrder(pretend, [address]), address];
  for (const connections of [32, 64]) {
    const r = await findHub({ addresses, port: LAB_HUB_PORT, hub, connections, firstOnItsOwn: false, timeoutMs: 40000 });
    out.push(fmt(r.address ? 'ok' : 'no', `Hub tried last of ${addresses.length}`, describe(r)));
  }
  return out.join('\n');
}
