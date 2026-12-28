// Letters through servers that pass them on: real connections to stand-ins on this computer (lab/mail/server.mjs).
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { startMail } from '../../lab/mail/server.mjs';
import { Mail, SERVERS, boxOf, packet, seal, toEvent, unpack, unseal } from '../../src/net/mail.js';

const SECRET = 'abcdefghijklmnopqrstuvwx';
const open = [];
afterEach(async () => { await Promise.all(open.splice(0).map(x => x.close())); });
const start = async () => { const s = await startMail(); open.push(s); return s; };
const mailOver = (servers, options) => { const m = new Mail({ servers, ...options }); open.push(m); return m; };
const until = async (fn, ms = 5000) => { for (const t = Date.now(); Date.now() - t < ms; await new Promise(r => setTimeout(r, 5))) { const x = await fn(); if (x) return x; } throw new Error(`not within ${ms} ms: ${fn}`); };
const boxIn = (mail, secret = SECRET, greeting = null) => { const got = []; return Object.assign(mail.open(secret, { greeting, onLetter: l => got.push(l) }), { got }); };

test('what a letter says is only for those with the secret, and so is where it goes', async () => {
  const [a, b, other] = await Promise.all([boxOf(SECRET), boxOf(SECRET), boxOf(`${SECRET}y`)]);
  assert.match(a.topic, /^[0-9a-f]{32}$/);
  assert.equal(a.topic, b.topic);
  assert.notEqual(a.topic, other.topic);
  const text = await seal(a.key, { type: 'hi', name: 'Zoë' });
  assert.deepEqual(await unseal(b.key, text), { type: 'hi', name: 'Zoë' });
  assert.equal(await unseal(other.key, text), null);
  assert.equal(await unseal(b.key, `${text.slice(0, 20)}${text[20] === 'A' ? 'B' : 'A'}${text.slice(21)}`), null, 'changed on the way');
  assert.notEqual(await seal(a.key, { x: 1 }), await seal(a.key, { x: 1 }));
  for (const nonsense of ['', 'x', '%%%', 'AAAA']) assert.equal(await unseal(b.key, nonsense), null);
});

test('MQTT packets of any length, whole or in pieces', () => {
  for (const n of [0, 1, 127, 128, 16383, 16384, 70000]) {
    const body = Uint8Array.from({ length: n }, (_, i) => i), bytes = packet(0x30, body);
    const { type, body: back, rest } = unpack(Uint8Array.of(...bytes, 9, 9));
    assert.deepEqual([type, back.length, [...rest]], [3, n, [9, 9]]);
    assert.deepEqual([...back], [...body]);
    for (const part of [1, 2, bytes.length - 1]) if (part < bytes.length) assert.equal(unpack(bytes.subarray(0, part)), null);
  }
});

test('Nostr events are dated a little ahead, so that a clock may be wrong', async () => {
  const { topic } = await boxOf(SECRET), event = await toEvent(topic, 'text');
  const ahead = event.created_at - Date.now() / 1000;
  assert.ok(ahead > 250 && ahead < 310, `${ahead}`);
  assert.ok(event.kind >= 20000 && event.kind < 30000);
  assert.deepEqual(event.tags, [['x', topic]]);
});

test('letters get there once, whatever number of servers they go through, and only to those who know the secret', async () => {
  const [one, two] = [await start(), await start()], servers = [one.url('nostr'), one.url('mqtt'), two.url('nostr'), two.url('mqtt')];
  const [a, b, c] = [1, 2, 3].map(() => mailOver(servers)), [boxA, boxB, boxC, stranger] = [boxIn(a), boxIn(b), boxIn(c), boxIn(c, 'another secret')];
  await Promise.all([boxA, boxB, boxC].map(box => box.send({ type: 'x' })));      // until everyone's lines are up
  await until(async () => { await boxA.send({ type: 'ping' }); return [boxB, boxC].every(box => box.got.some(l => l.type === 'ping')) && a.through.length === 4; });
  await boxA.send({ type: 'hi', n: 1 });
  await boxB.send({ type: 'for A', to: boxA.me });
  const [atA, atB, atC] = [boxA, boxB, boxC].map(box => () => box.got.filter(l => !['x', 'ping'].includes(l.type)));
  await until(() => atA().length && atB().length && atC().length);
  await new Promise(r => setTimeout(r, 200));
  assert.deepEqual(atB(), [{ type: 'hi', n: 1, from: boxA.me }]);
  assert.deepEqual(atC(), [{ type: 'hi', n: 1, from: boxA.me }], 'and not what is for A');
  assert.deepEqual(atA(), [{ type: 'for A', to: boxA.me, from: boxB.me }]);
  assert.deepEqual(stranger.got, []);
  assert.equal(one.refused ?? two.refused, undefined);
  // All that a server sees:
  for (const { topic, text } of [...one.letters, ...two.letters]) { assert.match(topic, /^[0-9a-f]{32}$/); assert.match(text, /^[A-Za-z0-9+/=]+$/); assert.ok(!Buffer.from(text, 'base64').toString('latin1').includes('type')); }
});

