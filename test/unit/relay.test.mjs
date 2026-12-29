import { test } from 'node:test';
import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import { createHash, randomBytes } from 'node:crypto';
import { build, parse, readAddress, startRelay } from '../../lab/relay/turn.mjs';
import { COMMON_RELAY, abroad, answersEarly, askWhereWeAre, cleanRelay, commonRelay, fromOutside, hostOf, iceServersFor, knowsNoRelay, letIn, once, reachable, readRelay, relayFor, relayInWords, relayed, withoutRelay } from '../../src/net/relay.js';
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
  assert.deepEqual(iceServersFor({ relay: good, internet: true }, true), [good, { urls: 'stun:stun.l.google.com:19302' }]);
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

test('relay: one that takes calls at IPv6 addresses only, which most can do only through that same relay', () => {
  const at6 = { kind: 'relay', addr: '2001:0db8:0000:0001:0002:0003:0000:001f', port: 50000 };
  const read = decode(encodeInfo(info([host, out, { ...at6, addr: '2001:db8:0:1:2:3:0:1f' }]), 'offer', { includeIPv6: true }));
  assert.deepEqual(read.cands, [host, out, at6]);
  const ask = askWhereWeAre(read);
  assert.deepEqual(ask, [{ urls: ['stun:stun.l.google.com:19302'] }, COMMON_RELAY], 'it is not asked where we are');
  assert.deepEqual(once([...iceServersFor({ relay: null, internet: true }, true), ...ask]).filter(s => s.username), [COMMON_RELAY], 'we may be using it already');
  assert.deepEqual(askWhereWeAre({ cands: [host, out, at] }).filter(s => s.username), [], 'anybody can call the others');
  assert.deepEqual([[host, out], [host, at], read.cands].map(answersEarly), [false, false, true]);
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
  assert.equal(abroad(stats('relay', 'relay', '2001:db8:c::31', '2001:db8:c::20')), true, 'the relay\'s home, not ours');
});

test('relay: over the internet, for those who have set up nothing', () => {
  const stun = { urls: 'stun:stun.l.google.com:19302' }, own = { urls: ['turn:mine.example.com:3478'], username: 'me', credential: 'pw' };
  assert.deepEqual(iceServersFor({ relay: null, internet: true }), [], 'nobody is asked anything');
  assert.deepEqual(iceServersFor({ relay: null, internet: true }, true), [COMMON_RELAY, stun]);
  assert.deepEqual(iceServersFor({ relay: own, internet: true }, true), [own, stun]);
  assert.deepEqual([relayFor({ relay: own }), relayFor({ relay: null, internet: true }), relayFor({ relay: null, internet: true }, true)], [own, null, COMMON_RELAY]);
  assert.deepEqual([iceServersFor({ relay: null, internet: false }, true), iceServersFor({ relay: own, internet: false }, true)], [[], [own]], 'switched off: only one\'s own');
  assert.deepEqual([reachable([{ kind: 'host' }]), reachable([]), reachable([{ kind: 'host' }, { kind: 'srflx' }])], [false, false, true]);
});

