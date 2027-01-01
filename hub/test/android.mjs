// A whole Android phone, in the hub's own Wi-Fi: does Android bring up the app by itself, and does it work in that window? It's the emulator with Google's own image, and its Wi-Fi ends at this computer, where
// what the hub does for a real one is in place. Only the radio is missing, and the camera that reads the code.
//
//   npm run build && (cd hub && npm install) && sudo env "PATH=$PATH" "ANDROID_HOME=$ANDROID_HOME" node hub/test/android.mjs [API level, such as 36]
//
// Needs root, /dev/kvm, dnsmasq, nftables, and from the Android SDK: emulator, platform-tools, and "system-images;android-36;google_apis;x86_64".
// SHOTS=<folder> keeps pictures of the screen.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, execSync, spawn } from 'node:child_process';
import puppeteer from 'puppeteer-core';
import { startHub } from '../hub.mjs';
import { openPorts } from '../portal.mjs';
import { PORTS, openWifi, wifiOf } from '../wifi.mjs';

const api = process.argv[2] ?? '36', sdk = process.env.ANDROID_HOME, tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'android-')), TAP = 'hubtap0';
const DIST = new URL('../../dist', import.meta.url).pathname, sleep = ms => new Promise(r => setTimeout(r, ms));
process.env.ANDROID_USER_HOME = process.env.ANDROID_AVD_HOME = tmp;
const sh = (...args) => execFileSync(args[0], args.slice(1), { stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 1 << 26 });
const adb = (...args) => { try { return sh(path.join(sdk, 'platform-tools/adb'), ...args).toString(); } catch (err) { return `${err.stdout ?? ''}${err.stderr ?? ''}`; } };
const on = command => adb('shell', command), t0 = Date.now(), say = (...what) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}]`, ...what);
const running = [];
const end = code => { for (const p of running) p.kill('SIGKILL'); try { execSync(`ip link del ${TAP}; nft delete table inet pair2peer_hub`, { stdio: 'ignore', shell: '/bin/sh' }); } catch { /* gone */ } process.exit(code); };

// ---------- the Wi-Fi, without NetworkManager and without a radio ----------

const state = path.join(tmp, 'hub'), own = { ...wifiOf(state, 'Kitchen') }, config = path.join(tmp, 'dnsmasq.conf'), net = own.address.slice(0, own.address.lastIndexOf('.'));
sh('ip', 'tuntap', 'add', 'dev', TAP, 'mode', 'tap'); sh('ip', 'addr', 'add', `${own.address}/24`, 'dev', TAP); sh('ip', 'link', 'set', TAP, 'up');
await openWifi({ ...own, internet: !!process.env.ONLINE, config, run: async (program, args) => {
  if (program === 'nft') return sh(program, ...args).toString();
  if (program === 'nmcli' && args.includes('DEVICE,TYPE,STATE,CONNECTION')) return `${TAP}:wifi:disconnected:`;
  if (program === 'nmcli' && args.includes('WIFI-PROPERTIES.AP')) return 'WIFI-PROPERTIES.AP:yes';
  if (program === 'nmcli') return '';
  throw Object.assign(new Error('not here'), { code: 'ENOENT' });
} });
const dns = spawn('dnsmasq', ['--no-daemon', `--conf-file=${config}`, `--interface=${TAP}`, '--bind-interfaces', '--except-interface=lo', `--dhcp-range=${net}.10,${net}.254,60m`, `--dhcp-leasefile=${tmp}/leases`, '--log-dhcp', '--log-queries'], { stdio: ['ignore', 'ignore', 'pipe'] });
running.push(dns);
dns.stderr.on('data', d => { for (const line of String(d).split('\n')) if (/DHCPACK|error|failed|vendor class|query/.test(line)) say('dnsmasq:', line.slice(0, 160)); });
if (process.env.ONLINE) { fs.writeFileSync('/proc/sys/net/ipv4/ip_forward', '1'); execSync(`iptables -t nat -A POSTROUTING -s ${net}.0/24 ! -d ${net}.0/24 -j MASQUERADE; iptables -I FORWARD -i ${TAP} -j ACCEPT; iptables -I FORWARD -o ${TAP} -j ACCEPT`); }
const ports = await openPorts(own.address, PORTS);
ports.web.prependListener('request', req => say('page:', req.socket.remoteAddress, req.method, req.headers.host, req.url.slice(0, 60), '|', (req.headers['user-agent'] ?? '').slice(0, 220)));
const hub = await startHub({ name: 'Kitchen', state, files: DIST, internet: process.env.ONLINE ? null : false, wifi: { ...own, ports }, log: text => say('hub:', text) });
say('the hub is on:', hub.label, 'online:', hub.online);

// ---------- the phone ----------

const image = `system-images;android-${api};google_apis;x86_64`;
execSync(`echo no | "${sdk}/cmdline-tools/latest/bin/avdmanager" create avd -n phone -k "${image}" --device pixel_7`, { stdio: ['ignore', 'ignore', 'pipe'] });
const emulator = spawn(path.join(sdk, 'emulator/emulator'), ['-avd', 'phone', '-no-window', '-no-audio', '-no-boot-anim', '-gpu', 'swiftshader_indirect', '-no-snapshot', '-no-metrics', ...(process.env.EMU ?? `-feature -WiFiPacketStream -wifi-tap ${TAP}`).split(' ').filter(Boolean)], { stdio: ['ignore', 'pipe', 'pipe'] });
running.push(emulator);
let said = '';
for (const s of [emulator.stdout, emulator.stderr]) s.on('data', d => { said += d; });
emulator.once('exit', code => { say(`the emulator ended (${code}):\n${said.slice(-3000)}`); end(1); });
adb('start-server');
for (const until = Date.now() + 400000; on('getprop sys.boot_completed').trim() !== '1';) { if (Date.now() > until) { say(said.slice(-3000)); end(1); } await sleep(1000); }
say('it has started:', on('getprop ro.build.version.release; getprop ro.build.version.sdk; getprop ro.build.version.security_patch').trim().split(/\s+/).join(' | '));
if (process.env.V) say(said.slice(0, 7000));
for (const name of ['com.android.chrome', 'com.google.android.webview']) say(name, on(`dumpsys package ${name} | grep -m1 versionName`).trim());

const shot = name => {
  if (!process.env.SHOTS) return;
  fs.mkdirSync(process.env.SHOTS, { recursive: true });
  fs.writeFileSync(path.join(process.env.SHOTS, `${name}.png`), sh(path.join(sdk, 'platform-tools/adb'), 'exec-out', 'screencap', '-p'));
};
/** What's on the screen, as { text, x, y }. */
const screen = () => { on('uiautomator dump /sdcard/screen.xml'); return [...on('cat /sdcard/screen.xml').matchAll(/<node [^>]*?text="([^"]*)"[^>]*?content-desc="([^"]*)"[^>]*?bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/g)].map(([, text, desc, a, b, c, d]) => ({ text: text || desc, x: (Number(a) + Number(c)) >> 1, y: (Number(b) + Number(d)) >> 1 })).filter(n => n.text); };
const texts = () => screen().map(n => n.text).join(' | ').slice(0, 1500);

await sleep(5000);
// Somebody chooses it, as with a code, and doesn't just come by.
say('joining:', on('cmd wifi forget-network 0; sleep 1; cmd wifi connect-network AndroidWifi open').trim().replace(/\s+/g, ' '));
for (const until = Date.now() + 60000; Date.now() < until && !/captivePortalDetected/i.test(on('dumpsys connectivity'));) await sleep(300);
say('Android has found the page'); await sleep(1200); shot('0-found');
say('network:', on('cmd wifi status').trim().split('\n').slice(0, 6).join(' | ').slice(0, 900));
say('connectivity:', (on('dumpsys connectivity').match(/NetworkAgentInfo\{[^\n]*/g) ?? []).map(l => l.slice(0, 700)).join('\n   '));
shot('1-home');
on('cmd statusbar expand-notifications'); await sleep(2500);
say('notifications:', texts()); shot('2-notifications');
let it = screen().find(n => /sign in/i.test(n.text));
if (!it) { await sleep(20000); it = screen().find(n => /sign in/i.test(n.text)); say('again:', texts()); }
if (!it) { say('no notification'); say(on('dumpsys notification --noredact | grep -i -A14 "captive\\|SIGN_IN\\|Sign in" | head -60')); end(1); }
on(`input tap ${it.x} ${it.y}`);
say('tapped:', it.text);
await sleep(4000);
// It was one of several in a row, and now it's by itself.
if (!/CaptivePortalLogin/.test(on('dumpsys activity activities | grep -i ResumedActivity'))) { say(texts()); shot('2b'); const more = screen().find(n => /^expand$/i.test(n.text)); if (more) { on(`input tap ${more.x} ${more.y}`); await sleep(2000); } it = screen().find(n => /sign in/i.test(n.text)); if (it) { on(`input tap ${it.x} ${it.y}`); say('tapped again:', it.text); } }
for (const until = Date.now() + 40000; Date.now() < until && !hub.group.size;) await sleep(200);
say(hub.group.size ? 'in' : 'NOT IN', hub.group.links.map(l => `${l.name} as ${l.as}`).join());
await sleep(1500); shot('3-app');
say('on top:', on('dumpsys activity activities | grep -m2 -i "ResumedActivity"').trim().slice(0, 300));
say('screen:', texts());

// ---------- inside of that window ----------

const sockets = on('cat /proc/net/unix').match(/@(webview_devtools_remote_\d+|chrome_devtools_remote)/g) ?? [];
say('sockets:', sockets.join());
for (const socket of new Set(sockets)) {
  adb('forward', 'tcp:9333', `localabstract:${socket.slice(1)}`);
  try {
    const browser = await puppeteer.connect({ browserURL: 'http://127.0.0.1:9333', defaultViewport: null }), pages = await browser.pages();
    for (const page of pages) say(socket, page.url().slice(0, 80), JSON.stringify(await page.evaluate(() => ({ secure: isSecureContext, rtc: typeof RTCPeerConnection, subtle: !!crypto.subtle, size: [innerWidth, innerHeight, devicePixelRatio], ua: navigator.userAgent, status: document.querySelector('#status')?.textContent, members: window.pair2peer?.members, phase: window.pair2peer?.phase, text: document.body.innerText.slice(0, 900) }))));
    await browser.disconnect();
  } catch (err) { say(socket, err.message); }
}
say('connectivity:', (on('dumpsys connectivity').match(/NetworkAgentInfo\{[^\n]*/g) ?? []).map(l => l.slice(0, 500)).join('\n   '));
end(hub.group.size ? 0 : 1);
