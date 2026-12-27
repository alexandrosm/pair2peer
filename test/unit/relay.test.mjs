import { test } from 'node:test';
import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import { createHash, randomBytes } from 'node:crypto';
import { build, parse, startRelay } from '../../lab/relay/turn.mjs';
import { COMMON_RELAY, abroad, askWhereWeAre, cleanRelay, hostOf, iceServersFor, letIn, reachable, readRelay, relayFor, relayInWords, relayed } from '../../src/net/relay.js';
import { wayInWords } from '../../src/net/advice.js';
import { compare } from '../../src/net/trouble.js';
import { Ways, cleanSaw, whyNot } from '../../src/group/ways.js';
import { decode, encodeInfo, parseSDP, toSDP } from '../../src/codec/sdp-codec-v3.js';

// ---------- what people paste ----------

test('relay: whatever a provider shows, pasted as it is', () => {
  const all = { urls: ['turn:relay1.example.com:3478'], username: 'ef0A1B', credential: 'x9+/zz==' };
  for (const text of [
    `const pc = new RTCPeerConnection({ iceServers: [{\n  urls: "turn:relay1.example.com:3478",\n  username: "ef0A1B",\n  credential: "x9+/zz=="\n}] });`,
    JSON.stringify([{ urls: 'stun:stun.example.com:80' }, all]),
    'Server: turn:relay1.example.com:3478\nUsername: ef0A1B\nPassword: x9+/zz==',
    "{ urls: 'turn://relay1.example.com:3478', 'username': 'ef0A1B', 'credential': 'x9+/zz==' }",
  ]) assert.deepEqual(readRelay(text), all, text);
  assert.deepEqual(readRelay('relay1.example.com:3478').urls, ['turn:relay1.example.com:3478'], 'just the address');
  assert.deepEqual(readRelay('turn:203.0.113.9').urls, ['turn:203.0.113.9']);
  const many = JSON.stringify(['turn:a.example.com:80', 'turn:a.example.com:80?transport=tcp', 'turn:a.example.com:443', 'turns:a.example.com:443?transport=tcp', 'turn:b.example.com:1'].map(urls => ({ urls, username: 'u', credential: 'c' })));
  assert.deepEqual(readRelay(many), { urls: ['turn:a.example.com:80', 'turn:a.example.com:80?transport=tcp', 'turn:a.example.com:443', 'turns:a.example.com:443?transport=tcp'], username: 'u', credential: 'c' });
  for (const nothing of ['', 'hello', 'https://example.com/turn', 'stun:stun.example.com:3478']) assert.deepEqual(readRelay(nothing).urls, [], nothing);
});

test('relay: what comes from elsewhere is checked, and a password never shows', () => {
  const good = { urls: ['turn:relay.example.com:3478?transport=udp'], username: 'u', credential: 'secret' };
  assert.deepEqual(cleanRelay({ ...good, more: 1 }), good);
  for (const bad of [null, {}, { ...good, urls: [] }, { ...good, urls: 'turn:x' }, { ...good, urls: ['https://x'] }, { ...good, urls: ['turn:x y'] }, { ...good, username: '' }, { ...good, credential: 7 }, { ...good, urls: Array(5).fill('turn:x') }]) assert.equal(cleanRelay(bad), null);
  assert.equal(hostOf(good), 'relay.example.com');
  assert.deepEqual(iceServersFor({ relay: good, publicStun: true }), [good, { urls: 'stun:stun.l.google.com:19302' }]);
  assert.deepEqual(iceServersFor({ relay: { urls: ['x'] } }), []);
  for (const result of [{ ok: true, ms: 34.4 }, { reached: true }, { code: 401 }, { code: 486 }, { code: 701 }, {}]) assert.ok(relayInWords(result, good).includes('relay.example.com') && !relayInWords(result, good).includes('secret'));
});

// ---------- in codes, and in connections ----------

const info = cands => ({ type: 'offer', ufrag: 'abcd', pwd: 'A'.repeat(24), fpAlg: 'sha-256', fp: new Uint8Array(randomBytes(32)), cands });
const host = { kind: 'host', addr: '192.168.1.20', port: 50000 }, out = { kind: 'srflx', addr: '203.0.113.1', port: 50000 }, at = { kind: 'relay', addr: '198.51.100.7', port: 61000 };