test('relay: the one for everyone is a free one, or what the app was built with, or none', () => {
  assert.equal(hostOf(COMMON_RELAY), 'turn.evan-brass.net');
  assert.deepEqual(cleanRelay(COMMON_RELAY), COMMON_RELAY);
  assert.deepEqual(commonRelay(''), COMMON_RELAY);
  assert.deepEqual(commonRelay('turn:relay.example.com:3478 username: u password: p'), { urls: ['turn:relay.example.com:3478'], username: 'u', credential: 'p' });
  assert.equal(commonRelay(' none\n'), null);
  assert.match(relayInWords({ ok: false }, COMMON_RELAY, false), /doesn't answer\. Is this device online\?$/, 'nobody here has entered its address');
});

test('relay: what a device looks like from outside decides whether it takes one', () => {
  const wifi6 = { kind: 'host', addr: '2001:db8:a::20', port: 50001 }, moved = { ...out, port: 41234 }, mobile = { kind: 'srflx', addr: '198.51.100.9', port: 1025 };
  for (const [cands, is] of [
    [[host], { v4: false, v6: false, moves: false }],
    [[host, out], { v4: true, v6: false, moves: false }],
    [[host, out, wifi6], { v4: true, v6: true, moves: false }],
    [[host, out, moved], { v4: true, v6: false, moves: true }],
    [[host, out, mobile, at, { ...at, addr: '2001:db8:f::1' }], { v4: true, v6: false, moves: false }],
    [[{ kind: 'host', addr: 'fe80::1', port: 1 }, { kind: 'host', addr: 'fd00::1', port: 1 }], { v4: false, v6: false, moves: false }],
  ]) assert.deepEqual(fromOutside(cands), is);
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
      assert.ok(words.text.length > 20 && (words.steps.length || words.allow) && !/undefined|null|false/.test(words.text + words.steps), JSON.stringify(words));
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
  const networks = (a, b) => { const { text, steps } = wayInWords({ kind: 'networks', at: 'between' }, a, b, 'moto g84'); return [text, steps[0]]; };
  assert.deepEqual(networks(saw(home), other(away)), ['They aren\'t on the same network.', 'Connect both to the same Wi-Fi.']);
  assert.deepEqual(networks(saw(home), other({ ours: ['10.0.0.7'] })), ['They aren\'t on the same network: this device is on 192.168.1.x, the moto g84 on 10.0.0.x.', 'Connect both to the same Wi-Fi.']);
  assert.deepEqual(networks(saw(home), other({ ...away, via: 'cellular' })), ['The moto g84 is on mobile data, not on the same network as this device.', 'Connect the moto g84 to the Wi-Fi that this device is on.']);
  assert.deepEqual(networks(saw({ ...home, via: 'cellular' }), other(away)), ['This device is on mobile data, not on the same network as the moto g84.', 'Connect this device to the Wi-Fi that the moto g84 is on.']);
  assert.deepEqual(networks(saw({ ...home, via: 'cellular' }), other({ ...away, via: 'cellular' })), ['Both are on mobile data, not on the same network.', 'Connect both to the same Wi-Fi.']);
  assert.match(wayInWords({ kind: 'android', at: 'there' }, saw(), other({ kept: true }), 'moto g84').steps[0], /^On the moto g84, open Settings → Apps → Chrome → Permissions → Nearby devices/);
  assert.deepEqual(wayInWords({ kind: 'android', at: 'there' }, saw(), other({ kept: true }), 'moto g84', true).steps, ['On the moto g84, tap “Allow” in pair2peer.'], 'it shows a button for that');
  assert.equal(wayInWords({ kind: 'android', at: 'here' }, saw({ kept: true }), other(), 'moto g84').allow.what, 'network');
  assert.equal(wayInWords({ kind: 'hidden', at: 'both' }, saw(), other(), 'moto g84', true).allow.what, 'camera');
  assert.deepEqual(wayInWords({ kind: 'hidden', at: 'both' }, saw(), other(), 'moto g84', true).steps, ['On the moto g84, tap “Turn on the camera” in pair2peer.']);
  assert.equal(wayInWords({ kind: 'android', at: 'there' }, saw(), other({ kept: true }), 'moto g84').allow, null);
  assert.equal(wayInWords({ kind: 'apart', at: 'between' }, saw(), other(), 'moto g84').allow, null);
  const both = wayInWords({ kind: 'android', at: 'both' }, saw({ kept: true }), other({ kept: true }), 'moto g84');
  assert.equal(both.text, 'Android keeps Chrome off the Wi-Fi on both of them.');
  assert.deepEqual([both.steps.length, both.allow.label], [1, 'Allow'], 'a button for this one, and what to do on the other');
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
    return { i, group, link, ways: new Ways({ group, look: { glance: async places => ({ ...saw(), ...places }), reach: async () => null } }) };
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

test('ways: what is clear before anyone has tried is said right away, and the rest only after that', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const rest = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };
  for (const [mine, kind] of [[{ kept: true }, 'android'], [{}, null]]) {
    const stats = () => Promise.resolve(new Map([['P', { type: 'candidate-pair', selected: true, localCandidateId: 'L', remoteCandidateId: 'R' }], ['L', { candidateType: 'relay' }], ['R', { candidateType: 'host' }]]));
    const devices = ['a', 'b'].map((id, i) => {
      const group = Object.assign(new EventTarget(), { id, links: [], tries: 0, tell() {}, async goDirect(link, { patient }) { this.tries++; this.patient = patient; for (const d of devices) d.say('looking', { session: {} }); },
        send(msg) { const to = devices[1 - i]; queueMicrotask(() => to.ways.receive(to.link, JSON.parse(JSON.stringify(msg)))); } });
      const link = { id: 'ab'[1 - i], name: `Device ${1 - i}`, pc: { getStats: stats } }, view = i ? other() : saw(mine), { ours, theirs, seen, there, ...rest } = view;
      return { group, link, say(type, more) { group.dispatchEvent(new CustomEvent(type, { detail: { link, ...more } })); },
        ways: new Ways({ group, urgent: () => true, look: { glance: async () => ({ ours, theirs, seen: null, ...rest }), reach: () => new Promise(resolve => setTimeout(resolve, 4000, false)) } }) };
    });
    for (const d of devices) { d.group.links.push(d.link); d.say('join'); }
    t.mock.timers.tick(0); await rest();
    assert.equal(devices[1].group.patient, false);
    assert.deepEqual(devices.map(d => [d.link.way.looking, whyNot(d.link.way)?.kind ?? null]), [[true, kind], [true, kind]]);
    t.mock.timers.tick(5000); await rest();
    for (const d of devices) d.say('missed', { session: { attempt: { ours: ['192.168.1.20'], theirs: ['192.168.1.31'], seen: { counted: true, sent: 30, answered: 0, heard: 0 } } } });
    await rest();
    assert.deepEqual(devices.map(d => [d.link.way.looking, whyNot(d.link.way).kind, d.link.way.ours.there, d.group.tries]), [[false, kind ?? 'apart', false, 0], [false, kind ?? 'apart', false, 1]]);
    // Someone is waiting, so it goes on soon.
    t.mock.timers.tick(3000); await rest();
    assert.deepEqual([devices[1].group.tries, devices[1].group.patient], [2, true], 'and takes longer over it, for slow devices');
    // Something changes meanwhile: that's looked into right after this one.
    devices[1].ways.now(devices[1].link);
    assert.equal(devices[1].group.tries, 2);
    for (const d of devices) d.say('missed', { session: { attempt: null } });
    await rest();
    assert.equal(devices[1].group.tries, 3);
    assert.deepEqual(devices.map(d => d.link.way.ours.seen.sent), [30, 30], 'this one told nothing new');
    for (const d of devices) d.ways.close();
  }
});

test('ways: a try that ended before the two could call each other still says something', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const rest = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };
  const devices = ['a', 'b'].map((id, i) => {
    const stats = async () => new Map([['P', { type: 'candidate-pair', selected: true, localCandidateId: 'L', remoteCandidateId: 'R' }], ['L', { candidateType: 'relay' }], ['R', { candidateType: 'host' }]]);
    const group = Object.assign(new EventTarget(), { id, links: [], tell() {}, async goDirect() { for (const d of devices) d.say('looking', { session: {} }); }, send(msg) { const to = devices[1 - i]; queueMicrotask(() => to.ways.receive(to.link, JSON.parse(JSON.stringify(msg)))); } });
    const link = { id: 'ab'[1 - i], name: `Device ${1 - i}`, pc: { getStats: stats } }, { ours, theirs, seen, ...rest } = i ? other({ ours: [] }) : saw();
    return { link, group, say: (type, more) => group.dispatchEvent(new CustomEvent(type, { detail: { link, ...more } })), ways: new Ways({ group, look: { glance: async () => ({ ours, theirs, seen: null, ...rest }), reach: async () => null } }) };
  });
  for (const d of devices) { d.group.links.push(d.link); d.say('join'); }
  t.mock.timers.tick(0); await rest();
  assert.deepEqual(devices.map(d => whyNot(d.link.way)), [null, null], 'nobody has tried yet');
  for (const d of devices) d.say('missed', { session: { attempt: null } });
  await rest();
  assert.deepEqual(devices.map(d => whyNot(d.link.way)), [{ kind: 'hidden', at: 'there' }, { kind: 'hidden', at: 'here' }]);
  for (const d of devices) d.ways.close();
});

