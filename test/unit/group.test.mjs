import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { Group, MAX_MEMBERS, toHex } from '../../src/group/group.js';
import { believe } from '../../src/group/capabilities.js';
import { encodeSDP, decode } from '../../src/codec/sdp-codec-v3.js';
import { codeToText, textToCode } from '../../src/codec/text.js';

const fpOf = n => Uint8Array.from({ length: 32 }, () => n);
const tick = (ms = 5) => new Promise(r => setTimeout(r, ms));
const colon = fp => toHex(fp).toUpperCase().match(/../g).join(':');
const code = (n, type) => encodeSDP(['v=0', 'o=- 1 1 IN IP4 0.0.0.0', 's=-', 't=0 0', 'm=application 9 UDP/DTLS/SCTP webrtc-datachannel', 'c=IN IP4 0.0.0.0', 'a=mid:0',
  'a=ice-ufrag:abcd', 'a=ice-pwd:abcdefghijklmnopqrstuvwx', `a=fingerprint:sha-256 ${colon(fpOf(n))}`, `a=setup:${type === 'offer' ? 'actpass' : 'active'}`, 'a=sctp-port:5000',
  'a=candidate:1 1 udp 2122260223 192.168.1.9 5000 typ host'].join('\r\n') + '\r\n', type);

class Channel extends EventTarget {
  readyState = 'open';
  sent = [];
  send(data) { this.sent.push(JSON.parse(data)); setTimeout(() => this.other?.dispatchEvent(Object.assign(new Event('message'), { data }))); }
}
function wire(a, b, options = {}) {
  const [ca, cb] = [new Channel(), new Channel()];
  ca.other = cb;
  cb.other = ca;
  const la = a.add({ fp: b.fp, channel: ca, close() {}, ...options.a });
  const lb = b.add({ fp: a.fp, channel: cb, close() {}, ...options.b });
  if (!options.shy) { a.describe(la, { name: 'Device' }); b.describe(lb, { name: 'Device' }); }
  return { la, lb, ca, cb };
}

// Sessions that connect as soon as a real pair of codes has made the round trip.
const waiting = new Map();
function fakeConnect(n) {
  return () => {
    const s = Object.assign(new EventTarget(), {
      n, code: null, role: 'offerer', closed: false,
      async start(link) {
        if (link) { this.role = 'answerer'; this.code = code(n, 'answer'); this.peer = decode(link).fp; waiting.set(`${n}<${this.peer[0]}`, this); return { result: 'answered' }; }
        this.code = code(n, 'offer');
        return null;
      },
      async accept(bytes) {
        this.peer = decode(bytes).fp;
        const other = waiting.get(`${this.peer[0]}<${n}`);
        const [ca, cb] = [new Channel(), new Channel()];
        ca.other = cb; cb.other = ca;
        for (const [me, ch] of [[this, ca], [other, cb]]) {
          me.peerFingerprint = me.peer;
          me.dispatchEvent(new CustomEvent('open', { detail: { channel: ch, pc: null, early: [] } }));
        }
        return { result: 'connecting' };
      },
      close() { this.closed = true; },
    });
    return s;
  };
}
const everyone = [];
after(() => everyone.forEach(g => g.leave()));   // or they go on trying for a minute
const member = (n, options = {}) => {
  const g = Object.assign(new Group({ fp: fpOf(n), connect: fakeConnect(n), ...options }), { fp: fpOf(n) });
  everyone.push(g);
  return g;
};
const linkedTo = g => g.links.map(l => l.fp[0]).sort();

test('one scan links a newcomer to everyone, whoever has the larger fingerprint', async () => {
  for (const [x, m, n] of [[1, 2, 3], [1, 3, 2], [2, 1, 3], [3, 2, 1]]) {
    const [X, M, N] = [x, m, n].map(i => member(i));
    wire(X, M);
    wire(X, N);
    await tick(40);
    assert.deepEqual([linkedTo(X), linkedTo(M), linkedTo(N)], [[m, n].sort(), [x, n].sort(), [x, m].sort()]);
    assert.equal(N.links.find(l => l.fp[0] === m).via.fp[0], x);
  }
});

test('two groups become one when two of their members meet', async () => {
  const g = [1, 2, 3, 4].map(i => member(i));
  wire(g[0], g[1]);
  wire(g[2], g[3]);
  await tick(20);
  wire(g[1], g[2]);
  await tick(60);
  for (const m of g) assert.equal(m.size, 3);
});

test('with groups off nobody is told about anybody', async () => {
  const [X, M, N] = [member(1, { enabled: false }), member(2, { enabled: false }), member(3)];
  const { ca } = wire(X, M);
  wire(X, N);
  await tick(30);
  assert.deepEqual(ca.sent, []);
  assert.deepEqual([X.size, M.size, N.size], [2, 1, 1]);
});