test('a greeting reaches those who are there already and those who come later say theirs', async () => {
  const server = await start(), servers = [server.url('nostr'), server.url('mqtt')];
  const a = mailOver(servers), boxA = boxIn(a, SECRET, () => ({ type: 'here' }));
  await until(() => a.up && a.through.length === 2);
  const b = mailOver(servers), boxB = boxIn(b, SECRET, () => ({ type: 'hi' }));
  await until(() => boxA.got.length);
  assert.equal(boxA.got[0].type, 'hi');
  await new Promise(r => setTimeout(r, 300));
  assert.equal(boxA.got.length, 1, 'once, although it went over each line as it came up');
  boxA.greet();
  await until(() => boxB.got.filter(l => l.type === 'here').length);
});

test('a server that is gone, or keeps letters for itself, is replaced by the next in the list', async () => {
  const [dead, deaf, good, spare] = [await start(), await start(), await start(), await start()];
  dead.dead = true;
  deaf.deaf = true;
  const a = mailOver([dead.url('nostr'), deaf.url('mqtt'), good.url('mqtt'), spare.url('nostr')], { lines: 2 }), changes = [];
  a.addEventListener('change', () => changes.push(a.up));
  const box = boxIn(a, SECRET, () => ({ type: 'here' }));
  await until(() => a.through.length === 2, 9000);
  assert.deepEqual(a.through.toSorted(), [good.url('mqtt'), spare.url('nostr')].toSorted());
  assert.deepEqual(changes, [true]);
  // One of them hangs up: it's called again at once.
  await new Promise(r => setTimeout(r, 200));
  good.dead = true;
  await until(() => a.through.length === 1);
  good.dead = false;
  const b = mailOver([good.url('mqtt'), spare.url('nostr')]), boxB = boxIn(b);
  await until(async () => { await box.send({ type: 'still' }); return boxB.got.length; }, 9000);
  box.close();
  boxB.close();
});

test('a phone that was asleep calls again at once, as its lines may be dead', async () => {
  const server = await start(), servers = [server.url('nostr'), server.url('mqtt')];
  const [a, b] = [mailOver(servers), mailOver(servers)], [boxA, boxB] = [boxIn(a, SECRET, () => ({ type: 'here' })), boxIn(b)];
  await until(() => a.through.length === 2 && boxB.got.length);
  server.forget();
  await boxB.send({ type: 'lost' });
  const since = performance.now();
  a.wake();
  b.wake();
  await until(async () => { await boxB.send({ type: 'again' }); return boxA.got.some(l => l.type === 'again'); });
  assert.ok(performance.now() - since < 2500, `${performance.now() - since} ms`);
  assert.ok(!boxA.got.some(l => l.type === 'lost'));
});

test('without any server it says so soon, and again when one is back', async () => {
  const server = await start();
  server.dead = true;
  const a = mailOver([server.url('nostr'), server.url('mqtt')]), changes = [];
  a.addEventListener('change', () => changes.push([a.up, a.gaveUp]));
  boxIn(a, SECRET, () => ({ type: 'here' }));
  assert.equal(a.gaveUp, false);
  await until(() => a.gaveUp, 1000);
  server.dead = false;
  await until(() => a.up);                 // tried again by itself
  assert.deepEqual(changes, [[false, true], [true, false]]);
});

test('nobody is called before there is something to write, nor when there is no box any more', async () => {
  const server = await start(), a = mailOver([server.url('nostr')]);
  await new Promise(r => setTimeout(r, 100));
  assert.equal(server.clients, 0);
  const box = boxIn(a, SECRET, () => ({ type: 'here' }));
  await until(() => a.up);
  assert.equal(server.clients, 1);
  box.close();
  a.close();
  await until(() => server.clients === 0);
  assert.equal(a.up, false);
});

test('the list: both kinds among the first four, and each only once', () => {
  assert.equal(new Set(SERVERS).size, SERVERS.length);
  const isMqtt = SERVERS.slice(0, 4).map(url => url.endsWith('/mqtt'));
  assert.ok(isMqtt.includes(true) && isMqtt.includes(false));
  for (const url of SERVERS) assert.equal(new URL(url).protocol, 'wss:');
});
