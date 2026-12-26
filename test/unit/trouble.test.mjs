import { test } from 'node:test';
import assert from 'node:assert/strict';
import { aboutDevice, describeDevice, diagnose, mobileDataOn, needsNearbyDevices, sendsVia, traffic } from '../../src/net/trouble.js';

const seen = (sent, answered = 0, heard = 0, counted = true) => ({ pairs: 1, counted, sent, answered, heard });
const why = o => diagnose({ ours: ['192.168.1.20'], theirs: ['192.168.1.31'], seen: seen(30), permission: 'prompt', ...o }).kind;

test('trouble: tells a browser that blocks from a network that does', () => {
  assert.equal(why({}), 'apart');
  assert.equal(why({ seen: seen(0) }), 'blocked');
  assert.equal(why({ permission: 'denied' }), 'blocked');
  assert.equal(why({ seen: seen(0), permission: null }), 'apart', 'no such permission in this browser');
  assert.equal(why({ seen: seen(0, 0, 0, false) }), 'apart', 'this browser doesn\'t count');
});

test('trouble: Android 17 keeps browsers off the network, and nothing says so', () => {
  const chrome = { android: 17, browser: 'Chrome' };
  assert.equal(why({ device: chrome }), 'android');
  assert.equal(why({ device: chrome, permission: 'granted' }), 'android', 'that is only the browser\'s own permission');
  assert.equal(why({ device: chrome, router: true }), 'apart', 'the router answered, so it must be something else');
  assert.equal(why({ device: chrome, theirs: ['10.0.0.5'] }), 'networks');
  assert.equal(why({ device: chrome, seen: seen(30, 1) }), 'unknown');
  assert.equal(why({ device: { android: 16, browser: 'Chrome' } }), 'apart');
  assert.equal(why({ device: { android: 17, browser: 'Samsung Internet' } }), 'apart');
  assert.equal(needsNearbyDevices(null), false);
});

test('trouble: a phone on a Wi-Fi without internet sends everything over mobile data', () => {
  assert.equal(why({ via: 'cellular' }), 'mobile');
  assert.equal(why({ via: 'cellular', device: { android: 17, browser: 'Chrome' } }), 'mobile');
  assert.equal(why({ via: 'cellular', router: true }), 'apart', 'it does reach the Wi-Fi');
  assert.equal(why({ via: 'cellular', ours: ['10.44.1.2'] }), 'networks', 'not on the Wi-Fi at all');
  assert.equal(why({ via: 'cellular', seen: seen(30, 0, 4) }), 'unknown');
  assert.equal(why({ via: 'wifi' }), 'apart');
  assert.equal(sendsVia({ connection: { type: 'cellular' } }), 'cellular');
  assert.equal(sendsVia({}), null);
  assert.equal(mobileDataOn(['192.168.1.68', '21.255.18.240']), true);
  assert.equal(mobileDataOn(['192.168.1.68', 'fd00::1', '0a1b.local']), false);
});

test('trouble: finds out what it really runs on', async () => {
  const chrome = (platform, platformVersion, model, brand) => ({ userAgent: 'Mozilla/5.0 (Linux; Android 10; K) Chrome/159.0.0.0', userAgentData: { platform, getHighEntropyValues: async () => ({ platform, platformVersion, model,
    fullVersionList: [{ brand: 'Not_A Brand', version: '8.0.0.0' }, { brand: 'Chromium', version: '159.0.8154.112' }, { brand, version: '159.0.8154.112' }] }) } });
  const phone = await aboutDevice(chrome('Android', '17.0.0', 'Pixel 9', 'Google Chrome'));
  assert.deepEqual(phone, { android: 17, model: 'Pixel 9', browser: 'Chrome', version: '159.0.8154.112' });
  assert.equal(describeDevice(phone), 'Pixel 9 · Android 17 · Chrome 159.0.8154.112');
  assert.equal((await aboutDevice(chrome('Android', '17.0.0', 'SM-S931B', 'Samsung Internet'))).browser, 'Samsung Internet');
  assert.equal((await aboutDevice(chrome('Linux', '6.8.0', '', 'Google Chrome'))).android, null);
  assert.deepEqual(await aboutDevice({ userAgent: 'Mozilla/5.0 (Android 17; Mobile; rv:149.0) Gecko/149.0 Firefox/149.0' }), { android: 17, model: null, browser: 'Firefox', version: '149.0' });
  assert.equal((await aboutDevice({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1' })).browser, 'Safari');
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
