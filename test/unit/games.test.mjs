import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { hex, seal, sha256 } from '../../src/games/sha256.js';
import { Match } from '../../src/games/match.js';
import * as four from '../../src/games/four.js';
import * as ships from '../../src/games/ships.js';
import * as dice from '../../src/games/dice.js';
import { FLEET, SIZE } from '../../src/games/ships.js';
import { Half, GOAL, MALLET, PUCK, WINS, rules as hockey } from '../../src/games/hockey.js';

// Pretend random numbers, the same ones every time.
const numbers = seed => n => { seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff; return Math.floor(seed / 0x80000000 * n); };

// Devices that play one match, and messages that take their time: those between two keep their order, nothing else does.
function table(count, rules, { players = count, random = numbers(1) } = {}) {
  const ids = Array.from({ length: count }, (_, i) => `device-${i}`), wires = new Map(), devices = [];
  const make = i => {
    const send = msg => ids.forEach((_, j) => { if (j !== i) wires.get(`${i}>${j}`).push(structuredClone(msg)); });
    return new Match({ game: 'x', rules, id: 'match-1', round: 1, players: ids.slice(0, players), me: ids[i], send });
  };
  for (let i = 0; i < count; i++) for (let j = 0; j < count; j++) if (i !== j) wires.set(`${i}>${j}`, []);
  for (let i = 0; i < count; i++) devices.push(make(i));
  const deliver = () => {
    const full = [...wires].filter(([, queue]) => queue.length);
    if (!full.length) return false;
    const [way, queue] = full[random(full.length)], [from, to] = way.split('>').map(Number), msg = queue.shift();
    if (msg.type === 'play-ask') wires.get(`${to}>${from}`).push(structuredClone(devices[to].message));
    else if (!devices[to].receive(ids[from], msg)) wires.get(`${to}>${from}`).push({ type: 'play-ask' });
    return true;
  };
  return { ids, devices, wires, deliver, make, settle() { while (deliver()); } };
}

test('games: the hash is SHA-256', () => {
  for (const length of [0, 1, 3, 55, 56, 63, 64, 65, 119, 120, 1000]) {
    const bytes = randomBytes(length);
    assert.equal(hex(sha256(bytes)), createHash('sha256').update(bytes).digest('hex'), `${length} bytes`);
  }
  assert.equal(seal('Ω'), createHash('sha256').update('Ω').digest('hex'));
});

test('four in a row: lines in all directions, full columns, and turns', () => {
  const play = columns => columns.reduce((state, column, i) => four.rules.play(state, i % 2, column) ?? assert.fail(`move ${i} isn't possible`), four.rules.start());
  for (const [columns, line] of [
    [[0, 0, 1, 1, 2, 2, 3], [35, 36, 37, 38]],                      // across
    [[0, 1, 0, 1, 0, 1, 0], [14, 21, 28, 35]],                      // up
    [[0, 1, 1, 2, 2, 3, 2, 3, 3, 6, 3], [17, 23, 29, 35]],          // rising
    [[6, 5, 5, 4, 4, 3, 4, 3, 3, 0, 3], [17, 25, 33, 41]],          // falling
  ]) {
    const { over, winner, line: found } = play(columns);
    assert.deepEqual([over, winner, found.sort((a, b) => a - b)], [true, 0, line]);
  }
  const state = play([3, 3, 3, 3, 3, 3]);
  assert.equal(four.rules.play(state, 0, 3), null, 'full');
  for (const move of [-1, 7, 1.5, '1', null, undefined, {}]) assert.equal(four.rules.play(state, 0, move), null);
  assert.equal(four.rules.play(state, 1, 0), null, 'not their turn');
  // Nobody wins on a full board.
  const draw = play([0, 1, 0, 1, 1, 0, 0, 1, 0, 1, 1, 0, 2, 3, 2, 3, 3, 2, 2, 3, 2, 3, 3, 2, 4, 5, 4, 5, 5, 4, 4, 5, 4, 5, 5, 4, 6, 6, 6, 6, 6, 6]);
  assert.deepEqual([draw.over, draw.winner, draw.cells.includes(null)], [true, null, false]);
  assert.deepEqual(four.rules.turn(draw), []);
});

