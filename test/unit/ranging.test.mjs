import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CHIRP_S, SOUND, distanceFrom, findChirp, makeChirp } from '../../src/ranging/chirp.js';
import { misfit, placesFor } from '../../src/ranging/map.js';
import { Ranger, agreed } from '../../src/ranging/ranger.js';

const numbers = seed => () => { seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff; return seed / 0x80000000; };
const noise = (random, n, level) => Float32Array.from({ length: n }, () => level * Math.sqrt(-2 * Math.log(random() + 1e-12)) * Math.cos(2 * Math.PI * random()));

// A room: each sound arrives straight, and as echoes from the walls (image sources), weaker the further it has come.
const WALLS = [5.2, 3.9, 2.6], REFLECTS = 0.75;
function paths(from, to) {
  const out = [];
  for (let i = -2; i <= 2; i++) for (let j = -2; j <= 2; j++) for (let k = -1; k <= 1; k++) for (let m = 0; m < 8; m++) {
    const mirror = [m & 1, (m >> 1) & 1, (m >> 2) & 1], image = from.map((x, a) => (mirror[a] ? -x : x) + 2 * [i, j, k][a] * WALLS[a]);
    const far = Math.max(0.03, Math.hypot(...image.map((x, a) => x - to[a]))), bounces = Math.abs(2 * i - mirror[0]) + Math.abs(2 * j - mirror[1]) + Math.abs(2 * k - mirror[2]);
    out.push([far, REFLECTS ** bounces / far]);
  }
  return out;
}
/** What is recorded at `to` of a chirp from `from` that starts at `t0` seconds: added to `into`. */
function hear(into, rate, falling, from, to, t0, loud = 1, { blocked = 1 } = {}) {
  for (const [far, gain] of paths(from, to)) {
    const start = (t0 + far / SOUND) * rate, first = Math.ceil(start), n = Math.round(CHIRP_S * rate), g = loud * gain * 0.03 * (far < Math.hypot(...from.map((x, a) => x - to[a])) + 0.01 ? blocked : 1);
    const [LOW, HIGH] = falling ? [8000, 2500] : [2500, 8000];
    for (let i = first; i < start + n - 1; i++) {
      const t = (i - start) / rate, x = t / CHIRP_S, edge = Math.min(x, 1 - x) / 0.12;
      if (into[i] !== undefined) into[i] += g * Math.sin(2 * Math.PI * (LOW * t + (HIGH - LOW) * t * t / (2 * CHIRP_S))) * (edge < 1 ? 0.5 - 0.5 * Math.cos(Math.PI * edge) : 1);
    }
  }
}

test('chirp: found to a fraction of a sample, also in noise, and not where there is none', () => {
  const random = numbers(1);
  for (const rate of [44100, 48000]) for (const falling of [false, true]) {
    for (const level of [0, 0.5]) {
      const samples = noise(random, 12000, level), chirp = makeChirp(rate, falling);
      chirp.forEach((x, i) => { samples[4321 + i] += 0.5 * x; });
      const found = findChirp(samples, rate, falling);
      assert.ok(Math.abs(found?.at - 4321) < (level ? 1 : 0.05), `${rate} Hz, noise ${level}: ${found?.at}`);
    }
    for (let i = 0; i < 20; i++) assert.equal(findChirp(noise(random, 9000, 0.1), rate, falling), null);
  }
  const other = new Float32Array(9000);
  makeChirp(48000, true).forEach((x, i) => { other[3000 + i] += x; });
  const wrong = findChirp(other, 48000, false), right = findChirp(other, 48000, true);
  assert.ok(right.clear > 5 * (wrong?.clear ?? 0), 'rising and falling ones are told apart');
});

test('distance: two phones in a room with echoes and noise, whose clocks have nothing to do with each other', () => {
  const random = numbers(5), errors = [];
  for (let i = 0; i < 60; i++) {
    const rates = [48000 * (1 + (random() - 0.5) * 1e-4), random() < 0.3 ? 44100 : 48000 * (1 + (random() - 0.5) * 1e-4)];
    const at = () => [0.4 + random() * (WALLS[0] - 0.8), 0.4 + random() * (WALLS[1] - 0.8), 0.75 + random() * 0.4], a = at(), b = at(), far = Math.hypot(...a.map((x, k) => x - b[k]));
    const mic = p => [p[0] + 0.03, p[1], p[2]];              // next to its own speaker
    const starts = [0.1, 0.1 + 0.25 + (random() - 0.5) * 0.05], offsets = [random() * 0.02, random() * 0.02];
    const gaps = [a, b].map((me, who) => {
      const rate = rates[who], record = noise(random, Math.round(0.7 * rate), 0.0008);
      [a, b].forEach((from, j) => hear(record, rate, j === 1, from, mic(me), starts[j] + offsets[who]));
      const [mine, theirs] = [who, 1 - who].map(j => {
        const from = Math.round((0.25 * j) * rate), found = findChirp(record.subarray(from, from + Math.round(0.3 * rate)), rate, j === 1);
        return found && (from + found.at) / Math.round(rate);        // as the browser would tell it
      });
      return mine && theirs ? theirs - mine : null;
    });
    if (gaps.includes(null)) { errors.push(Infinity); continue; }
    errors.push(Math.abs(distanceFrom(...gaps, 0.03) - far));
  }
  errors.sort((x, y) => x - y);
  assert.ok(errors[30] < 0.03 && errors[54] < 0.12, `median ${(errors[30] * 100).toFixed(1)} cm, 9 of 10 within ${(errors[54] * 100).toFixed(1)} cm`);
});

