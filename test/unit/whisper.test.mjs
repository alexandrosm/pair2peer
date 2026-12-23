import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { decodeWhisper, encodeWhisper } from '../../src/pairing/whisper.js';

const rnd = n => new Uint8Array(randomBytes(n));
const secret = 'abcdefghijklmnopqrstuvwx';
const hub = rnd(32);

test('a whisper carries the reply of any browser, and fits in a username', async () => {
  for (const [ufrag, pwd] of [['Ab+/', 'abcdefghijklmnopqrstuvwx'], ['deadbeef', '0123456789abcdef0123456789abcdef']]) {
    const reply = { ufrag, pwd, fp: rnd(32), ports: [50000, 443, 1] };
    const said = await encodeWhisper(reply, secret, hub);
    assert.ok(said.length < 300);
    assert.match(said, /^p2p1\.[\w-]+$/);
    assert.deepEqual(await decodeWhisper(said, secret, hub), reply);
  }
});

test('only someone who read this hub\'s code can whisper, and nothing can be changed on the way', async () => {
  const said = await encodeWhisper({ ufrag: 'abcd', pwd: secret, fp: rnd(32), ports: [5] }, secret, hub);
  assert.equal(await decodeWhisper(said, 'another password', hub), null);
  assert.equal(await decodeWhisper(said, secret, rnd(32)), null);
  for (const at of [6, 30, said.length - 3]) assert.equal(await decodeWhisper(said.slice(0, at) + (said[at] === 'A' ? 'B' : 'A') + said.slice(at + 1), secret, hub), null);
  for (const junk of ['', 'p2p1.', 'p2p1.!!!', 'user', 'p2p1.AAAA', said.slice(0, 40)]) assert.equal(await decodeWhisper(junk, secret, hub), null);
});