test('a match: all end up with the same, whatever arrives first, and those who come back catch up', () => {
  for (let seed = 1; seed <= 60; seed++) {
    const random = numbers(seed), t = table(4, four.rules, { players: 2, random });
    for (let i = 0; i < 400 && !t.devices.every(d => d.state.over); i++) {
      for (const who of [0, 1]) if (t.devices[who].ourTurn) t.devices[who].play(random(7));
      if (random(3)) t.deliver();
      if (random(25) === 0) {      // somebody's page is loaded again, and what was on its way to it is lost
        const who = random(4);
        t.devices[who] = t.make(who);
        t.ids.forEach((_, j) => { if (j !== who) t.wires.get(`${j}>${who}`).length = 0; });
        t.settle();                // what it had sent has arrived by the time it's back
        t.ids.forEach((_, j) => { if (j !== who) t.wires.get(`${who}>${j}`).push({ type: 'play-ask' }); });
        t.settle();                // and then nobody is quick enough to move before the answers are there
      }
    }
    t.settle();
    const [first, ...rest] = t.devices.map(d => JSON.stringify(d.state));
    for (const other of rest) assert.equal(other, first, `seed ${seed}`);
    assert.ok(t.devices[0].state.over, `seed ${seed} came to an end`);
  }
});

test('a match: what makes no sense changes nothing', () => {
  const o = { rules: four.rules, seats: 2, me: 'a', known: id => ['b', 'c'].includes(id), send() {} }, good = { game: 'four', id: 'm', round: 1, players: ['a', 'b'], log: [[0, 3], [1, 3]] };
  assert.equal(Match.from(good, o).log.length, 2);
  for (const bad of [{ id: '' }, { id: 7 }, { round: 0 }, { round: '1' }, { players: ['a'] }, { players: ['a', 'a'] }, { players: ['a', 'b', 'c'] }, { players: ['x', 'y'] }, { players: 'ab' }, { players: ['a', 5] }]) assert.equal(Match.from({ ...good, ...bad }, o), null, JSON.stringify(bad));
  for (const log of [null, 'x', [null], [[0]], [[7, 3]], [[1, 3]], [[0, 'x'.repeat(5000)]]]) assert.equal(Match.from({ ...good, log }, o).log.length, 0, JSON.stringify(log).slice(0, 40));
  const m = Match.from(good, o);
  assert.equal(m.receive('b', { type: 'play-move', no: 1, move: 0 }), true);
  assert.equal(m.log.length, 2, 'it waits for ours');
  assert.equal(m.receive('b', { type: 'play-move', no: 5, move: 0 }), false, 'something is missing');
  assert.equal(m.receive('c', { type: 'play-move', no: 0, move: 0 }), true, 'who doesn\'t play has no moves');
  assert.equal(m.play(0), true);
  assert.deepEqual(m.log.map(([who]) => who), [0, 1, 0, 1]);
});

test('sea battle: ships are placed as they should be', () => {
  const random = numbers(7), places = new Set();
  for (let i = 0; i < 500; i++) {
    const fleet = ships.place(random);
    assert.ok(ships.isFleet(fleet), JSON.stringify(fleet));
    fleet.flat().forEach(at => places.add(at));
  }
  assert.equal(places.size, SIZE * SIZE, 'anywhere');
  const good = ships.place(random);
  for (const bad of [null, [], good.slice(1), [...good, [0, 1]], [[0, 1, 2, 3], [8, 9, 10], [40, 41, 42], [60, 61], [30, 31]], [[6, 7, 8, 9], ...good.slice(1)], [[0, 1, 2, 4], ...good.slice(1)], [[0, 9, 18, 27], ...good.slice(1)]]) assert.equal(ships.isFleet(bad), false, JSON.stringify(bad));
});