test('distance: a wall in the way makes the straight one weaker, and it still counts', () => {
  const rate = 48000, a = [1, 1, 1], b = [3.2, 2.1, 1], record = noise(numbers(2), rate * 0.3, 0.0004), far = Math.hypot(2.2, 1.1);
  hear(record, rate, false, a, b, 0.05, 1, { blocked: 0.5 });
  const { at } = findChirp(record, rate, false);
  assert.ok(Math.abs((at / rate - 0.05) * SOUND - far) < 0.05, String((at / rate - 0.05) * SOUND - far));
});

test('map: places that fit the distances, that stay put, and with some of them unknown', () => {
  const random = numbers(9);
  for (let i = 0; i < 40; i++) {
    const count = 3 + Math.floor(random() * 5), real = Array.from({ length: count }, () => ({ x: random() * 5, y: random() * 4 }));
    const table = (wobble = 0) => {
      const out = real.map(() => Array(count).fill(0));
      for (let a = 0; a < count; a++) for (let b = 0; b < a; b++) out[a][b] = out[b][a] = Math.max(0, Math.hypot(real[a].x - real[b].x, real[a].y - real[b].y) + (random() - 0.5) * wobble);
      return out;
    };
    const exact = table(), first = placesFor(exact, [], random);
    assert.ok(misfit(first, exact) < 0.05, `${count} devices: ${misfit(first, exact)}`);
    const again = placesFor(table(0.06), first, random);
    first.forEach((p, k) => assert.ok(Math.hypot(p.x - again[k].x, p.y - again[k].y) < 0.25, 'nobody jumps'));
  }
  const holes = [[0, 1, null], [1, 0, 2], [null, 2, 0]], places = placesFor(holes, [], random);
  assert.ok(misfit(places, holes) < 0.01);
  assert.equal(placesFor([[0]], [], random).length, 1);
});

// A room with devices in it, and time that passes only when nobody has anything to do. Each has a clock and a rate of its
// own, takes a while to play something, and their messages take a while as well.
function room(random, places, { lags = [], volume = [], delay = () => 0.004 + random() * 0.03 } = {}) {
  let now = 0;
  const later = [], played = [], wait = seconds => new Promise(r => { later.push([now + seconds, r]); });
  const devices = places.map((place, i) => {
    const clock = random() * 100, drift = 1 + (random() - 0.5) * 1e-4, rate = i % 3 === 2 ? 44100 : 48000, own = t => clock + t * drift, world = t => (t - clock) / drift;
    const ear = {
      rate, get now() { return own(now); }, wait,
      play(falling, at) { played.push({ i, falling, t: Math.max(now, world(at)) + (lags[i] ?? 0.05 + 0.03 * i) }); },
      async hear(from, seconds) {
        const first = Math.round(from * rate), n = Math.round(seconds * rate), t0 = world(first / rate);
        await wait(Math.max(0, t0 + seconds + 0.03 - now));
        const samples = noise(random, n, 0.0008);
        for (const p of played) if (p.t < t0 + seconds && p.t > t0 - 0.4) hear(samples, rate * drift, p.falling, places[p.i], [place[0] + 0.03, place[1], place[2]], p.t - t0, volume[p.i] ?? 1);
        return { at: first / rate, samples };
      },
      stop() {},
    };
    const id = `device-${i}`, d = { id, ear, place };
    d.ranger = new Ranger({ me: id, ear, send: (msg, to) => {
      for (const other of devices) if (other !== d && (!to || other.id === to)) wait(delay()).then(() => other.ranger.receive(id, structuredClone(msg)));
    } });
    return d;
  });
  const run = async seconds => {
    for (const until = now + seconds; now < until;) {
      await new Promise(r => setImmediate(r));
      later.sort((a, b) => a[0] - b[0]);
      if (!later.length || later[0][0] > until) { now = until; break; }
      const [t, go] = later.shift();
      now = Math.max(now, t);
      go();
    }
  };
  return { devices, run, far: (a, b) => Math.hypot(...places[a].map((x, k) => x - places[b][k])) };
}

