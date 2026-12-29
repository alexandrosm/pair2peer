// The app runs over private connections, and over one through a relay only if someone on both sides says so.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Gate } from '../../src/group/gate.js';

/** Two devices and what they send each other, which arrives when `rest()` has come back. */
function two({ relayed = null, asks = [true, true], yes = [new Set(), new Set()] } = {}) {
  const all = [0, 1].map(i => {
    const group = Object.assign(new EventTarget(), { links: [], sent: [], send(msg) { this.sent.push(msg); queueMicrotask(() => { if (all[1 - i].link.gate) all[1 - i].gate.receive(all[1 - i].link, msg); }); } });
    const ways = new EventTarget(), gate = new Gate({ group, ways, yes: yes[i] }), link = { id: 'ab'[1 - i], known: false, way: { relayed } }, events = [];
    for (const type of ['open', 'shut', 'change']) gate.addEventListener(type, ({ detail }) => { assert.equal(detail.link, link); events.push(type); });
    return {
      group, gate, link, events,
      tell(type) { group.dispatchEvent(new CustomEvent(type, { detail: { link } })); },
      join() { group.links = [link]; this.tell('join'); link.known = true; link.asks = asks[1 - i]; this.tell('state'); },
      set relayed(is) { link.way.relayed = is; ways.dispatchEvent(new CustomEvent('change', { detail: { link } })); },
    };
  });
  for (const d of all) d.join();
  return all;
}
const rest = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };
const open = all => all.map(d => d.gate.open.length);

test('gate: open at once where they are connected directly, and nobody is asked anything', async () => {
  const all = two({ relayed: false });
  assert.deepEqual(open(all), [1, 1]);
  await rest();
  assert.deepEqual(all.map(d => [d.events, d.group.sent, d.gate.shut.length]), [[['open'], [], 0], [['open'], [], 0]]);
});

test('gate: closed as long as nobody knows', () => {
  const all = two();
  assert.deepEqual([open(all), all.map(d => d.gate.shut.length)], [[0, 0], [0, 0]], 'nor is it one with only a relay');
  all[0].relayed = false;
  assert.deepEqual(open(all), [1, 0]);
});

test('gate: through a relay it takes a yes on both', async () => {
  const [a, b] = two({ relayed: true });
  await rest();
  assert.deepEqual([open([a, b]), a.gate.shut, a.group.sent], [[0, 0], [a.link], []]);
  a.gate.use(a.link);
  await rest();
  assert.deepEqual([open([a, b]), Gate.waits(a.link), Gate.waits(b.link), b.link.gate.theirs, b.events], [[0, 0], true, false, true, ['change']]);
  b.gate.use(b.link);
  assert.deepEqual(open([a, b]), [0, 1], 'whoever comes second knows at once');
  await rest();
  assert.deepEqual([open([a, b]), Gate.waits(a.link), a.events.at(-1)], [[1, 1], false, 'open']);
  // Someone takes it back.
  b.gate.use(b.link, false);
  await rest();
  assert.deepEqual([open([a, b]), a.events.at(-1), b.events.at(-1)], [[0, 0], 'shut', 'shut']);
  b.gate.use(b.link);
  await rest();
  assert.deepEqual(open([a, b]), [1, 1], 'the other one still wants to');
});

test('gate: a direct way opens it, and if it is lost, both are asked again', async () => {
  const yes = [new Set(), new Set()], [a, b] = two({ relayed: true, yes });
  for (const d of [a, b]) d.gate.use(d.link);
  await rest();
  for (const d of [a, b]) d.relayed = false;
  await rest();
  assert.deepEqual([open([a, b]), [a, b].map(d => d.events.filter(e => e !== 'change'))], [[1, 1], [['open'], ['open']]], 'it was open, and stays open');
  assert.deepEqual(yes.map(y => y.size), [0, 0]);
  for (const d of [a, b]) d.relayed = true;
  await rest();
  assert.deepEqual(open([a, b]), [0, 0]);
  a.gate.use(a.link);
  await rest();
  assert.deepEqual(open([a, b]), [0, 0]);
  // Only one of them has seen that it was direct for a moment. The other one's yes still counts there.
  const [c, d] = two({ relayed: true });
  for (const x of [c, d]) x.gate.use(x.link);
  await rest();
  c.relayed = false;
  await rest();
  assert.deepEqual(open([c, d]), [1, 0]);
  c.relayed = true;
  c.gate.use(c.link);
  await rest();
  assert.deepEqual(open([c, d]), [1, 1]);
});

test('gate: someone who has said yes is not asked again when the connection was lost', async () => {
  const yes = [new Set(['b']), new Set(['a'])], all = two({ relayed: true, yes });
  await rest();
  assert.deepEqual(open(all), [1, 1]);
});

test('gate: an older version or a hub asks nobody, but this device still does', async () => {
  const [a] = two({ relayed: true, asks: [true, false] });
  await rest();
  assert.deepEqual(open([a]), [0]);
  a.gate.use(a.link);
  assert.deepEqual(open([a]), [1]);
});

test('gate: what comes for the app before it opens waits, in order', async () => {
  const [a, b] = two({ relayed: true });
  assert.equal(a.gate.holds(a.link, 1), true);
  for (let i = 2; i < 500; i++) a.gate.holds(a.link, i);
  for (const d of [a, b]) d.gate.use(d.link);
  await rest();
  assert.equal(a.gate.holds(a.link, 'later'), false);
  const waited = a.gate.release(a.link);
  assert.deepEqual([waited.slice(0, 3), waited.length, a.gate.release(a.link)], [[1, 2, 3], 200, []]);
});

test('gate: a device that has left counts no more', () => {
  const [a] = two({ relayed: false });
  a.group.links = [];
  a.relayed = true;
  assert.deepEqual([a.gate.open, a.gate.shut, a.events], [[], [], ['open']]);
});
