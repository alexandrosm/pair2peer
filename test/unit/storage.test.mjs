// What a page keeps (src/storage.js): under the name of its app, and never with an error.
import test from 'node:test';
import assert from 'node:assert/strict';
import { nameFor, storageFor } from '../../src/storage.js';

const fake = () => { const all = {}; return { all, getItem: k => all[k] ?? null, setItem(k, v) { all[k] = v; }, removeItem(k) { delete all[k]; } }; };

test('storage: every app at the same address has its own, and the demo has what it had before there were others', () => {
  globalThis.localStorage = fake();
  globalThis.sessionStorage = fake();
  const demo = storageFor(nameFor('pair2peer')), chess = storageFor(nameFor('chess'));
  demo.good.write('invitations', [1]);
  chess.good.write('invitations', [2]);
  chess.tab.write('left', [['a', 'b']]);
  assert.deepEqual([localStorage.all, sessionStorage.all], [{ 'pair2peer.invitations': '[1]', 'pair2peer:chess.invitations': '[2]' }, { 'pair2peer:chess.left': '[["a","b"]]' }]);
  assert.deepEqual([demo.good.read('invitations'), chess.good.read('invitations'), demo.tab.read('left'), chess.tab.read('left')], [[1], [2], null, [['a', 'b']]]);
  chess.tab.write('left', null);
  assert.deepEqual(sessionStorage.all, {});
});

test('storage: a browser that keeps nothing is no reason to stop, and nonsense counts as nothing', () => {
  const { good } = storageFor('x');
  localStorage.all['x.back'] = '{oops';
  assert.equal(good.read('back'), null);
  delete globalThis.localStorage;
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, get() { throw new Error('denied'); } });
  assert.equal(good.read('back'), null);
  good.write('back', 1);
  good.write('back', null);
  delete globalThis.localStorage;
});
