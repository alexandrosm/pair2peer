// Who gets in, whatever way they've come: the policies, the number that two devices show, and the door where someone waits.
import test from 'node:test';
import assert from 'node:assert/strict';
import { POLICIES, decide, mayLetIn, policyOf } from '../../src/access/policy.js';
import { DIGITS, newValue, numberOf, promise } from '../../src/access/number.js';
import { Door } from '../../src/access/door.js';

const { home, party, exhibit, careful, closed } = POLICIES;

test('policy: what each says about someone, from the facts alone', () => {
  const WHO = {
    'only found us': {}, 'has the code': { code: true }, 'has been in before': { known: 'member' }, 'and was checked': { known: 'checked' },
    'comes with a member': { via: true }, 'we went there': { read: true }, 'its number was typed in': { number: true }, 'was thrown out': { known: 'no', code: true, via: true, read: true, number: true },
  };
  const table = Object.fromEntries(Object.entries(WHO).map(([who, facts]) => [who, [home, party, exhibit, careful, closed].map(policy => decide(policy, facts))]));
  assert.deepEqual(table, {
    //                          home      party     exhibit   careful   closed
    'only found us':           ['ask',    'guest',  'guest',  'ask',    'no'],
    'has the code':            ['member', 'member', 'guest',  'ask',    'no'],
    'has been in before':      ['member', 'member', 'member', 'ask',    'member'],
    'and was checked':         ['member', 'member', 'member', 'member', 'member'],
    'comes with a member':     ['member', 'member', 'member', 'member', 'no'],
    'we went there':           ['member', 'member', 'member', 'member', 'member'],
    'its number was typed in': ['member', 'member', 'member', 'member', 'member'],
    'was thrown out':          ['no',     'no',     'no',     'no',     'no'],
  });
  assert.deepEqual(['member', 'guest', 'ask', 'no', null].map(mayLetIn), [true, false, false, false, false]);
  for (const { about } of Object.values(POLICIES)) assert.match(about, /^[A-Z].+\.$/);
});

test('policy: one of somebody\'s own, and nobody new gets in if it makes no sense', () => {
  assert.equal(policyOf('party'), party);
  const own = policyOf({ code: 'guest', found: 'no', apart: true });
  assert.deepEqual([{ code: true }, {}, { via: true }, { known: 'member' }].map(facts => decide(own, facts)), ['guest', 'no', 'member', 'member']);
  assert.deepEqual([own.apart, own.about], [true, 'Your own: with the code guest, without it no, everyone on their own.']);
  for (const it of ['partyy', '', 'constructor', undefined, null, 3, {}, { code: 'member' }, { code: 'owner', found: 'no' }, { code: 'member', found: 'guest', via: 'yes' }]) assert.equal(policyOf(it), closed, JSON.stringify(it));
});

const fp = n => new Uint8Array(32).fill(n);

test('number: the same for both, another one for anybody else', () => {
  const [a, b, m] = [1, 2, 3].map(n => ({ fp: fp(n), value: newValue() }));
  const right = numberOf(a, b);
  assert.match(right, new RegExp(`^\\d{${DIGITS}}$`));
  assert.equal(numberOf({ ...a }, { ...b }), right);
  // Every part of it counts.
  const others = [numberOf(b, a), numberOf({ ...a, fp: m.fp }, b), numberOf(a, { ...b, fp: m.fp }), numberOf({ ...a, value: m.value }, b), numberOf(a, { ...b, value: m.value })];
  assert.ok(others.filter(n => n === right).length <= 1, 'one in 10,000 is the same');
  assert.notDeepEqual(promise(a.value), promise(b.value));
  // All numbers are as likely, those with zeros in front too.
  const seen = Array.from({ length: 4000 }, () => numberOf({ fp: a.fp, value: newValue() }, b));
  assert.ok(seen.every(n => n.length === DIGITS));
  const low = seen.filter(n => n < '1000').length;
  assert.ok(low > 300 && low < 500, `${low} of 4000 start with a zero`);
});

/** Two that are connected, or as far as they know: `between(msg, from)` may put something else in place of what one of them sends. */
function two({ ours = [fp(1), fp(2)], theirs = [fp(2), fp(1)], between = msg => msg } = {}) {
  const queue = [], said = [[], []], doors = [];
  const make = i => new Door({ asks: i === 0, ours: ours[i], theirs: theirs[i], send(msg) { said[i].push(msg); const it = between(msg, i); if (it) queue.push([1 - i, it]); } });
  const flow = () => { while (queue.length) { const [to, msg] = queue.shift(); doors[to].receive(msg); } };
  doors.push(make(0), make(1));
  flow();
  return { asks: doors[0], shows: doors[1], said, flow };
}

