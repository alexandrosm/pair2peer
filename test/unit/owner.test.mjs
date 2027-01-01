// The owner of a hub: what the hub says about it, and what a phone makes of that.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ownerOf } from '../../src/access/owner.js';
import { cleanName } from '../../src/group/group.js';
import { People } from '../../hub/people.mjs';

test('the first one that gets in owns the hub, and may share that, but there is always one', async t => {
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'owner-'));
  t.after(() => fs.rmSync(state, { recursive: true }));
  const people = new People(state), [a, b, c] = ['a1', 'b2', 'c3'].map(x => x.repeat(32)), owners = () => people.owners.map(p => p.name).sort();
  assert.deepEqual(owners(), []);
  for (const [id, name] of [[a, 'A'], [b, 'B'], [c, 'C'], [b, 'B']]) { people.remember(id, { name }); await new Promise(r => setTimeout(r, 3)); }
  assert.deepEqual(owners(), ['A'], 'whoever has been here last makes no difference');
  people.setOwner(b);
  assert.deepEqual(owners(), ['A', 'B']);
  people.remember(a, { name: 'A 2' });
  assert.deepEqual(owners(), ['A 2', 'B'], 'and that stays so');
  people.setOwner(a, false);
  assert.deepEqual(owners(), ['B']);
  people.setOwner(b, false);
  assert.deepEqual(owners(), ['B'], 'somebody has to be');
  people.throwOut(b);
  assert.deepEqual([owners(), people.known(b)], [['A 2'], 'no'], 'then it is the one that has been in the longest');
  assert.deepEqual([people.find('B').length, people.find('B', true).length], [0, 1]);
  people.takeBack(a);
  people.takeBack(b);
  assert.deepEqual([people.known(a), people.known(b)], ['member', null], 'a stranger again, and the others stay what they are');
  people.throwOut('d4'.repeat(32), 'Guest');
  assert.deepEqual([people.known('d4'.repeat(32)), people.find('Guest', true).length, owners()], ['no', 1, ['A 2']], 'one that was never in the list');
});

test('a phone believes only what makes sense of what a hub says about that', () => {
  const said = [], say = wish => said.push(wish), us = 'a1'.repeat(32);
  for (const nothing of [null, undefined, 'yes', 3]) assert.equal(ownerOf(nothing, us, say), null);
  const its = ownerOf({
    policy: 'home', about: 'Whoever has the code is in.', policies: { home: 'Whoever has the code is in.', later: 7 },
    people: [{ id: us, name: 'Zoë’s <b>Pixel</b>', since: '2027-01-01T10:00:00.000Z', seen: 'never', by: 'code', own: true, here: true }, { id: 7 }, null, { id: 'x', name: 'Y', by: 'Zoë', out: true }],
  }, us, say);
  assert.deepEqual([its.policy, its.policies], ['home', [{ name: 'home', about: 'Whoever has the code is in.' }, { name: 'later', about: '' }]]);
  assert.deepEqual(its.people, [
    { id: us, name: 'Zoës bPixelb', since: new Date('2027-01-01T10:00:00.000Z'), seen: null, by: null, own: true, here: true, guest: false, out: false, us: true },
    { id: 'x', name: 'Y', since: null, seen: null, by: 'Zoë', own: false, here: false, guest: false, out: true, us: false },
  ]);
  its.setPolicy('party'); its.rename(' Küche '); its.throwOut('x'); its.takeBack('x'); its.share('x'); its.share('x', false);
  assert.deepEqual(said, [{ policy: 'party' }, { name: 'Küche' }, { out: 'x' }, { back: 'x' }, { own: 'x', yes: true }, { own: 'x', yes: false }]);
  assert.equal(ownerOf({ policy: null, about: 'Your own: with the code guest, without it no.', policies: {} }, us, say).policy, null, 'one of somebody\'s own');
});

test('names in any language', () => {
  assert.deepEqual(['Küche', 'Кухня', '台所', 'मेरा फ़ोन', 'Zoë\u202e\n<i>', '👍', '', null].map(cleanName), ['Küche', 'Кухня', '台所', 'मेरा फ़ोन', 'Zoëi', 'Device', 'Device', 'Device']);
  assert.equal(cleanName('𝒳'.repeat(50)), '𝒳'.repeat(30), 'no half letters');
});
