// How far apart two phones are, by sound. Each plays a chirp, and both record both. What one of them hears between its own
// chirp and the other's, and the other one hears between those two, differs by twice the time that sound takes from one to
// the other. Everybody counts samples of their own recording, so no clocks have to agree, and it doesn't matter how long a
// phone takes to play something. (BeepBeep: Peng, Shen, Zhang, Li and Tan, SenSys 2007.)
//
// A chirp glides through a range of tones. Correlated with a copy of itself it becomes a single sharp peak, so it can be
// found to a fraction of a sample, in noise too, and echoes come out as peaks of their own, later than the first.

export const CHIRP_S = 0.05;
const LOW = 2500, HIGH = 8000;   // Hz. Small speakers are good at these, and it's what makes the peak 0.2 ms narrow
const FADE = 0.12;               // of the chirp at each end, or it clicks
/** Metres a second, in a room at 21 °C. Ten degrees more or less make 1.8%. */
export const SOUND = 344;

/** The chirp as samples: rising, or falling, which are easy to tell apart. */
export function makeChirp(rate, falling = false) {
  const n = Math.round(CHIRP_S * rate), out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / rate, x = i / (n - 1), edge = Math.min(x, 1 - x) / FADE;
    const [from, to] = falling ? [HIGH, LOW] : [LOW, HIGH];
    out[i] = Math.sin(2 * Math.PI * (from * t + (to - from) * t * t / (2 * CHIRP_S))) * (edge < 1 ? 0.5 - 0.5 * Math.cos(Math.PI * edge) : 1);
  }
  return out;
}

// ---------- Fourier ----------

const twiddles = new Map();
/** In place. `re` and `im` have a power of two of numbers. */
function fft(re, im) {
  const n = re.length;
  let table = twiddles.get(n);
  if (!table) {
    table = { cos: new Float64Array(n / 2), sin: new Float64Array(n / 2) };
    for (let i = 0; i < n / 2; i++) { table.cos[i] = Math.cos(2 * Math.PI * i / n); table.sin[i] = -Math.sin(2 * Math.PI * i / n); }
    twiddles.set(n, table);
  }
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let size = 2; size <= n; size *= 2) {
    const half = size / 2, step = n / size;
    for (let start = 0; start < n; start += size) for (let k = 0; k < half; k++) {
      const a = start + k, b = a + half, c = table.cos[k * step], s = table.sin[k * step];
      const x = re[b] * c - im[b] * s, y = re[b] * s + im[b] * c;
      re[b] = re[a] - x; im[b] = im[a] - y;
      re[a] += x; im[a] += y;
    }
  }
}

const spectra = new Map();       // of the chirps, by size: they are the same every time

/**
 * How well the chirp fits at each place of `samples`, whatever its phase: the envelope of the correlation. Only of the
 * tones that a chirp has, so what else there is to hear doesn't count.
 */
export function correlate(samples, rate, falling) {
  let n = 1024;
  while (n < samples.length + CHIRP_S * rate) n *= 2;
  const key = `${rate} ${falling} ${n}`;
  let chirp = spectra.get(key);
  if (!chirp) {
    chirp = { re: new Float64Array(n), im: new Float64Array(n) };
    chirp.re.set(makeChirp(rate, falling));
    fft(chirp.re, chirp.im);
    spectra.set(key, chirp);
  }
  const re = new Float64Array(n), im = new Float64Array(n);
  re.set(samples);
  fft(re, im);
  // Times the conjugate of the chirp, and only the positive tones, doubled: that makes it the analytic signal, whose size is
  // the envelope. Turned round for the way back.
  for (let i = 0; i < n; i++) {
    if (i === 0 || i >= n / 2) { re[i] = im[i] = 0; continue; }
    const a = re[i], b = im[i], c = chirp.re[i], d = chirp.im[i];
    re[i] = 2 * (a * c + b * d);
    im[i] = -2 * (b * c - a * d);
  }
  fft(re, im);
  const out = new Float32Array(samples.length);
  for (let i = 0; i < out.length; i++) out[i] = Math.hypot(re[i], im[i]) / n;
  return out;
}

const CLEAR = 7;                 // how far a peak has to be above what is usual there
const DIRECT = 0.35;             // of the highest peak: the way straight across may be weaker than an echo
const EARLIER_S = 0.012;         // and that much earlier, 4 m

/**
 * Finds the chirp. Returns { at, clear }: where it begins, in samples and fractions of them, and how far it stands out; or
 * null if there is none.
 */
export function findChirp(samples, rate, falling = false) {
  const fit = correlate(samples, rate, falling), last = fit.length - Math.round(CHIRP_S * rate) / 2;
  let top = 1;
  for (let i = 1; i < last; i++) if (fit[i] > fit[top]) top = i;
  const usual = Float32Array.from(fit).sort()[fit.length >> 1] || 1e-12;
  if (fit[top] < CLEAR * usual) return null;
  let at = top;
  const enough = Math.max(DIRECT * fit[top], CLEAR * usual);
  for (let i = Math.max(1, top - Math.round(EARLIER_S * rate)); i < top; i++) {
    if (fit[i] >= enough && fit[i] >= fit[i - 1] && fit[i] > fit[i + 1]) { at = i; break; }
  }
  // The peak lies between samples: where a parabola through three of them has it.
  const [a, b, c] = [fit[at - 1], fit[at], fit[at + 1]], bend = a - 2 * b + c;
  return { at: at + (bend ? (a - c) / (2 * bend) : 0), clear: fit[top] / usual };
}

/**
 * The distance in metres between two devices. `ours`: seconds from our chirp to theirs, as we heard it; negative if theirs
 * came first. `theirs`: from their chirp to ours, as they did. `apart`: between speaker and microphone of the two on average.
 */
export const distanceFrom = (ours, theirs, apart = 0.04) => SOUND / 2 * (ours + theirs) + apart;
