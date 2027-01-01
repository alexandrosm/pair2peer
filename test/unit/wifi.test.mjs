// The hub's own Wi-Fi, without one: the code for it, what NetworkManager is asked to do, and the page that comes up by itself. (With phones: hub/test/wifi.mjs and android.mjs.)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { wifiIn } from '../../src/codec/link.js';
import { Portal, answerWith, forNow, openPorts, readQuestion } from '../../hub/portal.mjs';
import { isName, openWifi, pickRadio, wifiOf, wifiText } from '../../hub/wifi.mjs';

const ANDROID = 'Mozilla/5.0 (Linux; Android 10; K; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/149.0.0.0 Mobile Safari/537.36', IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148';
const folder = t => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wifi-')); t.after(() => fs.rmSync(dir, { recursive: true })); return dir; };
const sleep = ms => new Promise(r => setTimeout(r, ms));

test('its code says what it is called, whatever that is, and the app knows such a code when it sees one', () => {
  assert.equal(wifiText({ name: 'Kitchen', password: 'abcd-2345' }), 'WIFI:T:WPA;S:Kitchen;P:abcd-2345;;');
  for (const name of ['a;b', 'a\\b', 'T:WPA', 'S:x;', 'Café "1", 2', ' x ', '厨房']) {
    const text = wifiText({ name, password: 'p;S:no;' });
    assert.deepEqual([wifiIn(text), wifiIn(new TextEncoder().encode(text))], [name, name]);
  }
  for (const [text, name] of [['WIFI:S:Home;T:WPA;P:abc;;', 'Home'], ['WIFI:P:S;S:Right;;', 'Right'], ['wifi:h:true;S:Lower;;', 'Lower'], ['WIFI:P:a\\;S:no\\;;S:yes;;', 'yes'], ['https://x.y/#123', null], ['WIFI:T:WPA;P:abc;;', null], ['WIFI:S:;;', null], ['', null]]) assert.equal(wifiIn(text), name, text);
  assert.deepEqual(['Kitchen', 'ä'.repeat(16), 'ä'.repeat(17), '', '  '].map(isName), [true, true, false, false, false]);
});

test('its password and its address stay what they are, since printed codes depend on them', t => {
  const dir = path.join(folder(t), 'hub'), one = wifiOf(dir, 'Kitchen');
  assert.match(one.password, /^[a-z2-9]{4}-[a-z2-9]{4}-[a-z2-9]{4}$/);
  assert.match(one.address, /^198\.1[89]\.\d{1,3}\.1$/);
  one.remember(['02:00:00:00:00:01']);
  const again = wifiOf(dir, 'Kitchen'), renamed = wifiOf(dir, 'Workshop');
  assert.deepEqual([again.password, again.address, again.known], [one.password, one.address, ['02:00:00:00:00:01']]);
  assert.deepEqual([renamed.name, renamed.password, renamed.address], ['Workshop', one.password, one.address]);
  assert.equal(fs.statSync(path.join(dir, 'wifi.json')).mode & 0o77, 0, 'nobody else on this computer can read it');
  assert.notEqual(wifiOf(path.join(dir, 'other'), 'Kitchen').password, one.password);
});

/** A computer with these radios. `fails`: what NetworkManager won't do. */
function computer(radios, { route = '', fails = null, lacks = [], firewall = '' } = {}) {
  const done = [];
  return { done, run: async (program, args) => {
    const line = [program, ...args].join(' ');
    if (lacks.includes(program)) throw Object.assign(new Error('not found'), { code: 'ENOENT' });
    done.push(line);
    if (fails && line.includes(fails)) throw Object.assign(new Error('Connection activation failed: no can do'), { code: 4 });
    if (line.includes('DEVICE,TYPE')) return ['lo:loopback:unmanaged:', ...radios.map(r => `${r.device}:wifi:${r.state ?? 'disconnected'}:${r.in ?? ''}`), `p2p-dev-${radios[0]?.device}:wifi-p2p:disconnected:`].join('\n');
    if (line.includes('WIFI-PROPERTIES.AP')) return `WIFI-PROPERTIES.AP:${radios.find(r => line.endsWith(r.device)).able === false ? 'no' : 'yes'}`;
    if (line.startsWith('ip ')) return route;
    if (line.includes('GENERAL.STATE')) return 'GENERAL.STATE:activated';
    if (line === 'iptables -w -S INPUT') return firewall;
    if (program === 'firewall-cmd' && firewall === 'firewalld') return 'running\n';
    if (program === 'firewall-cmd') throw Object.assign(new Error('not found'), { code: 'ENOENT' });
    return '';
  } };
}