test('relay: a code says where it takes calls, for 14 bytes, and only then does anyone ask a server', () => {
  const plain = encodeInfo(info([host]), 'offer'), code = encodeInfo(info([host, out, at]), 'offer'), read = decode(code);
  assert.deepEqual(read.cands, [host, out, at]);
  assert.ok(code.length - plain.length <= 14, `${code.length - plain.length} bytes`);
  assert.deepEqual(parseSDP(toSDP(read)).cands, [host, out, at]);
  assert.deepEqual(askWhereWeAre(decode(plain)), []);
  assert.deepEqual(askWhereWeAre(read), [{ urls: ['stun:198.51.100.7:3478', 'stun:stun.l.google.com:19302'] }]);
  assert.deepEqual(askWhereWeAre({ cands: [host, out] }), [{ urls: ['stun:stun.l.google.com:19302'] }], 'the other one allows pairing across networks');
});

test('relay: it lets in those from the same router and the same relay, once there is someone to connect to', () => {
  const pc = Object.assign(new EventTarget(), { remoteDescription: null, added: [], addIceCandidate(c) { this.added.push(c.candidate); return Promise.resolve(); } });
  const found = candidate => pc.dispatchEvent(Object.assign(new Event('icecandidate'), { candidate: candidate && { candidate } }));
  letIn(pc);
  found('candidate:1 1 udp 2122260223 192.168.1.20 50000 typ host generation 0');
  found('candidate:2 1 udp 1686052607 203.0.113.1 50000 typ srflx raddr 192.168.1.20 rport 50000 generation 0');
  assert.deepEqual(pc.added, []);
  pc.remoteDescription = {};
  pc.dispatchEvent(new Event('signalingstatechange'));
  found('candidate:3 1 udp 41885439 198.51.100.7 61000 typ relay raddr 203.0.113.1 rport 50000 generation 0');
  found(null);
  pc.dispatchEvent(new Event('signalingstatechange'));
  assert.deepEqual(pc.added.map(c => / udp (\d+) (\S+) (\d+) typ srflx/.exec(c).slice(1)), [['1', '203.0.113.1', '65535'], ['1', '198.51.100.7', '65535']]);
});

test('relay: which way a connection goes', () => {
  const stats = (local, remote, more = {}) => new Map([['T', { type: 'transport', selectedCandidatePairId: 'P', ...more }], ['P', { type: 'candidate-pair', localCandidateId: 'L', remoteCandidateId: 'R' }],
    ['L', { candidateType: local }], ['R', { candidateType: remote }]]);
  assert.equal(relayed(stats('host', 'prflx')), false);
  assert.equal(relayed(stats('relay', 'prflx')), true);
  assert.equal(relayed(stats('host', 'relay')), true);
  assert.equal(relayed(new Map()), null);
  // Firefox says so of the pair instead.
  assert.equal(relayed(new Map([['P', { type: 'candidate-pair', nominated: true, state: 'succeeded', localCandidateId: 'L', remoteCandidateId: 'R' }], ['L', { candidateType: 'relay' }], ['R', { candidateType: 'host' }]])), true);
});

test('relay: over the internet, or on a network that both are on', () => {
  const stats = (local, remote, address, ours = '192.168.1.20') => new Map([['P', { type: 'candidate-pair', selected: true, localCandidateId: 'L', remoteCandidateId: 'R' }], ['L', { candidateType: local, address: ours }], ['R', { candidateType: remote, address }]]);
  for (const [local, remote, address, is] of [
    ['host', 'host', '192.168.1.31', false], ['host', 'host', 'a1b2.local', false], ['host', 'prflx', '192.168.1.31', false],
    ['host', 'srflx', '203.0.113.7', true], ['srflx', 'host', '192.168.1.31', true], ['host', 'relay', '203.0.113.7', true], ['host', 'prflx', '203.0.113.7', true],
    ['host', 'prflx', undefined, false],
  ]) assert.equal(abroad(stats(local, remote, address)), is, `${local}, ${remote} ${address}`);
  assert.equal(abroad(stats('host', 'prflx'), true), true, 'hidden, and the code would have worked from anywhere');
  assert.equal(abroad(stats('host', 'host', '192.168.1.31'), true), false);
  assert.equal(abroad(new Map()), null);
  // A code that is to work from outside names an IPv6 address like one that a server has told.
  assert.equal(abroad(stats('host', 'srflx', '2001:db8:a::31', '2001:db8:a:0:9c1:22ff:fe33:4455')), false, 'the same home');
  assert.equal(abroad(stats('host', 'srflx', '2001:db8:b::31', '2001:db8:a::20')), true);
});