test('a member passes on signals only from the one who sent them', async () => {
  const [X, M, N] = [member(1), member(2, { connect: null }), member(3, { connect: null })];
  const m = wire(X, M);
  const n = wire(X, N);
  await tick(20);
  m.ca.sent.length = 0;
  const forged = { type: 'signal', to: toHex(fpOf(2)), from: toHex(fpOf(9)), id: 'x', code: codeToText(code(9, 'offer')) };
  N.send(forged, [n.lb]);
  await tick(20);
  assert.deepEqual(m.ca.sent, []);
  N.send({ ...forged, from: toHex(fpOf(3)) }, [n.lb]);
  await tick(20);
  assert.equal(m.ca.sent.length, 1);
});

test('a code must carry the fingerprint it was announced with', async () => {
  const [X, M] = [member(1), member(2)];
  const { la } = wire(X, M);
  let sessions = 0;
  const connect = fakeConnect(2);
  const Y = member(5, { connect: () => { sessions++; return connect(); } });
  wire(X, Y);
  await tick(20);
  sessions = 0;
  X.send({ type: 'signal', to: Y.id, from: toHex(fpOf(8)), id: 'x', code: codeToText(code(9, 'offer')) }, X.links.filter(l => l !== la));
  await tick(20);
  assert.equal(sessions, 0);
});

test('saying goodbye is not undone by those who have not heard yet', async () => {
  const [X, M, N] = [1, 2, 3].map(i => member(i));
  wire(X, M);
  wire(X, N);
  await tick(40);
  N.leave();
  await tick(60);
  assert.deepEqual([linkedTo(X), linkedTo(M)], [[2], [1]]);
});

test('leaving one of them, and staying with the others', async () => {
  const [X, M, N] = [1, 2, 3].map(i => member(i));
  wire(X, M);
  wire(X, N);
  await tick(40);
  const gone = [];
  M.addEventListener('leave', e => gone.push([e.detail.link.fp[0], e.detail.bye]));
  X.drop(X.links.find(l => l.fp[0] === 2));
  await tick(5000);          // neither of them is called back, though both hear of the other through N
  assert.deepEqual([linkedTo(X), linkedTo(M), linkedTo(N), gone], [[3], [3], [1, 2], [[1, true]]]);
  wire(X, M);                // until one scans the other again
  await tick(20);
  assert.deepEqual([linkedTo(X), linkedTo(M)], [[2, 3], [1, 3]]);
});

test('those that can\'t be introduced are left out, and so are those we want nothing to do with', async () => {
  const [X, M] = [member(1), member(2, { without: [toHex(fpOf(3))] })];
  let calls = 0;
  const N = member(3, { connect: () => { calls++; return fakeConnect(3)(); } }), old = member(4, { enabled: false });
  wire(X, M);
  wire(X, N);
  const { la } = wire(X, old);
  X.describe(la, { joins: false });
  await tick(60);
  assert.deepEqual([linkedTo(X), linkedTo(M), linkedTo(N)], [[2, 3, 4], [1], [1]]);
  assert.equal(calls, 1, 'it tried, was refused, and waits');
});

test('a group has a limit, and rubbish does not upset it', async () => {
  const X = member(1, { connect: null });
  for (let i = 2; i <= MAX_MEMBERS; i++) wire(X, member(i, { connect: null }));
  assert.equal(X.full, true);
  const [A, B] = [member(1), member(2)];
  const { lb } = wire(A, B);
  for (const msg of [{ type: 'members' }, { type: 'members', members: [null, 3, { fp: 'x' }, { fp: A.id }] }, { type: 'signal' }, { type: 'signal', to: A.id, from: B.id, id: 'x', code: 'nonsense' }]) B.send(msg, [lb]);
  await tick(20);
  assert.deepEqual([A.size, B.size], [1, 1]);
});

test('hub abilities count only from a device whose own code we used', () => {
  assert.deepEqual(believe(['invite', 'store', 'reachable', 'nonsense', 'invite'], false), ['invite']);
  assert.deepEqual(believe(['invite', 'store', 'reachable', 'nonsense'], true), ['invite', 'store', 'reachable']);
  assert.deepEqual(believe('store', true), []);
  assert.deepEqual(believe(['constructor', 'toString'], true), []);
});

test('a hub is joined with its own code, by everyone who hears of it', async () => {
  const [X, M] = [member(1), member(2)];
  const hub = member(9, { connect: null });
  const started = [];
  const M2 = member(3, { connect: () => Object.assign(new EventTarget(), { close() {}, async start(c) { started.push(toHex(decode(c).fp)); return { result: 'answered' }; } }) });
  const { la } = wire(X, hub, { a: { byCode: true }, shy: true });
  await tick(20);
  assert.deepEqual(X.hub, null);
  X.describe(la, { name: 'Hub', hub: true, code: textToCode(codeToText(code(9, 'offer'))) });
  wire(X, M2);
  await tick(20);
  assert.deepEqual(started, [hub.id]);
  assert.equal(X.hub, la);
  assert.equal(M.hub, null);
});
