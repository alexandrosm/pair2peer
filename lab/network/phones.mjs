// Two phones on a home Wi-Fi, each with a network of its own (Linux network namespaces), and people
// who take a few seconds to swap them. Needs root, iproute2, iptables and Chrome.
//
//   npm run build && node lab/network/phones.mjs [scenario…]      SWAP=6000 between scans, SCANS=6, V=1 for logs
//
// In the scenarios with a relay there is a router with internet behind it, and out there a TURN server
// (lab/relay/turn.mjs, or RELAY=coturn for that one, if it's installed). The phones have the internet switched off in their settings,
// but for that relay.
//
// Those called "online" have what the app uses out there as well: a server that passes letters on (lab/mail/server.mjs), one that does as
// Google's STUN server, and one that does as the free relay. NONE=1: as if that relay were gone.
//
// CAMERA=1: once connected, each watches the other one's camera (src/parts/). If it takes a relay, they both say to use that.
// In those with a link the two are in different places, and only a link goes there. LATE=60000: the app is closed when they open it, and opened
// again so much later.
//
// AGAIN=10: once connected, one of them closes the app and opens it again, ten times. Then they should
// find each other without a scan (src/pairing/meet.js). KILL=5: the same, but its browser is killed
// without a goodbye, and started again 2 seconds later.
//
import dgram from 'node:dgram';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { execSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { enter, hears, useAnyway } from '../../test/e2e/helpers.mjs';
import { build, parse } from '../relay/turn.mjs';
import { startMail } from '../mail/server.mjs';

const here = fileURLToPath(import.meta.url);
const PORT = 8123;
let T0 = Date.now();
if (process.argv[2] === 'serve') {   // inside a phone: the app on its own localhost
  const dir = process.argv[3], types = { html: 'text/html', js: 'text/javascript', css: 'text/css', json: 'application/json', svg: 'image/svg+xml', png: 'image/png' };
  http.createServer((q, r) => { let f = path.join(dir, new URL(q.url, 'http://x').pathname.replace(/^\/pair2peer/, '')); if (f.endsWith('/')) f += 'index.html';
    if (!fs.existsSync(f)) return r.writeHead(404).end(); r.writeHead(200, { 'Content-Type': types[f.split('.').pop()] ?? 'text/plain' }); fs.createReadStream(f).pipe(r); }).listen(PORT, '127.0.0.1');
} else if (process.argv[2] === 'stun6') {   // out there: tells those who ask by IPv6 what their address is, on port 3478
  const main = dgram.createSocket('udp6');
  main.on('message', (msg, { address, port }) => {
    const m = parse(msg);
    if (m?.method !== 0x001) return;
    const [front, back = []] = address.split('::').map(half => (half ? half.split(':') : [])), groups = [...front, ...Array(8 - front.length - back.length).fill('0'), ...back];
    const said = Buffer.concat([Buffer.from([0, 2, 0, 0]), Buffer.from(groups.map(g => g.padStart(4, '0')).join(''), 'hex')]), mask = Buffer.concat([Buffer.from('2112a442', 'hex'), m.id]);
    said.writeUInt16BE(port ^ 0x2112, 2);
    for (let i = 0; i < 16; i++) said[4 + i] ^= mask[i];
    main.send(build(0x101, m.id, [[0x0020, said]]), port, address);
  });
  main.bind(3478, process.argv[3]);
} else if (process.argv[2] === 'mail') {    // out there: passes letters on
  await startMail({ address: process.argv[3], port: Number(process.argv[4]) });
} else {
  const sh = c => execSync(c, { stdio: ['ignore', 'pipe', 'pipe'], shell: '/bin/bash' }).toString();
  const chrome = process.env.CHROME_PATH || '/usr/bin/google-chrome';
  const LNA = ['--enable-features=LocalNetworkAccessChecks,LocalNetworkAccessChecksWebRTC'];
  // A phone sends what comes from its mobile address out over the mobile network, not the Wi-Fi.
  const mobile = (n, ip, strays = false) => `ip -n ${n} link add rmnet0 type veth peer name rmnet1; ip -n ${n} link set rmnet1 up; ip -n ${n} addr add ${ip}/30 dev rmnet0; ip -n ${n} link set rmnet0 up${strays ? '' : `; ip netns exec ${n} iptables -A OUTPUT -s ${ip} -o wlan0 -j DROP`}`;
  // Android 17, as long as Chrome may not use nearby devices: packets to and from the home network go nowhere, and sending or connecting says so at once.
  // It is about apps, so where nobody listens, the phone itself still refuses.
  const offline = n => `ip netns exec ${n} iptables -A OUTPUT -o wlan0 -d 192.168.0.0/16 -p tcp --tcp-flags RST RST -j ACCEPT; ip netns exec ${n} iptables -A INPUT -i wlan0 -s 192.168.0.0/16 -p tcp --syn -j ACCEPT; ip netns exec ${n} iptables -A OUTPUT -o wlan0 -d 192.168.0.0/16 -p tcp -j REJECT --reject-with icmp-admin-prohibited; ip netns exec ${n} iptables -A OUTPUT -o wlan0 -d 192.168.0.0/16 -j DROP; ip netns exec ${n} iptables -A INPUT -i wlan0 -s 192.168.0.0/16 -j DROP`;
  const online = n => `ip netns exec ${n} iptables -F OUTPUT; ip netns exec ${n} iptables -F INPUT`;
  const android = version => p => p.setUserAgent({ userAgent: `Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Mobile Safari/537.36`,
    userAgentMetadata: { platform: 'Android', platformVersion: `${version}.0.0`, architecture: '', model: 'Pixel', mobile: true, brands: [], fullVersionList: [{ brand: 'Google Chrome', version: '159.0.8154.112' }] } });
  // The Wi-Fi has no internet, so Android sends everything over mobile data.
  // This one isn't on the Wi-Fi at all, but on a mobile network, behind a router of its operator.
  const away = n => `ip -n ${n} link del wlan0; ip netns add cell; ip -n cell link set lo up; ip -n cell link add rmnet1 type veth peer name rmnet0 netns ${n}; ip -n cell addr add 10.91.7.1/30 dev rmnet1; ip -n cell link set rmnet1 up; ip -n ${n} addr add 10.91.7.2/30 dev rmnet0; ip -n ${n} link set rmnet0 up; ip -n ${n} route add default via 10.91.7.1;
ip -n cell link add wan0 type veth peer name eth1 netns net; ip -n cell addr add 198.51.100.1/24 dev wan0; ip -n cell link set wan0 up; ip -n cell route add default via 198.51.100.2; ip -n net addr add 198.51.100.2/24 dev eth1; ip -n net link set eth1 up; ip netns exec cell sysctl -qw net.ipv4.ip_forward=1; ip netns exec cell iptables -t nat -A POSTROUTING -o wan0 -j MASQUERADE --random`;
  // Or at home, elsewhere: behind a router of its own, on a network that looks the same from inside.
  const atHome = n => away(n).replaceAll('10.91.7.1/30', '192.168.1.1/24').replaceAll('10.91.7.2/30', '192.168.1.31/24').replaceAll('10.91.7.1', '192.168.1.1').replaceAll('rmnet0', 'wlan0').replaceAll('rmnet1', 'br0').replace(' --random', '');
  // Both routers know the way to each other, and like real ones they drop what nobody inside has asked for.
  const internet = 'ip -n ap route add default via 203.0.113.2; ip netns exec net sysctl -qw net.ipv4.ip_forward=1; for n in ap cell; do ip netns exec $n iptables -A INPUT -i wan0 -m conntrack --ctstate NEW -j DROP 2>/dev/null || true; done';
  // All the way with IPv6 as well: no router changes an address there, but they let in only what answers someone inside.
  const all6 = `for n in pa pb ap cell net; do ip netns exec $n sysctl -qw net.ipv6.conf.all.disable_ipv6=0 net.ipv6.conf.default.disable_ipv6=0 net.ipv6.conf.all.forwarding=$([ $n = pa -o $n = pb ] && echo 0 || echo 1); done
add6() { ip -n $1 addr add $2/64 dev $3 nodad; }; add6 ap 2001:db8:a::1 br0; add6 pa 2001:db8:a::20 wlan0; add6 ap 2001:db8:f1::1 wan0; add6 net 2001:db8:f1::2 eth0; add6 net 2001:db8:f2::2 eth1; add6 cell 2001:db8:f2::1 wan0; add6 cell 2001:db8:b::1 rmnet1; add6 pb 2001:db8:b::2 rmnet0
ip -n pa route add default via 2001:db8:a::1; ip -n pb route add default via 2001:db8:b::1; ip -n ap route add default via 2001:db8:f1::2; ip -n cell route add default via 2001:db8:f2::2; ip -n net route add 2001:db8:a::/64 via 2001:db8:f1::1; ip -n net route add 2001:db8:b::/64 via 2001:db8:f2::1
for n in ap cell; do for chain in INPUT FORWARD; do ip netns exec $n ip6tables -A $chain -i wan0 -p udp -m conntrack --ctstate NEW -j DROP; done; done`;
  const apart = 'ip netns exec ap bridge link set dev vpa isolated on; ip netns exec ap bridge link set dev vpb isolated on', together = apart.replaceAll(' on', ' off');
  // Someone there changes to the Wi-Fi at home.
  const comeHome = n => `ip -n ${n} link del rmnet0 2>/dev/null; ip -n ${n} link del wlan0 2>/dev/null; ip link add wlan0 netns ${n} type veth peer name v${n} netns ap; ip -n ap link set v${n} master br0 up; ip -n ${n} addr add 192.168.1.31/24 dev wlan0; ip -n ${n} link set wlan0 up; ip -n ${n} route add default via 192.168.1.1`;
  const elsewhere = n => `ip -n ${n} route del 192.168.1.0/24 dev wlan0; ip -n ${n} route replace default dev rmnet0; ip -n ${n} route add 192.168.1.0/24 dev rmnet0`;
  const lossy = p => ['pa', 'pb'].map(n => `ip netns exec ${n} iptables -A INPUT -i wlan0 -m statistic --mode random --probability ${p} -j DROP`).join('; ');
  const v6 = 'for n in pa pb; do ip netns exec $n sysctl -qw net.ipv6.conf.all.disable_ipv6=0; done; ip -n pa addr add fd00::20/64 dev wlan0 nodad; ip -n pb addr add fd00::31/64 dev wlan0 nodad; ip -n pa addr add 2001:db8::20/64 dev wlan0 nodad; ip -n pb addr add 2001:db8::31/64 dev wlan0 nodad';
  // A phone that shares its hotspot: it can reach the other one, but its browser doesn't know of that network. (Chrome ignores interfaces called vmnet.)
  const shares = (n, i, guest) => `ip -n ${n} link set wlan0 down; ip -n ${n} link set wlan0 name vmnet0; ip -n ${n} link set vmnet0 up; ip -n ${n} addr replace 192.168.1.${i}/24 dev vmnet0; ip -n ${guest} route replace default via 192.168.1.${i}`;
  const SCENARIOS = {
    'plain Wi-Fi': {},
    'Wi-Fi that loses 20%': { net: lossy(0.2) },
    'Wi-Fi that loses 50%': { net: lossy(0.5) },
    'slow Wi-Fi, 1 Mbit/s': { net: ['pa', 'pb'].map(n => `ip netns exec ${n} tc qdisc add dev wlan0 root tbf rate 1mbit burst 32kbit latency 400ms`).join('; ') },
    'mobile data on as well': { net: `${mobile('pa', '10.44.1.2')}; ${mobile('pb', '10.91.7.2')}` },
    'mobile data, same-looking addresses': { net: `${mobile('pa', '10.44.1.2')}; ${mobile('pb', '10.44.1.2')}` },
    'mobile data, strays on the Wi-Fi': { net: `${mobile('pa', '10.44.1.2', true)}; ${mobile('pb', '10.91.7.2', true)}` },
    'mobile data and IPv6': { net: `${mobile('pa', '10.44.1.2')}; ${mobile('pb', '10.91.7.2')}; ${v6}` },
    'mobile data (public) and IPv6': { net: `${mobile('pa', '100.64.3.2')}; ${mobile('pb', '100.71.9.2')}; ${v6}` },
    'public page, Chrome as shipped': { public: true },
    'public page, local network rule on, no answer': { args: LNA, public: true },
    'public page, local network rule on, allowed': { args: LNA, public: true, grant: 'granted' },
    'public page, local network rule on, refused': { args: LNA, public: true, grant: 'denied' },
    'one scan not possible': { net: 'ip netns exec pa iptables -A INPUT -i wlan0 -p udp -m conntrack --ctstate NEW -j DROP' },
    'mobile data on the phone that scans': { net: mobile('pb', '10.91.7.2') },
    'mobile data on the phone that shows': { net: mobile('pa', '10.44.1.2') },
    'two scans needed both ways': { net: ['pa', 'pb'].map(n => `ip netns exec ${n} iptables -A INPUT -i wlan0 -p udp -m conntrack --ctstate NEW -j DROP`).join('; ') },
    'Android keeps Chrome off the network, on both phones': { net: `${offline('pa')}; ${offline('pb')}` },
    'Android keeps Chrome off the network, on one phone': { net: offline('pa') },
    'Android keeps Chrome off the network, on the phone that scans': { net: offline('pb') },
    'opened by link': { link: true },
    'opened by link, mobile data on as well': { link: true, net: `${mobile('pa', '21.255.18.240')}; ${mobile('pb', '33.113.186.186')}` },
    'opened by link, mobile data on, strays': { link: true, net: `${mobile('pa', '21.255.18.240', true)}; ${mobile('pb', '33.113.186.186', true)}` },
    'Android 17 asks, on both phones': { as: android(17), asks: true, net: `${offline('pa')}; ${offline('pb')}` },
    'Android 17 asks, mobile data on, strays': { as: android(17), asks: true, net: `${mobile('pa', '21.255.18.240', true)}; ${mobile('pb', '33.113.186.186', true)}; ${offline('pa')}; ${offline('pb')}` },
    // It has allowed the camera before. Without that Chrome can only tell where there is IPv6, which this may not have.
    'Android 17 asks the one that opened a link': { as: android(17), asks: true, link: true, camera: true, net: offline('pb') },
    'Android 17 asks the one that opened a link, before it has allowed the camera': { as: android(17), asks: true, link: true, net: offline('pb') },
    'Android 17 has been allowed before': { as: android(17) },
    'Wi-Fi keeps phones apart': { net: 'ip netns exec ap bridge link set dev vpa isolated on; ip netns exec ap bridge link set dev vpb isolated on' },
    'mobile data on, and Wi-Fi that keeps phones apart': { net: `${mobile('pa', '21.255.18.240')}; ${mobile('pb', '33.113.186.186')}; ip netns exec ap bridge link set dev vpa isolated on; ip netns exec ap bridge link set dev vpb isolated on` },
    'mobile data on, and Android keeps Chrome off the network': { net: `${mobile('pa', '21.255.18.240')}; ${mobile('pb', '33.113.186.186')}; ${offline('pa')}; ${offline('pb')}` },
    'mobile data on, strays, and Android keeps Chrome off the network': { net: `${mobile('pa', '21.255.18.240', true)}; ${mobile('pb', '33.113.186.186', true)}; ${offline('pa')}; ${offline('pb')}` },
    'Wi-Fi without internet, so both send everything over mobile data': { via: 'cellular', net: `${mobile('pa', '21.255.18.240')}; ${mobile('pb', '33.113.186.186')}; ${elsewhere('pa')}; ${elsewhere('pb')}` },
    'hotspot of the phone that shows, mobile data off': { net: shares('pa', 20, 'pb') },
    'hotspot of the phone that scans, mobile data off': { net: shares('pb', 31, 'pa') },
    'hotspot of the phone that shows': { net: `${mobile('pa', '10.44.1.2')}; ${shares('pa', 20, 'pb')}` },
    'hotspot of the phone that scans': { net: `${mobile('pb', '10.91.7.2')}; ${shares('pb', 31, 'pa')}` },
    'hotspot of the phone that shows, opened by link': { link: true, net: `${mobile('pa', '10.44.1.2')}; ${shares('pa', 20, 'pb')}` },
    'hotspot of the phone that scans, opened by link': { link: true, net: `${mobile('pb', '10.91.7.2')}; ${shares('pb', 31, 'pa')}` },
    'different networks': { net: 'ip -n pb addr flush dev wlan0; ip -n pb addr add 192.168.50.31/24 dev wlan0' },
    // `relay`: which of the phones have one in their settings.
    'relay, not needed': { relay: ['pa'] },
    'relay that doesn\'t answer, not needed': { relay: ['pa', 'pb'], gone: true },
    'relay, on both, not needed': { relay: ['pa', 'pb'] },
    'relay, Wi-Fi keeps phones apart': { relay: ['pa'], net: apart, heal: together },
    'relay, Wi-Fi keeps phones apart, only the one that scans has it': { relay: ['pb'], net: apart },
    'relay, Wi-Fi keeps phones apart, both have it': { relay: ['pa', 'pb'], net: apart },
    'relay, Android keeps Chrome off the network, on the phone that shows': { relay: ['pa'], net: offline('pa'), heal: online('pa') },
    'relay, Android keeps Chrome off the network, on the phone that scans': { relay: ['pa'], net: offline('pb'), heal: online('pb') },
    'relay, the other one on mobile data': { relay: ['pa'], net: away('pb') },
    'relay, both have it, the other one on mobile data': { relay: ['pa', 'pb'], net: away('pb') },
    'online, plain Wi-Fi': { online: true, net: internet },
    'online, Wi-Fi that loses 20%': { online: true, net: `${internet}; ${lossy(0.2)}` },
    'online, Wi-Fi keeps phones apart': { online: true, net: `${internet}; ${apart}`, heal: together },
    'online, neither phone accepts unexpected calls': { online: true, net: `${internet}; ${['pa', 'pb'].map(n => `ip netns exec ${n} iptables -A INPUT -i wlan0 -p udp -m conntrack --ctstate NEW -j DROP`).join('; ')}` },
    'online, Android 17 keeps Chrome off the network, on both phones': { online: true, as: android(17), net: `${internet}; ${offline('pa')}; ${offline('pb')}`, heal: `${online('pa')}; ${online('pb')}` },
    'online, Android 17 keeps Chrome off the network, on the phone that shows': { online: true, as: android(17), net: `${internet}; ${offline('pa')}`, heal: online('pa') },
    'online, Android 17 keeps Chrome off the network, on the phone that scans': { online: true, as: android(17), net: `${internet}; ${offline('pb')}`, heal: online('pb') },
    'online, the other one on mobile data': { online: true, net: `${away('pb')}; ${internet}`, heal: comeHome('pb') },
    'online, the other one on another Wi-Fi': { online: true, net: `${atHome('pb').replace('-j MASQUERADE', '-j MASQUERADE --random')}; ${internet}`, heal: comeHome('pb') },
    'online, the other one on mobile data, both with IPv6': { online: true, v6: true, net: `${away('pb')}; ${internet}; ${all6}` },
    'link to someone in another home': { links: true, net: `${atHome('pb')}; ${internet}` },
    'link to someone on mobile data': { links: true, net: `${away('pb')}; ${internet}` },
    'link to someone in another home, whose router picks ports at random': { links: true, net: `${atHome('pb').replace('-j MASQUERADE', '-j MASQUERADE --random')}; ${internet}` },
    'link to someone on the same Wi-Fi after all': { links: true, net: internet },
    'link to someone on mobile data, both with IPv6': { links: true, v6: true, net: `${away('pb')}; ${internet}; ${all6}` },
    'link to someone on mobile data, with a relay': { links: true, relay: ['pa'], net: `${away('pb')}; ${internet}` },
  };
  const SETUP = `for n in pa pb ap net cell; do ip netns del $n 2>/dev/null; done; set -e; for n in pa pb ap; do ip netns add $n; ip -n $n link set lo up; done
ip -n ap link add br0 type bridge; ip -n ap link set br0 up; ip -n ap addr add 192.168.1.1/24 dev br0
i=20; for n in pa pb; do ip link add wlan0 netns $n type veth peer name v$n netns ap; ip -n ap link set v$n master br0 up; ip -n $n addr add 192.168.1.$i/24 dev wlan0; ip -n $n link set wlan0 up; ip -n $n route add default via 192.168.1.1; i=$((i+11)); done
ip netns add net; ip -n net link set lo up; ip -n ap link add wan0 type veth peer name eth0 netns net; ip -n ap addr add 203.0.113.1/24 dev wan0; ip -n ap link set wan0 up; ip -n net addr add 203.0.113.2/24 dev eth0; ip -n net link set eth0 up
ip -n net link add nowhere type veth peer name nobody; ip -n net link set nowhere arp off up; ip -n net link set nobody up; ip -n net route add default dev nowhere    # as on the internet, what is for a private address gets lost
ip netns exec ap sysctl -qw net.ipv4.ip_forward=1; ip netns exec ap iptables -t nat -A POSTROUTING -o wan0 -j MASQUERADE`;
  const RELAY = { urls: ['turn:203.0.113.2:3478'], username: 'pair', credential: 'let-me-through' };
  const FREE_PORT = 3479, MAIL_PORT = 4848;
  const relayServer = (free = false) => {
    const args = free ? [process.execPath, fileURLToPath(new URL('../relay/turn.mjs', import.meta.url)), '--address', '203.0.113.2', '--port', String(FREE_PORT), '--open'] : process.env.RELAY === 'coturn' ? ['turnserver', '-n', '--no-cli', '--no-tls', '--no-dtls', '--listening-ip=203.0.113.2', '--relay-ip=203.0.113.2', '--lt-cred-mech', `--user=${RELAY.username}:${RELAY.credential}`, '--realm=lab', '--log-file=/tmp/coturn.log', '--simple-log', ...(process.env.V ? ['--verbose'] : [])]
      : [process.execPath, fileURLToPath(new URL('../relay/turn.mjs', import.meta.url)), '--address', '203.0.113.2', '--user', RELAY.username, '--password', RELAY.credential];
    return spawn('ip', ['netns', 'exec', 'net', ...args], { stdio: 'ignore' });
  };
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const SWAP = Number(process.env.SWAP) || 6000, SCANS = Number(process.env.SCANS) || 6;
  const wanted = process.argv.slice(2);
  let running = [];
  process.on('exit', () => { for (const p of running) p.kill(); });
  for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => process.exit(1));
  for (const [name, s] of Object.entries(SCENARIOS)) {
    if (wanted.length && !wanted.some(w => (SCENARIOS[w] ? name === w : name.includes(w)))) continue;      // the whole name, or a part that some have in common
    sh(SETUP); try { if (s.net) sh(s.net); } catch (e) { console.log(`skip ${name}: this machine can't simulate it (${String(e.stderr).trim().split('\n')[0]})`); continue; }
    const servers = ['pa', 'pb'].map(n => spawn('ip', ['netns', 'exec', n, process.execPath, here, 'serve', path.resolve(process.env.DIST || 'dist')], { stdio: 'ignore' }));
    running = servers;
    const out = s.online || s.links;
    if ((s.relay || out) && !s.gone) servers.push(relayServer());
    if (out) servers.push(spawn('ip', ['netns', 'exec', 'net', process.execPath, here, 'mail', '203.0.113.2', String(MAIL_PORT)], { stdio: 'ignore' }));
    if (out && !process.env.NONE) servers.push(relayServer(true));
    if (s.v6) servers.push(spawn('ip', ['netns', 'exec', 'net', process.execPath, here, 'stun6', '2001:db8:f1::2'], { stdio: 'ignore' }));
    await sleep(500);
    const browsers = [], profiles = fs.mkdtempSync('/tmp/phones-');
    try {
      const phones = [];
      const start = async (n, address = `http://localhost:${PORT}/pair2peer/`) => {
        const run = `/tmp/chrome-${n}.sh`;
        fs.writeFileSync(run, `#!/bin/sh\nexec ip netns exec ${n} ${chrome} "$@"\n`, { mode: 0o755 });
        const b = await puppeteer.launch({ executablePath: run, pipe: true, userDataDir: `${profiles}/${n}`, args: ['--headless=new', '--no-sandbox', '--no-proxy-server', '--use-fake-device-for-media-stream',
          ...(s.link && n === 'pb' && !s.camera ? [] : ['--use-fake-ui-for-media-stream']),   // nobody has allowed the camera there, so its addresses are hidden
          ...(s.args ?? []), ...(s.public ? [`--ip-address-space-overrides=127.0.0.1:${PORT}=public`] : [])] });
        browsers.push(b);
        if (s.grant) { const cdp = await b.target().createCDPSession(); for (const n of ['local-network-access', 'local-network', 'loopback-network']) await cdp.send('Browser.setPermission', { permission: { name: n }, setting: s.grant, origin: `http://localhost:${PORT}` }).catch(() => {}); }
        const p = await b.newPage(); p.log = [];
        if (s.as) await s.as(p);
        if (out) await p.evaluateOnNewDocument((stun, free, mail) => {
          navigator.share = async what => { window.shared = what; };
          window.WebSocket = class extends WebSocket { constructor(url, ...rest) { super(/^wss:/.test(url) ? `${mail}${url.endsWith('/mqtt') ? 'mqtt' : ''}` : url, ...rest); } };
          const real = u => (/^stun:stun\.l\.google\.com:\d+$/.test(u) ? stun : /^turns?:turn\.evan-brass\.net\b/.test(u) ? free : u);
          window.RTCPeerConnection = class extends RTCPeerConnection { constructor(c) { super({ ...c, iceServers: (c?.iceServers ?? []).map(o => ({ ...o, urls: [...new Set([o.urls].flat().flatMap(real))] })) }); } };
        }, ['stun:203.0.113.2:3478', ...(s.v6 ? ['stun:[2001:db8:f1::2]:3478'] : [])], `turn:203.0.113.2:${FREE_PORT}`, `ws://203.0.113.2:${MAIL_PORT}/`);
        if (s.relay) await p.evaluateOnNewDocument((relay, internet) => { localStorage['pair2peer.settings'] ??= JSON.stringify({ relay, internet }); }, s.relay.includes(n) ? RELAY : null, !!out);
        // Fetching something from the Wi-Fi makes Chrome ask, and then Android. They choose Allow.
        if (s.asks) {
          await p.exposeFunction('allow', async () => { await sleep(1500); sh(online(n)); });
          await p.evaluateOnNewDocument(() => { const real = window.fetch; window.fetch = async (url, o) => { if (/^http:\/\/192\.168\./.test(url)) await window.allow(); return real(url, o); }; });
        }
        if (s.via) await p.evaluateOnNewDocument(type => Object.defineProperty(navigator.connection, 'type', { value: type }), s.via);
        p.on('console', async m => {
          const at = ((Date.now() - T0) / 1000).toFixed(1);
          const words = await Promise.all(m.args().map(a => a.jsonValue().then(v => (typeof v === 'string' ? v : JSON.stringify(v)), () => '?')));
          p.log.push(`${at} ${n} ${words.join(' ').slice(0, 400)}`);
        });
        await p.goto(address); await p.waitForFunction(() => window.pair2peer?.code?.length > 0 || ['answered', 'connecting'].includes(window.pair2peer?.phase) || window.pair2peer?.connected, { timeout: 15000, polling: 20 });
        return p;
      };
      const allowed = async p => {   // someone taps Continue, and what follows
        if (!await p.waitForFunction(() => document.querySelector('#trouble').open, { timeout: 8000 }).catch(() => null)) return;
        await p.click('#trouble-allow');
        await p.waitForFunction(() => !document.querySelector('#trouble').open && pair2peer.code?.length > 0, { timeout: 20000 });
      };
      for (const n of s.link || s.links ? ['pa'] : ['pa', 'pb']) phones.push(await start(n));
      if (s.links) {
        const [a] = phones, home = a.url();
        await a.waitForFunction(() => pair2peer.phase === 'offering', { timeout: 15000 });
        await a.click('#cant-scan');
        const link = await (await a.waitForFunction(() => window.shared?.url)).jsonValue(), late = Number(process.env.LATE) || 0;
        if (late) await a.goto('about:blank');
        let since = Date.now();
        const b = await start('pb', link);
        phones.push(b);
        if (late) { await sleep(late); console.log(`       B says “${await b.evaluate(() => document.querySelector('#status').textContent)}”`); since = Date.now(); await a.goto(home); }
        const up = await Promise.all(phones.map(p => p.waitForFunction(() => window.pair2peer?.connected, { timeout: 45000, polling: 20 }).then(() => Date.now() - since, () => null)));
        const say = p => p.evaluate(async () => {
          const pc = (await pair2peer.diagnostics())?.path, open = document.querySelector('#trouble').open;
          return [pc, open && document.querySelector('#trouble-title').textContent, pair2peer.rooms[0]?.said.filter(t => /by themselves/.test(t)).join()].filter(Boolean).join('. ') || document.querySelector('#status').textContent;
        });
        await sleep(up.includes(null) ? 0 : 2500);
        console.log(`${up.includes(null) ? 'NO  ' : 'ok  '} ${name}: ${up.includes(null) ? 'no connection' : `connected ${Math.max(...up)} ms after ${late ? 'the app was opened again' : 'the link was opened, loading the app included'}`}\n       A: ${await say(a)}\n       B: ${await say(b)}`);
        if (process.env.V) console.log(phones.flatMap(p => p.log).filter(l => !/version|Service/.test(l)).sort((x, y) => parseFloat(x) - parseFloat(y)).join('\n'));
        continue;
      }
      if (s.link) phones.push(await start('pb', await phones[0].evaluate(() => pair2peer.link)));
      if (s.asks) await Promise.all(phones.map(allowed));
      await sleep(s.link ? 0 : 1500);
      let [a, b] = phones; T0 = Date.now();
      const up = async () => (await Promise.all(phones.map(p => p.evaluate(() => pair2peer.connected)))).every(Boolean);
      const story = []; let done = false;
      if (s.link) for (const end = Date.now() + SWAP; Date.now() < end && !done; await sleep(50)) done = await up();
      for (let i = 0; i < SCANS && !done; i++) {
        const [eye, screen] = i % 2 ? [a, b] : [b, a];
        // One that has connected a moment before the other has no code just then.
        const code = await screen.waitForFunction(() => pair2peer.code && Array.from(pair2peer.code), { timeout: 10000, polling: 50 }).then(h => h.jsonValue());
        if (done = await up()) break;
        const kind = await screen.evaluate(() => document.querySelector('#qr-card').dataset.kind);
        const result = await eye.evaluate(c => Promise.race([pair2peer.accept(c), new Promise(r => setTimeout(() => r('no answer'), 4000))]), code);
        story.push(`${i % 2 ? 'A' : 'B'} scans ${kind === 'offer' ? 'a code' : 'a reply'}: ${result}`);
        for (const end = Date.now() + SWAP; Date.now() < end && !done; await sleep(50)) done = await up();
      }
      const linked = Date.now();
      const why = (await Promise.all(phones.map(p => p.evaluate(() => (document.querySelector('#trouble')?.open ? document.querySelector('#trouble-title').textContent : ''))))).filter(Boolean).join(', ');
      const size = await a.evaluate(() => document.querySelector('#code-info').textContent).catch(() => '');
      const way = done && (s.relay || out) ? `, ${await a.evaluate(() => pair2peer.diagnostics().then(d => d.path))}` : '';
      console.log(`${done ? 'ok  ' : 'LOOP'} ${name}: ${done ? `connected ${((Date.now() - T0) / 1000).toFixed(1)} s after the first scan, ${story.length} scan${story.length > 1 ? 's' : ''}${way}` : `${story.length} scans and no connection`}${why ? `. The app says: ${why}` : ''}\n       ${story.join(' | ')}\n       A says “${await a.evaluate(() => document.querySelector('#status').textContent)}”, B says “${await b.evaluate(() => document.querySelector('#status').textContent)}” ${size}`);
      // They introduce themselves first. Where packets get lost that takes a moment.
      const known = done && await Promise.all(phones.map(p => p.waitForFunction(() => pair2peer.peers.length > 0, { timeout: 15000 }))).then(() => true, () => console.log('       they did not get to know each other'));
      if (known && process.env.CAMERA) {
        const took = [];
        if (!await a.waitForFunction(() => pair2peer.members[0]?.relayed != null).then(() => a.evaluate(() => pair2peer.members[0].open))) await useAnyway({ page: a }, { page: b });
        for (const [user, owner] of [[a, b], [b, a]]) {
          await enter({ page: user }, 'parts');
          await user.click('#parts [data-app="camera"]');
          await owner.waitForSelector('#lend[open] #lend-yes:not([disabled])', { timeout: 10000 });
          const t = Date.now();
          await owner.click('#lend-yes');
          const seen = await user.waitForFunction(() => document.querySelector('.app-camera video')?.currentTime > 0, { timeout: 30000, polling: 20 }).catch(() => null);
          took.push(seen ? `${Date.now() - t} ms after they allow it` : `NOT SEEN (${await user.$eval('.asking', el => el.textContent).catch(() => 'no picture')})`);
          await sleep(3000);
          const [frames, size] = await user.evaluate(async () => {
            const v = document.querySelector('.app-camera video'), n = () => v?.getVideoPlaybackQuality().totalVideoFrames ?? 0, before = n();
            await new Promise(r => setTimeout(r, 3000));
            return [(n() - before) / 3, `${v?.videoWidth}x${v?.videoHeight}`];
          });
          took.push(`${frames.toFixed(0)} pictures a second, ${size}`);
          await user.click('#screen-back');
          await owner.waitForFunction(() => !pair2peer.lending.length, { timeout: 10000 });
        }
        console.log(`       A sees B's camera ${took[0]}, ${took[1]}; B sees A's ${took[2]}, ${took[3]}`);
      }
      if (known && process.env.AGAIN) {
        const url = `http://localhost:${PORT}/pair2peer/`, took = [];
        await sleep(500);
        for (let i = 0; i < Number(process.env.AGAIN); i++) {
          const [away, stays] = i % 2 ? [a, b] : [b, a];
          await away.goto('about:blank');
          await stays.waitForFunction(() => pair2peer.phase === 'offering' && !pair2peer.connected, { timeout: 60000 });
          await sleep(6000);
          await away.goto(url); await away.waitForFunction(() => window.pair2peer?.code?.length > 0, { timeout: 15000, polling: 20 });
          const t = Date.now(); let ok = false;
          while (Date.now() - t < 20000 && !ok) { await sleep(20); ok = await up(); }
          took.push(ok ? Date.now() - t : Infinity);
          await sleep(1000);
        }
        const sorted = took.toSorted((x, y) => x - y);
        console.log(`       opened again: ${took.filter(Number.isFinite).length} of ${took.length} connected without a scan, median ${sorted[sorted.length >> 1]} ms, slowest ${sorted.at(-1)} ms`);
      }
      if (known && process.env.KILL) {
        const took = [];
        for (let i = 0; i < Number(process.env.KILL); i++) {
          await sleep(3000);
          const before = await a.evaluate(() => document.querySelector('#connect-flash').dataset.count);
          b.browser().process().kill('SIGKILL');
          await sleep(2000);
          const t = Date.now(); let ok = false;
          b = phones[1] = await start('pb');
          while (Date.now() - t < 60000 && !ok) { await sleep(50); ok = await b.evaluate(() => pair2peer.connected); }
          took.push(ok ? Date.now() - t : Infinity);
          if (ok) { await sleep(500); await b.evaluate(() => pair2peer.send('back')); await hears({ page: a }, 'back'); }
        }
        console.log(`       killed and started again: connected after ${took.join(', ')} ms without a scan`);
      }
      // Through a relay: how soon do they know what's in the way? And if the obstacle goes away, does the app open by itself?
      if (known && (s.relay || out) && await a.waitForFunction(() => pair2peer.members[0]?.relayed != null).then(() => a.evaluate(() => pair2peer.members[0].relayed))) {
        const used = await a.evaluate(() => pair2peer.members[0].open);          // they've said so for the camera, and the screen for this is gone
        const said = used ? [] : await Promise.all(phones.map(p => p.waitForFunction(() => { const el = document.querySelector('#gate-cause'); return el && !el.hidden && el.textContent; }, { timeout: 40000, polling: 50 })
          .then(async h => [Date.now() - linked, await h.jsonValue()], () => [null, 'It can\'t tell'])));
        for (const [i, [ms, text]] of said.entries()) console.log(`       ${'AB'[i]}, ${ms} ms after they connected: “${text}” ${await phones[i].evaluate(() => [...document.querySelectorAll('#gate-allow:not([hidden]), #gate-steps li')].map(el => `[${el.textContent}]`).join(' '))}`);
        if (!used) console.log(`       (${await a.evaluate(() => / No direct way: (.*)/.exec(pair2peer.ways)?.[1])}. The app is ${(await Promise.all(phones.map(p => p.evaluate(() => pair2peer.members[0].open)))).some(Boolean) ? 'OPEN' : 'closed'})`);
        if (process.env.V) console.log(await a.evaluate(() => pair2peer.ways));
        if (s.heal) {
          sh(s.heal);
          const t = Date.now(), direct = await Promise.all(phones.map(p => p.waitForFunction(() => pair2peer.members[0]?.relayed === false && pair2peer.members[0].open, { timeout: 90000 }).then(() => Date.now() - t, () => null)));
          console.log(`       the obstacle goes away: ${direct.every(Boolean) ? `${used ? 'they are connected directly' : 'the app opens'} after ${direct.join(' and ')} ms` : used ? 'STILL THROUGH THE RELAY' : 'STILL CLOSED'}`);
          await b.evaluate(() => pair2peer.send('after that')); await hears({ page: a }, 'after that');
        }
      }
      if (process.env.V) console.log(phones.flatMap(p => p.log).filter(l => !/version|Service/.test(l)).sort((x, y) => parseFloat(x) - parseFloat(y)).join('\n'));
    } catch (e) { console.log('FAIL', name, e.message.slice(0, 200)); } finally {       // also after a link, which is done earlier
      for (const b of browsers) await Promise.race([b.close().catch(() => {}), sleep(3000)]);
      for (const p of servers) p.kill();
    }
    fs.rmSync(profiles, { recursive: true, force: true });
  }
  sh('for n in pa pb ap net cell; do ip netns del $n 2>/dev/null; done; true');
  process.exit();
}