test('relay: over the internet, for those who have set up nothing', () => {
  const stun = { urls: 'stun:stun.l.google.com:19302' }, own = { urls: ['turn:mine.example.com:3478'], username: 'me', credential: 'pw' };
  assert.equal(COMMON_RELAY, null, 'there is none unless someone has built one in');
  assert.deepEqual(iceServersFor({ relay: null, publicStun: false }), [], 'nobody is asked anything');
  assert.deepEqual(iceServersFor({ relay: null, publicStun: false }, true), [stun]);
  assert.deepEqual(iceServersFor({ relay: own, publicStun: false }, true), [own, stun]);
  assert.deepEqual([relayFor({ relay: own }), relayFor({ relay: null }, true)], [own, null]);
  assert.deepEqual([reachable([{ kind: 'host' }]), reachable([]), reachable([{ kind: 'host' }, { kind: 'srflx' }])], [false, false, true]);
});

// ---------- why there's no direct way ----------

const saw = (more = {}) => ({ ours: ['192.168.1.20'], theirs: ['192.168.1.31'], seen: { counted: true, sent: 40, answered: 0, heard: 0 }, permission: null, kept: null, via: null, there: null, device: { android: 16, model: 'Pixel 9', browser: 'Chrome', version: '159' }, ...more });
const other = more => saw({ ours: ['192.168.1.31'], theirs: ['192.168.1.20'], ...more });
const heard = { counted: true, sent: 40, answered: 0, heard: 12 };

test('ways: two together know where it fails', () => {
  const is = (a, b, kind, at) => {
    assert.deepEqual(compare(a, b), { kind, at });
    // The other one comes to the same conclusion, from its side.
    assert.deepEqual(compare(b, a), { kind, at: { here: 'there', there: 'here' }[at] ?? at });
    for (const [x, y] of [[a, b], [b, a]]) {
      const words = wayInWords(compare(x, y), x, y, 'moto g84');
      assert.ok(words.text.length > 20 && words.steps.length && !/undefined|null/.test(words.text + words.steps), JSON.stringify(words));
    }
  };
  is(saw(), other(), 'apart', 'between');
  is(saw({ kept: true }), other(), 'android', 'here');
  is(saw({ kept: true }), other({ kept: true }), 'android', 'both');
  is(saw({ kept: true, device: { ...saw().device, android: null } }), other(), 'android', 'here');
  is(saw({ permission: 'denied' }), other({ permission: 'granted' }), 'blocked', 'here');
  is(saw({ permission: 'prompt', seen: { counted: true, sent: 0, answered: 0, heard: 0 } }), other(), 'blocked', 'here');
  is(saw({ via: 'wifi' }), other({ via: 'cellular' }), 'mobile', 'there');
  is(saw(), other({ ours: ['10.0.0.5'] }), 'networks', 'between');
  is(saw({ seen: heard }), other(), 'mute', 'here');
  is(saw({ seen: heard }), other({ seen: heard }), 'unknown', 'between');
  is(saw({ there: true }), other({ there: false }), 'deaf', 'there');
  is(saw({ ours: ['1c2d.local'] }), other(), 'hidden', 'here');
  // Two homes with the same kind of router, and a phone that has mobile data on as well.
  const [home, away] = [{ outside: ['203.0.113.1'] }, { outside: ['198.51.100.1'] }];
  is(saw(home), other(home), 'apart', 'between');
  is(saw({ ...home, there: true }), other({ ...away, kept: true }), 'networks', 'between');
  is(saw(home), other({ ...away, via: 'cellular' }), 'mobile', 'there');
  is(saw(home), other({ ...away, via: 'cellular', ours: ['10.91.7.2'] }), 'networks', 'between');
  is(saw(home), other({ outside: [] }), 'apart', 'between');
  assert.equal(wayInWords({ kind: 'networks', at: 'between' }, saw(home), other(away), 'moto g84').text, 'They aren\'t on the same network. If they aren\'t in the same place, that\'s as it should be.');
  assert.match(wayInWords({ kind: 'android', at: 'there' }, saw(), other({ kept: true }), 'moto g84').steps[0], /^On the moto g84, open Settings → Apps → Chrome → Permissions → Nearby devices/);
  assert.ok(wayInWords({ kind: 'android', at: 'here' }, saw({ kept: true }), other(), 'moto g84').allow);
  assert.equal(wayInWords({ kind: 'android', at: 'there' }, saw(), other({ kept: true }), 'moto g84').allow, null);
  assert.equal(wayInWords({ kind: 'apart', at: 'between' }, saw(), other(), 'moto g84').allow, null);
});

