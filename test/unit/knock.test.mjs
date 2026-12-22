import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomInt } from 'node:crypto';
import { encodeKnock, decodeKnock, chooseSubset, KnockReader, portToward, knockTargets, proof, proves, MESSAGE_BYTES } from '../../src/pairing/knock.js';

const rnd = n => new Uint8Array(randomBytes(n));
const b64 = b => Buffer.from(b).toString('base64').replace(/=+$/, '');
const reply = () => ({ ufrag: b64(rnd(3)), pwd: b64(rnd(18)), sha1: rnd(20) });

test('a message carries the reply, with either length of password', async () => {
  for (const pwd of [b64(rnd(18)), b64(rnd(17))]) {
    const r = { ...reply(), pwd };
    const message = await encodeKnock(r);
    assert.equal(message.length, MESSAGE_BYTES);
    const back = await decodeKnock(message);
    assert.deepEqual([back.ufrag, back.pwd, back.fpAlg, back.fp], [r.ufrag, pwd, 'sha-1', r.sha1]);
    message[5] ^= 1;
    assert.equal(await decodeKnock(message), null);
  }
  assert.equal(await encodeKnock({ ...reply(), ufrag: 'deadbeef' }), null);   // Firefox
  assert.equal(await encodeKnock({ ...reply(), sha1: null }), null);
});

// The page's own way of mapping ports to vectors isn't exported, so go through a reader.
async function knocksFor(message, count = 364, from = 32768) {
  const { createHash } = await import('node:crypto');
  const vector = port => {
    const h = n => createHash('sha256').update(Uint8Array.of(port >> 8, port & 255, n)).digest();
    return BigInt('0x' + Buffer.concat([h(0), h(1)]).subarray(0, MESSAGE_BYTES).toString('hex'));
  };
  const ports = new Set();
  while (ports.size < count) ports.add(randomInt(from, from + 14000));
  const list = [...ports];
  const chosen = chooseSubset(list.map(vector), BigInt('0x' + Buffer.from(message).toString('hex')));
  return chosen && chosen.map(i => list[i]);
}

test('the reply is heard once every knock has arrived, in any order', async () => {
  const r = reply();
  const ports = await knocksFor(await encodeKnock(r));
  const reader = new KnockReader();
  assert.equal(await reader.hear(ports.slice(0, 100)), null);
  assert.equal(await reader.hear(ports.slice(50, -1).reverse()), null);
  assert.equal((await reader.hear(ports)).pwd, r.pwd);
  assert.equal(await reader.hear(ports), null, 'nothing new');
});

test('knocks left over from an earlier attempt do not spoil the next', async () => {
  const [first, second] = [reply(), reply()];
  const reader = new KnockReader();
  const [a, b] = [await knocksFor(await encodeKnock(first)), await knocksFor(await encodeKnock(second), 364, 47000)];
  assert.equal(await reader.hear(a.slice(0, 60), 1000), null);
  const heard = await reader.hear([...a.slice(0, 60), ...b], 9000);
  assert.equal(heard.pwd, second.pwd);
});

test('too few sockets give no answer rather than a wrong one', async () => {
  assert.equal(await knocksFor(await encodeKnock(reply()), 200), null);
});

test('it knocks from the port the other phone will see', () => {
  const sdp = (...c) => c.map(([prio, addr, port]) => `a=candidate:1 1 udp ${prio} ${addr} ${port} typ host generation 0\r\n`).join('');
  assert.equal(portToward(sdp([9, '10.0.0.4', 1000], [8, '192.168.1.7', 2000]), ['192.168.1.9']), 2000);
  assert.equal(portToward(sdp([9, '192.168.1.7', 1000], [9, '192.168.1.8', 2000]), ['192.168.1.9']), 2000);   // changed networks
  assert.equal(portToward(sdp([9, '10.0.0.4', 1000]), ['192.168.1.9']), 1000);
  assert.equal(portToward(sdp([9, '10.0.0.4', 1000], [8, '172.16.0.7', 2000]), ['192.168.1.9']), null);
  assert.equal(portToward(sdp([9, 'aa.local', 1000], [8, 'bb.local', 2000]), ['192.168.1.9']), 2000);   // IPv6 ranks first
  assert.equal(portToward(sdp([9, 'fd00::1', 1000], [8, '192.168.1.7', 2000]), ['192.168.1.9']), 2000);
});

test('it only knocks at plain addresses on the network', () => {
  const host = { kind: 'host', addr: '192.168.1.9', port: 5 };
  assert.deepEqual(knockTargets({ cands: [host] }), [host]);
  assert.deepEqual(knockTargets({ cands: [host, { kind: 'srflx', addr: '1.2.3.4', port: 5 }] }), []);
  assert.deepEqual(knockTargets({ cands: [{ kind: 'host', addr: 'x.local', port: 5 }] }), []);
  assert.deepEqual(knockTargets({ cands: [] }), []);
});

test('the proof fits one code and one pair of devices', async () => {
  const [a, b, c] = [rnd(32), rnd(32), rnd(32)];
  const p = await proof('secret', a, b);
  assert.equal(await proves(p, 'secret', a, b), true);
  assert.equal(await proves(p, 'other', a, b), false);
  assert.equal(await proves(p, 'secret', a, c), false);
  assert.equal(await proves(p, 'secret', c, b), false);
  for (const junk of ['', '{}', 'null', '{"type":"knock-proof"}', '{"type":"hello"}', undefined]) assert.equal(await proves(junk, 'secret', a, b), false);
});
