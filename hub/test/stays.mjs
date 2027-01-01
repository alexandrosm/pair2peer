// A hub that stays: it's installed with one command, starts again by itself, and can be taken away again. This changes the computer that it runs on, so it's meant for one that is thrown away afterwards, such as
// GitHub's. Linux with systemd (and sudo without a password), a Mac, or Windows.
//
//   npm run build && node hub/test/stays.mjs yes         RADIO=1: with a Wi-Fi of its own, and a phone in it, see wifi.mjs (Linux)
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, execSync, spawn } from 'node:child_process';
import { launchBrowser, openApp, sleep, startServer } from '../../test/e2e/helpers.mjs';
import { linkToCode } from '../../src/codec/link.js';

if (process.argv[2] !== 'yes') { console.log('This installs a hub on this computer, and takes it away again. If you want that: node hub/test/stays.mjs yes'); process.exit(); }
const { platform } = process, tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'stays-')), state = path.join(tmp, 'the hub'), tgz = new URL('../../dist/hub.tgz', import.meta.url), radio = !!process.env.RADIO;
// As somebody would type it.
const npx = (...args) => execFileSync(platform === 'win32' ? 'npx.cmd' : 'npx', ['--yes', `file:${platform === 'win32' ? tgz.pathname.slice(1) : tgz.pathname}`, ...args, '--state', platform === 'win32' ? `"${state}"` : state], { cwd: tmp, encoding: 'utf8', shell: platform === 'win32', stdio: ['ignore', 'pipe', 'inherit'] });
const sh = c => { try { return execSync(c, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim(); } catch (err) { return `${err.stdout}${err.stderr}`.trim(); } };
const until = async (what, fn, ms = 20000) => { for (const end = Date.now() + ms; ;) { const it = await fn(); if (it) return it; if (Date.now() > end) throw new Error(`no ${what} within ${ms / 1000} s`); await sleep(200); } };
const say = (text, t) => console.log(`ok   ${text}${t ? ` (${Date.now() - t} ms)` : ''}`);
/** Those of the hub, as one text. With Node 20 there are two (cli.mjs). */
const pid = () => (platform === 'win32' ? sh('powershell -NoProfile -Command "(Get-CimInstance Win32_Process -Filter \\"Name=\'node.exe\'\\" | Where-Object { $_.CommandLine -like \'*--stays*\' }).ProcessId"') : sh('pgrep -f "[p]air2peer-hub.mjs --state"')).split(/\s+/).join();

// A Mac asks whether the hub may talk to others in the network. There's nobody at GitHub's, so this presses the button.
const allow = platform === 'darwin' && spawn('sh', ['-c', `while sleep 1; do osascript -e 'tell application "System Events" to tell process "UserNotificationCenter" to click button "Allow" of window 1' && echo pressed; done`], { stdio: ['ignore', 'pipe', 'ignore'] });
let pressed = 0;
if (allow) allow.stdout.on('data', () => pressed++);

let t = Date.now(), failed = null;
const web = await startServer(), browser = await launchBrowser();
try {
  const said = npx('install', '--name', 'Spark', '--here');
  const [link] = /^HTTPS?:\S+$/m.exec(said) ?? [];
  assert.ok(link, said);
  assert.match(said, /^Spark is on\.[\s\S]*From now on it starts with this computer/m);
  say('one command installs it, and it is on', t);
  if (/only once you've allowed that/.test(said)) { await sleep(100); assert.ok(pressed); say('this Mac has asked whether it may talk to phones, and somebody has said yes'); }
  assert.ok(fs.readdirSync(state).includes('shown.json'));
  if (platform !== 'win32') assert.equal(fs.statSync(path.join(state, 'shown.json')).mode & 0o77, 0);
  assert.ok(npx('code').includes(link));
  say('it shows its code once more');

  const a = await openApp(browser, web.url), isIn = d => d.page.waitForFunction(() => window.pair2peer?.members.some(m => m.hub && m.open), { timeout: 30000 });
  t = Date.now();
  await a.page.waitForFunction(() => window.pair2peer?.phase === 'offering', { timeout: 15000 });
  await a.page.evaluate(c => pair2peer.accept(c), Array.from(linkToCode(link)));
  await isIn(a);
  say('a phone is in', t);

  // It has no time to say goodbye.
  const first = await until('process', pid);
  t = Date.now();
  for (const id of first.split(',')) try { process.kill(Number(id), 'SIGKILL'); } catch { /* it has gone with the other one */ }
  if (platform === 'win32') {
    console.log('     (Windows starts it again when somebody signs in)');
    const command = /REG_SZ\s+(.*)$/m.exec(sh('reg query HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run /v pair2peer-hub'))[1].trim();
    execSync(`start "" ${command}`, { stdio: 'ignore' });
  }
  const second = await until('new process', () => { const now = pid(); return now && now !== first && now; }, 30000);
  await a.page.waitForFunction(() => !window.pair2peer.members.some(m => m.open), { timeout: 60000 }).catch(() => {});
  await isIn(a).catch(async () => { await a.page.reload(); await isIn(a); });
  say(`it's on again (${first}, and now ${second}), and the phone is back`, t);
  if (platform === 'linux') {
    assert.equal(sh('systemctl is-enabled pair2peer-hub.service'), 'enabled');
    assert.equal(sh(`stat -c '%U %a' /usr/local/lib/pair2peer-hub/pair2peer-wifi.mjs`), 'root 644', 'nobody else can change what root may run');
    assert.ok(!sh('journalctl -u pair2peer-hub --no-pager').includes(link), 'its code is not in the log');
  }
  await a.context.close();

  let its = link;
  if (radio) {
    sh('sudo modprobe mac80211_hwsim radios=2; sleep 2');
    const again = npx('install', '--name', 'Spark', '--wifi', 'Kitchen', '--offline'), [code] = /^WIFI:.*$/m.exec(again) ?? [], [, address] = /http:\/\/([\d.]+)/.exec(again), [, password] = /password is (\S+)/.exec(again);
    assert.ok(its = code, again);
    const wifi = () => sh('iw dev wlan0 info');
    assert.match(wifi(), /ssid Kitchen[\s\S]*type AP/);
    say('with a Wi-Fi of its own');
    t = Date.now();
    sh('sudo systemctl kill --signal=SIGKILL pair2peer-hub.service');
    await until('end of the Wi-Fi', () => !/type AP/.test(wifi()), 15000);
    await until('Wi-Fi again', () => /type AP/.test(wifi()), 40000);
    say('which goes when the hub does, and comes back with it', t);
    await sleep(3000);
    sh(`sudo ip netns add phone; sudo nmcli device set wlan1 managed no; sudo iw phy $(cat /sys/class/net/wlan1/phy80211/name) set netns name phone; printf 'network={\\n ssid="Kitchen"\\n psk="${password}"\\n}\\n' > ${tmp}/w.conf; sudo ip netns exec phone wpa_supplicant -B -i wlan1 -c ${tmp}/w.conf; for i in $(seq 60); do sudo ip netns exec phone iw dev wlan1 link | grep -q Connected && break; sleep 0.25; done; sudo ip netns exec phone ip addr add ${address.replace(/\d+$/, '77')}/24 dev wlan1`);
    assert.match(sh(`sudo ip netns exec phone curl -s -m 5 -i -H 'Host: connectivitycheck.gstatic.com' http://${address}/generate_204`), new RegExp(`302[\\s\\S]*Location: http://${address}/#`));
    say('and the app comes up in there');
    sh('sudo ip netns del phone');
  }

  // The same again, for a newer version. It remembers what it's called, and its code is the same one.
  t = Date.now();
  const once = npx('install');
  assert.ok(once.includes(its) && /^Spark is on\./m.test(once), once);
  say('installed once more, and its code is the same one', t);

  assert.match(npx('uninstall'), /doesn't start with this computer any more/);
  await until('end of it', () => !pid(), 10000);
  assert.ok(fs.existsSync(path.join(state, 'key.pem')), 'its key stays');
  if (platform === 'linux') {
    assert.equal(sh('ls /etc/systemd/system | grep pair2peer; ls /usr/local/lib | grep pair2peer; ls /run | grep pair2peer'), '');
    if (radio) assert.doesNotMatch(sh('iw dev wlan0 info'), /type AP/);
  }
  say('one more command, and nothing is left but its key');
} catch (err) {
  failed = err;
  console.log(`FAIL ${err.stack}`);
  if (platform === 'linux') console.log(sh('systemctl status pair2peer-hub.service --no-pager; journalctl -u pair2peer-hub -u pair2peer-hub-wifi@* -u pair2peer-hub-wifi.socket --no-pager | tail -60'));
  if (platform === 'darwin') console.log(sh(`cat "${state}/log.txt"; launchctl print gui/$(id -u)/io.github.alexandrosm.pair2peer-hub | head -40`));
  try { npx('uninstall'); } catch { /* then it isn't there */ }
}
allow?.kill?.();
await browser.close();
await web.close();
process.exit(failed ? 1 : 0);
