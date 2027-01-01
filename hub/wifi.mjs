// A Wi-Fi of the hub's own. Then that one's code is the only one there is: a phone's camera joins it, and the app comes up there by itself (portal.mjs). It's for places where there is no Wi-Fi, and for
// visitors who shouldn't be in the one that there is.
//
// NetworkManager makes it, which looks after the Wi-Fi on Raspberry Pi OS, Debian, Ubuntu and Fedora. It also gives the phones their addresses, by dnsmasq, and passes on what they send to the internet.
// That takes root. So this part runs by itself, as wifi-root.mjs, and the hub doesn't. Nothing is changed for good: the network isn't saved, and everything else is taken back when the hub ends.

import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { randomInt } from 'node:crypto';

const PROFILE = 'pair2peer hub', TABLE = 'pair2peer_hub';
const CONFIG = '/etc/NetworkManager/dnsmasq-shared.d/pair2peer-hub.conf';
/** Where things are at the hub's address in there. Phones come to the ports 53 and 80, and only root may use those, so they're led on from there to `names` and `pages`. `ask`: dnsmasq, which knows names. */
export const PORTS = { names: 5301, pages: 8480, ask: 5300 };
const opens = ({ names, pages }) => ({ udp: ['67', '4434', '4435', '5353', names], tcp: ['8080-8089', names, pages] });           // what phones may use of this computer: an address, the hub, its nameplate, the app, and names
const AT_HOME = '10.0.0.0/8, 100.64.0.0/10, 169.254.0.0/16, 172.16.0.0/12, 192.168.0.0/16, 198.18.0.0/15';
const READY_MS = 15000;          // for a radio that has just been turned on, or when the computer has just started
const LETTERS = 'abcdefghjkmnpqrstuvwxyz23456789', MOST_NAME = 32;       // (without those that look like others)

const fail = (code, text, more = {}) => Object.assign(new Error(text), { code, ...more });
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// ---------- what it's called ----------