test('ranging: four devices find out who is where, one after the other, and one leaves again', async () => {
  const random = numbers(3), r = room(random, [[1, 1, 0.8], [2.2, 1.4, 0.8], [3.9, 3.1, 0.8], [1.2, 3.2, 1.1]], { lags: [0.04, 0.27, 0.11, 0.08] }), [a, b, c, d] = r.devices;
  b.ranger.start();
  await r.run(2);
  assert.deepEqual([b.ranger.state, b.ranger.deaf, b.ranger.peers.size], ['on', false, 0]);
  a.ranger.start();
  await r.run(4);
  for (const x of [a, b]) assert.ok(Math.abs(x.ranger.between(a.id, b.id) - r.far(0, 1)) < 0.05, `${x.ranger.between(a.id, b.id)}, really ${r.far(0, 1)}`);
  c.ranger.start();
  d.ranger.start();
  await r.run(9);
  for (const x of r.devices) for (let i = 0; i < 4; i++) for (let j = 0; j < i; j++) {
    const found = x.ranger.between(`device-${i}`, `device-${j}`);
    assert.ok(Math.abs(found - r.far(i, j)) < 0.1, `${x.id}: ${i} and ${j} ${found}, really ${r.far(i, j)}`);
  }
  a.ranger.stop();                       // the one that told the others when
  await r.run(8);
  assert.equal(b.ranger.between(a.id, b.id), null, 'nobody knows any more');
  assert.ok(Math.abs(b.ranger.between(b.id, c.id) - r.far(1, 2)) < 0.1, 'and the others go on');
  for (const x of r.devices) x.ranger.stop();
  await r.run(2);
});

test('ranging: a phone with its sound off says so, and joins in once it can be heard', async () => {
  const volume = [1, 0], r = room(numbers(4), [[1, 1, 0.8], [2, 1, 0.8]], { volume }), [a, b] = r.devices;
  a.ranger.start();
  b.ranger.start();
  await r.run(4);
  assert.deepEqual([a.ranger.state, a.ranger.deaf, b.ranger.state, b.ranger.deaf], ['on', false, 'starting', true]);
  volume[1] = 1;
  await r.run(5);
  assert.deepEqual([b.ranger.state, b.ranger.deaf], ['on', false]);
  assert.ok(Math.abs(a.ranger.between(a.id, b.id) - 1) < 0.05);
  volume[1] = 0;
  await r.run(5);
  assert.equal(b.ranger.deaf, true);
  for (const bad of [{ type: 'range-go' }, { type: 'range-go', no: 1, who: ['device-0', 'device-0'], lead: 'x' }, { type: 'range-heard', no: 'x' }, { type: 'range-heard', no: 3, gaps: 5 }, { type: 'range', on: true, zero: { who: 7 } }, { type: 'range' }]) b.ranger.receive(a.id, bad);
  for (const x of r.devices) x.ranger.stop();
  await r.run(2);
});

test('ranging: two that touch are the zero for all that follows, on both', async () => {
  const places = [[1, 1, 0.8], [1.07, 1.16, 0.8]], r = room(numbers(6), places), [a, b] = r.devices;   // with their speakers somewhere
  a.ranger.start();
  b.ranger.start();
  await r.run(5);
  assert.ok(a.ranger.between(a.id, b.id) > 0.1);
  b.ranger.zero(b.id, a.id);
  await r.run(2);
  for (const x of [a, b]) assert.ok(x.ranger.between(a.id, b.id) < 0.02);
  places[1][0] += 1;
  await r.run(6);
  for (const x of [a, b]) assert.ok(Math.abs(x.ranger.between(a.id, b.id) - (r.far(0, 1) - Math.hypot(0.07, 0.16))) < 0.03);
  for (const x of r.devices) x.ranger.stop();
  await r.run(2);
});

test('ranging: one wrong measurement changes nothing, wherever it is, and someone walking away is followed', () => {
  assert.equal(agreed([]), null);
  assert.equal(agreed([16.2]), null, 'who knows');
  assert.equal(agreed([16.2, 1.3]), null, 'which of them?');
  for (const list of [[16.2, 1.31, 1.3], [1.31, 16.2, 1.3], [1.3, 1.31, 16.2], [0.02, 1.31, 1.3], [16.2, 0.4, 1.31, 1.3, 1.32]]) assert.ok(Math.abs(agreed(list) - 1.31) < 0.02, String(list));
  assert.equal(agreed([1.3, 1.3, 0.2, 0.2]), 0.2, 'the newer ones');
  assert.equal(agreed([1, 1.7, 2.4, 3.1, 3.8]), 3.1);
});