test('sea battle: a whole game, with two who watch, and it shows if someone cheats', () => {
  const caught = {};
  for (const lie of [null, 'moves a ship', 'denies a hit']) for (let seed = 1; seed <= 30; seed++) {
    const random = numbers(seed), t = table(4, ships.rules, { players: 2, random }), secrets = [];
    for (const who of [0, 1]) {
      const secret = secrets[who] = { ships: ships.place(random), salt: `salt ${who}` };
      t.devices[who].secret = secret;
      t.devices[who].play({ ready: seal(JSON.stringify([secret.ships, secret.salt])) });
    }
    t.settle();
    assert.deepEqual(t.devices.map(d => d.turn), Array(4).fill([0]));
    if (lie === 'moves a ship') t.devices[1].secret = { ships: ships.place(random), salt: 'salt 1' };
    let denied = false;
    for (let shots = 0; !t.devices[0].state.over; shots++) {
      assert.ok(shots < 2 * SIZE * SIZE, 'it ends');
      const { state } = t.devices[0], who = state.next, free = state.seas[1 - who].marks.flatMap((mark, at) => (mark ? [] : [at]));
      if (lie === 'denies a hit' && who === 0 && !denied) {   // its device says so instead of telling the truth
        const at = free.find(c => secrets[1].ships.flat().includes(c)), { secret } = t.devices[1];
        t.devices[1].secret = null;
        assert.equal(t.devices[0].play({ shot: at }), true);
        t.settle();
        assert.equal(t.devices[1].play({ says: 'water' }), true);
        t.devices[1].secret = { ...secret, ships: secret.ships.map(ship => ship.filter(c => c !== at)).filter(ship => ship.length) };
        denied = true;
      } else if (!t.devices[who].play({ shot: free[random(free.length)] })) {
        assert.equal(lie, 'denies a hit');      // what is left of that ship can't sink, and nobody believes it
        break;
      }
      t.settle();
    }
    const views = t.devices.map(d => JSON.stringify(d.state));
    assert.equal(new Set(views).size, 1);
    const { state } = t.devices[2];
    if (!state.over) continue;
    assert.equal(state.seas[1 - state.winner].sunk, FLEET.length);
    assert.deepEqual([0, 1].map(who => ships.honest(state, who)), [true, !lie], `${lie}, seed ${seed}`);
    caught[lie] = (caught[lie] ?? 0) + 1;
  }
  assert.ok(caught.null === 30 && caught['moves a ship'] === 30 && caught['denies a hit'] > 3, JSON.stringify(caught));
});

test('sea battle: answers that can\'t be true are not taken', () => {
  let s = ships.rules.start();
  const { play } = ships.rules, ready = seal('x');
  assert.equal(play(s, 0, { shot: 3 }), null, 'not before both are ready');
  assert.equal(play(s, 0, { ready: 'x' }), null);
  s = play(play(s, 1, { ready }), 0, { ready });
  assert.equal(play(s, 0, { ready }), null);
  assert.equal(play(s, 1, { shot: 3 }), null);
  s = play(s, 0, { shot: 3 });
  assert.equal(play(s, 0, { shot: 4 }), null);
  assert.equal(play(s, 0, { says: 'hit' }), null, 'only the other one knows');
  for (const ship of [undefined, [3], [3, 4], [4, 5], [3, 11, 20]]) assert.equal(play(s, 1, { says: 'sunk', ship }), null);
  s = play(play(play(s, 1, { says: 'hit' }), 0, { shot: 4 }), 1, { says: 'sunk', ship: [3, 4] });
  assert.deepEqual([s.next, s.seas[1].sunk, s.seas[1].marks[2], s.seas[1].marks[13], s.seas[1].marks[6]], [0, 1, 'water', 'water', null]);
  assert.equal(play(s, 0, { shot: 12 }), null, 'there is water, as everyone knows');
});