test('ways: what the other device says is not taken at its word', () => {
  assert.deepEqual(cleanSaw(JSON.parse(JSON.stringify(other()))), (({ theirs, ...rest }) => ({ ...rest, outside: [] }))(other()));
  for (const bad of [null, 5, {}, { ours: 'x' }]) assert.equal(cleanSaw(bad), null);
  const odd = cleanSaw({ ours: ['<b>1.2.3.4</b>', 5, ...Array(50).fill('10.0.0.1')], seen: { sent: 'x' }, permission: 'maybe', kept: 'yes', via: '<img>', there: 1, device: { android: '17', browser: '<script>', model: 'x'.repeat(99) } });
  assert.ok(odd.ours.length <= 10 && !/[<>]/.test(JSON.stringify(odd)));
  assert.deepEqual([odd.seen.sent, odd.permission, odd.kept, odd.there, odd.device.android], [0, null, null, null, null]);
  assert.equal(whyNot({ ours: saw(), theirs: null }), null);
  assert.ok(compare(saw(), odd));
});

test('ways: one of the two looks for a direct way, again and again, and both hear what the other one saw', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  let through = true;
  const stats = () => Promise.resolve(new Map([['P', { type: 'candidate-pair', selected: true, localCandidateId: 'L', remoteCandidateId: 'R' }], ['L', { candidateType: through ? 'relay' : 'host' }], ['R', { candidateType: 'host' }]]));
  const devices = ['a', 'b'].map((id, i) => {
    const group = Object.assign(new EventTarget(), { id, links: [], tries: 0, told: 0, tell() { this.told++; }, async goDirect(link) { this.tries++; for (const d of devices) d.group.dispatchEvent(new CustomEvent('missed', { detail: { link: d.link, session: { attempt: { ours: [`192.168.1.${d.i}`], theirs: [], seen: { counted: true, sent: 9, answered: 0, heard: 0 } } } } })); },
      send(msg) { const to = devices[1 - i]; queueMicrotask(() => to.ways.receive(to.link, JSON.parse(JSON.stringify(msg)))); } });
    const link = { id: 'ab'[1 - i], name: `Device ${1 - i}`, pc: { getStats: stats } };
    return { i, group, link, ways: new Ways({ group, look: async attempt => ({ ...saw(), ...attempt }) }) };
  });
  const rest = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
  for (const d of devices) { d.group.links.push(d.link); d.group.dispatchEvent(new CustomEvent('join', { detail: { link: d.link } })); }
  assert.equal(devices[0].link.way.relayed, null);
  t.mock.timers.tick(300); await rest();
  assert.deepEqual(devices.map(d => d.link.way.relayed), [true, true]);
  assert.deepEqual(devices.map(d => [d.link.way.outside, d.group.told]), [[true, 1], [true, 1]], 'others hear of it');
  assert.deepEqual(devices.map(d => d.group.tries), [0, 1], 'the one with the larger id');
  for (const d of devices) assert.deepEqual(whyNot(d.link.way), { kind: 'apart', at: 'between' });
  t.mock.timers.tick(6000); await rest();
  assert.equal(devices[1].group.tries, 2);
  t.mock.timers.tick(6000); await rest();
  assert.equal(devices[1].group.tries, 2, 'less and less often');
  t.mock.timers.tick(6000); await rest();
  assert.equal(devices[1].group.tries, 3);
  devices[0].ways.now(devices[0].link); await rest(); t.mock.timers.tick(3000); await rest();
  assert.equal(devices[1].group.tries, 4, 'or when someone asks for it, on either');
  through = false;
  for (const d of devices) d.group.dispatchEvent(new CustomEvent('moved', { detail: { link: d.link } }));
  t.mock.timers.tick(300); await rest();
  assert.deepEqual(devices.map(d => d.link.way.relayed), [false, false]);
  t.mock.timers.tick(200000); await rest();
  assert.equal(devices[1].group.tries, 4, 'that was all');
  for (const d of devices) d.ways.close();
});