test('it takes a radio that nobody uses, and says so if this computer would lose its only connection', async () => {
  const pick = (radios, more) => pickRadio({ run: computer(radios, more).run, wait: 0 });
  assert.deepEqual(await pick([{ device: 'wlan0', state: 'connected', in: 'Home: 5G' }, { device: 'wlan1' }]), { device: 'wlan1', state: 'disconnected', connection: null, able: true, alone: false });
  assert.deepEqual(await pick([{ device: 'wlan0', state: 'connected', in: 'Home: 5G' }], { route: 'default via 192.168.1.1 dev wlan0 proto dhcp metric 600' }), { device: 'wlan0', state: 'connected', connection: 'Home: 5G', able: true, alone: true });
  assert.equal((await pick([{ device: 'wlan0', state: 'connected', in: 'Home' }], { route: 'default via 192.168.1.1 dev eth0\ndefault via 192.168.1.1 dev wlan0 proto dhcp' })).alone, false, 'there is a cable');
  await assert.rejects(pick([]), { code: 'NO_RADIO' });
  await assert.rejects(pick([{ device: 'wlan0', able: false }]), { code: 'NOT_ABLE', message: /wlan0/ });
  await assert.rejects(pick([], { lacks: ['nmcli'] }), { code: 'NO_MANAGER' });
});

test('what it has NetworkManager do is all taken back, also if that goes wrong', async t => {
  const config = path.join(folder(t), 'shared.d/hub.conf'), what = { name: 'Kitchen', password: 'abcd-2345-wxyz', address: '198.18.7.1', config, wait: 0 };
  const good = computer([{ device: 'wlan0', state: 'unmanaged' }]), wifi = await openWifi({ ...what, run: good.run });
  assert.match(fs.readFileSync(config, 'utf8'), /^port=5300\ndhcp-option=option:dns-server,0\.0\.0\.0$/m);
  const line = part => good.done.findIndex(l => l.includes(part));
  assert.ok(line('device set wlan0 managed yes') > 0 && line('redirect to :8480') > 0 && line('connection add save no') > line('redirect') && line('connection up') > line('connection add'), good.done.join('\n'));
  assert.match(good.done[line('connection add')], /ssid Kitchen 802-11-wireless\.mode ap .*wifi-sec\.psk abcd-2345-wxyz .*ipv4\.method shared ipv4\.addresses 198\.18\.7\.1\/24/);
  assert.ok(await wifi.check());
  await wifi.again('02:00:00:00:00:01');
  assert.deepEqual(good.done.slice(-2), ['wpa_cli -i wlan0 deauthenticate 02:00:00:00:00:01', 'iw dev wlan0 station del 02:00:00:00:00:01']);
  const after = async (it, close) => { const from = it.done.length; await close(); return it.done.slice(from).join('\n'); }, all = /connection down.*\n.*connection delete.*\n.*delete table inet pair2peer_hub/;
  assert.match(await after(good, wifi.close), all);
  assert.ok(!fs.existsSync(config));
  const bad = computer([{ device: 'wlan0' }], { fails: 'connection up' });
  await assert.rejects(openWifi({ ...what, run: bad.run }), /no can do/);
  assert.ok(!fs.existsSync(config) && all.test(bad.done.slice(bad.done.findIndex(l => l.includes('connection up'))).join('\n')));
  await assert.rejects(openWifi({ ...what, run: computer([{ device: 'wlan0' }], { lacks: ['nft'] }).run }), { code: 'NO_RULES' });
});

