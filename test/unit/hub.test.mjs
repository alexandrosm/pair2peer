// The parts of the hub that need no phone: its key, its addresses, and what it hands out. (With phones: hub/test.)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { crc32 } from 'node:zlib';
import { X509Certificate, createHmac, createPrivateKey } from 'node:crypto';
import { addressFor, global6, isPlain, lanAddress, nets } from '../../hub/address.mjs';
import { makeKeys } from '../../hub/keys.mjs';
import { correctAnswer } from '../../hub/stun.mjs';
import { WayIn, gatewaysFor, isPublic, serviceIn } from '../../hub/router.mjs';
import { filesIn, handOut, openWeb, watchInternet } from '../../hub/web.mjs';

test('its certificate is signed by itself, good for twenty years, and another one each time', () => {
  for (const now of [new Date('2027-01-01T08:00:00Z'), new Date('2031-02-28T23:59:59Z')]) {        // the second one ends after 2049, and then a year has four digits
    const [one, other] = [makeKeys('Spark', now), makeKeys('Spark', now)], x = new X509Certificate(one.cert);
    assert.ok(x.verify(x.publicKey) && x.checkPrivateKey(createPrivateKey(one.key)));
    assert.deepEqual([x.subject, x.issuer], ['CN=Spark', 'CN=Spark']);
    assert.ok(new Date(x.validFrom) < now && new Date(x.validTo).getUTCFullYear() === now.getUTCFullYear() + 20, `${x.validFrom} ${x.validTo}`);
    assert.notEqual(x.fingerprint256, new X509Certificate(other.cert).fingerprint256);
  }
});

test('phones are told the address on the network at home, not one inside of this computer', () => {
  const v4 = address => [{ family: 'IPv4', address, netmask: '255.255.255.0', internal: false }], all = nets({
    lo: [{ family: 'IPv4', address: '127.0.0.1', netmask: '255.0.0.0', internal: true }], docker0: v4('172.17.0.1'), utun3: v4('10.8.0.2'), en7: v4('100.72.1.9'),
    eth0: v4('10.0.0.5'), wlan0: [...v4('192.168.1.20'), { family: 'IPv6', address: 'fe80::1', internal: false }],
  });
  assert.deepEqual(all.map(n => n.address), ['192.168.1.20', '10.0.0.5', '100.72.1.9', '10.8.0.2', '172.17.0.1']);
  assert.equal(lanAddress(all), '192.168.1.20');
  assert.deepEqual(['10.0.0.77', '172.17.0.9', '8.8.8.8'].map(them => addressFor(them, all)), ['10.0.0.5', '172.17.0.1', '192.168.1.20']);
  assert.deepEqual([lanAddress([]), addressFor('10.0.0.77', [])], [null, null]);
});

test('it hands out exactly the files of a folder, on the first port that is free', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'page-'));
  t.after(() => fs.rmSync(dir, { recursive: true }));
  fs.mkdirSync(path.join(dir, 'page/icons'), { recursive: true });
  for (const [name, text] of [['secret.txt', 'no'], ['page/index.html', '<h1>Hi</h1>'], ['page/app.js', 'run()'], ['page/app.js.map', '{}'], ['page/sw.js', 'x'], ['page/icons/a.svg', '<svg/>']]) fs.writeFileSync(path.join(dir, name), text);
  const files = filesIn(path.join(dir, 'page'), html => html.replace('Hi', 'Hello')), taken = http.createServer().listen(0, '0.0.0.0');
  await new Promise(r => taken.once('listening', r));
  t.after(() => taken.close());
  const free = await new Promise(r => { const s = http.createServer().listen(0, () => { const { port } = s.address(); s.close(() => r(port)); }); });
  const web = await openWeb({ ports: [taken.address().port, free], answer: (req, res) => handOut(files, req, res) });
  t.after(() => web.close());
  assert.equal(web.port, free);
  const get = (at, method = 'GET') => new Promise((resolve, reject) => http.request({ port: free, path: at, method }, res => { let text = ''; res.on('data', d => { text += d; }).on('end', () => resolve([res.statusCode, res.headers['content-type'], text])); }).on('error', reject).end());
  assert.deepEqual(await get('/'), [200, 'text/html; charset=utf-8', '<h1>Hello</h1>']);
  assert.deepEqual(await get('/index.html?x#y'), [200, 'text/html; charset=utf-8', '<h1>Hello</h1>']);
  assert.deepEqual(await get('/icons/a.svg'), [200, 'image/svg+xml', '<svg/>']);
  assert.deepEqual(await get('/app.js', 'HEAD'), [200, 'text/javascript', '']);
  for (const at of ['/../secret.txt', '/..%2fsecret.txt', '/icons', '/icons/', '/app.js.map', '/sw.js', '//index.html']) assert.equal((await get(at))[0], 404, at);
  assert.equal((await get('/', 'POST'))[0], 404);
  await assert.rejects(openWeb({ ports: [taken.address().port], answer() {} }), { code: 'EADDRINUSE' });
});

