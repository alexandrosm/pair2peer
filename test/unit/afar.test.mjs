// Two devices that write to each other (src/pairing/afar.js): who hears what, whom they trust, and what happens when one of them isn't there. With letters
// and connections that exist only here; the real ones are in test/e2e/afar.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Guest, Host } from '../../src/pairing/afar.js';
import { Invitations, isInvitation } from '../../src/pairing/invitations.js';
import { bytesToFp, decode, encodeInfo } from '../../src/codec/sdp-codec-v3.js';
import { codeToText } from '../../src/codec/text.js';
import { codeToLink, invitationToLink, linkToCode } from '../../src/codec/link.js';

const sleep = ms => new Promise(r => setTimeout(r, ms));
const until = async (fn, ms = 3000) => { for (const t = Date.now(); Date.now() - t < ms; await sleep(2)) { const x = fn(); if (x) return x; } throw new Error(`not within ${ms} ms: ${fn}`); };
const fp = n => Uint8Array.from({ length: 32 }, (_, i) => (i * 7 + n) & 255);
const SECRET = 'abcdefghijklmnopqrstuvwx';

/** Passes letters on to everyone else in the same box, as src/net/mail.js does. `letters`: all that were written. */
function office() {
  const boxes = new Set(), letters = [];
  return { letters, open: (secret, { greeting, onLetter }) => {
    const me = `#${boxes.size + letters.length}`, box = {
      me,
      async send(letter) {
        letters.push({ ...letter, from: me });
        for (const other of boxes) if (other !== box && other.secret === secret && (!letter.to || letter.to === other.me)) queueMicrotask(() => boxes.has(other) && other.onLetter({ ...letter, from: me }));
      },
      greet() { const letter = greeting?.(); if (letter) box.send(letter); }, close() { boxes.delete(box); }, secret, onLetter,
    };
    boxes.add(box);
    queueMicrotask(() => box.greet());
    return box;
  } };
}

