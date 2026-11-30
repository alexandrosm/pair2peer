// A stand-in for the hub's ICE side: an ICE-lite agent on a fixed UDP port, the way the Go/Pion hub
// would run it. It answers STUN binding requests that carry its username and a valid
// MESSAGE-INTEGRITY, never sends checks of its own, and ignores everything else (so DTLS never
// completes: this measures finding the hub, not using it).
//
// Its ICE credentials are derived from a fixed lab fingerprint exactly as derived-credential codes
// do it (docs/protocol.md 2.2), so a phone that knows the fingerprint knows how to reach it.
//
//   node lab/rediscovery/stand-in-hub.mjs [--address 192.168.1.20] [--port 4433] [--page 8080]
//
// --page also serves the phone test page over HTTP; open http://<address>:<page>/ on a phone on the
// same Wi-Fi.
import dgram from 'node:dgram';
import http from 'node:http';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { deriveCreds, bytesToFp } from '../../src/codec/sdp-codec-v3.js';
import { LAB_HUB_FINGERPRINT, LAB_HUB_PORT } from '../../src/net/find-hub.js';

export const HUB = { ...deriveCreds(LAB_HUB_FINGERPRINT), fingerprint: bytesToFp(LAB_HUB_FINGERPRINT) };
export const HUB_PORT = LAB_HUB_PORT;

const COOKIE = 0x2112a442;

function attributes(msg) {
  const out = new Map();
  for (let i = 20; i + 4 <= msg.length;) {
    const type = msg.readUInt16BE(i);
    const len = msg.readUInt16BE(i + 2);
    out.set(type, { start: i, value: msg.subarray(i + 4, i + 4 + len) });
    i += 4 + len + ((4 - (len % 4)) % 4);
  }
  return out;
}

function integrityOk(msg, attrs, pwd) {
  const mi = attrs.get(0x0008);
  if (!mi || mi.value.length !== 20) return false;
  const head = Buffer.from(msg.subarray(0, mi.start));
  head.writeUInt16BE(mi.start - 20 + 24, 2);   // length as if MESSAGE-INTEGRITY were the last attribute
  return crypto.timingSafeEqual(crypto.createHmac('sha1', pwd).update(head).digest(), mi.value);
}

function bindingSuccess(txid, from, pwd) {
  const xma = Buffer.alloc(12);   // XOR-MAPPED-ADDRESS, IPv4
  xma.writeUInt16BE(0x0020, 0);
  xma.writeUInt16BE(8, 2);
  xma.writeUInt8(1, 5);
  xma.writeUInt16BE(from.port ^ (COOKIE >>> 16), 6);
  xma.writeUInt32BE((Buffer.from(from.address.split('.').map(Number)).readUInt32BE(0) ^ COOKIE) >>> 0, 8);
  const head = Buffer.alloc(20);
  head.writeUInt16BE(0x0101, 0);
  head.writeUInt32BE(COOKIE, 4);
  txid.copy(head, 8);
  head.writeUInt16BE(xma.length + 24, 2);
  const mi = Buffer.alloc(24);
  mi.writeUInt16BE(0x0008, 0);
  mi.writeUInt16BE(20, 2);
  crypto.createHmac('sha1', pwd).update(Buffer.concat([head, xma])).digest().copy(mi, 4);
  head.writeUInt16BE(xma.length + 24 + 8, 2);
  const fp = Buffer.alloc(8);   // FINGERPRINT
  fp.writeUInt16BE(0x8028, 0);
  fp.writeUInt16BE(4, 2);
  fp.writeUInt32BE((zlib.crc32(Buffer.concat([head, xma, mi])) ^ 0x5354554e) >>> 0, 4);
  return Buffer.concat([head, xma, mi, fp]);
}

export function startStandInHub({ address, port = HUB_PORT, hub = HUB, log = console.log }) {
  const sock = dgram.createSocket('udp4');
  const seen = new Set();
  sock.on('message', (msg, from) => {
    if (msg.length < 20 || msg.readUInt16BE(0) !== 0x0001 || msg.readUInt32BE(4) !== COOKIE) return;
    const attrs = attributes(msg);
    if (!attrs.get(0x0006)?.value.toString().startsWith(`${hub.ufrag}:`) || !integrityOk(msg, attrs, hub.pwd)) return;
    const key = `${from.address}:${from.port}`;
    if (!seen.has(key)) { seen.add(key); log(`check from ${key}`); }
    sock.send(bindingSuccess(msg.subarray(8, 20), from, hub.pwd), from.port, from.address);
  });
  return new Promise((resolve, reject) => {
    sock.once('error', reject);   // e.g. the port is taken: another stand-in hub still running
    sock.bind(port, address, () => { sock.off('error', reject); resolve(sock); });
  });
}

function servePage({ address, port, pagePort }) {
  const dir = path.dirname(fileURLToPath(import.meta.url));
  const files = { '/phone.html': ['text/html', path.join(dir, 'phone.html')], '/find-hub.js': ['text/javascript', path.join(dir, '../../src/net/find-hub.js')] };
  const query = new URLSearchParams({ hub: address, port, ufrag: HUB.ufrag, pwd: HUB.pwd, fp: HUB.fingerprint });
  http.createServer((req, res) => {
    const { pathname } = new URL(req.url, 'http://x');
    if (pathname === '/') { res.writeHead(302, { location: `/phone.html?${query}` }).end(); return; }
    if (!files[pathname]) { res.writeHead(404).end(); return; }
    const [type, file] = files[pathname];
    res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' });
    fs.createReadStream(file).pipe(res);
  }).listen(pagePort, address, () => console.log(`phone test page: http://${address}:${pagePort}/`));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const arg = name => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : undefined; };
  const address = arg('address') || Object.values(os.networkInterfaces()).flat().find(i => i.family === 'IPv4' && !i.internal)?.address;
  const port = Number(arg('port') || HUB_PORT);
  await startStandInHub({ address, port });
  console.log(`stand-in hub (ICE-lite) on ${address}:${port}, ufrag ${HUB.ufrag}`);
  if (arg('page')) servePage({ address, port, pagePort: Number(arg('page')) });
}
