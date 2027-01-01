// The parts of the hub that need no phone: its key, its addresses, and what it hands out. (With phones: hub/test.)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { X509Certificate, createPrivateKey } from 'node:crypto';
import { addressFor, lanAddress, nets } from '../../hub/address.mjs';
import { makeKeys } from '../../hub/keys.mjs';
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
