import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { InvalidCodeError, UnsupportedFormatError, decode, encodeInfo } from '../../src/codec/sdp-codec-v3.js';
import { HEAD, SEED, credsOf, isCompact, madeNow, minutesSince, pack, sayable, startsAs, withCreds } from '../../src/codec/compact.js';
import { codeToLink, linkToCode, scanToCode } from '../../src/codec/link.js';
import { codeToText, textToCode } from '../../src/codec/text.js';
import { deskOf, fits, splitDoors, wantsNames } from '../../src/pairing/knock.js';
import { modulesFor, roomIn, roomsFor } from '../../src/qr/room.js';
import { makeQR } from '../../src/qr/render.js';
import { MARGIN } from '../../src/qr/room.js';

const HOME = 'https://alexandrosm.github.io/pair2peer/';
const rnd = n => new Uint8Array(randomBytes(n)), port = () => 1024 + Math.floor(Math.random() * 64000);
// `each`: how many ports, for the offer and for whatever else listens
const at = (addrs, each) => Array.from({ length: each }, () => addrs.map(addr => ({ kind: 'host', addr, port: port() }))).flat();
const offer = (addrs = ['192.168.1.23'], each = 4, more = {}) => ({ cands: at(addrs, each), seed: rnd(SEED), sha1: rnd(20), fp: rnd(32), quiet: false, name: 'Pixel 9 Pro', ...more });
const OWN = { seed: null, ufrag: 'aB+/', pwd: 'abcdefghijklmnopqrstuv+/' };
const PHONES = {
  'a phone': [offer(), 33], 'on 10.x': [offer(['10.200.30.4']), 33], 'at a hotspot': [offer(['172.20.10.4']), 33], 'a Firefox': [offer(undefined, 4, { quiet: true }), 33],
  'an older iPhone': [offer(undefined, 2), 33], 'nobody listening': [offer(undefined, 1), 33],
  'on a network with public addresses': [offer(['130.60.3.4']), 37], 'on two networks': [offer(['192.168.1.23', '10.8.0.2']), 37], 'a Firefox with a desk': [offer(undefined, 7, { quiet: true }), 37],
  'a Chrome that insists on its own password': [offer(undefined, 1, OWN), 37], 'with a hidden address': [offer(['0b2ca46c-1c35-4a2a-9f0e-6d6a1f2c3b4d.local'], 1), 37],
  'on four networks': [offer(['192.168.1.23', '10.8.0.2', '172.17.0.1', '100.64.1.2']), 41],
};

test('a code from every kind of phone comes back as it went in, and takes the smallest picture that it fits into', () => {
  const rooms = roomsFor(390, HOME);
  for (const [what, [o, squares]] of Object.entries(PHONES)) {
    const code = pack(o, rooms), info = decode(code);
    assert.ok(isCompact(code) && info.compact && info.type === 'offer' && info.fpAlg === 'sha-1', what);
    assert.deepEqual([info.seed, info.fp, info.cands, info.quiet, info.made], [o.seed, o.sha1, o.cands, o.quiet, madeNow()], what);
    if (!o.seed) assert.deepEqual([info.ufrag, info.pwd], [o.ufrag, o.pwd], what);
    assert.ok(startsAs(o.fp, info.more), what);
    assert.equal(makeQR(codeToLink(code, HOME)).size, squares, what);
  }
});

test('whatever room is left in the picture is used, for the name and then for more of the fingerprint', () => {
  const o = offer(), [small, middle, large] = roomsFor(390, HOME);
  const [a, b, c] = [[small], [middle], [large]].map(rooms => ({ code: pack(o, rooms), ...decode(pack(o, rooms)) }));
  assert.deepEqual([a, b, c].map(x => x.code.length - HEAD.length), [small, middle, 82], 'full to the last byte, until there is nothing more to say');
  assert.deepEqual([a, b, c].map(x => [x.name, x.more.bits]), [['', 12], ['Pixel 9 Pro', 166], ['Pixel 9 Pro', 256]]);
  assert.equal(decode(pack(offer(['10.1.2.3']), [small])).more.bits, 4);
  assert.ok(!startsAs(rnd(32), b.more));
  assert.equal(startsAs(o.fp.with(1, o.fp[1] ^ 16), a.more), false, 'the last of 12 bits');
  assert.equal(startsAs(o.fp.with(1, o.fp[1] ^ 8), a.more), true, 'the one after it');
});

test('names: only what six bits a letter can say', () => {
  assert.deepEqual(['Pixel 9 Pro', 'moto g(60)', 'Alexandros’ Pad', 'Ünïcödé', '电话', '', null, 'a'.repeat(30)].map(sayable), ['Pixel 9 Pro', 'moto g 60', 'Alexandros Pad', 'U ni co de', '', '', '', 'a'.repeat(16)]);
});

test('both phones work out the same password, which nobody else can who has seen another code of the same phone', async () => {
  const o = offer(), mine = await credsOf(o.seed, o.sha1), theirs = await withCreds(decode(pack(o, [42])));
  assert.deepEqual([theirs.ufrag, theirs.pwd], [mine.ufrag, mine.pwd]);
  assert.ok(fits(mine), 'the form that browsers and doors take');
  assert.deepEqual(await credsOf(new Uint8Array(8), new Uint8Array(20)), { ufrag: '11LN', pwd: '9/1RqAG5ZjhKVklAAI8iOflv' }, 'the same in every version');
  assert.notEqual((await credsOf(o.seed, rnd(20))).pwd, mine.pwd);
  assert.notEqual((await credsOf(rnd(SEED), o.sha1)).pwd, mine.pwd);
  const own = { ...offer(undefined, 1, OWN) };
  assert.equal((await withCreds(decode(pack(own, [70])))).pwd, OWN.pwd);
});