test('door: someone types in the number, and the other one is in', () => {
  const { asks, shows, said, flow } = two();
  assert.match(shows.number, /^\d{4}$/);
  assert.equal(asks.number, shows.number);
  assert.deepEqual([asks.outcome, shows.outcome], [null, null]);
  asks.tell(2);
  flow();
  assert.equal(shows.asked, 2);
  assert.equal(asks.enter(` ${shows.number} `), true);
  assert.equal(asks.outcome, null, 'and as what is up to the policy');
  asks.letIn('member');
  flow();
  assert.deepEqual([asks.outcome, shows.outcome], ['member', 'member']);
  assert.ok(said.flat().every(msg => msg.type === 'door'));
  assert.ok(!JSON.stringify(said).includes(shows.number), 'nobody sends the number itself');
});

test('door: three wrong ones, and it stays shut', () => {
  const { asks, shows, flow } = two(), wrong = shows.number === '0000' ? '0001' : '0000';
  assert.deepEqual([asks.enter(wrong), asks.enter('nonsense'), asks.outcome, asks.tries], [false, false, null, 1]);
  assert.equal(asks.enter(wrong), false);
  flow();
  assert.deepEqual([asks.outcome, shows.outcome, shows.why], [false, false, 'number']);
  assert.equal(asks.enter(shows.number), false, 'now not even the right one helps');
});

test('door: somebody says no, or nobody new gets in at all', () => {
  for (const why of ['no', 'closed']) {
    const { asks, shows, flow } = two();
    asks.turnAway(why);
    flow();
    assert.deepEqual([shows.outcome, shows.why], [false, why]);
  }
});

test('door: someone in between is noticed', () => {
  // They have a connection to each, with a key of their own, and pass on what the two say.
  let same = 0;
  for (let i = 0; i < 300; i++) {
    const { asks, shows } = two({ theirs: [fp(9), fp(9)] });
    if (asks.number === shows.number) same++;
  }
  assert.ok(same <= 2, `${same} of 300 numbers were the same`);
  // They can't wait for our value and then pick one to go with it: what they've promised has to be true.
  const { shows } = two({ between: (msg, from) => (from === 0 && msg.value ? { ...msg, value: btoa(String.fromCharCode(...newValue())) } : msg) });
  assert.deepEqual([shows.number, shows.outcome, shows.why], [null, false, 'number']);
  // Nor try one value after the other on the one that asks.
  const { asks } = two();
  const before = asks.number;
  asks.receive({ type: 'door', mine: btoa(String.fromCharCode(...newValue())) });
  assert.equal(asks.number, before);
});

test('door: nonsense changes nothing', () => {
  const { asks, shows } = two();
  const before = [asks.number, shows.number];
  for (const door of [asks, shows]) for (const msg of [{}, { mine: 3 }, { mine: '!' }, { promise: '%%' }, { value: 'AAAA' }, { in: 'owner' }, { in: true }, { asked: 'x' }]) door.receive({ type: 'door', ...msg });
  assert.deepEqual([asks.number, shows.number, asks.outcome, shows.outcome], [...before, null, null]);
});

test('door: an app takes its time, and says yes, no, or that it takes a number', () => {
  const make = () => {
    const doors = [], said = [[], []];
    for (const i of [0, 1]) doors.push(new Door({ asks: i === 0, wait: true, ours: fp(i + 1), theirs: fp(2 - i), send(msg) { said[i].push(msg); } }));
    const flow = () => { for (let more = true; more;) { more = false; for (const i of [0, 1]) for (const msg of said[i].splice(0)) { more = true; doors[1 - i].receive(msg); } } };
    return { asks: doors[0], shows: doors[1], said, flow };
  };
  const yes = make();
  assert.deepEqual(yes.said, [[{ type: 'door', wait: true }], []], 'they hear at once that they have to wait');
  yes.flow();
  assert.deepEqual([yes.shows.waits, yes.shows.number, yes.shows.outcome, yes.asks.number], [true, null, null, null], 'and there is no number to show');
  yes.asks.letIn('guest');
  yes.flow();
  assert.deepEqual([yes.asks.outcome, yes.shows.outcome, yes.asks.checked], ['guest', 'guest', false]);

  const no = make();
  no.flow();
  no.asks.turnAway();
  no.flow();
  assert.deepEqual([no.shows.outcome, no.shows.why], [false, 'no']);
  no.asks.ask();
  assert.deepEqual(no.said, [[], []], 'that was it');

  const number = make();
  number.flow();
  number.asks.receive({ type: 'door', mine: btoa('x'.repeat(16)) });
  assert.equal(number.asks.number, null, 'nobody has asked for one yet');
  number.asks.ask();
  number.asks.ask();
  number.flow();
  assert.match(number.shows.number, /^\d{4}$/);
  assert.deepEqual([number.asks.number, number.shows.waits], [number.shows.number, false]);
  assert.deepEqual([number.asks.enter('12345'), number.asks.checked], [false, false]);
  assert.deepEqual([number.asks.enter(number.shows.number), number.asks.checked], [true, true]);
});
