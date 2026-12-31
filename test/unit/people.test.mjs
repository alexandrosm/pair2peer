// The hub's list of those who have been in, and its policy: two files that may change while it's running.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { POLICIES, policyOf } from '../../src/access/policy.js';
import { People } from '../../lab/super-hub/people.mjs';

test('people: who has been in stays known, until somebody throws them out', t => {
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'people-'));
  t.after(() => fs.rmSync(state, { recursive: true }));
  const people = new People(path.join(state, 'new')), [a, b] = ['a1'.repeat(32), 'b2'.repeat(32)];
  assert.deepEqual([people.known(a), people.list, people.policy], [null, [], 'home']);
  people.remember(a, { name: 'Pixel 9', by: 'code' });
  people.remember(b, { name: 'iPhone', by: 'Pixel 9' });
  people.remember(a, { name: 'Pixel 9 Pro', by: null });
  assert.deepEqual(people.list.map(p => [p.id, p.name, p.by]), [[a, 'Pixel 9 Pro', 'code'], [b, 'iPhone', 'Pixel 9']]);
  const other = new People(path.join(state, 'new'));        // from another program
  assert.deepEqual([other.known(a), other.known(b)], ['member', 'checked']);
  assert.deepEqual([other.find('nobody'), other.find('b2')], [[], []], 'two letters could be anyone');
  assert.deepEqual([other.find('iphone'), other.find('A1A1')].map(them => them.map(p => p.id)), [[b], [a]]);
  other.throwOut(b);
  assert.deepEqual([people.known(a), people.known(b), people.find('iPhone')], ['member', 'no', []]);
  people.remember(a, { name: 'Pixel 9 Pro', by: 'iPhone' });
  people.remember(a, { name: 'Pixel 9 Pro', by: 'code' });
  assert.equal(people.known(a), 'checked', 'somebody has made sure of it once');
  people.remember(b, { name: 'iPhone' });
  people.throwOut(a);
  assert.deepEqual([people.known(a), people.known(b)], ['no', 'no'], 'and that stays so');
  other.policy = 'party';
  assert.equal(people.policy, 'party');
  assert.throws(() => { people.policy = 'open'; }, /There are home, party, exhibit, careful, closed\./);
  // Somebody has made a mess of the files. Then it's better that nobody new gets in, and that nobody is forgotten.
  for (const mess of ['half of i', '{"policy":"partyy"}', 'null', '3', '{"policy":{"code":"member"}}']) {
    fs.writeFileSync(path.join(state, 'new', 'policy.json'), mess);
    assert.equal(policyOf(people.policy), POLICIES.closed, mess);
  }
  fs.writeFileSync(path.join(state, 'new', 'policy.json'), '{"policy":{"code":"guest","found":"no"}}');
  assert.equal(policyOf(people.policy).code, 'guest');
  fs.writeFileSync(path.join(state, 'new', 'people.json'), '{');
  assert.deepEqual([people.known(a), people.known(b)], ['no', 'no']);
});

test('the hub installs on its own: whatever it needs is in its own package.json', () => {
  const file = name => fileURLToPath(new URL(`../../${name}`, import.meta.url)), its = file('lab/super-hub/'), todo = [file('lab/super-hub/hub.mjs')], seen = new Set(todo), packages = new Set();
  for (const at of todo) {
    for (const [, name] of fs.readFileSync(at, 'utf8').matchAll(/^(?:import|export)\s(?:[^'";]*\sfrom\s+)?'([^']+)'/gm)) {
      if (name.startsWith('node:')) continue;
      if (name.startsWith('.')) {
        const next = path.resolve(path.dirname(at), name);
        if (!seen.has(next)) { seen.add(next); todo.push(next); }
      } else {
        assert.ok(at.startsWith(its), `${at} needs ${name}, and wouldn't find it there`);
        packages.add(name);
      }
    }
  }
  assert.ok(seen.size > 15, 'it has looked at all of it');
  assert.deepEqual([...packages].sort(), Object.keys(JSON.parse(fs.readFileSync(path.join(its, 'package.json'), 'utf8')).dependencies).sort());
});
