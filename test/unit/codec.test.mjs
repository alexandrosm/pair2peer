import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  encodeSDP, encodeInfo, decode, parseSDP, toSDP, selectCandidates, withDerivedCreds, withIceCreds, deriveCreds,
  InvalidCodeError, UnsupportedFormatError, hexToBytes, offerId,
} from '../../src/codec/sdp-codec-v3.js';

const golden = JSON.parse(readFileSync(new URL('../fixtures/v3-golden.json', import.meta.url), 'utf8')).vectors;
const hex = bytes => Buffer.from(bytes).toString('hex');
const sdpOf = name => golden.find(v => v.name.startsWith(name)).sdp;

test('encodes exactly the bytes pair2peer 3.0 produced (wire compatibility)', () => {
  for (const v of golden) assert.equal(hex(encodeSDP(v.sdp, v.type)), v.hex, v.name);
});

test('decodes every golden vector back to the same credentials, fingerprint and candidates', () => {
  for (const v of golden) {
    const d = decode(Buffer.from(v.hex, 'hex'));
    const src = parseSDP(v.sdp);
    assert.equal(d.type, v.type, v.name);
    assert.equal(d.ufrag, src.ufrag);
    assert.equal(d.pwd, src.pwd);
    assert.deepEqual([...d.fp], [...src.fp]);
    assert.deepEqual(d.cands, selectCandidates(src.cands).map(({ kind, addr, port }) => ({ kind: kind === 'prflx' ? 'srflx' : kind, addr, port })));
  }
});

test('a typical LAN offer is 58 bytes', () => {
  assert.equal(encodeSDP(sdpOf('chrome offer'), 'offer').length, 58);
});

test('rebuilt SDP carries everything the browser needs', () => {
  const sdp = toSDP(decode(encodeSDP(sdpOf('chrome answer'), 'answer')));
  assert.match(sdp, /a=ice-ufrag:a\+\/9\r\n/);
  assert.match(sdp, /a=setup:active\r\n/);
  assert.match(sdp, /a=fingerprint:sha-256 9A:A4:/);
  assert.match(sdp, /a=candidate:1 1 udp \d+ 10\.1\.2\.3 4000 typ host/);
  assert.match(sdp, /typ srflx raddr 0\.0\.0\.0 rport 0/);
  assert.ok(sdp.endsWith('\r\n'));
});

test('IPv6 candidates are kept only when asked for', () => {
  const sdp = sdpOf('ipv6');
  assert.deepEqual(decode(encodeSDP(sdp, 'offer')).cands.map(c => c.addr), ['192.168.0.9']);
  const withV6 = decode(encodeSDP(sdp, 'offer', { includeIPv6: true })).cands.map(c => c.addr);
  assert.deepEqual(withV6, ['2001:0db8:0000:0000:0000:0000:0000:0001', '192.168.0.9']);
});

test('candidate policies: lan keeps hosts, none sends no candidates', () => {
  const sdp = sdpOf('chrome answer');
  assert.deepEqual(decode(encodeSDP(sdp, 'answer', { policy: 'lan' })).cands.map(c => c.kind), ['host', 'host']);
  assert.deepEqual(decode(encodeSDP(sdp, 'answer', { policy: 'none' })).cands, []);
});

