// The package for other apps (docs/package.md): what it says about itself is so, and it has words for everything.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { LIB } from '../../scripts/build-config.mjs';
import { AtDoor } from '../../src/access/at-door.js';
import { Device } from '../../src/device.js';
import * as main from '../../src/pair2peer.js';
import { wordsFor } from '../../src/words.js';

const read = file => fs.readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8');
const types = read('src/types/pair2peer.d.ts');
/** The members of a class or an interface in the types. */
const listed = name => {
  const body = new RegExp(`export (?:class|interface) ${name}\\b[^{]*\\{\\n([\\s\\S]*?)\\n\\}`).exec(types)[1].replace(/\/\*[\s\S]*?\*\//g, '');
  return [...new Set([...body.matchAll(/^ {2}(?:readonly )?(\w+)\??(?:<[^>]*>)?[(:]/gm)].map(([, member]) => member))].filter(member => member !== 'constructor');
};
const has = (what, member) => { for (let it = what.prototype; it; it = Object.getPrototypeOf(it)) if (Object.hasOwn(it, member)) return true; return false; };

test('package: all that the types promise is there, and nothing else is without a word about it', () => {
  // These are for tests and for the demo.
  const INSIDE = ['phase', 'session', 'group', 'ways', 'gate', 'letters', 'names', 'patience', 'sendEarly'];
  const promised = listed('Pair2Peer');
  assert.deepEqual(promised.filter(member => !has(main.Pair2Peer, member)), []);
  assert.deepEqual(Object.getOwnPropertyNames(main.Pair2Peer.prototype).filter(member => !['constructor', ...INSIDE, ...promised].includes(member)), []);
  assert.deepEqual(listed('Door').filter(member => !has(AtDoor, member) && !['key', 'device', 'hub'].includes(member)), []);
  // A device gets the rest from its group and from what it says itself.
  assert.deepEqual(listed('Device').filter(member => !has(Device, member)).sort(), ['about', 'check', 'guest', 'hub', 'id', 'manage', 'name', 'pc', 'version', 'via']);
  assert.deepEqual([...types.matchAll(/^export (?:const|class) (\w+)/gm)].map(([, name]) => name).filter(name => name !== 'Device').sort(), Object.keys(main).sort());
});

test('package: every event that it knows is in the types, and the other way round', () => {
  const emitted = [...read('src/pair2peer.js').matchAll(/this\.emit\('([\w-]+)'/g)].map(([, type]) => type);
  assert.deepEqual([...new Set(emitted)].filter(type => type !== 'phase').sort(), listed('Events').sort());
});

test('package: its files are those that can be imported', () => {
  const { exports, files } = JSON.parse(read('package.json'));
  assert.deepEqual(Object.values(exports).map(e => [e.types, e.default]), Object.keys(LIB).map(name => [`./lib/${name}.d.ts`, `./lib/${name}.js`]));
  assert.deepEqual(Object.keys(exports), Object.keys(LIB).map(name => (name === 'pair2peer' ? '.' : `./${name}`)));
  assert.ok(files.includes('lib'));
});

test('package: it can be made without a page around it, as when a server draws one, and does nothing before start()', () => {
  const p = new main.Pair2Peer({ app: 'Chess', name: 'Kitchen', internet: false });
  assert.deepEqual([p.app, p.name, p.state, p.code, p.devices, p.connected, p.known, p.nearby, p.doors, p.trouble, p.id, p.online, p.max], ['Chess', 'Kitchen', 'off', null, [], false, [], [], [], null, null, false, 8]);
  p.policy = 'closed';
  p.pause();
  p.stop();
  assert.equal(p.send('nobody is there'), 0);
});

test('package: without WebRTC it says that it\'s no use here, and leaves it at that', async () => {
  const p = new main.Pair2Peer({ app: 'Chess', internet: false }), happened = [];
  for (const type of ['change', 'news', 'trouble', 'preparing', 'code']) p.on(type, () => happened.push(type));
  await p.start();
  assert.deepEqual([p.state, p.code, p.trouble, happened], ['unable', null, null, ['change']]);
  p.resume();
  await p.renew();
  assert.deepEqual([await p.scan('something'), await p.scan('WIFI:S:Home;;'), p.invite(), p.state, happened], ['ignored', 'ignored', null, 'unable', ['change']]);
  p.stop();
});

test('words: for every state, everything that can happen and every reason, by the name of the app', () => {
  const say = wordsFor({ app: 'Chess' }), kinds = name => [...new RegExp(`${name}[^;]*?'([^;]+);`).exec(types)[0].matchAll(/'([\w-]+)'/g)].map(([, kind]) => kind);
  const states = kinds('export type State ='), news = kinds('kind: (?=\'here)'), troubles = kinds('readonly kind:');
  assert.deepEqual([states.length, news.length, troubles.length], [12, 14, 10]);

  const p = { doors: [], devices: [], connected: false, max: 8, single: false, phase: 'offering' };
  for (const state of states) if (state !== 'off') assert.match(say.state({ ...p, state }).text, /^[A-Z].{8,}/, state);
  assert.deepEqual(say.state({ ...p, state: 'waiting' }).text, 'Waiting for the other device. It connects as soon as Chess is open there');
  assert.deepEqual([say.state({ ...p, state: 'full', max: 2, devices: [{ name: 'Pixel 9' }], connected: true }).text, say.state({ ...p, state: 'scanned' }).tone], ['Connected to the Pixel 9', 'turn']);

  for (const kind of news) {
    const { text, tone } = say.news({ kind, minutes: 200, name: 'Pixel 9', app: 'Notes', error: new Error('oops'), result: 'invalid' });
    assert.match(text, /^[A-Z].{8,}/, kind);
    assert.ok(['info', 'turn', 'warn', 'error', 'ok'].includes(tone));
  }
  assert.equal(say.news({ kind: 'old', minutes: 200, sure: true }).text, 'That code is more than 3 hours old, so nobody answers there. Ask them for a new one.');
  // The code of a hub's own Wi-Fi: what it's for when we show it, and whose job it is when we read it.
  assert.match(say.state({ ...p, state: 'ready', connected: true, code: { wifi: 'Kitchen' } }).text, /joins the Wi-Fi “Kitchen”/);
  assert.match(say.news({ kind: 'invalid', wifi: 'Kitchen' }).text, /the Wi-Fi “Kitchen”.*camera app.*Chess comes up/);
  assert.deepEqual(['no', 'number', 'closed'].map(why => say.news({ kind: 'refused', ours: false, why, name: 'Hall' }).text),
    ['They didn\'t let this device in.', 'That was the wrong number too often. Try again.', 'The Hall lets nobody new in.']);

  for (const kind of troubles) {
    const trouble = { kind, ours: ['192.168.1.2'], theirs: ['192.168.1.3'], device: { browser: 'Samsung Internet', android: 17 }, permission: 'prompt', asked: true }, { title, text, steps, allow } = say.trouble(trouble);
    assert.match(title, /^[A-Z].{8,}/, kind);
    assert.doesNotMatch(JSON.stringify([title, text, steps, allow]), /pair2peer|Settings\. Then they/, `${kind}: that's the demo's`);
    assert.ok(steps.length || allow, `${kind}: there's something to do about it`);
  }
  assert.ok(wordsFor({ app: 'pair2peer', settings: true }).trouble({ kind: 'apart', ours: [], theirs: [], device: {} }).steps.some(step => step.includes('relay in Settings')), 'where there are any');
});

test('words: for both sides of a door', () => {
  const say = wordsFor({ app: 'Chess' });
  const door = (gate, more = {}) => new AtDoor({ id: 'x', name: 'Hall', version: '1.0', hello: { door: true }, session: { shown: { code: true, found: false } }, gate: { asks: null, shows: null, ...gate }, ...more });
  assert.deepEqual(say.door(door({ asks: { asking: true, outcome: null } })), { title: 'Hall wants to connect', no: 'Don\'t connect', text: 'It has your code, and shows a number now. Type that in to connect it.' });
  assert.deepEqual(say.door(door({ shows: { outcome: null, number: '1234', asked: null, waits: false } })), { no: null, title: 'Show them this number', text: 'Somebody types it in on the Hall, and you\'re connected.' });
  assert.equal(say.door(door({ shows: { outcome: null, number: null, asked: null, waits: true } })).title, 'Waiting to be let in');
  assert.equal(say.door(door({ shows: { outcome: null, number: '1234', asked: 0, waits: false } })).title, 'Nobody is there who could let you in to Hall');
  const hub = AtDoor.at({ name: 'Spark' }, { key: 'k', name: 'Pixel 9', enter() {}, refuse() {} });
  assert.equal(say.door(hub).title, 'Pixel 9 wants to join Spark');
  assert.deepEqual([hub.asks, hub.enter('1234'), hub.over, hub.outcome], [true, null, false, null]);
  hub.tries = 1;
  assert.equal(say.wrong(hub), 'That\'s not the number. One try left.');
  hub.over = true;
  assert.deepEqual([hub.asks, hub.over], [false, true]);
});
