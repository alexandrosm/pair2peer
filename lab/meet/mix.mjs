// How long until one of two devices hits an open port of the other one? A simulation, since what each step costs is known (ports.mjs): which mix of waiting and calling is best?
//
//   node lab/meet/mix.mjs [slowdown]
const k = Number(process.argv[2] ?? 6), RANGE = 28232, EVERY = 62.5, rnd = n => Math.random() * n | 0;
const costW = n => 2.4 * n * k, costC = (n, m) => (n * (1.4 + 0.14 * m) + 1.5) * k;       // ms: to open n ports that wait; to call from n ports, each with m to try
const W = w => ({ w }), C = (c, m) => ({ c, m }), rep = (n, ...x) => Array.from({ length: n }, () => x).flat();
/** `plans`: what each of them does, one after the other. The second one begins `later`. */
function hit(plans, later) {
  const [a, b] = plans.map((plan, i) => {
    const w = new Map(), c = [];
    let t = i ? later : 0;
    for (const { w: wait, c: call, m } of plan) {
      t += wait ? costW(wait) : costC(call, m);
      for (let j = 0; j < (wait ?? 0); j++) w.set(rnd(RANGE), t);
      for (let j = 0; j < (call ?? 0); j++) c.push([t, Array.from({ length: m }, () => rnd(RANGE))]);
    }
    return { w, c };
  });
  let best = Infinity;
  for (const [{ c }, { w }] of [[a, b], [b, a]]) for (const [t0, ports] of c) ports.forEach((p, i) => {
    const first = t0 + i * EVERY, round = ports.length * EVERY, open = w.get(p);
    if (open !== undefined) best = Math.min(best, open <= first ? first : first + Math.ceil((open - first) / round) * round);
  });
  return Math.max(0, best - later);
}
const mixes = {
  'turns: 10 ports that wait, then 8 that call': rest => rep(10, W(10), rest),
  '2 connections call, then turns': rest => [...rep(2, rest), ...rep(10, W(10), rest)],
  '4 connections call, then turns': rest => [...rep(4, rest), ...rep(10, W(10), rest)],
  '8 connections call, then turns': rest => [...rep(8, rest), ...rep(10, W(10), rest)],
  'first those that wait': rest => rep(10, W(10)),
  'first those that call': rest => [...rep(16, rest), ...rep(10, W(10))],
};
console.log(`${k}x slower, on average in ms${' '.repeat(40)}been open for long   up to 1.5 s apart   at the same moment`);
for (const [name, mix] of Object.entries(mixes)) for (const m of [6, 12, 24]) {
  const plan = () => { const rest = C(8, m); return [...mix(rest), ...rep(40, rest)]; }, mean = one => { let sum = 0; for (let i = 0; i < 1500; i++) sum += Math.min(9000, one()); return String(Math.round(sum / 1500)).padStart(20); };
  console.log(`${`${name}, ${m} to try`.padEnd(66)}${mean(() => hit([[W(100)], plan()], 9000))}${mean(() => hit([plan(), plan()], Math.random() * 1500))}${mean(() => hit([plan(), plan()], 0))}`);
}