/** Its password and its address are made once, and then kept, because printed codes depend on them. { name, password, address, known }. `known`: devices that have seen the page. */
export function wifiOf(state, name) {
  const file = path.join(state, 'wifi.json'), word = () => Array.from({ length: 4 }, () => LETTERS[randomInt(LETTERS.length)]).join('');
  let it = null;
  try { it = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* there's none yet */ }
  // An address that nobody has at home or on the internet (RFC 2544). Each hub has one of its own, as well as that goes, so that a phone keeps them apart.
  const own = { password: [word(), word(), word()].join('-'), address: `198.${18 + randomInt(2)}.${randomInt(256)}.1`, known: [], ...it, name };
  const save = () => { fs.mkdirSync(state, { recursive: true, mode: 0o700 }); fs.writeFileSync(file, `${JSON.stringify(own, null, 2)}\n`, { mode: 0o600 }); };
  if (it?.name !== name || !it.password || !it.address) save();
  return { ...own, remember(known) { own.known = known; save(); } };
}
/** Is that a name for a Wi-Fi? */
export const isName = name => !!name.trim() && Buffer.byteLength(name) <= MOST_NAME;
/** What the code says. Every phone's camera knows this. */
export const wifiText = ({ name, password }) => { const plain = text => text.replace(/[\\;,":]/g, '\\$&'); return `WIFI:T:WPA;S:${plain(name)};P:${plain(password)};;`; };

// ---------- NetworkManager ----------

const call = (program, args) => new Promise((resolve, reject) => execFile(program, args, { env: { ...process.env, LC_ALL: 'C' }, timeout: 90000 }, (err, out, said) => {
  if (err) reject(Object.assign(new Error((said || out || err.message).trim().replace(/^Error: /, '')), { code: err.code })); else resolve(out);
}));
const lines = text => text.split('\n').filter(Boolean);

/** The radios of this computer, as { device, state, connection, able }. `connection`: what it's in now. `able`: can it be a Wi-Fi of its own? */
export async function radios(run = call) {
  const ask = async (...args) => lines(await run('nmcli', ['-t', '-e', 'no', ...args]));
  const all = (await ask('-f', 'DEVICE,TYPE,STATE,CONNECTION', 'device')).map(line => line.split(':')).filter(([, type]) => type === 'wifi');
  return Promise.all(all.map(async ([device, , state, ...name]) => ({
    device, state, connection: /^connect/.test(state) ? name.join(':') || null : null, able: (await ask('-f', 'WIFI-PROPERTIES.AP', 'device', 'show', device)).some(line => /:yes$/.test(line)),
  })));
}

/**
 * Which of them it would be. Throws if there's none, and says why: NO_MANAGER, NO_RADIO, or NOT_ABLE. `alone`: it's what connects this computer now, and there's nothing else, so that would be gone.
 */
export async function pickRadio({ run = call, wait = READY_MS } = {}) {
  let all;
  for (const end = Date.now() + wait; ;) {
    all = await radios(run).catch(err => { throw err.code === 'ENOENT' ? fail('NO_MANAGER', 'For a Wi-Fi of its own the hub needs NetworkManager, and this computer hasn\'t got it. If it can be installed, that\'s: sudo apt install network-manager') : err; });
    if (all.some(r => r.able && r.state !== 'unavailable') || Date.now() > end) break;
    await sleep(500);
  }
  if (!all.length) throw fail('NO_RADIO', 'This computer has no Wi-Fi, or NetworkManager doesn\'t see it.');
  const able = all.filter(r => r.able);
  if (!able.length) throw fail('NOT_ABLE', `The Wi-Fi of this computer (${all.map(r => r.device).join(', ')}) can only join others. It can't be one of its own.`);
  const radio = able.find(r => !r.connection) ?? able[0];
  const others = radio.connection ? lines(await run('ip', ['-4', 'route', 'show', 'default']).catch(() => '')).filter(line => !line.includes(` dev ${radio.device} `)) : [];
  return { ...radio, alone: !!radio.connection && !others.length };
}

/** What phones in there can reach on this computer: the hub, and nothing else of it. And of the rest of the world the internet, but not what else is at home. */
export const rules = (device, { address, internet = true, ports = PORTS }) => `table inet ${TABLE} {
  chain lead { type nat hook prerouting priority dstnat; policy accept;
    iifname "${device}" ip daddr ${address} tcp dport 80 redirect to :${ports.pages}
    iifname "${device}" ip daddr ${address} meta l4proto { tcp, udp } th dport 53 redirect to :${ports.names}
  }
  chain input { type filter hook input priority filter - 5; policy accept;
    iifname != "${device}" accept
    ct state established,related accept
    meta l4proto { icmp, igmp } accept
    udp dport { ${opens(ports).udp.join(', ')} } accept
    tcp dport { ${opens(ports).tcp.join(', ')} } accept
    drop
  }
  chain forward { type filter hook forward priority filter - 5; policy accept;
    iifname "${device}" ${internet ? `ip daddr { ${AT_HOME} } ` : ''}drop
  }
}
`;
const dnsmasq = ports => `# A pair2peer hub has written this for its own Wi-Fi, and takes it away when that is off. Phones ask the hub where names are, and the hub asks here.
port=${ports.ask}
dhcp-option=option:dns-server,0.0.0.0
dhcp-lease-max=240
`;

/**
 * Makes the Wi-Fi, as root. Resolves to { device, check(), close() }. check(): is it still there? If not, make it again. `internet`: do phones get there, too?
 */
export async function openWifi({ name, password, address, internet = true, ports = PORTS, run = call, config = CONFIG, wait = READY_MS }) {
  const nmcli = (...args) => run('nmcli', args), nft = text => run('nft', [text]);
  await nmcli('radio', 'wifi', 'on').catch(() => {});
  const { device, state } = await pickRadio({ run, wait }), open = Object.entries(opens(ports));
  // A firewall of this computer would keep the phones from all of it. ufw (Ubuntu) and others use these rules,
  const letIn = how => Promise.all(open.map(([kind, list]) => run('iptables', ['-w', how, 'INPUT', '-i', device, '-p', kind, '-m', 'multiport', '--dports', list.join().replaceAll('-', ':'), '-j', 'ACCEPT'])));
  const clean = async () => {
    for (const what of ['down', 'delete']) await nmcli('--wait', '10', 'connection', what, PROFILE).catch(() => {});
    await nft(`delete table inet ${TABLE}`).catch(() => {});
    await letIn('-D').catch(() => {});
    fs.rmSync(config, { force: true });
  };
  await clean();                 // in case the last time it didn't get to that
  try {
    if (state === 'unmanaged') await nmcli('device', 'set', device, 'managed', 'yes');
    fs.mkdirSync(path.dirname(config), { recursive: true });
    fs.writeFileSync(config, dnsmasq(ports));
    await nft(rules(device, { address, internet, ports })).catch(err => { throw err.code === 'ENOENT' ? fail('NO_RULES', 'For a Wi-Fi of its own the hub needs nftables. That\'s: sudo apt install nftables') : err; });
    // Plain WPA2, which every phone can. What is newer keeps some of them out, above all with the radio of a Raspberry Pi.
    await nmcli('connection', 'add', 'save', 'no', 'type', 'wifi', 'ifname', device, 'con-name', PROFILE, 'autoconnect', 'no', 'ssid', name, '802-11-wireless.mode', 'ap', '802-11-wireless.band', 'bg',
      'wifi-sec.key-mgmt', 'wpa-psk', 'wifi-sec.psk', password, 'wifi-sec.proto', 'rsn', 'wifi-sec.pairwise', 'ccmp', 'wifi-sec.group', 'ccmp', 'wifi-sec.pmf', 'disable',
      'ipv4.method', 'shared', 'ipv4.addresses', `${address}/24`, 'ipv6.method', 'disabled');
    if (/^-P INPUT DROP|-j (ufw\S*|DROP|REJECT)/m.test(await run('iptables', ['-w', '-S', 'INPUT']).catch(() => ''))) await letIn('-I').catch(() => {});
    // and firewalld (Fedora) lets a network like this have addresses and names, and nothing else. It forgets this by itself.
    if (await run('firewall-cmd', ['--state']).then(out => /^running/.test(out), () => false)) {
      for (const [kind, list] of open) for (const port of list) await run('firewall-cmd', ['--zone=nm-shared', `--add-port=${port}/${kind}`]).catch(() => {});
    }
    await nmcli('--wait', '60', 'connection', 'up', PROFILE);
  } catch (err) {
    await clean();
    throw err;
  }
  return {
    device,
    async check() {
      if (/:activated$/m.test(await nmcli('-t', '-f', 'GENERAL.STATE', 'connection', 'show', PROFILE).catch(() => ''))) return true;
      return nmcli('--wait', '60', 'connection', 'up', PROFILE).then(() => true, () => false);
    },
    /** Have this phone join once more: it's told that it has lost the Wi-Fi, and comes back by itself. (If we can't tell it so, it finds out when it sends the next thing.) */
    async again(mac) {
      const told = await run('wpa_cli', ['-i', device, 'deauthenticate', mac]).catch(() => '');
      if (!/^OK/m.test(told)) await run('iw', ['dev', device, 'station', 'del', mac]).catch(() => {});
    },
    close: clean,
  };
}