test('it knows whether phones get the app from the web, and which version is there', async t => {
  const server = http.createServer((req, res) => { if (req.url === '/app/version.json') res.end('{"version":"4.15.0"}'); else res.writeHead(404).end(); }).listen(0, '127.0.0.1');
  await new Promise(r => server.once('listening', r));
  const at = `http://127.0.0.1:${server.address().port}/`, there = await watchInternet(`${at}app/`, () => {}), elsewhere = await watchInternet(at, () => {});
  server.close();
  server.closeAllConnections();
  const gone = await watchInternet(`${at}app/`, () => {});
  for (const it of [there, elsewhere, gone]) it.close();
  assert.deepEqual([there.can, there.version, elsewhere.can, gone.can, gone.version], [true, '4.15.0', false, false, null]);
});

// ---------- for phones that are elsewhere ----------

test('an address that anybody may call, and one that leads nowhere', () => {
  for (const ok of ['8.8.8.8', '93.184.216.34', '172.32.0.1', '100.128.0.1', '11.0.0.1']) assert.ok(isPublic(ok), ok);
  for (const no of ['10.0.0.1', '192.168.1.1', '172.16.0.1', '100.64.0.1', '169.254.1.1', '127.0.0.1', '0.0.0.0', '224.0.0.1', '', null, '1.2.3', '1.2.3.999']) assert.ok(!isPublic(no), String(no));
  assert.deepEqual(gatewaysFor('192.168.178.20', () => 'Iface\tDestination\tGateway \tFlags\neth0\t00000000\t01B2A8C0\t0003\t0\n'), ['192.168.178.1', '192.168.178.254']);
  assert.deepEqual(gatewaysFor('10.0.0.1', () => { throw new Error('not Linux'); }), ['10.0.0.254']);
  assert.deepEqual([isPlain('2a01:4f8::1'), isPlain('fe80::1'), isPlain('fd00::1'), isPlain('::1'), isPlain('x.local'), isPlain('1.2.3.4')], [true, false, false, false, false, true]);
  const v6 = (address, internal = false) => ({ family: 'IPv6', address, internal });
  assert.deepEqual(global6({ lo: [v6('::1', true)], eth0: [v6('fe80::1'), v6('2a01:db8::5'), v6('fd00::5')], tun0: [v6('2a01:db8:9::5')] }), ['2a01:db8::5']);
});

test('a router that passes calls on, in each of its languages, or says no', async t => {
  // One that speaks PCP and NAT-PMP, or only the older of the two (which then says that it doesn't know the newer one).
  const routerWith = async ({ pcp = true, outside = [93, 184, 216, 34], open = new Map() } = {}) => {
    const socket = dgram.createSocket('udp4');
    socket.on('message', (msg, from) => {
      const back = Buffer.alloc(msg[0] === 2 && pcp ? 60 : msg[1] === 1 && msg[0] === 0 ? 16 : msg[0] === 2 ? 8 : 12);
      if (msg[0] === 2 && pcp) {
        msg.copy(back);
        back[1] = 0x81;
        back.writeUInt32BE(msg.readUInt32BE(4) && 120, 4);
        back.writeUInt16BE(5000, 42);
        back.set([...Array(10).fill(0), 255, 255, ...outside], 44);
        open.set(msg.readUInt16BE(40), msg.readUInt32BE(4));
      } else if (msg[0] === 2) { back[1] = 0x81; back.writeUInt16BE(1, 2); } else if (msg[1] === 0) { back[1] = 128; back.set(outside, 8); } else {
        back[1] = 129;
        back.writeUInt16BE(msg.readUInt16BE(4), 8);
        back.writeUInt16BE(msg.readUInt32BE(8) && 5001, 10);
        back.writeUInt32BE(msg.readUInt32BE(8), 12);
        open.set(msg.readUInt16BE(4), msg.readUInt32BE(8));
      }
      socket.send(back, from.port, from.address);
    });
    await new Promise(r => socket.bind(0, '127.0.0.1', r));
    t.after(() => socket.close());
    return { port: socket.address().port, open };
  };
  const wayBy = async (router, ways = ['PCP', 'NAT-PMP']) => {
    const told = [], way = new WayIn({ port: 4434, ours: () => '127.0.0.9', routers: () => ['127.0.0.1'], pmpPort: router.port, ways, changed: () => told.push(way.at) });
    await way.look();
    const { at } = way;
    await way.close();
    return { at, told, open: router.open.get(4434) };
  };
  assert.deepEqual(await wayBy(await routerWith()), { at: { address: '93.184.216.34', port: 5000, by: 'PCP' }, told: [{ address: '93.184.216.34', port: 5000, by: 'PCP' }], open: 0 });
  assert.deepEqual(await wayBy(await routerWith({ pcp: false })), { at: { address: '93.184.216.34', port: 5001, by: 'NAT-PMP' }, told: [{ address: '93.184.216.34', port: 5001, by: 'NAT-PMP' }], open: 0 });
  assert.equal((await wayBy(await routerWith({ outside: [100, 64, 3, 2] }))).at, null, 'it is behind another router');
  assert.equal((await wayBy({ port: 9, open: new Map() })).at, null, 'nobody there');
});

