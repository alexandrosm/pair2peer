// Payload sizes and QR versions for every codec tier: npm run lab:sizes
import crypto from 'node:crypto';
import { generate, mode, correction } from 'lean-qr';
import { encodeSDP, withDerivedCreds, parseSDP } from '../../src/codec/sdp-codec-v3.js';
import { HEAD, SEED, pack, unpack } from '../../src/codec/compact.js';
import { codeToLink } from '../../src/codec/link.js';
import { makeQR } from '../../src/qr/render.js';
import { roomsFor } from '../../src/qr/room.js';
const fp = Array.from(crypto.randomBytes(32), b => b.toString(16).padStart(2,'0').toUpperCase()).join(':');
const base = (srflx) => ['a=ice-ufrag:TIcR','a=ice-pwd:n8rkDYXwaKZDIfwboX43SJsC',`a=fingerprint:sha-256 ${fp}`,
  'a=candidate:1 1 udp 2122260223 192.168.1.23 54321 typ host generation 0 network-id 1',
  ...(srflx ? ['a=candidate:2 1 udp 1686052607 203.0.113.7 54321 typ srflx raddr 0.0.0.0 rport 0 generation 0 network-id 1'] : [])].join('\r\n');
const sha1 = crypto.randomBytes(20);
const ver = async n => (generate(mode.bytes(new Uint8Array(n)), { minCorrectionLevel: correction.L, maxCorrectionLevel: correction.L }).size - 17) / 4;
const rows = [];
const tiers = [
  ['v3 safe', {}, {}],
  ['+ LAN one-sided', { policy: 'lan' }, { policy: 'none' }],
  ['+ sha-1 fingerprint', { policy: 'lan' }, { policy: 'none' }, 'sha1'],
  ['+ derived creds (sha-256)', { policy: 'lan' }, { policy: 'none' }, 'derived'],
  ['+ sha-1 + derived', { policy: 'lan' }, { policy: 'none' }, 'sha1', 'derived'],
];
for (const srflx of [false, true]) {
  rows.push([`v2, as measured before removal${srflx?' +srflx':''}`, srflx ? 85 : 72, 72]);
  for (const [name, o, a, ...f] of tiers) {
    const s1 = f.includes('sha1') ? sha1 : null;
    const mk = () => { let s = base(srflx); if (f.includes('derived')) s = withDerivedCreds(s, s1 || parseSDP(s).fp); return s; };
    const ob = encodeSDP(mk(), 'offer', { ...o, sha1: s1, derived: f.includes('derived') }).length;
    const ab = encodeSDP(mk(), 'answer', { ...a, sha1: s1, derived: f.includes('derived') }).length;
    rows.push([`${name}${srflx?' +srflx':''}`, ob, ab]);
  }
}
for (const r of rows) console.log(r[0].padEnd(34), `offer ${String(r[1]).padStart(3)}B v${await ver(r[1])}`, ` answer ${String(r[2]).padStart(3)}B v${await ver(r[2])}`);
console.log('known-peer reconnect (192.168 host):', Math.ceil((1+1+8+1+1+18+16+1)/8), 'B v' + await ver(Math.ceil((1+1+8+1+1+18+16+1)/8)));

// The code on screen (docs/protocol.md 2.7), as a link: what fits into it, by what kind of phone shows it and how large it's drawn.
const link = 'https://alexandrosm.github.io/pair2peer/', port = () => 32768 + crypto.randomInt(28000);
const kinds = { 'a phone on 192.168': [['192.168.1.23'], 4], 'on 10.x': [['10.1.2.3'], 4], 'on two networks': [['192.168.1.23', '10.8.0.2'], 4], 'Firefox with a desk': [['192.168.1.23'], 7], 'Safari up to 26': [['192.168.1.23'], 2],
  "a Chrome that can't choose its password": [['192.168.1.23'], 1, true] };
for (const width of [390, 480, 540]) {
  console.log(`\nThe code on screen, ${width} pixels wide`);
  for (const [kind, [addrs, each, own]] of Object.entries(kinds)) {
    const cands = Array.from({ length: each }, () => addrs.map(addr => ({ kind: 'host', addr, port: port() }))).flat();
    const code = pack({ cands, seed: own ? null : crypto.randomBytes(SEED), ufrag: 'TIcR', pwd: 'n8rkDYXwaKZDIfwboX43SJsC', sha1, fp: crypto.randomBytes(32), name: 'Pixel 9 Pro' }, roomsFor(width, link)), { more, name } = unpack(code);
    console.log(`${kind.padEnd(40)} ${String(code.length - HEAD.length).padStart(3)}B ${makeQR(codeToLink(code, link)).size} modules; ${name ? 'name; ' : ''}${more.bits} bits of the SHA-256`);
  }
}
