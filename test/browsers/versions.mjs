// Pairs older and newer browsers with the current ones, each phone a browser of its own.
//
//   npm run build && npm run test:versions                      all of them; downloads about 3 GB once
//   npm run test:versions -- chrome@125 firefox@1.46.0          just these
//
// "strict" is Chrome as it will be when pages can't change ICE credentials. FACE=1 leaves out scanning
// one way. Chrome goes by its major version, the others by the Playwright version that came with them. The
// result to look for is "one scan". "Two scans" is fine for the pairs listed in EXPECT_TWO.

import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as current from 'playwright-core';
import { startServer, launchBrowser, sleep } from '../e2e/helpers.mjs';
import { lanAddress } from '../../lab/super-hub/hub.mjs';

const ALL = ['chrome@125', 'chrome@137', 'chrome@146', 'chrome@stable', 'chrome@canary',
  'webkit@1.46.0', 'webkit@1.52.0', 'webkit@1.58.0', 'firefox@1.46.0', 'firefox@1.52.0', 'firefox@1.58.0'];
// Scanning: these Firefoxes don't show a page any certificate, and in these WebKits, on Linux at
// least, only the last dozen or so of many sockets still send.
const EXPECT_TWO = scans => /^(firefox|webkit)@/.test(scans);

const CACHE = process.env.BROWSER_CACHE || path.join(os.homedir(), '.cache', 'pair2peer-browsers');
const CFT = 'https://googlechromelabs.github.io/chrome-for-testing/';
const json = url => JSON.parse(execFileSync('curl', ['-sSf', url], { maxBuffer: 1e8 }));
const require = createRequire(import.meta.url);

function chromePath(version) {
  const dir = path.join(CACHE, `chrome-${version}`);
  const exe = path.join(dir, 'chrome-linux64', 'chrome');
  if (!fs.existsSync(exe)) {
    const channel = { stable: 'Stable', beta: 'Beta', canary: 'Canary' }[version];
    const full = channel ? json(`${CFT}last-known-good-versions.json`).channels[channel].version
      : json(`${CFT}known-good-versions-with-downloads.json`).versions.filter(v => v.version.startsWith(`${version}.`) && v.downloads.chrome).at(-1).version;
    fs.mkdirSync(dir, { recursive: true });
    execFileSync('curl', ['-sSf', '-o', 'chrome.zip', `https://storage.googleapis.com/chrome-for-testing-public/${full}/linux64/chrome-linux64.zip`], { cwd: dir });
    execFileSync('unzip', ['-q', 'chrome.zip'], { cwd: dir });
    fs.rmSync(path.join(dir, 'chrome.zip'));
  }
  return exe;
}

function playwright(version) {
  const dir = path.join(CACHE, `playwright-${version}`);
  const env = { ...process.env, PLAYWRIGHT_BROWSERS_PATH: path.join(dir, 'browsers') };
  if (!fs.existsSync(env.PLAYWRIGHT_BROWSERS_PATH)) {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'package.json'), '{"private":true}');
    execFileSync('npm', ['install', '--silent', `playwright-core@${version}`], { cwd: dir });
    execFileSync('npx', ['playwright-core', 'install', 'firefox', 'webkit'], { cwd: dir, env, stdio: 'ignore' });
  }
  process.env.PLAYWRIGHT_BROWSERS_PATH = env.PLAYWRIGHT_BROWSERS_PATH;
  return require(path.join(dir, 'node_modules', 'playwright-core'));
}

const usualPath = process.env.PLAYWRIGHT_BROWSERS_PATH;
const firefoxUserPrefs = { 'media.navigator.streams.fake': true, 'media.navigator.permission.disabled': true, 'media.peerconnection.ice.obfuscate_host_addresses': false };
async function launch(name) {
  if (name === 'strict') return launchBrowser(['--force-fieldtrials=WebRTC-NoSdpMangleUfrag/Enabled/']);   // Chrome after its ban on changing credentials
  const [engine, version] = name.split('@');
  if (engine === 'chrome') {
    return launchBrowser([], version ? { executablePath: chromePath(version) } : {});
  }
  if (usualPath === undefined) delete process.env.PLAYWRIGHT_BROWSERS_PATH; else process.env.PLAYWRIGHT_BROWSERS_PATH = usualPath;
  return (version ? playwright(version) : current)[engine].launch(engine === 'firefox' ? { firefoxUserPrefs } : {});
}