// A connection that opens once both have the other one's description. `config.certificates[0]` stands for who it is.
const pcs = new Map();
class Peer extends EventTarget {
  iceConnectionState = 'new'; connectionState = 'new'; signalingState = 'stable'; localDescription = null; remoteDescription = null; added = [];
  constructor(config) { super(); if (Peer.full > 0) { Peer.full--; throw new Error('Cannot create so many PeerConnections'); } this.who = config.certificates[0]; this.no = pcs.size; pcs.set(this.no, this); }
  createDataChannel() { this.channel = Object.assign(new EventTarget(), { readyState: 'connecting', send: data => { const { channel } = this.other; setTimeout(() => channel.dispatchEvent(Object.assign(new Event('message'), { data }))); } }); return this.channel; }
  #describe() { return `v=0\r\na=ice-ufrag:abcd\r\na=ice-pwd:${SECRET}\r\na=fingerprint:sha-256 ${bytesToFp(this.who)}\r\na=x-no:${this.no}\r\na=candidate:1 1 udp 1 192.168.1.2 5000 typ host\r\na=candidate:2 1 tcp 1 192.168.1.2 9 typ host tcptype active\r\n`; }
  async createOffer() { return { type: 'offer', sdp: this.#describe() }; }
  async createAnswer() { return { type: 'answer', sdp: this.#describe() }; }
  async setLocalDescription(d) { this.localDescription = d; this.signalingState = d.type === 'offer' ? 'have-local-offer' : 'stable'; this.#look(); }
  async setRemoteDescription(d) { this.remoteDescription = d; if (d.type === 'answer') this.signalingState = 'stable'; this.other = pcs.get(Number(/a=x-no:(\d+)/.exec(d.sdp)[1])); this.#look(); }
  async addIceCandidate(c) { if (!this.remoteDescription) throw new Error('too early'); this.added.push(c); }
  #look() {
    if (Peer.blocked || !this.localDescription || !this.remoteDescription || !this.other?.remoteDescription?.sdp.includes(`a=x-no:${this.no}\r`)) return;
    for (const pc of [this, this.other]) setTimeout(() => { if (pc.signalingState !== 'closed') { pc.channel.readyState = 'open'; pc.channel.dispatchEvent(new Event('open')); } });
  }
  find(candidate) { this.dispatchEvent(Object.assign(new Event('icecandidate'), { candidate: { candidate, sdpMid: '0', sdpMLineIndex: 0 } })); }
  close() { if (this.signalingState === 'closed') return; this.signalingState = 'closed'; if (this.channel.readyState === 'open' && this.other) { this.channel.readyState = 'closed'; const { other } = this; setTimeout(() => { other.channel.readyState = 'closed'; other.channel.dispatchEvent(new Event('close')); }); } }
}
globalThis.RTCPeerConnection = Peer;

const hostOf = (mail, { who = fp(1), card, admits, take = () => true, maybe = () => true } = {}) => {
  const seen = { hi: [], tries: 0, open: [], over: [] };
  return Object.assign(new Host({ mail, secret: SECRET, certificate: who, card, servers: () => [], admits, on: { hi: code => { seen.hi.push(code); return maybe(); }, trying: () => { seen.tries++; }, open: (socket, by) => { seen.open.push({ socket, by }); return take(by); }, over: why => seen.over.push(why) } }), { seen });
};
const guestOf = (mail, { who = fp(2), knows = fp(1), identify } = {}) => {
  const seen = { heard: [], open: [], gone: 0, silent: 0, lost: [] };
  return Object.assign(new Guest({ mail, secret: SECRET, who: knows && { fp: knows }, identify, certificate: who, servers: () => [], on: { heard: now => seen.heard.push(now), open: socket => seen.open.push(socket), gone: () => { seen.gone++; }, silent: () => { seen.silent++; }, lost: why => seen.lost.push(why) } }), { seen });
};
const replyOf = who => codeToText(encodeInfo({ type: 'answer', ufrag: 'abcd', pwd: SECRET, fpAlg: 'sha-256', fp: who, cands: [] }, 'answer', { replyTo: 1 }));

test('a guest says hi, hears that the host is there, and they connect when the guest wants to', async () => {
  const mail = office(), host = hostOf(mail), guest = guestOf(mail);
  await sleep(20);
  assert.deepEqual(guest.seen.heard, [], 'not before it has said hi');
  guest.hail(replyOf(fp(2)));
  await until(() => guest.seen.heard.length);
  assert.deepEqual([guest.seen.heard, host.seen.hi.map(code => decode(code).fp)], [[false], [fp(2)]]);
  await sleep(150);
  assert.equal(host.seen.tries, 0);
  guest.go();
  await until(() => guest.seen.open.length && host.seen.open.length);
  assert.deepEqual(host.seen.open[0].by, fp(2));
  const sent = mail.letters.filter(l => l.type === 'sdp');
  assert.equal(sent.length, 2);
  for (const { sdp } of sent) assert.ok(/ udp /.test(sdp) && !/ tcp /.test(sdp));
  host.close(); guest.close();
});

test('a guest that comes first is noticed as soon as the host is there, and goes on by itself', async () => {
  const mail = office(), guest = guestOf(mail);
  guest.hail();
  guest.go();
  await sleep(400);
  const host = hostOf(mail, { maybe: () => false });
  await until(() => guest.seen.open.length && host.seen.open.length, 1000);
  assert.deepEqual(guest.seen.heard, [true], 'there is no other way with that code');
  host.close(); guest.close();
});

test('someone else who knows the secret can\'t pass for the host', async () => {
  const mail = office(), impostor = hostOf(mail, { who: fp(66) }), guest = guestOf(mail);
  guest.hail();
  guest.go();
  await until(() => impostor.seen.tries);
  await sleep(300);
  assert.deepEqual([guest.seen.open.length, impostor.seen.open.length], [0, 0]);
  impostor.close(); guest.close();
});

test('a host turns away whom it doesn\'t want, and doesn\'t answer at all where it isn\'t up to it', async () => {
  for (const [admits, gone] of [[() => false, 1], [() => null, 0]]) {
    const mail = office(), host = hostOf(mail, { admits }), guest = guestOf(mail);
    guest.hail();
    guest.go();
    await until(() => mail.letters.some(l => l.type === 'sdp'));
    await sleep(100);
    assert.deepEqual([guest.seen.gone, host.seen.tries], [gone, 0]);
    host.close(); guest.close();
  }
});

test('several guests: the host takes one, the others wait until it\'s their turn', async () => {
  const mail = office(), taken = [];
  let host = hostOf(mail, { take: by => { if (taken.length) return false; taken.push(by[0]); return true; } });
  const guests = [fp(2), fp(3), fp(4)].map(who => guestOf(mail, { who }));
  for (const [i, guest] of guests.entries()) { guest.hail(replyOf(fp(i + 2))); guest.go(); }
  await until(() => taken.length);
  const but = Uint8Array.from(fp(taken[0]));
  host.seen.open.slice(1).forEach(({ socket }) => socket.pc.close());
  host.close('wait', but);
  await sleep(100);
  assert.equal(guests.filter(g => g.seen.open.length).length, 1, 'the host has the last word');
  assert.equal(guests.reduce((n, g) => n + g.seen.gone + g.seen.lost.length, 0), 0);
  host = hostOf(mail);
  await until(() => guests.every(g => g.seen.open.length));
  host.close('gone');
  for (const g of guests) g.close();
});

test('the browser may have no connection left for a moment, on either side: then they go on a little later', async () => {
  for (const side of ['guest', 'host']) {
    const mail = office(), host = hostOf(mail), guest = guestOf(mail);
    guest.hail();
    await until(() => guest.seen.heard.length);
    if (side === 'guest') Peer.full = 1;
    guest.go();
    if (side === 'host') Peer.full = 1;              // the guest has its own by now
    await until(() => guest.seen.open.length && host.seen.open.length, 6000);
    assert.deepEqual([Peer.full, guest.seen.lost, host.seen.over], [0, [], []], side);
    host.close(); guest.close();
  }
});

test('addresses that turn up later follow, together, and also if they get there before the description', async () => {
  Peer.blocked = true;
  const mail = office(), host = hostOf(mail), guest = guestOf(mail), first = pcs.size;
  guest.hail();
  guest.go();
  await until(() => mail.letters.filter(l => l.type === 'sdp').length === 2);
  const [theirs, ours] = [pcs.get(first), pcs.get(first + 1)];
  for (const n of [1, 2]) theirs.find(`candidate:9 1 udp 1 203.0.113.${n} 5000 typ srflx`);
  theirs.find('candidate:9 1 tcp 1 192.168.1.2 9 typ host');
  await until(() => ours.added.length);
  await sleep(120);
  assert.deepEqual(ours.added.map(c => c.candidate), ['candidate:9 1 udp 1 203.0.113.1 5000 typ srflx', 'candidate:9 1 udp 1 203.0.113.2 5000 typ srflx']);
  assert.equal(mail.letters.filter(l => l.type === 'ice').length, 1, 'in one letter');
  assert.deepEqual([host.seen.open.length, guest.seen.open.length], [0, 0]);
  host.close(); guest.close();
  Peer.blocked = false;
});

// ---------- links ----------

const store = () => { const all = {}; return { all, read: k => JSON.parse(all[k] ?? 'null'), write(k, v) { all[k] = JSON.stringify(v); } }; };

test('an invitation says who sent it and how to write to them, and nothing else, and fits into a short link', () => {
  const invitations = new Invitations(), code = invitations.make(fp(1)), info = decode(code), link = invitationToLink(code, 'https://alexandrosm.github.io/pair2peer/');
  assert.deepEqual([info.type, info.cands, info.fp, isInvitation(info)], ['offer', [], fp(1), true]);
  assert.ok(link.startsWith('https://alexandrosm.github.io/pair2peer/#i') && link.length < 120, link);
  assert.match(link, /[A-Za-z0-9]$/);
  assert.deepEqual([linkToCode(link), linkToCode(new URL(link).hash)], [code, code]);
  // Versions before 4.8 know digits only, perhaps with an r in front, and leave this alone until they've updated themselves.
  assert.doesNotMatch(link, /#r?\d+$/);
  for (const bad of [`${link}!`, `${link.slice(0, 60)}`, 'https://example.com/#i', '#iabc']) assert.equal(linkToCode(bad), null);
  assert.equal(isInvitation(decode(encodeInfo({ ...info, cands: [{ kind: 'host', addr: '192.168.1.2', port: 5000 }] }, 'offer'))), false);
  assert.deepEqual(linkToCode(codeToLink(code, 'https://alexandrosm.github.io/pair2peer/')), code, 'on screen it\'s digits, as ever');
});

test('invitations: good for one device, for a week, and after the app has been closed', t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1e12 });
  const kept = store(), invitations = new Invitations(kept), code = invitations.make(fp(1)), secret = decode(code).pwd;
  assert.deepEqual([invitations.admits(secret, fp(2)), invitations.admits('another', fp(2))], [true, false]);
  invitations.used(secret, fp(2));
  const later = new Invitations(kept);
  assert.deepEqual([later.list.map(i => i.secret), later.admits(secret, fp(2)), later.admits(secret, fp(3))], [[secret], true, false]);
  t.mock.timers.tick(8 * 24 * 3600 * 1000);
  assert.deepEqual([later.list, later.admits(secret, fp(2))], [[], false]);
  for (let i = 0; i < 9; i++) later.make(fp(1));
  assert.equal(later.list.length, 5);
  later.drop(later.make(fp(1)));
  assert.equal(later.list.length, 4);
  later.clear();
  assert.deepEqual(new Invitations(kept).list, []);
  assert.deepEqual(new Invitations({ read: () => 'nonsense' }).list, []);
});

test('a device that may lose us gets a code to come back with: for this one only, the same every time, as long as this page is there', t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1e12 });
  const kept = store(), tab = store(), invitations = new Invitations(kept, tab), code = invitations.expect(fp(2), fp(1)), { pwd: secret, fp: whose } = decode(code);
  assert.deepEqual([isInvitation(decode(code)), whose, invitations.admits(secret, fp(2)), invitations.admits(secret, fp(3))], [true, fp(1), true, false]);
  assert.deepEqual([kept.all, Object.keys(tab.all)], [{}, ['expected']], 'not in other tabs');
  t.mock.timers.tick(3 * 3600 * 1000);
  // The page is loaded again, and they are connected again. Whoever hasn't heard of that yet has the code from before.
  const later = new Invitations(kept, tab), third = decode(later.expect(fp(3), fp(1))).pwd;
  assert.equal(decode(later.expect(fp(2), fp(1))).pwd, secret);
  assert.deepEqual([later.list.length, later.admits(third, fp(3)), later.admits(third, fp(2)), later.admits(secret, fp(2))], [2, true, false, true]);
  later.unexpect(fp(2));
  assert.deepEqual([later.admits(secret, fp(2)), later.admits(third, fp(3)), new Invitations(kept, tab).list.length], [false, true, 1]);
  assert.notEqual(decode(later.expect(fp(2), fp(1))).pwd, secret);
  t.mock.timers.tick(25 * 3600 * 1000);
  assert.deepEqual(later.list, []);
});

test('a code that was on screen lets in others for a moment longer, and nobody keeps it', t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1e12 });
  const kept = store(), invitations = new Invitations(kept);
  invitations.linger('secret');
  invitations.used('secret', fp(2));
  assert.deepEqual([invitations.admits('secret', fp(2)), invitations.admits('secret', fp(3))], [true, true]);
  invitations.make(fp(1));
  assert.ok(!JSON.stringify(kept.all).includes('"secret":"secret"'));
  t.mock.timers.tick(21000);
  assert.equal(invitations.admits('secret', fp(3)), false);
});