test('dice: everyone gets the same, also if several roll at once, and nobody decides alone', () => {
  const seen = Array(7).fill(0), picked = Array(4).fill(0);
  for (let seed = 1; seed <= 80; seed++) {
    const random = numbers(seed), t = table(5, dice.rules, { players: 4, random });
    const ready = () => t.devices.forEach(dice.prepare);
    t.devices.forEach(d => d.addEventListener('change', () => dice.prepare(d)));
    ready();
    for (let round = 0; round < 6; round++) {
      const what = random(7), no = t.devices[0].state.no;
      assert.equal(dice.roll(t.devices[random(4)], what), true);
      if (random(2)) dice.roll(t.devices[random(4)], random(7));
      while (random(4)) t.deliver();
      if (random(2)) dice.roll(t.devices[random(4)], random(7));
      t.settle();
      const views = t.devices.map(d => JSON.stringify(d.state));
      assert.equal(new Set(views).size, 1, `seed ${seed}, roll ${round}`);
      const { state } = t.devices[4];
      assert.ok(state.no > no);
      if (state.last.what) { assert.equal(state.last.result.length, state.last.what); state.last.result.forEach(n => seen[n]++); } else picked[state.last.result[0]]++;
    }
  }
  const total = seen.reduce((a, b) => a + b);
  assert.ok(seen.slice(1).every(n => Math.abs(n / total - 1 / 6) < 0.05) && seen[0] === 0, String(seen));
  assert.ok(picked.every(n => n > 0), String(picked));
  // Something else than what was sealed doesn't count.
  const { play, start } = dice.rules;
  let s = play(play(start(2), 0, { roll: 2, sealed: seal('a') }), 1, { sealed: seal('b') });
  assert.equal(play(s, 1, { opened: 'c' }), null);
  assert.equal(play(start(2), 0, { sealed: seal('a') }), null, 'nobody has rolled');
  for (const roll of [-1, 7, 1.5, '2']) assert.equal(play(start(2), 0, { roll, sealed: seal('a') }), null);
  s = play(play(s, 1, { opened: 'b' }), 0, { opened: 'a' });
  assert.equal(s.last.result.length, 2);
});

test('air hockey: the puck stays on the table, goes over once, and slows down', () => {
  const random = numbers(3);
  let overs = 0, goals = 0;
  const halves = [new Half(1.8), new Half(1.5)];
  halves[0].serve();
  for (let i = 0; i < 40000; i++) {
    for (const half of halves) if (i % 8 === 0) half.target = random(3) || !half.puck ? { x: random(100) / 100, y: half.height * random(100) / 100 } : { x: half.puck.x, y: half.puck.y };
    for (const [who, half] of halves.entries()) for (const what of half.move(1 / 60)) {
      if (what.over) { overs++; assert.equal(half.puck, null); halves[1 - who].take(what.over); }
      if (what === 'goal') { goals++; half.serve(); }
    }
    assert.equal(halves.filter(h => h.puck).length, 1, 'there is one puck');
    for (const { puck, mallet, height } of halves) {
      assert.ok(mallet.x >= MALLET - 1e-9 && mallet.x <= 1 - MALLET + 1e-9 && mallet.y >= MALLET - 1e-9 && mallet.y <= height - MALLET + 1e-9);
      if (!puck) continue;
      assert.ok(puck.x > 0 && puck.x < 1 && puck.y >= -PUCK - 0.02 && puck.y <= height + PUCK + 0.02, JSON.stringify(puck));
      assert.ok(puck.y < height || Math.abs(puck.x - 0.5) < GOAL / 2, 'only through the goal');
      assert.ok(Math.hypot(puck.vx, puck.vy) <= 5.01);
    }
  }
  assert.ok(overs > 100 && goals > 10, `${overs} times over, ${goals} goals`);
  const alone = new Half(1.8);
  alone.serve();
  alone.puck.vx = 1;
  alone.move(20);
  assert.ok(alone.puck && Math.abs(alone.puck.vx) < 0.05);
  // What goes over on the left comes out on the right as they face each other, just as fast.
  alone.take({ x: 0.2, vx: 0.5, vy: -1 });
  assert.deepEqual(alone.puck, { x: 0.8, y: -PUCK, vx: -0.5, vy: 1 });
  let s = hockey.start();
  for (let i = 0; i < WINS; i++) s = hockey.play(s, 1, { goal: true });
  assert.deepEqual([s.score, s.over, s.winner, hockey.play(s, 1, { goal: true })], [[WINS, 0], true, 0, null]);
});