test('derived credentials and SHA-1 tiers round trip', () => {
  const sdp = sdpOf('chrome offer');
  const fp = parseSDP(sdp).fp;
  const munged = withDerivedCreds(sdp, fp);
  const bytes = encodeSDP(munged, 'answer', { derived: true, policy: 'none' });
  assert.equal(bytes.length, 33);
  const d = decode(bytes);
  assert.deepEqual({ ufrag: d.ufrag, pwd: d.pwd }, deriveCreds(fp));
  assert.throws(() => encodeSDP(sdp, 'offer', { derived: true }), /not munged/);
  assert.equal(munged, withIceCreds(sdp, deriveCreds(fp)));
  const custom = parseSDP(withIceCreds(sdp, { ufrag: 'abcd', pwd: 'abcdefghijklmnopqrstuvwx' }));
  assert.deepEqual({ ufrag: custom.ufrag, pwd: custom.pwd }, { ufrag: 'abcd', pwd: 'abcdefghijklmnopqrstuvwx' });

  const sha1 = hexToBytes('77:74:2C:1B:4D:3E:9F:00:11:22:33:44:55:66:77:88:99:AA:BF:DE');
  const both = encodeSDP(withDerivedCreds(sdp, sha1), 'answer', { derived: true, sha1, policy: 'none' });
  assert.equal(both.length, 21);
  assert.equal(decode(both).fpAlg, 'sha-1');
});

test('rejects truncated codes, trailing bytes and non-zero padding', () => {
  // An offer without candidates is 428 bits: 54 bytes with 4 bits of padding.
  const bytes = encodeSDP(sdpOf('no candidates'), 'offer');
  assert.equal(bytes.length, 54);
  assert.doesNotThrow(() => decode(bytes));
  assert.throws(() => decode(bytes.slice(0, -1)), InvalidCodeError);
  assert.throws(() => decode(Uint8Array.from([...bytes, 0])), InvalidCodeError);
  const dirty = bytes.slice();
  dirty[dirty.length - 1] |= 1;
  assert.throws(() => decode(dirty), InvalidCodeError);
});

test('reports codes from a future format instead of misreading them', () => {
  // type 0, creds 111, ufrag length 0 (the reserved escape), format 2. (Format 1 is compact.js.)
  const bits = '0' + '111' + '00000000' + '0010';
  const bytes = Uint8Array.from(bits.padEnd(24, '0').match(/.{8}/g), b => parseInt(b, 2));
  assert.throws(() => decode(bytes), err => err instanceof UnsupportedFormatError && err.format === 2);
});

test('the encoder never produces the reserved escape', () => {
  const info = { ...parseSDP(sdpOf('chrome offer')), ufrag: '', pwd: 'x'.repeat(24) };
  assert.throws(() => encodeInfo(info, 'offer'), /length out of range/);
});

test('ordinary QR contents are not mistaken for pair2peer codes', () => {
  for (const text of ['https://example.com/', 'WIFI:S:home;T:WPA;P:secret;;', 'hello world', '4006381333931']) {
    assert.throws(() => decode(new TextEncoder().encode(text)), /./, text);
  }
});

test('random bytes almost never decode', () => {
  let accepted = 0;
  const N = 20000;
  for (let i = 0; i < N; i++) {
    const bytes = Uint8Array.from({ length: 20 + (i % 70) }, () => Math.floor(Math.random() * 256));
    try { decode(bytes); accepted++; } catch { /* expected */ }
  }
  assert.ok(accepted / N < 0.01, `${accepted} of ${N} random inputs decoded`);
});

test('parseSDP refuses an SDP without credentials or fingerprint', () => {
  assert.throws(() => parseSDP('v=0\r\na=ice-ufrag:abcd\r\n'), /no ICE credentials or DTLS fingerprint/);
});

test('an answer can name the offer it answers; older answers still decode', () => {
  const info = parseSDP(golden.find(v => v.name.startsWith('chrome offer')).sdp);
  const plain = encodeInfo(info, 'answer');
  const named = encodeInfo(info, 'answer', { replyTo: 54321 });
  assert.equal(named.length, plain.length + 2);
  assert.equal(decode(named).replyTo, 54321);
  assert.equal(decode(plain).replyTo, null);
  assert.equal(decode(encodeInfo(info, 'offer', { replyTo: 5 })).replyTo, null, 'offers never do');
  assert.throws(() => decode(Uint8Array.from([...named, 0])), InvalidCodeError);
  assert.throws(() => decode(named.slice(0, -1)), InvalidCodeError);
  assert.equal(offerId({ cands: [] }), 0);
});
