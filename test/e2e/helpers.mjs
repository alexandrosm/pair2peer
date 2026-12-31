// Shared helpers for the browser tests: a static server for dist/ under /pair2peer/ (the same
// path GitHub Pages uses) and a headless Chrome with a fake camera.
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { SERVERS } from '../../src/net/mail.js';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const DIST = path.join(ROOT, 'dist');
export const BASE_PATH = '/pair2peer/';

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.map': 'application/json', '.txt': 'text/plain',
};

/** `pages`: others that it has, by their path, as HTML. */
export async function startServer(dir = DIST, { pages = {} } = {}) {
  if (!fs.existsSync(path.join(dir, 'index.html'))) throw new Error(`${dir} has no index.html; run npm run build first`);
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (!url.pathname.startsWith(BASE_PATH)) { res.writeHead(404).end(); return; }
    const page = pages[url.pathname.slice(BASE_PATH.length)];
    if (page) return void res.writeHead(200, { 'Content-Type': TYPES['.html'] }).end(page);
    let file = path.join(dir, decodeURIComponent(url.pathname.slice(BASE_PATH.length)) || 'index.html');
    if (!file.startsWith(dir)) { res.writeHead(403).end(); return; }
    if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
    if (!fs.existsSync(file)) { res.writeHead(404).end(); return; }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    fs.createReadStream(file).pipe(res);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  // Chrome may have opened a connection in advance, and then closing would wait for minutes.
  return { url: `http://localhost:${port}${BASE_PATH}`, port, close: () => new Promise(r => { server.close(r); server.closeAllConnections(); }) };
}

