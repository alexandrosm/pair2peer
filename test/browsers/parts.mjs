// The apps that use the other device's parts, between every pair of browser engines, each way round. Then a file for it,
// and a video call.
//
//   npm run build && npm run test:parts
//
// Chrome and Firefox have a make-believe camera and microphone. WebKit on Linux has neither, so it only uses those of
// others here, and lends what needs none. For the call it sends a drawing and a hum instead. Firefox and WebKit play sound
// only where there is a sound card, or
//
//   pulseaudio --start --exit-idle-time=-1 --load="module-null-sink sink_name=pretend"

import { firefox, webkit } from 'playwright-core';
import { startServer, launchBrowser, openApp, sleep } from '../e2e/helpers.mjs';
import { lanAddress } from '../../lab/super-hub/hub.mjs';

const only = process.argv.slice(2);
const server = await startServer();
const chrome = await launchBrowser();
const others = {
  firefox: await firefox.launch({ firefoxUserPrefs: { 'media.navigator.streams.fake': true, 'media.navigator.permission.disabled': true, 'media.autoplay.default': 0, 'media.peerconnection.ice.obfuscate_host_addresses': false } }),
  webkit: await webkit.launch(),
};
const errors = [];
async function open(name) {
  if (name === 'chrome') return (await openApp(chrome, server.url)).page;
  const page = await (await others[name].newContext({ viewport: { width: 390, height: 780 } })).newPage();
  if (name === 'webkit') await page.addInitScript(ip => {
    const { get } = Object.getOwnPropertyDescriptor(RTCPeerConnection.prototype, 'localDescription');
    Object.defineProperty(RTCPeerConnection.prototype, 'localDescription', { get() {
      const d = get.call(this);
      return d && { type: d.type, sdp: d.sdp.replace(/\S+\.local/g, ip) };
    } });
  }, lanAddress());
  page.on('pageerror', e => errors.push(`${name}: ${e.message}`));
  await page.goto(server.url);
  await until(page, () => window.pair2peer?.code?.length > 0);
  return page;
}
async function until(page, fn, arg = null, ms = 10000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (await page.evaluate(fn, arg).catch(() => false)) return Date.now() - t0;
    await sleep(50);
  }
  return null;
}
const has = page => page.evaluate(() => pair2peer.members[0]?.has ?? []);

