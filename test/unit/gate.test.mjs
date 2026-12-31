// The app runs over private connections, and over one through a relay only if someone on both sides says so. And only once nobody has to
// make sure any more who the other one is.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Gate } from '../../src/access/gate.js';

/** Two devices and what they send each other, which arrives when `rest()` has come back. */
function two({ relayed = null, asks = [true, true], yes = [new Set(), new Set()], as = ['member', 'member'] } = {}) {
  const all = [0, 1].map(i => {
    const group = Object.assign(new EventTarget(), { links: [], sent: [], send(msg) { this.sent.push(msg); queueMicrotask(() => { const { gate, link } = all[1 - i]; if (link.gate) gate[msg.type === 'door' ? 'receiveDoor' : 'receive'](link, msg); }); }, setApart(link, is) { link.apart = is; } });
    const ways = new EventTarget(), gate = new Gate({ group, ways, yes: yes[i], ours: new Uint8Array(32).fill(i) }), link = { id: 'ab'[1 - i], fp: new Uint8Array(32).fill(1 - i), known: false, way: { relayed } }, events = [];
    for (const type of ['open', 'shut', 'change', 'door']) gate.addEventListener(type, ({ detail }) => { assert.equal(detail.link, link); events.push(type); });
    return {
      group, gate, link, events,
      tell(type) { group.dispatchEvent(new CustomEvent(type, { detail: { link } })); },
      join() { group.links = [link]; gate.admit(link, as[i]); link.known = true; link.asks = asks[1 - i]; this.tell('state'); },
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

test('gate: someone who has to wait at the door gets in by the number, and until then nobody uses anything', async () => {
  const all = two({ relayed: false, as: ['ask', 'member'] }), [a, b] = all;
  assert.equal(a.group.sent[0].type, 'door', 'that comes before anything else');
  await rest();
  assert.deepEqual([open(all), a.gate.shut, b.gate.shut, a.link.apart, b.link.apart], [[0, 0], [a.link], [b.link], true, true]);
  assert.deepEqual([a.gate.holds(a.link, 1), b.gate.holds(b.link, 1)], [true, true]);
  const { asks } = a.link.gate, { shows } = b.link.gate;
  assert.match(shows.number, /^\d{4}$/);
  assert.deepEqual([asks.number, a.link.gate.as, a.events.at(-1), b.events.at(-1)], [shows.number, null, 'door', 'door']);
  assert.ok(asks.enter(shows.number));
  asks.letIn('member');
  assert.deepEqual([open(all), a.link.gate.as, a.link.apart], [[1, 0], 'member', false]);
  await rest();
  assert.deepEqual([open(all), b.link.apart, b.events.at(-1)], [[1, 1], false, 'open']);
  assert.deepEqual([a.gate.release(a.link), a.gate.shut.length], [[1], 0]);
});

test('gate: turned away, it stays shut', async () => {
  const all = two({ relayed: false, as: ['ask', 'member'] }), [a, b] = all;
  await rest();
  a.link.gate.asks.turnAway('no');
  await rest();
  assert.deepEqual([open(all), b.link.gate.shows.outcome, b.link.gate.shows.why], [[0, 0], false, 'no']);
  // Some don't even ask.
  const [c, d] = two({ relayed: false });
  d.gate.receiveDoor(d.link, { type: 'door', in: false, why: 'closed' });
  assert.deepEqual([d.link.gate.shows.why, open([c, d])[1]], ['closed', 0]);
});

test('gate: if each wants to be sure about the other one, it takes both numbers', async () => {
  const all = two({ relayed: false, as: ['ask', 'ask'] });
  await rest();
  const numbers = all.map(d => d.link.gate.asks.number);
  assert.deepEqual(all.map(d => d.link.gate.shows.number), [numbers[1], numbers[0]]);
  all[0].link.gate.asks.letIn('member');
  await rest();
  assert.deepEqual(open(all), [0, 0]);
  all[1].link.gate.asks.letIn('member');
  await rest();
  assert.deepEqual(open(all), [1, 1]);
});

test('gate: in, but not private: the second question comes after the first', async () => {
  const all = two({ relayed: true, as: ['ask', 'member'] });
  await rest();
  all[0].link.gate.asks.letIn('guest');
  await rest();
  assert.deepEqual([open(all), all.map(d => d.gate.shut.length), all[0].link.gate.as], [[0, 0], [1, 1], 'guest']);
  for (const d of all) d.gate.use(d.link);
  await rest();
  assert.deepEqual(open(all), [1, 1]);
});

test('gate: guests are apart from each other, if the policy wants that', () => {
  const setup = (as, options) => {
    const group = Object.assign(new EventTarget(), { links: [], send() {}, setApart(link, is) { link.apart = is; } }), link = { id: 'b', fp: new Uint8Array(32), way: { relayed: false }, known: true };
    const gate = new Gate({ group, ways: new EventTarget(), ours: new Uint8Array(32) });
    group.links = [link];
    gate.admit(link, as, options);
    return link;
  };
  assert.deepEqual([setup('guest', { apart: true }), setup('guest'), setup('member', { apart: true })].map(l => [l.gate.open, l.apart]), [[true, true], [true, false], [true, false]]);
  // Whoever waits is on their own in any case, and what comes of it decides.
  const waits = setup('wait', { apart: true });
  assert.deepEqual([waits.gate.open, waits.apart, waits.gate.as], [false, true, null]);
  waits.gate.asks.letIn('member');
  assert.deepEqual([waits.gate.open, waits.apart, waits.gate.as], [true, false, 'member']);
});