test('ways: a try that can\'t even begin is followed by another one', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const rest = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
  const stats = async () => new Map([['P', { type: 'candidate-pair', selected: true, localCandidateId: 'L', remoteCandidateId: 'R' }], ['L', { candidateType: 'relay' }], ['R', { candidateType: 'host' }]]);
  const group = Object.assign(new EventTarget(), { id: 'b', links: [], tries: 0, tell() {}, send() {}, async goDirect() { this.tries++; throw new Error('Cannot create so many PeerConnections'); } });
  const link = { id: 'a', name: 'Device', pc: { getStats: stats } }, ways = new Ways({ group, urgent: () => true, look: { glance: async () => saw(), reach: async () => null } });
  group.links.push(link);
  group.dispatchEvent(new CustomEvent('join', { detail: { link } }));
  t.mock.timers.tick(0); await rest();
  assert.deepEqual([group.tries, link.way.looking], [1, false]);
  t.mock.timers.tick(3000); await rest();
  assert.equal(group.tries, 2);
  ways.close();
});

test('ways: only one of the two may see that there is a relay', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const rest = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
  const devices = ['a', 'b'].map((id, i) => {
    const stats = async () => new Map([['P', { type: 'candidate-pair', selected: true, localCandidateId: 'L', remoteCandidateId: 'R' }], ['L', { candidateType: i ? 'relay' : 'host' }], ['R', { candidateType: 'prflx' }]]);
    const group = Object.assign(new EventTarget(), { id, links: [], tell() {}, async goDirect() {}, send(msg) { const to = devices[1 - i]; queueMicrotask(() => to.ways.receive(to.link, msg)); } });
    const link = { id: 'ab'[1 - i], pc: { getStats: stats, getConfiguration: () => ({ iceServers: i ? [{ urls: ['stun:x', 'turn:y'] }] : [] }), localDescription: null, remoteDescription: null } };
    return { group, link, ways: new Ways({ group, look: { glance: async () => saw(), reach: async () => null } }) };
  });
  for (const d of devices) { d.group.links.push(d.link); d.group.dispatchEvent(new CustomEvent('join', { detail: { link: d.link } })); }
  assert.deepEqual(devices.map(d => d.link.way.relayed), [false, null], 'without a relay of its own it takes it for a direct one');
  t.mock.timers.tick(0); await rest();
  assert.deepEqual(devices.map(d => d.link.way.relayed), [true, true]);
  for (const d of devices) d.ways.close();
});

