import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as flags from '../../src/flags.js';

const experiments = { 'trial': { label: 'An experiment', about: '' } };
const loadFlags = options => flags.loadFlags({ experiments, ...options });
const saveFlags = (set, storage) => flags.saveFlags(set, { storage, experiments });
const describeFlags = set => flags.describeFlags(set, experiments);
const EXPERIMENTS = experiments;

const memory = () => {
  const m = new Map();
  return { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)) };
};
const names = set => [...set];

test('flags: off by default; a ?flags= link replaces the set and is remembered; none clears it', () => {
  const s = memory();
  assert.deepEqual(names(loadFlags({ search: '', storage: s })), []);
  assert.deepEqual(names(loadFlags({ search: '?flags=trial,no-such-flag', storage: s })), ['trial']);
  assert.deepEqual(names(loadFlags({ search: '?debug', storage: s })), ['trial'], 'remembered');
  assert.deepEqual(names(loadFlags({ search: '?flags=none', storage: s })), []);
  assert.deepEqual(names(loadFlags({ search: '?test', storage: s })), []);
  saveFlags(new Set(['trial', 'no-such-flag']), s);
  assert.deepEqual(names(loadFlags({ search: '', storage: s })), ['trial'], 'unknown names are dropped');
  assert.equal(describeFlags(new Set(['trial'])), EXPERIMENTS['trial'].label);
});

test('flags: broken or missing storage means no flags, never an exception', () => {
  const broken = { getItem: () => '{oops', setItem() { throw new Error('quota'); } };
  assert.deepEqual(names(loadFlags({ search: '', storage: broken })), []);
  assert.deepEqual(names(loadFlags({ search: '?flags=trial', storage: broken })), ['trial'], 'still on for this visit');
  assert.deepEqual(names(loadFlags({ search: '', storage: undefined })), []);
  assert.deepEqual(names(loadFlags({ search: '', storage: { getItem: () => '"trial"', setItem() {} } })), [], 'not an array');
});