test('a firewall of the computer lets in what phones need there, and only from there', async t => {
  const what = { name: 'Kitchen', password: 'abcd-2345-wxyz', address: '198.18.7.1', config: path.join(folder(t), 'hub.conf'), wait: 0 }, its = (it, part) => it.done.filter(l => l.includes(part));
  const none = computer([{ device: 'wlan0' }], { firewall: '-P INPUT ACCEPT\n-A INPUT -i wlan0 -p udp -m udp --dport 67 -j nm-sh-in-wlan0\n' });
  await openWifi({ ...what, run: none.run });
  assert.deepEqual([its(none, '-I INPUT'), its(none, 'add-port')], [[], []]);
  const ufw = computer([{ device: 'wlan0' }], { firewall: '-P INPUT DROP\n-A INPUT -j ufw-before-logging-input\n' }), wifi = await openWifi({ ...what, run: ufw.run });
  const added = its(ufw, '-I INPUT'), from = ufw.done.length;
  assert.deepEqual(added, ['iptables -w -I INPUT -i wlan0 -p udp -m multiport --dports 67,4434,4435,5353,5301 -j ACCEPT', 'iptables -w -I INPUT -i wlan0 -p tcp -m multiport --dports 8080:8089,5301,8480 -j ACCEPT']);
  await wifi.close();
  assert.deepEqual(ufw.done.slice(from).filter(l => l.startsWith('iptables')), added.map(l => l.replace('-I', '-D')));
  const fedora = computer([{ device: 'wlan0' }], { firewall: 'firewalld' });
  await openWifi({ ...what, run: fedora.run });
  assert.deepEqual(its(fedora, 'add-port').map(l => l.split('--add-port=')[1]), ['67/udp', '4434/udp', '4435/udp', '5353/udp', '5301/udp', '8080-8089/tcp', '5301/tcp', '8480/tcp']);
});

const ask = (name, type = 1) => Buffer.concat([Buffer.from([0x12, 0x34, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0]), ...name.split('.').map(l => Buffer.from([l.length, ...Buffer.from(l)])), Buffer.from([0, 0, type, 0, 1])]);

test('it reads what somebody wants to know about a name, and nothing else', () => {
  const q = ask('ConnectivityCheck.gstatic.com');
  assert.deepEqual(readQuestion(q), { name: 'connectivitycheck.gstatic.com', type: 1, end: q.length });
  assert.deepEqual(readQuestion(Buffer.concat([ask('a.b', 28), Buffer.from([0, 0, 41, 4, 208, 0, 0, 0, 0, 0, 0])])), { name: 'a.b', type: 28, end: 21 }, 'there may be more after it');
  const answer = Buffer.from(q); answer[2] |= 0x80;
  for (const bad of [answer, q.subarray(0, 20), q.subarray(0, q.length - 1), Buffer.alloc(12), Buffer.alloc(0)]) assert.equal(readQuestion(bad), null);
  assert.deepEqual([...answerWith(q, readQuestion(q), '198.18.7.1').subarray(q.length)], [0xc0, 12, 0, 1, 0, 1, 0, 0, 0, 0, 0, 4, 198, 18, 7, 1]);
  assert.equal(answerWith(ask('a.b', 28), readQuestion(ask('a.b', 28)), '198.18.7.1').readUInt16BE(6), 0, 'there is no IPv6');
});

test('an answer that is only good for now', () => {
  // www.google.com → another name, for an hour, → two addresses, for five minutes each. One more line that isn't an answer, at the end.
  const q = ask('www.google.com'), head = Buffer.from(q), record = (name, type, seconds, data) => Buffer.concat([Buffer.from(name), Buffer.from([0, type, 0, 1, 0, 0, seconds >> 8, seconds & 255, 0, data.length]), Buffer.from(data)]);
  head[2] |= 0x80; head[7] = 3; head[11] = 1;
  const more = s => [record([0xc0, 12], 5, s ? 3600 : 0, [3, 119, 119, 119, 1, 108, 0xc0, 16]), record([3, 119, 119, 119, 1, 108, 0xc0, 16], 1, s ? 300 : 0, [1, 2, 3, 4]), record([0xc0, 50], 1, s ? 300 : 0, [5, 6, 7, 8]), record([0], 41, 1232, [])];
  assert.deepEqual(forNow(Buffer.concat([head, ...more(true)])), Buffer.concat([head, ...more(false)]));
  for (const cut of [20, 40, q.length + 5]) assert.doesNotThrow(() => forNow(Buffer.concat([head, ...more(true)]).subarray(0, cut)));
});

