// A link that has been opened twice (src/pairing/tabs.js): the second tab steps back, and only that one.
import test from 'node:test';
import assert from 'node:assert/strict';
import { answerTabs, openElsewhere } from '../../src/pairing/tabs.js';

const code = Uint8Array.of(1, 2, 3), sleep = ms => new Promise(r => setTimeout(r, ms));

test('tabs: whoever has the code already says so, and nobody else', async () => {
  const end = answerTabs('demo', offer => offer.join() === code.join());
  assert.equal(await openElsewhere('demo', code, 300), true);
  assert.equal(await openElsewhere('demo', Uint8Array.of(9), 100), false, 'another code');
  assert.equal(await openElsewhere('chess', code, 100), false, 'another app');
  end();
  assert.equal(await openElsewhere('demo', code, 100), false, 'that one is gone');
});

test('tabs: one that is still asking doesn\'t take its own answer to another one for news about itself', async () => {
  // Tapped twice within a second or two. The first one asks, and nobody is there yet.
  const first = openElsewhere('demo', code, 600);
  await sleep(100);
  const end = answerTabs('demo', () => true);
  assert.equal(await openElsewhere('demo', code, 300), true, 'the second one steps back');
  assert.equal(await first, false, 'the first one stays');
  end();
});
