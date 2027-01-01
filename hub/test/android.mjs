// A whole Android phone in the hub's own Wi-Fi: does Android bring up the app by itself, and does everything work in the window that it does that in? It's the emulator with Google's own image. Its Wi-Fi ends
// at this computer, where there is what the hub makes for real phones. So only the radio is missing, and the camera that reads the code: the phone joins because we tell it to.
//
//   npm run build && (cd hub && npm install) && sudo env "PATH=$PATH" "ANDROID_HOME=$ANDROID_HOME" node hub/test/android.mjs [API level, such as 36]
//
// Needs root, /dev/kvm, dnsmasq, nftables, and from the Android SDK: emulator, platform-tools, cmdline-tools, and "system-images;android-36;google_apis;x86_64". ONLINE=1: the hub is online. V=1 for logs.
// SHOTS=<folder> keeps pictures of the screen. THEN=<file>: once the phone is in, go on with what that file exports, for trying things out.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, execSync, spawn } from 'node:child_process';
import puppeteer from 'puppeteer-core';
import { startHub } from '../hub.mjs';
import { openPorts } from '../portal.mjs';
import { PORTS, openWifi, wifiOf } from '../wifi.mjs';

const api = process.argv[2] ?? '36', sdk = process.env.ANDROID_HOME, online = !!process.env.ONLINE, tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'android-')), TAP = 'hubtap0', SSID = 'AndroidWifi';
const DIST = path.resolve(process.env.DIST || new URL('../../dist', import.meta.url).pathname), sleep = ms => new Promise(r => setTimeout(r, ms));
process.env.ANDROID_USER_HOME = process.env.ANDROID_AVD_HOME = tmp;
const sh = (...args) => execFileSync(args[0], args.slice(1), { stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 1 << 26 });
const adb = (...args) => { try { return sh(path.join(sdk, 'platform-tools/adb'), ...args).toString(); } catch (err) { return `${err.stdout ?? ''}${err.stderr ?? ''}`; } };
const on = command => adb('shell', command).trim(), t0 = Date.now(), at = () => `[${((Date.now() - t0) / 1000).toFixed(1)}]`, say = (...what) => console.log(at(), ...what), log = (...what) => { if (process.env.V) say(...what); };
const running = [], end = code => {
  for (const p of running) p.kill('SIGKILL');
  for (const c of [`ip link del ${TAP}`, 'nft delete table inet pair2peer_hub', 'nft delete table ip hubtest']) try { execSync(c, { stdio: 'ignore' }); } catch { /* it's gone */ }
  process.exit(code);
};
const until = async (what, fn, ms = 30000) => { for (const end = Date.now() + ms; ;) { const it = await fn(); if (it) return it; if (Date.now() > end) throw new Error(`no ${what} within ${ms / 1000} s`); await sleep(200); } };

// ---------- the Wi-Fi, without NetworkManager and without a radio ----------

const state = path.join(tmp, 'hub'), own = wifiOf(state, 'Kitchen'), config = path.join(tmp, 'dnsmasq.conf'), net = own.address.slice(0, own.address.lastIndexOf('.'));
sh('ip', 'tuntap', 'add', 'dev', TAP, 'mode', 'tap');
sh('ip', 'addr', 'add', `${own.address}/24`, 'dev', TAP);
sh('ip', 'link', 'set', TAP, 'up');
await openWifi({ ...own, internet: online, config, run: async (program, args) => {
  if (program === 'nft') return sh(program, ...args).toString();
  if (program !== 'nmcli') throw Object.assign(new Error('not here'), { code: 'ENOENT' });
  return args.includes('DEVICE,TYPE,STATE,CONNECTION') ? `${TAP}:wifi:disconnected:` : args.includes('WIFI-PROPERTIES.AP') ? 'WIFI-PROPERTIES.AP:yes' : '';
} });
running.push(spawn('dnsmasq', ['--no-daemon', `--conf-file=${config}`, `--interface=${TAP}`, '--bind-interfaces', '--except-interface=lo', `--dhcp-range=${net}.10,${net}.254,60m`, `--dhcp-leasefile=${tmp}/leases`], { stdio: 'ignore' }));
if (online) {
  fs.writeFileSync('/proc/sys/net/ipv4/ip_forward', '1');
  sh('nft', `table ip hubtest {\n chain post {\n type nat hook postrouting priority srcnat;\n ip saddr ${net}.0/24 ip daddr != ${net}.0/24 masquerade\n }\n}\n`);
  for (const way of ['-i', '-o']) try { sh('iptables', '-I', 'FORWARD', way, TAP, '-j', 'ACCEPT'); } catch { /* nothing in the way here */ }
}
const ports = await openPorts(own.address, PORTS), pages = [];
ports.web.prependListener('request', req => { pages.push({ at: Date.now(), host: req.headers.host, url: req.url }); log('page:', req.method, req.headers.host, req.url.slice(0, 60), '|', (req.headers['user-agent'] ?? '').slice(0, 150)); });
const hub = await startHub({ name: 'Kitchen', state, files: DIST, internet: online ? null : false, wifi: { ...own, ports }, log: text => log('hub:', text) });
assert.equal(hub.online, online);

