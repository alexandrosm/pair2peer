import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadFlags, saveFlags, describeFlags, EXPERIMENTS } from '../../src/flags.js';

const memory = () => {
  const m = new Map();
  return { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)) };
};
const names = set => [...set];

test('flags: off by default; a ?flags= link replaces the set and is remembered; none clears it', () => {
  const s = memory();
  assert.deepEqual(names(loadFlags({ search: '', storage: s })), []);
  assert.deepEqual(names(loadFlags({ search: '?flags=one-scan,no-such-flag', storage: s })), ['one-scan']);
  assert.deepEqual(names(loadFlags({ search: '?debug', storage: s })), ['one-scan'], 'remembered');
  assert.deepEqual(names(loadFlags({ search: '?flags=none', storage: s })), []);
  assert.deepEqual(names(loadFlags({ search: '?test', storage: s })), []);
  saveFlags(new Set(['one-scan', 'no-such-flag']), s);
  assert.deepEqual(names(loadFlags({ search: '', storage: s })), ['one-scan'], 'unknown names are dropped');
  assert.equal(describeFlags(new Set(['one-scan'])), EXPERIMENTS['one-scan'].label);
});

test('flags: broken or missing storage means no flags, never an exception', () => {
  const broken = { getItem: () => '{oops', setItem() { throw new Error('quota'); } };
  assert.deepEqual(names(loadFlags({ search: '', storage: broken })), []);
  assert.deepEqual(names(loadFlags({ search: '?flags=one-scan', storage: broken })), ['one-scan'], 'still on for this visit');
  assert.deepEqual(names(loadFlags({ search: '', storage: undefined })), []);
  assert.deepEqual(names(loadFlags({ search: '', storage: { getItem: () => '"one-scan"', setItem() {} } })), [], 'not an array');
});