test('UPnP: the service of a router that opens ports, and nobody else\'s', () => {
  const xml = (type, control, more = '') => `<?xml version="1.0"?><root>${more}<device><serviceList><service><serviceType>urn:schemas-upnp-org:service:Layer3Forwarding:1</serviceType><controlURL>/l3</controlURL></service></serviceList>
    <deviceList><device><serviceList><service><serviceType>urn:schemas-upnp-org:service:${type}</serviceType><serviceId>x</serviceId><controlURL>${control}</controlURL></service></serviceList></device></deviceList></device></root>`;
  const at = 'http://192.168.1.1:5000/desc.xml';
  assert.deepEqual(serviceIn(xml('WANIPConnection:1', '/ctl/IPConn'), at), { type: 'urn:schemas-upnp-org:service:WANIPConnection:1', control: 'http://192.168.1.1:5000/ctl/IPConn' });
  assert.deepEqual(serviceIn(xml('WANPPPConnection:1', 'ctl', '<URLBase>http://192.168.1.1:49000/</URLBase>'), at), { type: 'urn:schemas-upnp-org:service:WANPPPConnection:1', control: 'http://192.168.1.1:49000/ctl' });
  assert.equal(serviceIn(xml('WANIPConnection:1', 'http://evil.example/'), at), null);
  assert.equal(serviceIn(xml('WANCommonInterfaceConfig:1', '/x'), at), null);
});

test('what a phone hears of its own address is right in both kinds of networks, and signed', () => {
  const attribute = (type, value) => Buffer.concat([Buffer.from([type >> 8, type & 255, value.length >> 8, value.length & 255]), value, Buffer.alloc(-value.length & 3)]);
  // As the library says it: at 127.0.0.1, signed, and with its sum.
  const id = Buffer.from('000102030405060708090a0b', 'hex'), head = Buffer.concat([Buffer.from([1, 1, 0, 0, 0x21, 0x12, 0xa4, 0x42]), id]), said = Buffer.from([0, 1, 0x21 ^ 0x12, 0x12 ^ 0x34, 127 ^ 0x21, 0x12, 0xa4, 1 ^ 0x42]);
  const msg = Buffer.concat([head, attribute(0x0020, said), attribute(0x0008, Buffer.alloc(20)), attribute(0x8028, Buffer.alloc(4))]);
  for (const [address, bytes] of [['203.0.113.7', [203, 0, 113, 7]], ['2001:db8::42', [0x20, 1, 0xd, 0xb8, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x42]]]) {
    const back = correctAnswer(Buffer.from(msg), { address, port: 0xabcd }, 'secret'), n = bytes.length, sign = 20 + 4 + 4 + n;
    assert.equal(back.length, sign + 24 + 8);
    assert.equal(back.readUInt16BE(2), back.length - 20);
    assert.equal(back[25], n > 4 ? 2 : 1);
    assert.equal(back.readUInt16BE(26) ^ 0x2112, 0xabcd);
    assert.deepEqual([...back.subarray(28, 28 + n)].map((x, i) => x ^ back[4 + i]), bytes);
    const signed = Buffer.from(back.subarray(0, sign));
    signed.writeUInt16BE(sign - 20 + 24, 2);
    assert.deepEqual(back.subarray(sign + 4, sign + 24), createHmac('sha1', 'secret').update(signed).digest());
    assert.equal(back.readUInt32BE(back.length - 4), (crc32(back.subarray(0, -8)) ^ 0x5354554e) >>> 0);
  }
  assert.equal(correctAnswer(said, { address: '1.2.3.4', port: 5 }, 'x'), said, 'anything else goes through as it is');
});