test('ways: whoever cannot tell is on the safe side', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const group = Object.assign(new EventTarget(), { id: 'a', links: [], tell() {}, send() {} }), ways = new Ways({ group }), link = { id: 'b', pc: { getStats: async () => new Map() } };
  group.links.push(link);
  group.dispatchEvent(new CustomEvent('join', { detail: { link } }));
  t.mock.timers.tick(4000);
  for (let i = 0; i < 20; i++) await Promise.resolve();
  assert.equal(link.way.relayed, null);
  t.mock.timers.tick(1000);
  assert.equal(link.way.relayed, true);
  ways.close();
});

test('relay: does a connection know of any?', () => {
  const pc = (servers, theirs = '') => ({ getConfiguration: () => ({ iceServers: servers }), remoteDescription: { sdp: `v=0\r\n${theirs}` } }), turn = { urls: ['turn:a.example:3478'] }, stun = { urls: 'stun:b.example' };
  assert.deepEqual([[], [stun], [stun, turn]].map(s => knowsNoRelay(pc(s))), [true, true, false]);
  assert.equal(knowsNoRelay(pc([], 'a=candidate:1 1 udp 41885439 203.0.113.9 49160 typ relay raddr 0.0.0.0 rport 0\r\n')), false);
  assert.equal(knowsNoRelay({}), false, 'no telling');
  assert.deepEqual(withoutRelay([stun, turn]), [stun]);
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

test('turn: like the free one, it takes any name, relays from IPv6 addresses, and lets in whoever calls', async () => {
  const relay = await startRelay({ open: true }), clients = ['ann', 'bob'].map(name => ({ name, socket: dgram.createSocket('udp4'), got: [] }));
  await Promise.all(clients.map(c => new Promise(r => c.socket.bind(0, '127.0.0.1', r))));
  for (const c of clients) {
    c.socket.on('message', m => c.got.push(m));
    c.next = async () => { for (let i = 0; i < 100 && !c.got.length; i++) await new Promise(r => setTimeout(r, 10)); return c.got.shift() ?? null; };
    const key = createHash('md5').update(`${c.name}:none:password`).digest(), want = [0x0019, Buffer.from([17, 0, 0, 0])];
    let nonce = Buffer.alloc(0);
    c.ask = async (type, attributes) => {
      c.socket.send(build(type, randomBytes(12), [...attributes, [0x0006, Buffer.from(c.name)], [0x0014, Buffer.from('none')], [0x0015, nonce]], key), relay.port, '127.0.0.1');
      return parse(await c.next());
    };
    nonce = Buffer.from((await c.ask(0x0003, [want])).get(0x0015));
    const yes = await c.ask(0x0003, [want]);
    c.at = readAddress(yes.get(0x0016), yes.id);
    c.raw = [yes.get(0x0016), yes.id];
  }
  const [ann, bob] = clients;
  assert.match(ann.at.address, /^2001:db8:/);
  assert.notEqual(ann.at.address, bob.at.address);
  assert.equal(ann.at.port, ann.socket.address().port, 'the port stays the same');
  // Bob calls, and Ann has never heard of him. (An address is XORed with the id of its message.)
  const id = randomBytes(12), moved = Buffer.from(ann.raw[0].map((x, i) => (i < 8 ? x : x ^ ann.raw[1][i - 8] ^ id[i - 8])));
  bob.socket.send(build(0x0016, id, [[0x0012, moved], [0x0013, Buffer.from('hi')]]), relay.port, '127.0.0.1');
  const data = parse(await ann.next());
  assert.deepEqual([data.get(0x0013).toString(), readAddress(data.get(0x0012), data.id)], ['hi', bob.at]);
  const v4 = Buffer.alloc(8, 1);
  assert.deepEqual([...(await bob.ask(0x0008, [[0x0012, v4]])).get(0x0009).subarray(2, 4)], [4, 43], 'only IPv6');
  relay.close();
  for (const c of clients) c.socket.close();
});