export function chromePath() {
  const candidates = [process.env.CHROME_PATH, '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].filter(Boolean);
  const found = candidates.find(p => fs.existsSync(p));
  if (!found) throw new Error('Chrome not found: set CHROME_PATH');
  return found;
}

// Servers out there that the app may ask. No test does: where one needs them, it has its own (outThere). (Through a proxy it would get
// to them all the same, so there's none.)
const OUT_THERE = ['turn.evan-brass.net', 'stun.l.google.com', ...SERVERS.map(url => new URL(url).hostname)];
// Chrome doesn't go by these rules when it looks for a STUN or TURN server. So the page gets none of them.
const noCalls = hosts => {
  const Real = window.RTCPeerConnection, set = Real.prototype.setConfiguration;
  const stay = config => config && { ...config, iceServers: (config.iceServers ?? []).map(s => ({ ...s, urls: [s.urls].flat().filter(url => !hosts.some(h => url.includes(h))) })).filter(s => s.urls.length) };
  Real.prototype.setConfiguration = function (config) { return set.call(this, stay(config)); };
  window.RTCPeerConnection = new Proxy(Real, { construct: (it, [config, ...rest], as) => Reflect.construct(it, [stay(config), ...rest], as) });
};

/** `keepIn: false`: it may ask the real servers out there. `names`: more rules on where to find whom. `executablePath`: which Chrome. */
export async function launchBrowser(extra = [], { keepIn = true, names = [], executablePath = chromePath() } = {}) {
  const rules = [...names, ...(keepIn ? OUT_THERE.map(host => `MAP ${host} ~NOTFOUND`) : [])];
  const browser = await puppeteer.launch({
    executablePath,
    args: ['--headless=new', '--no-sandbox', ...(keepIn ? ['--no-proxy-server'] : []), ...(rules.length ? [`--host-resolver-rules=${rules.join(', ')}`] : []),
      '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required',
      // From 162 on it says that it has a mouse, and the app would take every phone for a computer.
      '--blink-settings=primaryPointerType=1,availablePointerTypes=1,primaryHoverType=1,availableHoverTypes=1', ...extra],
  });
  if (!keepIn) return browser;
  const guard = where => {
    const open = where.newPage.bind(where);
    where.newPage = async () => { const page = await open(); await page.evaluateOnNewDocument(noCalls, OUT_THERE); return page; };
    return where;
  };
  const create = browser.createBrowserContext.bind(browser);
  browser.createBrowserContext = async options => guard(await create(options));
  return guard(browser);
}

// What the pages have logged, by the letter of the page.
const trail = [], began = Date.now(), MOST_LINES = 120;
let pages = 0;
export function note(text) {
  trail.push(`${((Date.now() - began) / 1000).toFixed(1).padStart(6)} ${text}`);
  if (trail.length > MOST_LINES) trail.shift();
}
/** If this page waits for something in vain, the error says what has happened until then: some things only happen on machines that nobody can look at. */
export function follow(page) {
  const name = String.fromCharCode(65 + pages++ % 26), wait = page.waitForFunction.bind(page);
  note(`${name}: a new page`);
  page.on('console', m => { if (!/^WebSocket connection to|^Mail: .* no answer$/.test(m.text())) note(`${name}: ${m.text()}`); });
  // Look every 50 ms, and not when the browser draws: it hardly does that for a page that nobody looks at.
  page.waitForFunction = (fn, options = {}, ...args) => wait(fn, { polling: 50, ...options }, ...args).catch(err => {
    err.message += ` for ${fn} on ${name}\n${trail.join('\n')}`;
    throw err;
  });
  return page;
}

// Opens the app in a fresh browser context (separate storage, like a second device). Records
// every request the page makes and every console error.
export async function openApp(browser, url, { context: existing = null, as = null, twoScans = false, viewport = { width: 390, height: 844, deviceScaleFactor: 2 } } = {}) {
  const context = existing ?? await browser.createBrowserContext();
  const page = follow(await context.newPage());
  await page.setViewport(viewport);
  if (as) await as(page);
  // As in a browser where one scan isn't enough.
  if (twoScans) await page.evaluateOnNewDocument(() => { try { localStorage['pair2peer.settings'] ??= '{"quick":false}'; } catch { /* about:blank */ } });
  const requests = [];
  const errors = [];
  page.on('request', r => requests.push(r.url()));
  // (That nobody answers out there is no fault.)
  page.on('console', m => { if (m.type() === 'error' && !/^WebSocket connection to 'wss?:/.test(m.text())) errors.push(m.text()); });
  page.on('pageerror', e => errors.push(String(e)));
  await page.goto(url, { waitUntil: 'load' });
  // (Whoever opens a link may be connected by now, and then there is no code any more. Or be waiting for whoever sent it.)
  await page.waitForFunction(() => window.pair2peer?.code?.length > 0 || window.pair2peer?.connected || ['answered', 'connecting'].includes(window.pair2peer?.phase), { timeout: 15000 });
  return { page, context, requests, errors };
}

/**
 * Stand-ins for the servers out there: `mail` for all those that pass letters on (lab/mail/server.mjs), `relay` for the free one and `google` for the one that
 * says where a device is seen from (both lab/relay/turn.mjs). `also`: what else to open the page as.
 */
export const outThere = ({ mail = null, relay = null, google = null }, also = null) => async page => {
  await also?.(page);
  await page.evaluateOnNewDocument(({ mail, relay, google }) => {
    if (mail) {
      const Real = window.WebSocket;
      window.WebSocket = class extends Real { constructor(url, ...rest) { super(/^wss:/.test(url) ? (url.endsWith('/mqtt') ? mail.mqtt : mail.nostr) : url, ...rest); } };
    }
    const Real = window.RTCPeerConnection, stand = url => (/^turns?:turn\.evan-brass\.net/.test(url) ? relay && /net$/.test(url) ? relay : null : /google/.test(url) ? google : url);
    const servers = list => (list ?? []).map(s => ({ ...s, urls: [s.urls].flat().map(stand).filter(Boolean) })).filter(s => s.urls.length);
    window.RTCPeerConnection = class extends Real {
      constructor(config) { super({ ...config, iceServers: servers(config?.iceServers) }); }
    };
  }, { mail: mail && { nostr: mail.url('nostr'), mqtt: mail.url('mqtt') }, relay: relay?.url ?? null, google: google && `stun:127.0.0.1:${google.port}` });
};

/**
 * Somewhere that nobody gets to: what its browser says about where it is leads nowhere. So nothing gets through to it directly. It's as if the
 * Wi-Fi kept them apart: both are on it, and behind the same router. `blind`: neither does it get to anybody, even if they aren't cut off.
 */
export const cutOff = (also = null, { blind = false } = {}) => async page => {
  await also?.(page);
  const net = Object.values(os.networkInterfaces()).flat().find(i => i.family === 'IPv4' && !i.internal)?.address.replace(/\.\d+$/, '') ?? '127.0.0';
  await page.evaluateOnNewDocument((blind, net) => {
    // Whoever it looks for on its network: nobody has that address, and it takes a while to notice.
    const there = config => config && { ...config, iceServers: (config.iceServers ?? []).map(s => ({ ...s, urls: [s.urls].flat().map(url => url.replace(/\b10\.99\.99\.(\d+)/, `${net}.$1`)) })) };
    window.RTCPeerConnection = new Proxy(window.RTCPeerConnection, { construct: (it, [config, ...rest], as) => Reflect.construct(it, [there(config), ...rest], as) });
    const nth = 1 + Math.floor(Math.random() * 250);
    const wrong = text => text.replace(/( udp \d+ )(?:\d+(?:\.\d+){3}|[\w-]+\.local)( \d+ typ (host|srflx))/gi, (_, before, after, kind) => `${before}${/host/i.test(kind) ? `10.99.99.${nth}` : '203.0.113.99'}${after}`);
    let from = RTCPeerConnection.prototype;
    while (!Object.hasOwn(from, 'localDescription')) from = Object.getPrototypeOf(from);
    const { get } = Object.getOwnPropertyDescriptor(from, 'localDescription'), found = Object.getOwnPropertyDescriptor(RTCPeerConnectionIceEvent.prototype, 'candidate');
    Object.defineProperty(from, 'localDescription', { get() { const d = get.call(this); return d && new RTCSessionDescription({ type: d.type, sdp: window.cutOff === false ? d.sdp : wrong(d.sdp) }); } });
    Object.defineProperty(RTCPeerConnectionIceEvent.prototype, 'candidate', { get() {
      const c = found.get.call(this);
      return c?.candidate && window.cutOff !== false ? new RTCIceCandidate({ candidate: wrong(c.candidate), sdpMid: c.sdpMid, sdpMLineIndex: c.sdpMLineIndex }) : c;
    } });
    if (!blind) return;
    const { setRemoteDescription, addIceCandidate } = from;
    from.setRemoteDescription = function (d) { return setRemoteDescription.call(this, d?.sdp && window.cutOff !== false ? { type: d.type, sdp: wrong(d.sdp) } : d); };
    from.addIceCandidate = function (c) { return addIceCandidate.call(this, c?.candidate && window.cutOff !== false ? { ...(c.toJSON?.() ?? c), candidate: wrong(c.candidate) } : c); };
  }, blind, net);
};

/** On each of these, someone wants to use the connection although it isn't private. Resolves once the app does. */
export async function useAnyway(...devs) {
  for (const { page } of devs) {
    await page.waitForFunction(() => { const use = document.querySelector('#use-anyway'); return use && !use.disabled && use.checkVisibility(); }, { timeout: 20000, polling: 50 });
    await page.click('#use-anyway');
  }
  await Promise.all(devs.map(({ page }) => page.waitForFunction(() => pair2peer.members.some(m => m.relayed && m.open), { timeout: 15000 })));
}

// Other browsers, as far as pairing can tell. An iPhone keeps the credentials its browser made;
// strict can't put a provisional reply on a connection, so a stale one can't be replaced.
export const BROWSERS = {
  chrome: null,
  iphone: page => page.setUserAgent({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1' }),
  strict: async page => {
    await BROWSERS.iphone(page);
    await page.evaluateOnNewDocument(() => {
      const set = RTCPeerConnection.prototype.setRemoteDescription;
      RTCPeerConnection.prototype.setRemoteDescription = function (d) {
        return d?.type === 'pranswer' ? Promise.reject(new DOMException('not supported', 'NotSupportedError')) : set.call(this, d);
      };
    });
  },
};

// An iPhone, whose addresses the page only gets to see once it may use the camera.
export const shyIphone = async page => {
  await BROWSERS.iphone(page);
  await page.evaluateOnNewDocument(() => {
    const { get } = Object.getOwnPropertyDescriptor(RTCPeerConnection.prototype, 'localDescription'), { getUserMedia } = MediaDevices.prototype;
    let shy = true;
    MediaDevices.prototype.getUserMedia = function (...args) { shy = false; return getUserMedia.apply(this, args); };
    Object.defineProperty(RTCPeerConnection.prototype, 'localDescription', { get() {
      const d = get.call(this);
      return d && shy ? new RTCSessionDescription({ type: d.type, sdp: d.sdp.replace(/( udp \d+ )\d+(\.\d+){3}/g, '$10a1b2c3d-1e2f-4a5b-8c6d-7e8f9a0b1c2d.local') }) : d;
    } });
  });
};

// One that opens its sockets one after the other, and not quickly. (Real ones may; nobody has measured it yet.)
export const slowIphone = async page => {
  await BROWSERS.iphone(page);
  await page.evaluateOnNewDocument(() => {
    const EACH_MS = 45, Real = RTCPeerConnection;
    let queue = 0;
    window.RTCPeerConnection = class extends Real {
      #at = Infinity;
      constructor(config) {
        super(config);
        for (const type of ['icecandidate', 'icegatheringstatechange']) this.addEventListener(type, e => { if (!this.#ready && e.isTrusted) e.stopImmediatePropagation(); });
      }
      get #ready() { return performance.now() >= this.#at; }
      async setLocalDescription(description) {
        this.#at = queue = Math.max(queue, performance.now()) + EACH_MS;
        await super.setLocalDescription(description);
        setTimeout(() => {
          if (this.signalingState === 'closed') return;
          const candidate = /a=(candidate:.*)/.exec(this.localDescription.sdp)?.[1];
          if (candidate) this.dispatchEvent(Object.assign(new Event('icecandidate'), { candidate: { candidate, sdpMid: '0' } }));
          this.dispatchEvent(new Event('icegatheringstatechange'));
        }, this.#at - performance.now() + 5);
      }
      get iceGatheringState() { return this.#ready ? super.iceGatheringState : 'gathering'; }
      get localDescription() {
        const d = super.localDescription;
        return d && !this.#ready ? new RTCSessionDescription({ type: d.type, sdp: d.sdp.replace(/^a=(candidate|end-of).*\r\n/gm, '') }) : d;
      }
    };
  });
};

export const sleep = ms => new Promise(r => setTimeout(r, ms));

/** The page can't be seen any more, or it can again. */
export const putAway = ({ page }, hidden = true) => page.evaluate(h => {
  for (const [key, value] of [['hidden', h], ['visibilityState', h ? 'hidden' : 'visible']]) Object.defineProperty(document, key, { value, configurable: true });
  document.dispatchEvent(new Event('visibilitychange'));
}, hidden);

// From the list of devices into a room (the one with this title, or the first there is), and into an app there. If it's
// open already that's fine.
export async function enter(dev, app = null, title = null) {
  const { page } = dev, on = (...names) => page.waitForFunction(names => String(pair2peer.screens) === names, { timeout: 5000 }, String(names));
  const open = await page.evaluate(() => pair2peer.screens);
  if (!open.length) {
    const room = await page.waitForFunction(title => pair2peer.rooms.find(r => !title || r.title === title)?.id, { timeout: 15000 }, title);
    await page.click(`#devices [data-key="${await room.jsonValue()}"]`);
    await on('room');
  }
  if (!app || open[1] === app) return;
  await page.waitForSelector(`#room-apps [data-app="${app}"]:not([disabled])`, { timeout: 5000 });
  await page.click(`#room-apps [data-app="${app}"]`);
  await on('room', app);
}
/** Back to the list of devices, with the button on the screen. */
export async function leaveRoom({ page }) {
  for (let left = await page.evaluate(() => pair2peer.screens.length); left; left--) {
    await page.click('#screen-back');
    await page.waitForFunction(n => pair2peer.screens.length < n, { timeout: 5000 }, left);
  }
}
/** Disconnect from the device with this name, or the first one. */
export async function disconnect(dev, title = null) {
  await leaveRoom(dev);
  await enter(dev, null, title);
  await dev.page.click('#disconnect');
}
/** What has been said in all rooms, what the app itself put there included. */
export const said = ({ page }) => page.evaluate(() => pair2peer.rooms.flatMap(r => r.said).join('\n'));
export const hears = ({ page }, text, timeout = 5000) => page.waitForFunction(t => pair2peer.rooms.some(r => r.said.some(s => s.includes(t))), { timeout }, text);

// A phone with Android 17, at home. `keeps`: does it keep Chrome off the Wi-Fi? Then it refuses to send
// anything there, and Chrome closes the socket. `allows`: does the person choose Allow when asked? The page can change
// both, in window.android. `via`: what the phone sends everything over. `there`: the address of another phone that answers.
export const android17 = ({ keeps = false, allows = true, via = 'wifi', there = null } = {}) => async page => {
  await page.setUserAgent({
    userAgent: 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Mobile Safari/537.36',
    userAgentMetadata: { platform: 'Android', platformVersion: '17.0.0', architecture: '', model: 'Pixel 9', mobile: true, brands: [], fullVersionList: [{ brand: 'Google Chrome', version: '159.0.8154.112' }] },
  });
  await page.evaluateOnNewDocument((keeps, allows, via, there) => {
    window.android = { keeps, allows, asked: 0 };
    Object.defineProperty(navigator.connection, 'type', { value: via });
    const Real = window.RTCPeerConnection;
    const { get } = Object.getOwnPropertyDescriptor(Real.prototype, 'localDescription');
    Object.defineProperty(Real.prototype, 'localDescription', { get() {
      const d = get.call(this);
      return d && new RTCSessionDescription({ type: d.type, sdp: d.sdp.replace(/( udp \d+ )\d+(\.\d+){3}/g, '$1192.168.77.5') });
    } });
    window.RTCPeerConnection = class extends Real {
      #tries; #over = false;
      constructor(config) {
        const tries = (config?.iceServers ?? []).filter(({ urls }) => /^(stun|turn):192\.168\.77\./.test(urls));   // the app trying its Wi-Fi
        super(tries.length ? {} : config);
        this.#tries = tries;
      }
      get iceGatheringState() { return this.#tries.length ? (this.#over ? 'complete' : 'gathering') : super.iceGatheringState; }
      setLocalDescription(description) {
        if (this.#tries.length && (window.android.keeps || this.#tries.every(({ urls }) => urls.startsWith(`turn:${there}:`)))) setTimeout(() => {
          for (const { urls } of this.#tries) {
            const errorText = /^stun/.test(urls) ? 'UDP socket was closed.' : 'Failed to establish connection';
            this.dispatchEvent(Object.assign(new Event('icecandidateerror'), { url: urls, errorCode: 701, errorText }));
          }
          this.#over = true;
          this.dispatchEvent(new Event('icegatheringstatechange'));
        }, 50);
        return super.setLocalDescription(description);
      }
    };
    const real = window.fetch;
    window.fetch = (url, options) => (/^http:\/\/192\.168\.77\./.test(url) ? new Promise((_, reject) => setTimeout(() => {
      window.android.asked++;
      if (window.android.allows) window.android.keeps = false;
      reject(new TypeError('Failed to fetch'));
    }, 300)) : real(url, options));
  }, keeps, allows, via, there);
};

// Phones in a room with air in it: what one of them plays, all hear, after as long as sound takes. `phones`: each has a
// place { x, y } in metres, which may change, and `silent` if its volume is off. Returns what to open them `as`.
export function air(places) {
  const pages = [];
  return places.map((_, i) => async page => {
    pages[i] = page;
    await page.exposeFunction('intoTheAir', sound => {
      const { x, y, silent } = places[i];
      if (!silent) for (const [j, other] of pages.entries()) other.evaluate(s => window.hear?.(s), { ...sound, far: j === i ? 0.04 : Math.hypot(x - places[j].x, y - places[j].y) }).catch(() => {});
    });
    await page.evaluateOnNewDocument(i => {
      const SOUND = 344, LATE_MS = 150 + 35 * i;                // until it comes out of the speaker. By then all pages have to know of it
      const { start } = AudioBufferSourceNode.prototype;
      let clock = NaN, ear = null;
      const shared = () => performance.timeOrigin + performance.now();
      // Between the computer's clock and this page's sound. It stays the same within a buffer or two, unless the sound has
      // been standing still, as it does when another page opens.
      const clockOf = context => {
        const now = shared() - context.currentTime * 1000;
        return clock = Math.abs(now - clock) < 40 ? Math.min(now, clock) : now;
      };
      AudioBufferSourceNode.prototype.start = function (when = 0) {
        window.intoTheAir({ samples: Array.from(this.buffer.getChannelData(0), x => Math.round(x * 1e4) / 1e4), rate: this.buffer.sampleRate, at: clockOf(this.context) + when * 1000 + LATE_MS });
      };
      window.hear = ({ samples, rate, at, far }) => {
        if (!ear) return;
        const { context } = ear, sound = context.createBufferSource(), loud = context.createGain();
        sound.buffer = context.createBuffer(1, samples.length, rate);
        sound.buffer.getChannelData(0).set(samples);
        loud.gain.value = Math.min(1, 0.05 / far);
        sound.connect(loud).connect(ear);
        start.call(sound, Math.max(0, (at - clockOf(context)) / 1000 + far / SOUND));
      };
      const { createMediaStreamSource } = AudioContext.prototype, { getUserMedia } = MediaDevices.prototype;
      MediaDevices.prototype.getUserMedia = async function (what) {
        if (what.video) return getUserMedia.call(this, what);
        const stream = Object.assign(new MediaStream(), { ofTheRoom: true });
        Object.defineProperty(stream, 'active', { value: true });
        return stream;
      };
      AudioContext.prototype.createMediaStreamSource = function (stream) {
        if (!stream.ofTheRoom) return createMediaStreamSource.call(this, stream);
        ear = this.createGain();
        const hum = this.createConstantSource();              // so that there is always something to record
        hum.offset.value = 1e-6;
        hum.connect(ear);
        hum.start();
        return ear;
      };
    }, i);
  });
}

// A phone with everything that others can use. What it was told to do ends up in window.did, since headless Chrome has
// neither a light nor a voice. window.pcs has its connections, and loud(ms) resolves to how loud its speaker gets.
export const phone = ({ model = 'Pixel 9', light = true, nfc = true } = {}) => async page => {
  await page.setUserAgent({
    userAgent: 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Mobile Safari/537.36',
    userAgentMetadata: { platform: 'Android', platformVersion: '16.0.0', architecture: '', model, mobile: true, brands: [], fullVersionList: [{ brand: 'Google Chrome', version: '159.0.8154.112' }] },
  });
  await page.evaluateOnNewDocument((light, nfc) => {
    window.did = [];
    window.pcs = [];
    window.RTCPeerConnection = class extends RTCPeerConnection { constructor(...args) { super(...args); pcs.push(this); } };
    const track = MediaStreamTrack.prototype, { getCapabilities, applyConstraints } = track;
    track.getCapabilities = function () { return { ...getCapabilities.call(this), ...(light && this.kind === 'video' && { torch: true }) }; };
    track.applyConstraints = function (wanted) {
      const torch = wanted?.advanced?.[0]?.torch;
      if (torch === undefined) return applyConstraints.call(this, wanted);
      if (this.readyState !== 'live') return Promise.reject(new DOMException('it has ended', 'InvalidStateError'));
      did.push(`light ${torch ? 'on' : 'off'}`);
      return Promise.resolve();
    };
    const { getUserMedia } = MediaDevices.prototype;
    window.tracks = [];
    MediaDevices.prototype.getUserMedia = async function (wanted) {
      const stream = await getUserMedia.call(this, wanted);
      tracks.push(...stream.getTracks());
      return stream;
    };
    const { connect } = AudioNode.prototype, ears = [];
    AudioNode.prototype.connect = function (to, ...rest) {
      if (to === this.context.destination) { const ear = this.context.createAnalyser(); connect.call(this, ear); ears.push(ear); }
      return connect.call(this, to, ...rest);
    };
    window.loud = async ms => {
      let most = 0;
      for (const t0 = Date.now(); Date.now() - t0 < ms; await new Promise(r => setTimeout(r, 10))) {
        for (const ear of ears) { const samples = new Float32Array(ear.fftSize); ear.getFloatTimeDomainData(samples); most = Math.max(most, ...samples.map(Math.abs)); }
      }
      return most;
    };
    navigator.vibrate = pattern => { did.push(`vibrate ${pattern}`); return true; };
    speechSynthesis.speak = words => { if (words.text) { did.push(`say ${words.text} (${words.lang})`); setTimeout(() => words.onend?.({}), 200); } };
    if (nfc) window.NDEFReader = class extends EventTarget {
      async scan({ signal }) { window.tags = this; did.push('nfc on'); signal.addEventListener('abort', () => did.push('nfc off')); }
    };
  }, light, nfc);
};