// ---------- the phone ----------

execSync(`echo no | "${sdk}/cmdline-tools/latest/bin/avdmanager" create avd -n phone -k "system-images;android-${api};google_apis;x86_64" --device pixel_7`, { stdio: ['ignore', 'ignore', 'pipe'] });
// (In the emulator's usual way its Wi-Fi ends in another program, which takes no TAP.)
const emulator = spawn(path.join(sdk, 'emulator/emulator'), ['-avd', 'phone', '-no-window', '-no-audio', '-no-boot-anim', '-gpu', 'swiftshader_indirect', '-no-snapshot', '-no-metrics', '-feature', '-WiFiPacketStream', '-wifi-tap', TAP], { stdio: ['ignore', 'pipe', 'pipe'] });
running.push(emulator);
let said = '';
for (const s of [emulator.stdout, emulator.stderr]) s.on('data', d => { said += d; });
emulator.once('exit', code => { say(`the emulator ended (${code}):\n${said.slice(-3000)}`); end(1); });

const shot = name => { if (process.env.SHOTS) { fs.mkdirSync(process.env.SHOTS, { recursive: true }); fs.writeFileSync(path.join(process.env.SHOTS, `${name}.png`), sh(path.join(sdk, 'platform-tools/adb'), 'exec-out', 'screencap', '-p')); } };
/** What's on the screen, as { text, x, y }. */
const screen = () => {
  on('uiautomator dump /sdcard/screen.xml');
  return [...on('cat /sdcard/screen.xml').matchAll(/<node [^>]*?text="([^"]*)"[^>]*?content-desc="([^"]*)"[^>]*?bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/g)].map(([, text, about, a, b, c, d]) => ({ text: text || about, x: (Number(a) + Number(c)) >> 1, y: (Number(b) + Number(d)) >> 1 })).filter(n => n.text);
};
const onTop = () => /ResumedActivity[^\n]* ([\w.]+\/[\w.]+)/.exec(on('dumpsys activity activities'))?.[1] ?? '';
const wifiState = () => on('dumpsys connectivity').split('\n').find(line => /NetworkAgentInfo\{.*WIFI CONNECTED/.test(line)) ?? '';
/** Somebody chooses the Wi-Fi, as with a code. */
const join = () => on(`cmd wifi connect-network ${SSID} open`);
/** Taps what Android says about the Wi-Fi, and waits for its window. */
const signIn = async () => {
  let asked = Date.now();
  await until('word from Android', () => {
    if (!/CONNECTED/.test(wifiState()) && Date.now() - asked > 15000) { log('it has lost the Wi-Fi'); join(); asked = Date.now(); }
    on('cmd statusbar expand-notifications');
    const all = screen(), it = all.find(n => /^sign in to/i.test(n.text)), more = all.find(n => /^expand$/i.test(n.text));
    log('on screen:', all.map(n => n.text).join(' | ').slice(0, 400));
    if (!it) return false;
    if (process.env.SHOTS) shot(`notification-${Math.round((Date.now() - t0) / 1000)}`);
    on(`input tap ${it.x} ${it.y}`);
    for (let i = 0; i < 20; i++) if (/CaptivePortalLogin/.test(onTop())) return true;
    if (more) on(`input tap ${more.x} ${more.y}`);         // it was one of several in a row
    return false;
  }, 90000);
};
/** The page in that window, or in Chrome. */
const inspect = async (socket, fn) => {
  const name = await until(`page in ${socket}`, () => on('cat /proc/net/unix').match(new RegExp(`@(${socket}[\\w]*)`))?.[1]);
  adb('forward', 'tcp:9333', `localabstract:${name}`);
  const browser = await puppeteer.connect({ browserURL: 'http://127.0.0.1:9333', defaultViewport: null });
  try { return await (await browser.pages()).find(p => p.url().includes(own.address)).evaluate(fn); } finally { await browser.disconnect(); }
};

try {
  adb('start-server');
  await until('phone', () => on('getprop sys.boot_completed') === '1', 400000);
  say(`Android ${on('getprop ro.build.version.release')} (${on('getprop ro.build.version.security_patch')}), WebView ${/versionName=(\S+)/.exec(on('dumpsys package com.google.android.webview'))?.[1]}, Chrome ${/versionName=(\S+)/.exec(on('dumpsys package com.android.chrome'))?.[1]}, mobile data is on. The hub is ${online ? 'online' : 'offline'}`);
  await sleep(8000);
  on('cmd wifi forget-network 0; sleep 1');
  join();
  let t = Date.now();
  await until('question whether it\'s online', () => pages.some(p => p.url === '/generate_204' && p.at > t), 60000);
  say(`it has joined, and looks whether it's online (${Date.now() - t} ms)`);
  await until('finding', () => /CaptivePortalDetected/i.test(wifiState()));
  await signIn();
  t = Date.now();
  await until('phone at the hub', () => hub.group.size === 1);
  say(`ok: in ${Date.now() - t} ms after the tap, as a ${hub.group.links[0].as}`);
  const { secure, members, width, height, agent } = await inspect('webview_devtools_remote', () => ({ secure: isSecureContext, members: pair2peer.members, width: innerWidth, height: innerHeight, agent: navigator.userAgent }));
  assert.deepEqual([secure, members.length, members[0].open, members[0].relayed], [false, 1, true, false]);
  log('window:', width, height, agent);
  await until('code in the window', () => inspect('webview_devtools_remote', () => pair2peer.shown?.startsWith?.('WIFI:')));
  await sleep(6000);
  assert.equal(await inspect('webview_devtools_remote', () => pair2peer.shown), hub.label);
  shot('app');
  say('ok: it shows the hub\'s one code to others');
  assert.match(wifiState(), /CaptivePortalDetected/i);
  assert.match(onTop(), /CaptivePortalLogin/, 'the window stays');

  if (process.env.THEN) {
    await (await import(path.resolve(process.env.THEN))).default({ on, adb, screen, shot, hub, say, log, until, join, signIn, inspect, wifiState, onTop, own, sleep, pages, online });
    end(0);
  }

  // Away, and back by the notification.
  on('input keyevent KEYCODE_BACK');
  t = Date.now();
  await sleep(2000);
  shot('home');
  for (const end = Date.now() + 90000; Date.now() < end && hub.group.size;) await sleep(200);
  say(hub.group.size ? 'the page goes on after the window has been closed' : `closed the window, and the hub knows after ${Date.now() - t} ms`);
  if (!online) {
    await signIn();
    t = Date.now();
    await until('phone at the hub', () => hub.group.size === 1);
    say(`ok: back in ${Date.now() - t} ms after the tap`);
    await sleep(500);
    assert.equal(hub.people.list.length, 1, 'it is the same one');
    shot('back');
  } else {
    t = Date.now();
    for (const end = Date.now() + 120000; Date.now() < end && !/[^_]VALIDATED|IS_VALIDATED/.test(wifiState());) await sleep(1000);
    say(/IS_VALIDATED/.test(wifiState()) ? `ok: Android has found out that this Wi-Fi is online (${Date.now() - t} ms)` : 'Android still waits for somebody to sign in');
    log(wifiState().slice(0, 900));
    on('cmd connectivity airplane-mode enable; sleep 2; cmd connectivity airplane-mode disable');
    await sleep(15000);
    say(/IS_VALIDATED/.test(wifiState()) ? 'ok: after joining again, this Wi-Fi is like any other' : `joined again, and: ${wifiState().slice(0, 500)}`);
    // And the app in Chrome.
    on('echo "chrome --disable-fre --no-default-browser-check --no-first-run" > /data/local/tmp/chrome-command-line; am set-debug-app --persistent com.android.chrome');
    on(`am start -n com.android.chrome/com.google.android.apps.chrome.Main -a android.intent.action.VIEW -d http://${own.address}/`);
    await sleep(15000);
    shot('chrome');
    say('Chrome:', onTop(), screen().map(n => n.text).join(' | ').slice(0, 900), 'here:', hub.group.links.map(l => l.name).join());
  }
  end(0);
} catch (err) {
  say('FAILED:', err.message, '\non top:', onTop(), '\nscreen:', screen().map(n => n.text).join(' | ').slice(0, 1200), '\nWi-Fi:', wifiState().slice(0, 900));
  shot('failed');
  end(1);
}
