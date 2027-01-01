// Phones that aren't in the hub's network, in Chrome, or in Firefox or WebKit (test/browsers has them): BROWSER=firefox. Everybody is in a network of their own (Linux network namespaces), and in between there are routers as they are at home and with
// mobile data, one of them a real one (miniupnpd).
//
//   npm run build && (cd hub && npm install) && sudo node hub/test/elsewhere.mjs [part of a scenario's name…]      V=1 for logs
//
// Needs root, iproute2, nftables and miniupnpd. Without them it does nothing.
//
//   home 192.168.1.0/24: the hub .20, a phone .31, the router .1        router 11.0.0.1 ── internet 11.0.0.2 and 11.0.1.2 ── 11.0.1.1 mobile network ── a phone 10.91.7.2
//
// Out there is what the app uses on the internet: a server that passes letters on (lab/mail/server.mjs), and one that tells others where their calls come from (lab/relay/turn.mjs).

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { execSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(import.meta.url), file = name => fileURLToPath(new URL(`../../lab/${name}`, import.meta.url)), PORT = 8123, MAIL = 'ws://11.0.0.2:4848/';
if (process.argv[2] === 'hub') {
  // Inside the hub's computer. Says how it is, and does what it's told, both as lines of JSON.
  const { startHub } = await import('../hub.mjs');
  const given = JSON.parse(process.argv[3]), say = (type, more = {}) => console.log(JSON.stringify({ type, ...more }));
  const hub = await startHub({
    state: given.state, address: '192.168.1.20', name: 'Spark', internet: true, plate: given.plate ?? true, log: text => say('log', { text }),
    outside: given.outside === false ? null : { mail: { servers: [`${MAIL}mqtt`, MAIL] }, stun: [{ urls: 'stun:11.0.0.2:3478' }], way: given.way },
  });
  if (given.policy) hub.people.policy = given.policy;
  for (const end = Date.now() + 4000; Date.now() < end && given.outside !== false && (!hub.outside.hasMail || (given.router && !hub.outside.at));) await new Promise(r => setTimeout(r, 20));
  say('ready', { link: hub.link, shows: hub.shows, at: hub.outside?.at, mail: hub.outside?.hasMail });
  readline.createInterface({ input: process.stdin }).on('line', async line => {
    const { what, id } = JSON.parse(line);
    if (what === 'people') say('people', { list: hub.people.list, here: hub.group.links.map(l => l.name) });
    if (what === 'out') hub.people.throwOut(id);
    if (what === 'stop') { await hub.close(); process.exit(0); }
  });
} else if (process.getuid?.() !== 0 || ['ip', 'nft', 'miniupnpd'].some(name => { try { execSync(`command -v ${name}`); return false; } catch { return true; } })) {
  console.log('skipped: this takes root, and ip, nft and miniupnpd');
} else {
  const which = process.env.BROWSER ?? 'chrome', isChrome = which === 'chrome';
  const { default: puppeteer } = await import('puppeteer-core'), other = isChrome ? null : (await import('../../test/browsers/node_modules/playwright-core/index.mjs'))[which];
  const sh = c => execSync(c, { stdio: ['ignore', 'pipe', 'pipe'], shell: '/bin/bash' }).toString(), sleep = ms => new Promise(r => setTimeout(r, ms)), tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hublab-'));
  const nat = (wan, lan, random) => `table inet filter {
    chain forward { type filter hook forward priority 0; policy drop; ct state established,related accept; iifname "${lan}" accept; jump miniupnpd; }
    chain input { type filter hook input priority 0; policy accept; iifname "${wan}" ct state new drop; }
    chain miniupnpd { }
    chain prerouting { type nat hook prerouting priority -100; jump prerouting_miniupnpd; }
    chain postrouting { type nat hook postrouting priority 100; meta nfproto ipv4 oifname "${wan}" masquerade ${random ? 'fully-random' : ''}; jump postrouting_miniupnpd; }
    chain prerouting_miniupnpd { }
    chain postrouting_miniupnpd { }
  }`;
  const setup = s => {
    for (const [name, rules] of [['home', nat('wan0', 'br0', s.homeRandom)], ['cell', nat('wan0', 'lan0', s.random)]]) fs.writeFileSync(path.join(tmp, `${name}.nft`), rules);
    fs.writeFileSync(path.join(tmp, 'upnpd.conf'), ['ext_ifname=wan0', 'listening_ip=br0', 'port=5555', `enable_natpmp=${s.router === 'UPnP' ? 'no' : 'yes'}`, `enable_upnp=${s.router === 'UPnP' ? 'yes' : 'no'}`, 'secure_mode=yes', 'uuid=5b1f3a52-0e8b-4b0e-9c0e-2f1d5a6b7c8d',
      'upnp_table_name=filter', 'upnp_nat_table_name=filter', 'upnp_forward_chain=miniupnpd', 'upnp_nat_chain=prerouting_miniupnpd', 'upnp_nat_postrouting_chain=postrouting_miniupnpd', 'allow 1024-65535 192.168.1.0/24 1024-65535', 'deny 0-65535 0.0.0.0/0 0-65535', ''].join('\n'));
    sh(`for n in hh hw hr hi hc hp; do ip netns del $n 2>/dev/null; done; set -e; for n in hh hw hr hi hc hp; do ip netns add $n; ip -n $n link set lo up; done
ip -n hr link add br0 type bridge; ip -n hr link set br0 up; ip -n hr addr add 192.168.1.1/24 dev br0
i=20; for n in hh hw; do ip link add wlan0 netns $n type veth peer name v$n netns hr; ip -n hr link set v$n master br0 up; ip -n $n addr add 192.168.1.$i/24 dev wlan0; ip -n $n link set wlan0 up; ip -n $n route add default via 192.168.1.1; i=$((i+11)); done
ip link add wan0 netns hr type veth peer name eth0 netns hi; ip -n hr addr add 11.0.0.1/24 dev wan0; ip -n hr link set wan0 up; ip -n hr route add default via 11.0.0.2; ip -n hi addr add 11.0.0.2/24 dev eth0; ip -n hi link set eth0 up
ip link add wan0 netns hc type veth peer name eth1 netns hi; ip -n hc addr add 11.0.1.1/24 dev wan0; ip -n hc link set wan0 up; ip -n hc route add default via 11.0.1.2; ip -n hi addr add 11.0.1.2/24 dev eth1; ip -n hi link set eth1 up
ip link add rmnet0 netns hp type veth peer name lan0 netns hc; ip -n hc addr add 10.91.7.1/30 dev lan0; ip -n hc link set lan0 up; ip -n hp addr add 10.91.7.2/30 dev rmnet0; ip -n hp link set rmnet0 up; ip -n hp route add default via 10.91.7.1
ip -n hi link add nowhere type veth peer name nobody; ip -n hi link set nowhere arp off up; ip -n hi link set nobody up; ip -n hi route add default dev nowhere
for n in hr hc hi; do ip netns exec $n sysctl -qw net.ipv4.ip_forward=1; done; ip netns exec hr nft -f ${tmp}/home.nft; ip netns exec hc nft -f ${tmp}/cell.nft`);
    // No router changes an address there, but both let in only what answers somebody inside.
    if (s.v6) sh(`set -e; for n in hh hw hr hi hc hp; do ip netns exec $n sysctl -qw net.ipv6.conf.all.disable_ipv6=0 net.ipv6.conf.default.disable_ipv6=0; done; for n in hr hi hc; do ip netns exec $n sysctl -qw net.ipv6.conf.all.forwarding=1; done
add6() { ip -n $1 addr add $2/64 dev $3 nodad; }; add6 hr 2001:db8:a::1 br0; add6 hh 2001:db8:a::20 wlan0; add6 hr 2001:db8:f1::1 wan0; add6 hi 2001:db8:f1::2 eth0; add6 hi 2001:db8:f2::2 eth1; add6 hc 2001:db8:f2::1 wan0; add6 hc 2001:db8:b::1 lan0; add6 hp 2001:db8:b::2 rmnet0
ip -n hh route add default via 2001:db8:a::1; ip -n hp route add default via 2001:db8:b::1; ip -n hr route add default via 2001:db8:f1::2; ip -n hc route add default via 2001:db8:f2::2; ip -n hi route add 2001:db8:a::/64 via 2001:db8:f1::1; ip -n hi route add 2001:db8:b::/64 via 2001:db8:f2::1`);
  };
  const running = [], inside = (n, ...args) => { const p = spawn('ip', ['netns', 'exec', n, ...args], { stdio: ['pipe', 'pipe', 'ignore'] }); running.push(p); return p; };
  process.on('exit', () => { for (const p of running) p.kill(); });
  for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => process.exit(1));

  const startTheHub = async given => {
    const child = inside('hh', process.execPath, here, 'hub', JSON.stringify(given)), said = [], waiting = [];
    readline.createInterface({ input: child.stdout }).on('line', line => {
      let msg; try { msg = JSON.parse(line); } catch { msg = { type: 'log', text: line }; }
      if (process.env.V && msg.type === 'log') console.log('       hub:', msg.text);
      said.push(msg);
      for (const w of waiting.splice(0)) w();
    });
    const hear = async type => { for (;;) { const at = said.findIndex(m => m.type === type); if (at >= 0) return said.splice(at, 1)[0]; await new Promise(r => waiting.push(r)); } };
    const tell = what => child.stdin.write(`${JSON.stringify(what)}\n`);
    return { ...await hear('ready'), ask: async what => { tell({ what }); return hear(what); }, tell, stop: async () => { tell({ what: 'stop' }); await new Promise(r => child.once('exit', r)); } };
  };

  const program = isChrome ? process.env.CHROME_PATH || '/usr/bin/google-chrome' : other.executablePath(), browsers = [];
  const until = (page, fn, timeout) => (isChrome ? page.waitForFunction(fn, { timeout, polling: 20 }) : page.waitForFunction(fn, null, { timeout, polling: 20 }));
  // A phone with the app. `again`: the same one as before.
  const phone = async (n, link = '', { again = null } = {}) => {
    const run = path.join(tmp, `chrome-${n}.sh`), profile = again ?? fs.mkdtempSync(path.join(tmp, 'phone-'));
    fs.writeFileSync(run, `#!/bin/sh\nexec ip netns exec ${n} ${program} "$@"\n`, { mode: 0o755 });
    const b = isChrome ? await puppeteer.launch({ executablePath: run, pipe: true, userDataDir: profile, args: ['--headless=new', '--no-sandbox', '--no-proxy-server', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] })
      : await other.launchPersistentContext(profile, { executablePath: run, ...(which === 'firefox' && { firefoxUserPrefs: { 'media.navigator.streams.fake': true, 'media.navigator.permission.disabled': true, 'network.proxy.type': 0 } }) });
    const page = isChrome ? (await b.pages())[0] : b.pages()[0] ?? await b.newPage();
    browsers.push(b);
    await page[isChrome ? 'evaluateOnNewDocument' : 'addInitScript'](mail => {
      window.WebSocket = class extends WebSocket { constructor(url, ...rest) { super(/^wss:/.test(url) ? `${mail}${url.endsWith('/mqtt') ? 'mqtt' : ''}` : url, ...rest); } };
      const real = u => (/^stun:stun\.l\.google\.com:\d+$/.test(u) ? 'stun:11.0.0.2:3478' : /^turns?:turn\.evan-brass\.net\b/.test(u) ? 'turn:11.0.0.2:3479' : u);
      window.RTCPeerConnection = class extends RTCPeerConnection { constructor(c) { super({ ...c, iceServers: (c?.iceServers ?? []).map(o => ({ ...o, urls: [...new Set([o.urls].flat().map(real))] })) }); } };
    }, MAIL);
    const t0 = Date.now();
    if (process.env.V) page.on('console', m => console.log(`       ${n} ${((Date.now() - t0) / 1000).toFixed(1)} ${m.text().slice(0, 200)}`));
    const t = Date.now();
    await page.goto(`http://localhost:${PORT}/pair2peer/${link && new URL(link).hash}`);
    const isIn = (ms = 15000) => until(page, () => window.pair2peer?.members?.some(m => m.hub && m.open), ms).then(() => Date.now() - t, () => null);
    const status = () => page.evaluate(() => [document.querySelector('#trouble').open && document.querySelector('#trouble-title').textContent, document.querySelector('#door-shown')?.checkVisibility() && `number ${document.querySelector('#door-shown').textContent}`, document.querySelector('#status').textContent].filter(Boolean).join(' | '));
    return { page, browser: b, profile, isIn, status, ways: () => page.evaluate(async () => (await pair2peer.diagnostics())?.path ?? null).catch(() => null) };
  };
  const close = async (...phones) => { for (const p of phones) await p.browser.close(); };
  const say = (ok, name, text) => { if (!ok) process.exitCode = 1; console.log(`${ok ? 'ok  ' : 'NO  '} ${name}: ${text}`); };
  // Somebody is in at home first, so that the hub isn't a new one any more. Returns that phone.
  const first = async hub => { const p = await phone('hw', hub.link); if (await p.isIn() === null) throw new Error(`nobody gets in at home: ${await p.status()}`); return p; };
  const typeIn = async (at, them) => {
    const number = await until(them.page, () => /^\d{4}$/.exec(document.querySelector('#door-shown')?.textContent ?? '')?.[0], 15000).then(h => h.jsonValue());
    await until(at.page, () => document.querySelector('#door').open, 8000);
    await (isChrome ? at.page.type('#door-number', number) : at.page.locator('#door-number').pressSequentially(number));
  };

  const comeBack = async (hub, name) => {
    const a = await first(hub);
    await sleep(800);
    await close(a);
    const b = await phone('hp', '', { again: a.profile }), row = await until(b.page, () => document.querySelector('#nearby button'), 15000), said = await row.evaluate(el => el.textContent), t = Date.now();
    await row.evaluate(el => el.click());
    const ms = await b.isIn();
    say(ms !== null, name, ms === null ? await b.status() : `in ${Date.now() - t} ms after tapping “${said}”`);
    await close(b);
  };
  const SCENARIOS = {
    'a new hub, and the first phone isn\'t at home': { router: 'PCP', async go(hub, name) { const p = await phone('hp', hub.link), ms = await p.isIn(); say(ms !== null, name, ms === null ? await p.status() : `in after ${ms} ms, the app included`); await close(p); } },
    'the router opens a way (PCP), code from a screen': { router: 'PCP', screen: true },
    'the router opens a way (UPnP), code from a screen': { router: 'UPnP', screen: true },
    'the same, and the mobile network gives every call another port': { router: 'PCP', random: true, screen: true },
    'the router opens no way, code from a screen': { screen: true },
    'no way, and the mobile network gives every call another port': { random: true, screen: true, never: true },
    'no way, and the router at home gives every call another port': { homeRandom: true, screen: true, never: true },
    'no way, and every call has another port, but both have IPv6': { random: true, screen: true, v6: true },
    'the router opens a way, printed code: it has to show a number': { router: 'PCP', number: true },
    'no way, printed code: likewise': { number: true },
    'at home, with a code that also says where the router is': { router: 'PCP', async go(hub, name) { const p = await first({ link: hub.shows }); say(true, name, `in after ${await p.isIn()} ms, by ${await p.ways()}`); await close(p); } },
    'who has been in gets there from elsewhere with a tap': { router: 'PCP', go: comeBack },
    'likewise, and the router opens no way': { go: comeBack },
    'a hub that is only for its own network': { outside: false, async go(hub, name) { const a = await first(hub), b = await phone('hp', hub.link), ms = await b.isIn(8000); say(ms === null, name, `${ms === null ? 'not in' : 'IN'}: ${await b.status()}`); await close(a, b); } },
  };
  const wanted = process.argv.slice(2);
  for (const [name, s] of Object.entries(SCENARIOS)) {
    if (wanted.length && !wanted.some(w => name.includes(w))) continue;
    try { setup(s); } catch (err) { console.log(`skip ${name}: this machine can't do that (${String(err.stderr).trim().split('\n')[0]})`); continue; }
    for (const args of [[file('network/phones.mjs'), 'mail', '11.0.0.2', '4848'], [file('relay/turn.mjs'), '--address', '11.0.0.2', '--user', 'x', '--password', 'y'], [file('relay/turn.mjs'), '--address', '11.0.0.2', '--port', '3479', '--open']]) inside('hi', process.execPath, ...args);
    for (const n of ['hw', 'hp']) inside(n, process.execPath, file('network/phones.mjs'), 'serve', path.resolve(process.env.DIST || 'dist'));
    if (s.router) inside('hr', 'miniupnpd', '-d', '-f', path.join(tmp, 'upnpd.conf'), '-P', path.join(tmp, 'upnpd.pid'));
    await sleep(700);
    let hub = null;
    try {
      hub = await startTheHub({ state: fs.mkdtempSync(path.join(tmp, 'hub-')), router: !!s.router, outside: s.outside, way: s.router ? { ways: s.router === 'UPnP' ? ['UPnP'] : ['PCP', 'NAT-PMP'] } : undefined });
      if (s.go) await s.go(hub, name); else {
        const a = await first(hub), b = await phone('hp', s.screen ? hub.shows : hub.link);
        if (s.number) await typeIn(a, b);
        const t = Date.now(), ms = await (s.never ? Promise.race([b.isIn(60000), until(b.page, () => document.querySelector('#trouble').open, 60000).then(() => null, () => null)]) : b.isIn());
        say((ms === null) === !!s.never, name, ms === null ? `not in. After ${Math.round((Date.now() - t) / 1000)} s it says: ${await b.status()}` : `in after ${ms} ms, the app included${s.number ? ', and typing in the number' : ''}`);
        await close(a, b);
      }
    } catch (err) { say(false, name, err.message.split('\n')[0]); }
    await hub?.stop().catch(() => {});
    for (const b of browsers.splice(0)) await b.close().catch(() => {});
    for (const p of running.splice(0)) p.kill();
    await sleep(300);
  }
  sh('for n in hh hw hr hi hc hp; do ip netns del $n 2>/dev/null; done; true');
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exit();
}