test('who gets the page, and for how long', async t => {
  // Who knows names, and whether we're online, is this test.
  const names = dgram.createSocket('udp4').on('message', (msg, { port }) => names.send(answerWith(msg, readQuestion(msg), '93.184.215.14'), port, '127.0.0.1'));
  await new Promise(r => names.bind(0, '127.0.0.1', r));
  let works = true;
  const out = http.createServer((req, res) => res.writeHead(works ? 204 : 500).end());
  await new Promise(r => out.listen(0, '127.0.0.1', r));
  const ports = await openPorts('127.0.0.1', { names: 0, pages: 0 }), web = ports.web.address().port, files = new Map([['/', { body: Buffer.from('the app'), type: 'text/html' }]]), remembered = [];
  let mac = '02:00:00:00:00:01';
  const portal = new Portal({
    ports, files, page: () => 'http://127.0.0.1/#k1', ask: { address: '127.0.0.1', port: names.address().port }, check: `http://127.0.0.1:${out.address().port}/`, neighbours: () => new Map([['127.0.0.1', mac]]),
    known: ['02:00:00:00:00:09'], remember: all => remembered.push(all),
  });
  t.after(() => { portal.close(); names.close(); out.close(); });
  const where = name => new Promise((resolve, reject) => {
    const s = dgram.createSocket('udp4').once('message', msg => { clearTimeout(timer); s.close(); resolve([...msg.subarray(-4)].join('.')); }), timer = setTimeout(() => { s.close(); reject(new Error('no answer')); }, 2000);
    s.send(ask(name), ports.udp.address().port, '127.0.0.1');
  });
  const get = (host, at = '/', agent = ANDROID) => new Promise((resolve, reject) => http.get({ port: web, path: at, headers: { Host: host, 'User-Agent': agent } }, res => { let text = ''; res.on('data', d => { text += d; }).on('end', () => resolve([res.statusCode, res.headers.location ?? text])); }).on('error', reject));
  const HERE = '127.0.0.1', THERE = '93.184.215.14', CHECK = 'connectivitycheck.gstatic.com';

  // Not online: everything leads here, for everybody.
  assert.deepEqual([await where(CHECK), await where('example.com')], [HERE, HERE]);
  assert.deepEqual(await get(CHECK, '/generate_204'), [302, 'http://127.0.0.1/#k1']);
  await portal.look();
  assert.ok(portal.online);

  // Online. First everything still leads to the page, and once it's there only the name that the phone has looked for it with.
  assert.equal(await where('www.google.com'), HERE);
  assert.deepEqual(await get('127.0.0.1'), [200, 'the app']);
  let since = Date.now();
  assert.deepEqual([await where(CHECK), await where('example.com')], [HERE, THERE]);
  assert.ok(Date.now() - since < 300);
  since = Date.now();
  assert.equal(await where('www.google.com'), THERE);
  assert.ok(Date.now() - since >= 690, 'Android asks there as well, and has to hear us first');
  portal.opened(HERE);
  portal.arrived(HERE, 'member');
  assert.equal(await where(CHECK), HERE, 'Android would close the page');
  // An iPhone lets it stay.
  mac = '02:00:00:00:00:02';
  await get('captive.apple.com', '/hotspot-detect.html', IPHONE);
  await get('127.0.0.1', '/', IPHONE);
  portal.opened(HERE);
  assert.equal(await where('captive.apple.com'), HERE, 'it waits at the door');
  portal.arrived(HERE, 'guest');
  assert.equal(await where('captive.apple.com'), THERE);
  assert.deepEqual(remembered, [], 'a guest gets the page again another time');
  // One that has been in before, and has closed the page.
  mac = '02:00:00:00:00:09';
  assert.equal(await where(CHECK), THERE);
  // If the internet goes away, the page is there again.
  works = false;
  await portal.look();
  assert.deepEqual([portal.online, await where(CHECK), await where('example.com')], [false, HERE, HERE]);
  await sleep(10);
});
