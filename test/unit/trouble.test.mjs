import { test } from 'node:test';
import assert from 'node:assert/strict';
import { diagnose, traffic } from '../../src/net/trouble.js';

const seen = (sent, answered = 0, heard = 0, counted = true) => ({ pairs: 1, counted, sent, answered, heard });
const why = o => diagnose({ ours: ['192.168.1.20'], theirs: ['192.168.1.31'], seen: seen(30), permission: 'prompt', ...o }).kind;

test('trouble: tells a browser that blocks from a network that does', () => {
  assert.equal(why({}), 'apart');
  assert.equal(why({ seen: seen(0) }), 'blocked');
  assert.equal(why({ permission: 'denied' }), 'blocked');
  assert.equal(why({ seen: seen(0), permission: null }), 'apart', 'no such permission in this browser');
  assert.equal(why({ seen: seen(0, 0, 0, false) }), 'apart', 'this browser doesn\'t count');
});

test('trouble: different networks, unless they share one of several', () => {
  assert.equal(why({ theirs: ['10.0.0.5'] }), 'networks');
  assert.equal(why({ ours: ['10.44.1.2', '192.168.1.20'], theirs: ['10.91.7.2', '192.168.1.31'] }), 'apart');
  assert.equal(why({ theirs: ['0a1b.local'] }), 'apart', 'a hidden address says nothing');
});

test('trouble: no claims about the network once something got through, or without numbers', () => {
  assert.equal(why({ seen: seen(30, 1) }), 'unknown');
  assert.equal(why({ seen: seen(30, 0, 4), theirs: ['10.0.0.5'] }), 'unknown');
  assert.equal(why({ seen: null }), 'unknown');
});

test('trouble: adds up the traffic of all paths', () => {
  const stats = new Map([['a', { type: 'candidate-pair', requestsSent: 3, responsesReceived: 1 }], ['b', { type: 'candidate-pair', requestsSent: 2, requestsReceived: 4 }], ['c', { type: 'transport' }]]);
  assert.deepEqual(traffic(stats), { pairs: 2, counted: true, sent: 5, answered: 1, heard: 4 });
});