test('the doors and the desk are found as in any other code, and whether to wait for a call', () => {
  const [phone, two, desk] = ['a phone', 'on two networks', 'a Firefox with a desk'].map(what => decode(pack(PHONES[what][0], roomsFor(390, HOME))));
  assert.deepEqual([splitDoors(phone.cands).main.length, splitDoors(phone.cands).doors.length], [1, 3]);
  assert.deepEqual(splitDoors(two.cands).doors.map(d => d.map(c => c.addr)), Array(3).fill(['192.168.1.23', '10.8.0.2']));
  assert.equal(deskOf(desk).length, 3);
  assert.deepEqual([phone, desk].map(info => wantsNames({ ...info, ...OWN })), [false, true]);
});

test('a code says when it was made, to five minutes, for a week; clocks may differ', () => {
  const now = Date.UTC(2026, 11, 30, 12, 9), ago = minutes => minutesSince(madeNow(now - minutes * 60000), now);
  assert.deepEqual([0, 5, 9, 10, 20, 60, 180, 24 * 60, 5 * 24 * 60].map(ago), [0, 0, 0, 5, 15, 55, 175, 1435, 7195]);
  assert.deepEqual([-1, -30, -12 * 60].map(ago), [0, 0, 0], 'their clock is ahead');
  for (let minutes = 0; minutes < 6 * 24 * 60; minutes += 7) assert.ok(ago(minutes) <= minutes, 'never older than it is');
});

test('what this format can\'t say is left to the other one', () => {
  const o = offer(), [first] = o.cands, no = change => assert.equal(pack({ ...o, ...change }, [42, 70]), null);
  no({ cands: [] });
  no({ cands: [...o.cands, { kind: 'srflx', addr: '203.0.113.7', port: 40000 }] });
  no({ cands: [...o.cands, { kind: 'host', addr: '10.1.2.3', port: 40000 }] });      // an address that the doors don't have
  no({ cands: [first, ...o.cands.slice(2)] });
  no({ sha1: null });
  no({ seed: null, ufrag: '1a2b3c4d', pwd: '0123456789abcdef0123456789abcdef' });    // a Firefox that insists on its own
});

test('codes that a later version may make are told from broken ones, and from those of older versions', () => {
  const code = pack(offer(), [42]), change = (i, to) => code.with(i, to);
  // own 1, doors 2, quiet 1, extras 2: 0 may once mean that most of the fingerprint comes over the network, say
  for (const extras of [0, 3]) assert.throws(() => decode(change(2, (code[2] & 0b11110011) | (extras << 2))), UnsupportedFormatError);
  assert.throws(() => decode(code.slice(0, 30)), InvalidCodeError);
  assert.throws(() => decode(Uint8Array.of(...code, ...new Uint8Array(40))), InvalidCodeError, 'more than there is to say');
  assert.throws(() => decode(pack(offer(undefined, 4, { cands: at(['192.168.1.23'], 4).map((c, i) => (i === 2 ? { ...c, port: 65536 } : c)) }), [42]) ?? new Uint8Array(3)), InvalidCodeError);
  const bits = [...code.slice(0, 2)].map(b => b.toString(2).padStart(8, '0')).join('');
  assert.equal(bits, '0' + '111' + '00000000' + '0001', 'an offer, and then what older versions take for a format of a newer one');
  const { ufrag, pwd } = OWN, old = encodeInfo({ ufrag, pwd, fpAlg: 'sha-256', fp: rnd(32), cands: at(['192.168.1.23'], 4) }, 'offer');
  assert.ok(!isCompact(old) && decode(old).cands.length === 4);
});

test('as a link it has a k instead of its first two bytes, and it survives as text', () => {
  const code = pack(offer(), [42]), link = codeToLink(code, HOME);
  assert.match(link, /^HTTPS:\/\/ALEXANDROSM\.GITHUB\.IO\/pair2peer\/#k\d{102}$/);
  assert.deepEqual(linkToCode(link), code);
  assert.deepEqual(linkToCode(new URL(link).hash), code);
  assert.deepEqual(scanToCode(new TextEncoder().encode(link)), code);
  assert.deepEqual(textToCode(codeToText(code)), code);
  assert.throws(() => decode(linkToCode(`${HOME}#k123`)), InvalidCodeError);
  // What versions before 4.10 look for. They leave it alone, so it's still there once they have updated themselves.
  assert.equal(/^(?:https?:\/\/[^\s#]+)?#(?:r?(\d+)|i([\w-]{40,}))$/i.test(link), false);
});

test('the room in a picture is known to the byte, whatever the link says before the code', () => {
  for (const base of [HOME, 'http://192.168.1.20:8080/', 'https://pair2peer.github.io/', 'http://localhost:43210/pair2peer/']) {
    for (const squares of [29, 33, 37, 41, 45, 49]) {
      const size = n => makeQR(codeToLink(Uint8Array.of(...HEAD, 255, ...rnd(n - 1)), base)).size, room = roomIn(squares, base);
      assert.deepEqual([size(room), size(room + 1) > squares], [squares, true], `${base} ${squares}`);
    }
  }
  assert.deepEqual(roomsFor(390, HOME).slice(0, 3), [42, 70, 97]);
});

test('the smallest picture on a phone, and a larger one where it is drawn larger', () => {
  assert.deepEqual([0, 290, 390, 440, 480, 520, 900].map(modulesFor), [33, 33, 33, 33, 37, 41, 41]);
  assert.equal(MARGIN, 2);
});