// ---------- the small relay for tests ----------

test('turn: a small server that gives out addresses, lets in who it is told to, and passes on what they send', async () => {
  const relay = await startRelay({ user: 'pair', password: 'secret' }), client = dgram.createSocket('udp4'), peer = dgram.createSocket('udp4');
  await Promise.all([client, peer].map(s => new Promise(r => s.bind(0, '127.0.0.1', r))));
  const got = [];
  client.on('message', m => got.push(m));
  const next = async () => { for (let i = 0; i < 100 && !got.length; i++) await new Promise(r => setTimeout(r, 10)); return got.shift() ?? null; };
  const send = m => client.send(m, relay.port, '127.0.0.1');
  let nonce = Buffer.alloc(0);
  const key = createHash('md5').update('pair:pair2peer:secret').digest();
  const ask = async (type, attributes, k = key) => { send(build(type, randomBytes(12), [...attributes, [0x0006, Buffer.from('pair')], [0x0014, Buffer.from('pair2peer')], [0x0015, nonce]], k)); return parse(await next()); };
  const addr = port => { const b = Buffer.alloc(8); b[1] = 1; b.writeUInt16BE(port ^ 0x2112, 2); b.writeUInt32BE((0x7f000001 ^ 0x2112a442) >>> 0, 4); return b; };

  send(build(0x0001, randomBytes(12), []));
  assert.deepEqual(parse(await next()).get(0x0020), addr(client.address().port), 'who am I?');
  send(build(0x0003, randomBytes(12), [[0x0019, Buffer.from([17, 0, 0, 0])]]));
  const no = parse(await next());
  assert.deepEqual([...no.get(0x0009).subarray(2, 4)], [4, 1]);
  nonce = Buffer.from(no.get(0x0015));
  assert.equal((await ask(0x0003, [[0x0019, Buffer.from([17, 0, 0, 0])]], createHash('md5').update('pair:pair2peer:wrong').digest())).kind, 0x110, 'the wrong password');
  const yes = await ask(0x0003, [[0x0019, Buffer.from([17, 0, 0, 0])]]);
  assert.equal(yes.kind, 0x100);
  assert.ok(yes.signed(key));
  const port = yes.get(0x0016).readUInt16BE(2) ^ 0x2112;

  peer.send('too early', port, '127.0.0.1');
  await new Promise(r => setTimeout(r, 50));
  assert.equal(got.length, 0, 'nobody has let them in');
  assert.equal((await ask(0x0008, [[0x0012, addr(peer.address().port)]])).kind, 0x100);
  peer.send('hello', port, '127.0.0.1');
  const data = parse(await next());
  assert.deepEqual([data.method, data.get(0x0013).toString()], [0x007, 'hello']);
  const back = new Promise(r => peer.once('message', (m, from) => r([m.toString(), from.port])));
  send(build(0x0016, randomBytes(12), [[0x0012, addr(peer.address().port)], [0x0013, Buffer.from('hi')]]));
  assert.deepEqual(await back, ['hi', port]);
  // On a channel, with four bytes instead of all that.
  assert.equal((await ask(0x0009, [[0x000c, Buffer.from([0x40, 0, 0, 0])], [0x0012, addr(peer.address().port)]])).kind, 0x100);
  peer.send('shorter', port, '127.0.0.1');
  assert.equal((await next()).toString('latin1'), '\x40\x00\x00\x07shorter');
  assert.equal((await ask(0x0004, [[0x000d, Buffer.alloc(4)]])).kind, 0x100);
  assert.equal(relay.allocations, 0);
  for (const bad of ['', 'x', Buffer.alloc(20), randomBytes(60), build(0x0008, randomBytes(12), [])]) send(bad);
  send(build(0x0001, randomBytes(12), []));
  let last; while ((last = parse(await next()))?.kind !== 0x100) { /* turned down */ }
  relay.close(); client.close(); peer.close();
});