// Each uses the part and resolves to whether it worked.
const checks = {
  async camera(user) {
    return until(user, () => { const v = document.querySelector('.app-camera video'); return v?.videoWidth > 0 && v.currentTime > 0.5; });
  },
  async microphone(user) {
    return until(user, () => [...document.querySelectorAll('.wave i')].some(i => Number(/scaleY\((.+)\)/.exec(i.style.transform)?.[1]) > 0.3));
  },
  async speaker(user, owner) {
    // Speech needs a voice, which none of them has here. What matters is that sound arrives.
    const box = await (await user.$('.app .hold')).boundingBox();
    await user.mouse.move(box.x + 50, box.y + 50);
    await user.mouse.down();
    const talks = await until(user, () => /They hear you/.test(document.querySelector('.app .hint').textContent), null, 4000);
    const heard = talks !== null && await until(owner, () => window.heard() > 0.1);
    await user.mouse.up();
    return heard;
  },
  async screen(user, owner) {
    await user.type('.app input:not([type=file])', 'Dinner is ready');
    await user.click('.app form button');
    return until(owner, () => document.querySelector('.cover p')?.textContent === 'Dinner is ready' && parseFloat(document.querySelector('.cover p').style.fontSize) > 40);
  },
};
// `size` bytes, dropped on the page of one and fetched by the other. Resolves to how long that took, or null.
async function send(from, to, size) {
  const app = async page => {
    for (const [on, tap] of [[0, '#devices .line'], [1, '#room-apps [data-app="files"]:not([disabled])']]) await until(page, ([on, tap]) => pair2peer.screens.length > on || document.querySelector(tap)?.click(), [on, tap]);
    return until(page, () => !!document.querySelector('.files'));
  };
  await from.evaluate(() => { if (pair2peer.screens.length > 1) history.back(); });
  await sleep(300);
  await Promise.all([from, to].map(app));
  const hash = await from.evaluate(async size => {
    const bytes = new Uint8Array(size), data = new DataTransfer();
    for (let i = 0; i < size; i += 65536) crypto.getRandomValues(bytes.subarray(i, i + 65536));
    data.items.add(new File([bytes], 'things.bin'));
    dispatchEvent(new DragEvent('drop', { dataTransfer: data, cancelable: true }));
    return String(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)));
  }, size);
  await until(to, () => document.querySelectorAll('.batches li[data-state="offered"] button').length === 1);
  await to.evaluate(() => {
    window.fetched = null;
    const { createObjectURL } = URL;
    URL.createObjectURL = blob => { blob.arrayBuffer().then(b => crypto.subtle.digest('SHA-256', b)).then(d => { window.fetched = String(new Uint8Array(d)); }); return createObjectURL.call(URL, blob); };
    HTMLAnchorElement.prototype.click = () => {};
    document.querySelector('.batches li button:last-child').click();
  });
  const ms = await until(to, () => !!document.querySelector('.batches li[data-state="here"]'), null, 60000);
  await to.evaluate(() => document.querySelector('.batches li button:last-child').click());
  return ms !== null && await until(to, hash => window.fetched === hash, hash) !== null ? ms : null;
}
// For a browser that has no camera and no microphone.
const pretend = page => page.evaluate(() => {
  if (!navigator.mediaDevices) Object.defineProperty(navigator, 'mediaDevices', { value: new EventTarget() });
  navigator.mediaDevices.getUserMedia = async ({ audio, video }) => {
    const stream = new MediaStream();
    if (audio) {
      const context = new AudioContext(), hum = context.createOscillator(), to = context.createMediaStreamDestination();
      hum.connect(to);
      hum.start();
      for (const track of to.stream.getTracks()) stream.addTrack(track);
    }
    if (video) {
      const canvas = Object.assign(document.createElement('canvas'), { width: 640, height: 360 }), pen = canvas.getContext('2d');
      setInterval(() => { pen.fillStyle = `hsl(${performance.now() / 10} 80% 50%)`; pen.fillRect(0, 0, 640, 360); }, 50);
      for (const track of canvas.captureStream(20).getTracks()) stream.addTrack(track);
    }
    return stream;
  };
});
// One calls the other. Resolves to how long it took from the answer until both see and hear each other, or to what's missing.
async function callEachOther(from, to) {
  await from.evaluate(() => { if (pair2peer.screens.length > 1) history.back(); });
  await sleep(300);
  await until(from, () => document.querySelector('.call .wide') || document.querySelector('#room-apps [data-app="call"]:not([disabled])')?.click());
  await from.evaluate(() => document.querySelector('.call .wide').click());
  if (await until(to, () => document.querySelector('#ringing').open && !document.querySelector('#ringing-yes').disabled) === null) return 'DOES NOT RING';
  const t0 = Date.now();
  await to.evaluate(() => document.querySelector('#ringing-yes').click());
  const sees = () => { const v = document.querySelector('.call-tile:not(.mine):not([data-dark]) video'); return v?.videoWidth > 0 && v.currentTime > 0.2; };
  const pictures = await Promise.all([from, to].map(page => until(page, sees))), took = Date.now() - t0;
  const hears = async page => {
    await page.evaluate(() => {
      const context = new AudioContext(), ear = context.createAnalyser();
      context.createMediaStreamSource(document.querySelector('.call-tile:not(.mine) video').srcObject).connect(ear);
      window.callLoud = () => { const s = new Float32Array(ear.fftSize); ear.getFloatTimeDomainData(s); return Math.max(...s.map(Math.abs)); };
    });
    return until(page, () => callLoud() > 0.02);
  };
  const sounds = pictures.includes(null) ? [null, null] : await Promise.all([from, to].map(hears));
  // Then one turns the camera off, and hangs up.
  await from.evaluate(() => document.querySelector('.call-keys [aria-label="Camera"]').click());
  const dark = await until(to, () => !!document.querySelector('.call-tile:not(.mine)[data-dark]'));
  await from.evaluate(() => document.querySelector('.hang-up').click());
  const over = await until(to, () => pair2peer.call.members.length === 0);
  await to.evaluate(() => document.querySelector('.hang-up').click());
  const missing = [...pictures.map((ms, i) => ms === null && `NO PICTURE ${i ? 'there' : 'here'}`), ...sounds.map((ms, i) => ms === null && `NO SOUND ${i ? 'there' : 'here'}`), dark === null && 'CAMERA STAYS ON', over === null && 'DOES NOT END'].filter(Boolean);
  return missing.length ? missing.join(', ') : took;
}
const FILE = 20e6;
let failed = 0;
try {
  const names = ['chrome', 'firefox', 'webkit'].filter(n => !only.length || only.includes(n));
  for (const owns of names) for (const uses of names) {
    const [owner, user] = [await open(owns), await open(uses)];
    await sleep(1000);
    await user.evaluate(c => pair2peer.accept(c), await owner.evaluate(() => Array.from(pair2peer.code)));
    if (await until(user, () => pair2peer.connected && pair2peer.members[0].has.length > 0) === null) {
      failed++;
      console.log(`${uses.padEnd(8)} uses ${owns.padEnd(8)} NO CONNECTION`);
      continue;
    }
    // How loud it gets at the owner's: what goes to the speakers there.
    await owner.evaluate(() => {
      const { connect } = AudioNode.prototype, ears = [];
      AudioNode.prototype.connect = function (to, ...rest) {
        if (to === this.context.destination) { const ear = this.context.createAnalyser(); connect.call(this, ear); ears.push(ear); }
        return connect.call(this, to, ...rest);
      };
      window.heard = () => Math.max(0, ...ears.map(ear => { const s = new Float32Array(ear.fftSize); ear.getFloatTimeDomainData(s); return Math.max(...s.map(Math.abs)); }));
    });
    const there = await has(user), results = [];
    for (const [on, tap] of [[0, '#devices .line'], [1, '#room-apps [data-app="parts"]:not([disabled])']]) await until(user, ([on, tap]) => pair2peer.screens.length > on || document.querySelector(tap)?.click(), [on, tap]);
    for (const part of Object.keys(checks)) {
      if (!there.includes(part) || (owns === 'webkit' && ['camera', 'microphone'].includes(part)) || (uses === 'webkit' && part === 'speaker')) { results.push(`${part} –`); continue; }
      await user.click(`#parts [data-app="${part}"]`);
      await until(owner, () => document.querySelector('#lend').open && !document.querySelector('#lend-yes').disabled);
      await owner.click('#lend-yes');
      const opened = await until(user, p => !!document.querySelector(`.app-${p}`), part);
      const ms = opened === null ? null : await checks[part](user, owner);
      const good = ms !== null && ms !== false;
      if (!good) failed++;
      results.push(`${part} ${good ? 'ok' : opened === null ? `DOES NOT OPEN (${await user.evaluate(() => document.querySelector('.asking')?.textContent)})` : 'FAILS'}`);
      await user.evaluate(() => history.back());
      if (await until(owner, () => !pair2peer.lending.length) === null) { failed++; results.push(`${part} DOES NOT END`); }
      await until(user, () => pair2peer.screens.at(-1) === 'parts');
    }
    const ms = await send(user, owner, FILE);
    if (ms === null) failed++;
    results.push(ms === null ? 'a file DOES NOT ARRIVE' : `a file at ${Math.round(FILE * 8 / 1e3 / ms)} Mbit/s`);
    for (const [name, page] of [[uses, user], [owns, owner]]) if (name === 'webkit') await pretend(page);
    const call = await callEachOther(user, owner);
    if (typeof call === 'string') failed++;
    results.push(typeof call === 'string' ? `a call: ${call}` : `a call within ${call} ms`);
    console.log(`${uses.padEnd(8)} uses ${owns.padEnd(8)} ${results.join(', ')}`);
    await owner.close();
    await user.close();
  }
  for (const e of new Set(errors)) console.log('page error:', e);
} finally {
  await Promise.all([chrome, ...Object.values(others)].map(b => b.close()));
  await server.close();
  setTimeout(() => process.exit(failed || errors.length ? 1 : 0), 400);
}
