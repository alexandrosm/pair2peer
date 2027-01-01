// The hub's own Wi-Fi: a phone joins it, and then? In Chrome, or in Firefox or WebKit (test/browsers has them): BROWSER=firefox. Then without what is about Android's window, since that's Chrome inside. The hub is
// started as people start it, by its command line.
//
//   npm run build && (cd hub && npm install) && sudo env "PATH=$PATH" node hub/test/wifi.mjs [part of a scenario's name…]      V=1 for logs
//
// Without a radio: there are cables instead, between computers that are network namespaces, and bin/nmcli does what NetworkManager would. Needs root, ip, nft, dnsmasq and udhcpc, and does nothing without them.
//
//   the hub wh ── its Wi-Fi 198.18.x.1/24 ── phones wa and wb        the hub wh ── at home 192.168.1.20 ── the router and the internet wi: 192.168.1.1 and 11.0.0.1
//
// RADIO=1: with three radios, which Linux pretends (mac80211_hwsim). Everything else is real: NetworkManager makes the Wi-Fi on this computer, for somebody who isn't root, and the phones join it with the password
// that is in the code (iw, wpa_supplicant). Online means the real internet then.
//
// What the phones ask for is what Android asks for. That the page comes up by itself then is Android's doing: android.mjs.

import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, execSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { nets } from '../address.mjs';

const here = fileURLToPath(import.meta.url), CHECK = 'http://connectivitycheck.gstatic.com/generate_204', radio = !!process.env.RADIO;
const WINDOW = 'Mozilla/5.0 (Linux; Android 16; Pixel 9 Build/BP2A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/143.0.0.0 Mobile Safari/537.36';
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148';
const missing = names => names.filter(name => { try { execSync(`command -v ${name}`, { stdio: 'ignore' }); return false; } catch { return true; } });