async function open(browser, name, url) {
  const context = await (browser.newContext ?? browser.createBrowserContext).call(browser);
  const page = await context.newPage();
  page.on('pageerror', e => console.log(`  ${name}: ${e.message}`));
  // This is about what two browsers manage on their own.
  await (page.addInitScript ?? page.evaluateOnNewDocument).call(page, () => { try { localStorage['pair2peer.settings'] ??= '{"internet":false}'; } catch { /* about:blank */ } });
  if (name.startsWith('webkit')) await page.addInitScript(ip => {   // as in browsers.mjs
    // And let the app think its front camera is on. This video never plays.
    navigator.mediaDevices.getUserMedia = async () => new MediaStream();
    HTMLMediaElement.prototype.play = async () => {};
    const { get } = Object.getOwnPropertyDescriptor(RTCPeerConnection.prototype, 'localDescription');
    Object.defineProperty(RTCPeerConnection.prototype, 'localDescription', { get() {
      const d = get.call(this);
      return d && { type: d.type, sdp: d.sdp.replace(/\S+\.local/g, ip) };
    } });
  }, lanAddress());
  await page.goto(url);
  for (let i = 0; i < 100 && !await page.evaluate(() => window.pair2peer?.code?.length > 0); i++) await sleep(50);
  return page;
}

const server = await startServer();
const code = p => p.evaluate(() => Array.from(pair2peer.code ?? []));
const scan = (p, c) => p.evaluate(x => void pair2peer.accept(x), c);
async function connects(pages, ms) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(20)) {
    if ((await Promise.all(pages.map(p => p.evaluate(() => pair2peer.connected)))).every(Boolean)) return true;
  }
  return false;
}

const TIMES = Number(process.env.TIMES) || 3;
let failed = 0;

// Held face to face: each camera sees the other's screen, whatever is on it, one a little later.
async function face(one, other) {
  const times = [];
  for (let i = 0; i < TIMES; i++) {
    const browsers = [await launch(one), await launch(other)];
    let on = true;
    try {
      const [a, b] = [await open(browsers[0], one, server.url), await open(browsers[1], other, server.url)];
      await sleep(1000);
      const watch = async (eye, screen, delay) => {
        for (await sleep(delay); on; await sleep(150)) {
          const seen = await code(screen);
          if (on && seen.length) await scan(eye, seen);
        }
      };
      const t = Date.now();
      const eyes = [watch(a, b, i % 2 * 300), watch(b, a, 300 - i % 2 * 300)];
      if (await connects([a, b], 5000)) times.push(Date.now() - t);
      on = false;
      await Promise.allSettled(eyes);
    } finally {
      on = false;
      for (const b of browsers) await Promise.race([b.close().catch(() => {}), sleep(3000)]);
    }
  }
  const ok = times.length === TIMES;
  if (!ok) failed++;
  times.sort((x, y) => x - y);
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${one.padEnd(14)} == ${other.padEnd(14)} ${times.length}/${TIMES} face to face${times.length ? ` (${times[times.length >> 1]} ms, slowest ${times.at(-1)})` : ''}`);
}

async function pair(shows, scans) {
  if (process.env.FACE) return;
  const count = { one: 0, two: 0, none: 0 };
  const times = [];
  for (let i = 0; i < TIMES; i++) {
    const browsers = [await launch(shows), await launch(scans)];
    try {
      const [a, b] = [await open(browsers[0], shows, server.url), await open(browsers[1], scans, server.url)];
      await sleep(1000);
      const t = Date.now();
      await scan(b, await code(a));
      if (await connects([a, b], 6000)) { count.one++; times.push(Date.now() - t); continue; }
      await scan(a, await code(b));
      count[await connects([a, b], 8000) ? 'two' : 'none']++;
    } finally {
      for (const b of browsers) await Promise.race([b.close().catch(() => {}), sleep(3000)]);
    }
  }
  const ok = !count.none && (!count.two || EXPECT_TWO(scans));
  if (!ok) failed++;
  times.sort((x, y) => x - y);
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${shows.padEnd(14)} <- ${scans.padEnd(14)} ${count.one}/${TIMES} with one scan${times.length ? ` (${times[times.length >> 1]} ms)` : ''}${count.two ? `, ${count.two} with two` : ''}${count.none ? `, ${count.none} NOT AT ALL` : ''}`);
}

for (const name of process.argv.slice(2).length ? process.argv.slice(2) : ALL) {
  await pair(name, name);
  await face(name, name);
  for (const other of ['chrome', 'firefox', 'webkit']) {
    await pair(name, other);
    await pair(other, name);
    await face(name, other);
  }
}
await server.close();
process.exit(failed ? 1 : 0);
