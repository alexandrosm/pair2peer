// Which sockets call, and where, so that it spells a message with as few calls as possible.
//
// The page that listens learns which ports called, and every port stands for a fixed random vector. The
// message is the sum (XOR) of the vectors of those that called. Only the caller knows which ports it has
// to choose from; the listener needs no list. In steganography this is a wet paper code (Fridrich, Goljan
// and Soukal 2006), where few changes matter as few calls do here: with 100 sockets there are millions of
// choices that spell the same message, and the lightest need a quarter fewer calls than the first found.
//
// Finding the lightest is syndrome decoding, which is hard in general. But good ones are easy to walk to.
// In a solution of these equations at most as many sockets call as there are bits, the *basis*, and
// swapping a socket of the basis for one outside gives another solution. So: swap at random, keep what
// lowers the number of calls, and now and then something that doesn't (simulated annealing).

const STEPS = 6000;         // a millisecond or two; more finds hardly fewer
const HOT = 1.6, COLD = 0.35;

const popcount = v => {
  v -= (v >>> 1) & 0x55555555;
  v = (v & 0x33333333) + ((v >>> 2) & 0x33333333);
  return Math.imul((v + (v >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24;
};

/**
 * `vectors`: what each socket stands for, a byte array each. `parts`: the message in one or two pieces.
 * Returns a number for each socket: 0, it stays silent; bit i set, it counts for parts[i]. Null if no
 * choice spells the message.
 */
export function chooseCalls(vectors, parts, steps = STEPS) {
  const bits = parts[0].length * 8, words = Math.ceil(bits / 32), n = vectors.length, P = parts.length;
  // Column j: the bits of vector j, one for each row; behind those of the sockets, the parts of the message.
  const col = new Int32Array((n + P) * words);
  const load = (bytes, j) => { for (let i = 0; i < bits / 8 && i < bytes.length; i++) col[j * words + (i >> 2)] |= bytes[i] << (8 * (i & 3)); };
  vectors.forEach(load);
  parts.forEach((part, p) => load(part, n + p));
  const has = (j, r) => col[j * words + (r >> 5)] >>> (r & 31) & 1;
  const basis = new Int32Array(bits).fill(-1);   // for each row, the socket that settles it
  const free = Array.from({ length: n }, (_, j) => j);

  // Let socket free[at] settle row r. Every other column that has a 1 there gets its column added.
  const pivot = (at, r) => {
    const j = free[at];
    const settle = k => {
      if (!has(k, r)) return;
      for (let w = 0; w < words; w++) col[k * words + w] ^= col[j * words + w];
      col[k * words + (r >> 5)] ^= 1 << (r & 31);
    };
    for (const k of free) if (k !== j) settle(k);
    for (let p = 0; p < P; p++) settle(n + p);
    const out = basis[r];
    basis[r] = j;
    if (out < 0) {
      free[at] = free[free.length - 1];
      free.pop();
    } else {   // the one that leaves looks now as the one that came did
      col.copyWithin(out * words, j * words, (j + 1) * words);
      free[at] = out;
    }
  };

  for (let r = 0; r < bits; r++) {
    const at = free.findIndex(j => has(j, r));
    if (at >= 0) pivot(at, r);
    else for (let p = 0; p < P; p++) if (has(n + p, r)) return null;
  }

  const weight = () => {
    let sum = 0;
    for (let w = 0; w < words; w++) {
      let any = 0;
      for (let p = 0; p < P; p++) any |= col[(n + p) * words + w];
      sum += popcount(any);
    }
    return sum;
  };
  const says = () => {
    const out = new Array(n).fill(0);
    for (let r = 0; r < bits; r++) for (let p = 0; p < P; p++) if (has(n + p, r)) out[basis[r]] |= 1 << p;
    return out;
  };

  let now = weight(), best = now, choice = says();
  for (let step = 0; step < steps && free.length; step++) {
    const at = Math.random() * free.length | 0, r = Math.random() * bits | 0, j = free[at];
    if (basis[r] < 0 || !has(j, r)) continue;
    let then = 0;   // the number of calls after swapping
    for (let w = 0; w < words; w++) {
      const add = col[j * words + w] ^ (w === r >> 5 ? 1 << (r & 31) : 0);
      let any = 0;
      for (let p = 0; p < P; p++) any |= col[(n + p) * words + w] ^ (has(n + p, r) ? add : 0);
      then += popcount(any);
    }
    if (then > now && Math.random() >= Math.exp((now - then) / (HOT + (COLD - HOT) * step / steps))) continue;
    pivot(at, r);
    now = then;
    if (now < best) {
      best = now;
      choice = says();
    }
  }
  return choice;
}