if (process.argv[2] === 'internet') {
  // Out there: knows where every name is (here), and answers Android's question. And at home there's something that is nobody's business.
  const { answerWith, readQuestion } = await import('../portal.mjs'), names = dgram.createSocket('udp4');
  names.on('message', (msg, { address, port }) => { const q = readQuestion(msg); if (q) names.send(answerWith(msg, q, '11.0.0.1'), port, address); }).bind(53, '11.0.0.1');
  http.createServer((req, res) => res.writeHead(req.url === '/generate_204' ? 204 : 200).end(req.url === '/generate_204' ? '' : 'out there')).listen(80);
  net.createServer(socket => socket.end('the printer')).listen(9100);
  console.log('ready');
} else if (process.getuid?.() !== 0 || missing(['ip', 'nft', 'dnsmasq', 'udhcpc', ...radio ? ['nmcli', 'iw', 'wpa_supplicant'] : []]).length) {
  console.log('skipped: this takes root, and ip, nft, dnsmasq and udhcpc');
} else {
  const which = process.env.BROWSER ?? 'chrome', isChrome = which === 'chrome', tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hubwifi-')), state = path.join(tmp, 'hub');
  const { default: puppeteer } = await import('puppeteer-core'), other = isChrome ? null : (await import('../../test/browsers/node_modules/playwright-core/index.mjs'))[which];
  const sh = c => execSync(c, { stdio: ['ignore', 'pipe', 'pipe'], shell: '/bin/bash' }).toString(), sleep = ms => new Promise(r => setTimeout(r, ms)), running = new Set(), browsers = [];
  const user = radio && process.env.SUDO_USER && process.env.SUDO_USER !== 'root' ? process.env.SUDO_USER : null, program = name => fileURLToPath(new URL(name, import.meta.url));
  const plain = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/proxy/i.test(name)));           // (nobody in these networks has one)
  const inside = (ns, program, args, env = {}) => { const p = spawn(...ns ? ['ip', ['netns', 'exec', ns, program, ...args]] : [program, args], { stdio: ['pipe', 'pipe', 'pipe'], env: { ...plain, ...env } }); running.add(p); p.once('exit', () => running.delete(p)); return p; };
  const within = (ns, c) => { try { return execFileSync('ip', ['netns', 'exec', ns, 'bash', '-c', c], { stdio: ['ignore', 'pipe', 'pipe'] }).toString(); } catch (err) { return `${err.stdout}`; } };
  const names = radio ? ['wa', 'wb'] : ['wh', 'wa', 'wb', 'wi', 'wx'];
  const clean = () => { for (const p of running) p.kill('SIGKILL'); sh(`for f in ${tmp}/join-*.pid; do [ -e $f ] && kill $(cat $f) 2>/dev/null; rm -f $f; done; for n in ${names.join(' ')}; do ip netns del $n 2>/dev/null; rm -rf /etc/netns/$n; done; ${radio ? 'modprobe -r mac80211_hwsim 2>/dev/null; ' : ''}true`); };
  process.on('exit', () => { clean(); fs.rmSync(tmp, { recursive: true, force: true }); });
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => process.exit(1));

  // ---------- the networks ----------

  const HUB = radio ? null : 'wh', there = radio ? { url: 'http://example.com/', says: /Example Domain/, home: [[nets()[0].address, 22]], out: ['example.com', 80] }
    : { url: 'http://elsewhere.example/', says: /^out there$/, home: [['192.168.1.20', 22], ['192.168.1.1', 9100]], out: ['11.0.0.1', 80] };
  function wire(online) {
    clean();
    sh(`set -e; for n in ${names.join(' ')}; do ip netns add $n; ip -n $n link set lo up; mkdir -p /etc/netns/$n; : > /etc/netns/$n/resolv.conf; done`);
    if (radio) return void sh(`set -e; modprobe mac80211_hwsim radios=3; udevadm settle || true; sleep 1; i=1; for n in wa wb; do
  w=$(ls /sys/class/net | grep '^wlan' | sed -n 2p); nmcli device set $w managed no; iw phy $(cat /sys/class/net/$w/phy80211/name) set netns name $n; ip -n $n link set $w name wlan0; done; nmcli device`);
    sh(`set -e
# What would be in the air
ip -n wx link add air type bridge; ip -n wx link set air up
for n in wh wa wb; do ip link add wlan0 netns $n type veth peer name v$n netns wx; ip -n wx link set v$n master air up; done
ip -n wa link set wlan0 up; ip -n wb link set wlan0 up
ip link add eth0 netns wh type veth peer name lan0 netns wi
ip -n wi addr add 192.168.1.1/24 dev lan0; ip -n wi link set lan0 up; ip -n wi addr add 11.0.0.1/32 dev lo; ip -n wi route add 198.18.0.0/15 via 192.168.1.20`);
    if (online) sh('ip -n wh addr add 192.168.1.20/24 dev eth0; ip -n wh link set eth0 up; ip -n wh route add default via 192.168.1.1; echo nameserver 11.0.0.1 > /etc/netns/wh/resolv.conf');
  }
  // What a phone does with the answer to its question for an address.
  const script = path.join(tmp, 'dhcp.sh');
  fs.writeFileSync(script, `#!/bin/bash
[ "$1" = bound ] || [ "$1" = renew ] || exit 0
ip addr flush dev "$interface"; ip addr add "$ip/\${mask:-24}" dev "$interface"; ip route replace default via "$router"; echo "nameserver $dns" > /etc/resolv.conf
echo "$ip $router $dns" > ${tmp}/lease-$1-$(ip netns identify $$)
`, { mode: 0o755 });

  // ---------- who is there ----------

  const as = user ? ['sudo', '-u', user, '-H', 'env', `PATH=${process.env.PATH}`] : [];
  const start = async ({ policy = null, args = [] } = {}) => {
    const [first, ...rest] = [...as, process.execPath, program('../cli.mjs')];
    if (policy) execFileSync(first, [...rest, 'policy', policy, '--state', state]);
    const p = inside(HUB, first, [...rest, '--wifi', 'Kitchen; "1"', '--name', 'Kitchen', '--state', state, '--here', ...radio && !isOnline ? ['--offline'] : [], ...args], radio ? {} : { PATH: `${program('bin')}:${process.env.PATH}`, WIFI_DEVICE: 'wlan0', WIFI_RUN: tmp });
    let said = '', ended = null;
    for (const s of [p.stdout, p.stderr]) s.on('data', d => { said += d; if (process.env.V) process.stdout.write(String(d).replace(/^(?=.)/gm, '       hub: ')); });
    p.once('exit', code => { ended = code; });
    for (const until = Date.now() + 30000; !/Who gets in/.test(said);) { if (ended !== null || Date.now() > until) throw new Error(`the hub doesn't start: ${said.slice(-600)}`); await sleep(50); }
    const [code] = /^WIFI:.*$/m.exec(said), [, address] = /open http:\/\/([\d.]+)/.exec(said), [, password] = /the password is (\S+)/.exec(said);
    return { code, address, password, get said() { return said; }, get ended() { return ended; }, kill: () => p.kill('SIGKILL'), stop: async () => { p.kill('SIGINT'); for (const until = Date.now() + 15000; ended === null && Date.now() < until;) await sleep(50); return ended; } };
  };
  /** The phone joins, and gets an address. Returns what it has got: [its address, the router, who knows names]. */
  const join = (ns, { password } = {}) => {
    if (radio) {
      fs.writeFileSync(path.join(tmp, `join-${ns}.conf`), `network={\n ssid="Kitchen; \\"1\\""\n psk="${password}"\n}\n`.replace('ssid="Kitchen; \\"1\\""', `ssid=${Buffer.from('Kitchen; "1"').toString('hex')}`));
      within(ns, `[ -e ${tmp}/join-${ns}.pid ] && kill $(cat ${tmp}/join-${ns}.pid); rm -f ${tmp}/join-${ns}.log; ip link set wlan0 up; wpa_supplicant -B -i wlan0 -c ${tmp}/join-${ns}.conf -P ${tmp}/join-${ns}.pid -f ${tmp}/join-${ns}.log; for i in $(seq 1 80); do iw dev wlan0 link | grep -q Connected && break; sleep 0.25; done`);
      if (!/Connected/.test(within(ns, 'iw dev wlan0 link'))) throw new Error('the phone doesn\'t get into the Wi-Fi');
    }
    within(ns, `udhcpc -i wlan0 -n -q -f -t 10 -T 1 -s ${script} 2>&1`);
    return fs.readFileSync(path.join(tmp, `lease-bound-${ns}`), 'utf8').trim().split(' ');
  };
  /** What the phone finds out if it looks whether it's online: what it's answered, and where it's sent. */
  const check = (ns, url = CHECK, ua = WINDOW) => within(ns, `curl -s -m 5 --noproxy '*' -o /dev/null -w '%{http_code} %{redirect_url}' -A '${ua}' ${url}`).trim().split(' ');

  const until = (page, fn, arg, timeout = 15000) => (isChrome ? page.waitForFunction(fn, { timeout, polling: 20 }, arg) : page.waitForFunction(fn, arg, { timeout, polling: 20 })).catch(err => { throw new Error(`${String(fn).slice(0, 90)}: ${err.message.split('\n')[0]}`); });
  /** A browser on that phone, or that window. `again`: what the last one there has kept. (Chrome asks first before it opens an http address on the web. Android's window doesn't, so it starts where that is led to.) */
  const browse = async (ns, { ua = isChrome ? WINDOW : which === 'webkit' ? IPHONE : undefined, url = CHECK, again = null } = {}) => {
    const [, to] = check(ns, url, ua ?? 'Firefox');
    const program = isChrome ? process.env.CHROME_PATH || '/usr/bin/google-chrome' : other.executablePath(), run = path.join(tmp, `browser-${ns}.sh`), profile = again ?? fs.mkdtempSync(path.join(tmp, 'phone-'));
    fs.writeFileSync(run, `#!/bin/sh\nexec ip netns exec ${ns} ${program} "$@"\n`, { mode: 0o755 });
    const b = isChrome ? await puppeteer.launch({ executablePath: run, pipe: true, userDataDir: profile, args: ['--headless=new', '--no-sandbox', '--no-proxy-server', `--user-agent=${ua}`] })
      : await other.launchPersistentContext(profile, { executablePath: run, userAgent: ua, ...(which === 'firefox' && { firefoxUserPrefs: { 'network.proxy.type': 0 } }) });
    browsers.push(b);
    const page = isChrome ? (await b.pages())[0] : b.pages()[0] ?? await b.newPage(), t = Date.now();
    // (Two iPhones look each other up by name. There's nobody here who would answer to that, so put in the address.)
    if (which === 'webkit') await page.addInitScript(ip => {
      const { get } = Object.getOwnPropertyDescriptor(RTCPeerConnection.prototype, 'localDescription');
      Object.defineProperty(RTCPeerConnection.prototype, 'localDescription', { get() { const d = get.call(this); return d && { type: d.type, sdp: d.sdp.replace(/[\w-]+\.local/g, ip) }; } });
    }, within(ns, 'ip -4 -br addr show wlan0').trim().split(/\s+/)[2].split('/')[0]);
    if (process.env.V) page.on('console', m => console.log(`       ${ns} ${((Date.now() - t) / 1000).toFixed(1)} ${m.text().slice(0, 200)}`));
    await page.goto(to || url);
    const isIn = (n = 1, ms = 15000) => until(page, k => window.pair2peer?.members.filter(m => m.open).length === k, n, ms).then(() => Date.now() - t);
    return { page, profile, isIn, ask: (fn, arg) => page.evaluate(fn, arg), close: () => b.close() };
  };

  let failed = 0, isOnline = false;
  const wanted = process.argv.slice(2), check1 = async (name, online, fn) => {
    if ((wanted.length && !wanted.some(w => name.includes(w))) || (!isChrome && /Android|page again/.test(name))) return;
    isOnline = online;
    wire(online);
    for (const old of [state, path.join(tmp, 'iw')]) fs.rmSync(old, { recursive: true, force: true });
    if (user) { fs.mkdirSync(state); execSync(`chown ${user} ${tmp} ${state}`); }
    const internet = online && !radio && inside('wi', process.execPath, [here, 'internet']), t = Date.now();
    if (internet) await new Promise(resolve => internet.stdout.once('data', resolve));
    try { await fn(); console.log(`ok   ${name} (${Date.now() - t} ms)`); } catch (err) {
      failed++;
      console.log(`FAIL ${name}: ${err.stack.split('\n').slice(0, 4).join(' ')}`);
      for (const b of browsers) for (const page of await b.pages().catch?.(() => []) ?? b.pages()) console.log('     ', page.url().slice(0, 60), await page.evaluate(() => JSON.stringify([window.pair2peer?.phase, document.querySelector('#status')?.textContent, window.pair2peer?.members])).catch(e => e.message.slice(0, 100)));
    }
    for (const b of browsers.splice(0)) await b.close().catch(() => {});
    for (const p of running) p.kill('SIGINT');
    await sleep(300);
  };

  await check1('no internet: joining is all it takes, and then there is the app. Also for the next one', false, async () => {
    const hub = await start();
    assert.equal(hub.code, `WIFI:T:WPA;S:Kitchen\\; \\"1\\";P:${hub.password};;`);
    assert.match(hub.password, /^([a-z2-9]{4}-){2}[a-z2-9]{4}$/);
    const [ip, router, dns] = join('wa', hub);
    assert.deepEqual([router, dns], [hub.address, hub.address]);
    assert.equal(ip.split('.').slice(0, 3).join('.'), hub.address.split('.').slice(0, 3).join('.'));
    const [status, to] = check('wa');
    assert.equal(status, '302');
    assert.match(to, new RegExp(`^http://${hub.address}/#k?\\d+$`));
    const a = await browse('wa'), ms = await a.isIn();
    console.log(`     in ${ms} ms after Android has asked its question`);
    assert.deepEqual(await a.ask(() => [location.host, location.hash, pair2peer.members[0].name, pair2peer.members[0].hub]), [hub.address, '', 'Kitchen', true]);
    // The code that it shows to others is that one, too.
    await until(a.page, () => pair2peer.shown?.startsWith?.('WIFI:'));
    assert.equal(await a.ask(() => pair2peer.shown), hub.code);
    await until(a.page, () => document.querySelector('#status').textContent.includes('Wi-Fi “Kitchen; "1"”'));
    join('wb', hub);
    const b = await browse('wb', { ...which !== 'firefox' && { ua: IPHONE }, url: 'http://captive.apple.com/hotspot-detect.html' });
    await Promise.all([a.isIn(2), b.isIn(2)]);
    assert.equal(check('wa')[0], '302', 'it needs that page for as long as there is no internet');
    // Somebody closes the window, and comes back by the notification.
    await a.close();
    const c = await browse('wa', { again: a.profile });
    await c.isIn();
    await c.isIn(2, 45000);                     // the other phone may take that long to believe that the first connection is gone
    assert.equal(JSON.parse(fs.readFileSync(path.join(state, 'people.json'), 'utf8')).length, 2, 'it is the same one');
  });

  await check1('whoever opens the hub by its address there is in as well, without a number', false, async () => {
    const hub = await start();
    join('wa', hub);
    const a = await browse('wa');
    await a.isIn();
    join('wb', hub);
    await (await browse('wb', { url: `http://${hub.address}/` })).isIn(2);
  });

  /** Has the hub had this phone join once more? */
  const again = ns => (radio ? (fs.readFileSync(path.join(tmp, `join-${ns}.log`), 'utf8').match(/CTRL-EVENT-CONNECTED/g) ?? []).length > 1
    : fs.existsSync(path.join(tmp, 'iw')) && fs.readFileSync(path.join(tmp, 'iw'), 'utf8').includes(`station del ${within(ns, 'cat /sys/class/net/wlan0/address').trim()}`));
  const isAgain = async ns => { for (const end = Date.now() + 60000; !again(ns); await sleep(200)) assert.ok(Date.now() < end, 'it has to join once more'); await sleep(2000); };

  await check1('the hub is online, and so are the phones, while Android goes on showing the page', true, async () => {
    const hub = await start();
    join('wa', hub);
    assert.equal(check('wa')[0], '302');
    assert.notEqual(check('wa', 'http://somewhere.example/')[0], '200', 'at first everything leads to the page');
    const a = await browse('wa');
    await a.isIn();
    assert.equal(check('wa')[0], '302', 'the page stays');
    assert.match(within('wa', `curl -s -m 5 --noproxy "*" ${there.url}`), there.says);
    await a.close();
    await isAgain('wa');
    assert.equal(check('wa')[0], '204', 'a member has left the page, and has a Wi-Fi like any other');
    // And it stays one, also if the hub has been off meanwhile. Somebody new gets the page.
    await hub.stop();
    const again = await start();
    assert.deepEqual([again.code, again.address], [hub.code, hub.address]);
    join('wa', again);
    assert.equal(check('wa')[0], '204');
    join('wb', again);
    assert.equal(check('wb')[0], '302');
  });

  await check1('an iPhone finds out at once that it is online, since it lets the page stay', true, async () => {
    join('wa', await start());
    const a = await browse('wa', { ua: IPHONE, url: 'http://captive.apple.com/hotspot-detect.html' });
    await a.isIn();
    await sleep(200);
    assert.equal(check('wa', 'http://captive.apple.com/hotspot-detect.html', IPHONE)[0], '200');
    await sleep(1000);
    await a.isIn();
  });

  for (const [who, online, policy] of [['a guest', true, 'exhibit'], ['anybody, without internet,', false, 'home']]) await check1(`${who} finds the page again after closing it, since the phone joins once more`, online, async () => {
    join('wa', await start({ policy }));
    const a = await browse('wa');
    await a.isIn();
    await sleep(1000);
    assert.ok(!again('wa'));
    await a.close();
    await isAgain('wa');
    assert.equal(check('wa')[0], '302');
    if (online) assert.match(within('wa', `curl -s -m 5 --noproxy "*" ${there.url}`), there.says);
    await (await browse('wa', { again: a.profile })).isIn();
  });

  await check1('phones reach the hub and the internet, and nothing else of this computer or at home', true, async () => {
    const hub = await start(), other = radio ? null : inside('wh', process.execPath, ['-e', 'require("net").createServer(s => s.end("a door")).listen(22)']);
    join('wa', hub);
    await browse('wa').then(a => a.isIn());
    const open = (to, port) => within('wa', `timeout 2 bash -c 'exec 3<>/dev/tcp/${to}/${port}; timeout 1 cat <&3 | head -c 20; echo " open"' 2>/dev/null`).trim();
    for (const [to, port] of [[hub.address, 22], ...there.home]) assert.equal(open(to, port), '', `${to}:${port}`);
    for (const [to, port] of [[hub.address, 80], there.out]) assert.match(open(to, port), /open/, `${to}:${port}`);
    other?.kill();
  });

  await check1('when the hub ends, so does the Wi-Fi, and nothing of it is left', false, async () => {
    const hub = await start(), config = '/etc/NetworkManager/dnsmasq-shared.d/pair2peer-hub.conf', on = c => (radio ? sh(c) : within('wh', c)), rules = () => on('nft list tables');
    assert.ok(fs.existsSync(config) && /pair2peer_hub/.test(rules()));
    assert.equal(await hub.stop(), 0);
    assert.ok(!fs.existsSync(config) && !/pair2peer_hub|pretend/.test(rules()), rules());
    assert.equal(on('ip -4 -br addr show wlan0').trim().split(/\s+/)[2], undefined);
    if (radio) return void assert.ok(!/pair2peer/.test(sh('nmcli connection show')));
    // Also if it has no time to say goodbye.
    (await start()).kill();
    await sleep(1500);
    assert.ok(!fs.existsSync(config) && !/pair2peer_hub|pretend/.test(rules()), rules());
  });

  console.log(failed ? `${failed} FAILED` : 'All as expected');
  process.exit(failed ? 1 : 0);
}
