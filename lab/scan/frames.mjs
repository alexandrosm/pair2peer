// What a phone's camera sees of the code on another phone, as RGBA pixels: a pinhole camera, a screen
// held at an angle, and what cameras add (softness, a moving hand, noise, a screen brighter than the room).
//
// The numbers are for a phone with a 6.6 cm wide screen, the code as wide as the app shows it (5.9 cm
// with its margin), and a rear camera that sees 67 degrees along the long side of its picture.

import { generate } from 'lean-qr';
import { makeQR } from '../../src/qr/render.js';
import { MARGIN } from '../../src/qr/room.js';

export const CODE_CM = 5.9;
const HALF_FOV = 67 / 2 * Math.PI / 180;

/** A repeatable source of chance (mulberry32). */
export function random(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const focal = width => width / 2 / Math.tan(HALF_FOV);
/** How many pixels a module takes at `cm`, straight on. */
export const pixelsPerModule = (modules, cm, width, pad = MARGIN) => focal(width) * CODE_CM / (modules + 2 * pad) / cm;

function blur(src, w, h, sigma) {
  if (sigma < 0.1) return src;
  const r = Math.ceil(sigma * 3);
  const k = Float32Array.from({ length: 2 * r + 1 }, (_, i) => Math.exp(-((i - r) ** 2) / (2 * sigma * sigma)));
  const sum = k.reduce((a, b) => a + b, 0);
  for (let i = 0; i < k.length; i++) k[i] /= sum;
  const pass = (from, dx, dy) => {
    const to = new Float32Array(from.length);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      let v = 0;
      for (let i = -r; i <= r; i++) v += k[i + r] * from[Math.min(h - 1, Math.max(0, y + i * dy)) * w + Math.min(w - 1, Math.max(0, x + i * dx))];
      to[y * w + x] = v;
    }
    return to;
  };
  return pass(pass(src, 1, 0), 0, 1);
}

/**
 * One frame of `width` by `height` pixels. `content`: bytes, or a link. `cm`: how far away. `tilt`: up to
 * how many degrees off straight. `shake`: how far the picture moves while it's taken, in pixels of a frame
 * 1280 wide. `pad`: how wide the white margin of the code is, in modules. `glare`: a lamp is mirrored in the glass, as a spot with this radius in
 * cm. `across`: how wide the code is with its margin, in cm. `level`: of error correction, 0 to 3; otherwise whatever there's room for. Returns { data, width, height, modules }.
 */
export function frame(content, { cm, width = 1280, height = 720, tilt = 12, turn = 15, softness = 0.8, shake = 1, noise = 5, white = 225, black = 45, seed = 1, pad = MARGIN, glare = 0, across = CODE_CM, level = null } = {}) {
  const rnd = random(seed);
  const gauss = () => Math.sqrt(-2 * Math.log(1 - rnd())) * Math.cos(2 * Math.PI * rnd());
  const qr = level === null ? makeQR(content) : generate(content, { minCorrectionLevel: level, maxCorrectionLevel: level });
  const f = focal(width);
  const deg = Math.PI / 180;
  const [yaw, pitch, roll] = [(rnd() * 2 - 1) * tilt * deg, (rnd() * 2 - 1) * tilt * deg, (rnd() * 2 - 1) * turn * deg];
  // The screen's own directions, as the camera sees them.
  const [cy, sy, cp, sp, cr, sr] = [Math.cos(yaw), Math.sin(yaw), Math.cos(pitch), Math.sin(pitch), Math.cos(roll), Math.sin(roll)];
  const right = [cy * cr + sy * sp * sr, cp * sr, -sy * cr + cy * sp * sr];
  const down = [-cy * sr + sy * sp * cr, cp * cr, sy * sr + cy * sp * cr];
  const normal = [right[1] * down[2] - right[2] * down[1], right[2] * down[0] - right[0] * down[2], right[0] * down[1] - right[1] * down[0]];
  const at = [(rnd() - 0.5) * 0.15 * cm, (rnd() - 0.5) * 0.1 * cm, cm];
  const planeDistance = at[0] * normal[0] + at[1] * normal[1] + at[2] * normal[2];
  const size = qr.size + 2 * pad, cell = across / size;
  // What else is on that screen, and around it.
  const clutter = Array.from({ length: 24 }, () => ({ x: (rnd() - 0.5) * 6.4, y: 4.4 + rnd() * 6, w: 0.2 + rnd() * 1.6, h: 0.1 + rnd() * 0.5, v: 40 + rnd() * 170 }));
  const room = Array.from({ length: 40 }, () => ({ x: rnd() * width, y: rnd() * height, w: 20 + rnd() * 200, h: 20 + rnd() * 200, v: 20 + rnd() * 90 }));
  const spot = glare ? { x: (rnd() - 0.5) * across * 0.8, y: (rnd() - 0.5) * across * 0.8 } : null;
  const screen = (x, y) => {
    const v = shown(x, y);
    if (!spot || v < 0) return v;
    const d = Math.hypot(x - spot.x, y - spot.y) / glare, light = d < 0.7 ? 1 : d > 1.15 ? 0 : (1.15 - d) / 0.45;
    return v + (250 - v) * light;
  };
  const shown = (x, y) => {
    if (Math.abs(x) > 3.55 || y < -4.3 || y > 10.7) return -1;
    if (Math.abs(x) > 3.3 || y < -4 || y > 10.4) return 12;                       // the edge of the phone
    const mx = Math.floor(x / cell + size / 2) - pad, my = Math.floor(y / cell + size / 2) - pad;
    if (mx >= 0 && my >= 0 && mx < qr.size && my < qr.size) return qr.get(mx, my) ? black : white;
    // As in the app: white around the code and above it, with the title there, and a coloured band right below it.
    if (y < -across / 2 - 0.25 && y > -across / 2 - 0.55 && ((x > -3 && x < -1.7 && Math.floor(x * 9) % 3) || (x > 2.6 && x < 3))) return black;
    if (y < across / 2) return white;
    if (y < across / 2 + 1.35) return y > across / 2 + 0.25 && y < across / 2 + 0.55 && Math.abs(x) < 2.4 && Math.floor(x * 7) % 3 ? white : 87;
    for (const c of clutter) if (x > c.x && x < c.x + c.w && y > c.y && y < c.y + c.h) return c.v;
    return 70;
  };
  const raw = new Float32Array(width * height);
  const N = 3;
  // Where on the screen's plane a point of the picture falls.
  const plane = (x, y, at2) => {
    const dx = (x - width / 2) / f, dy = (y - height / 2) / f;
    const t = planeDistance / (dx * normal[0] + dy * normal[1] + normal[2]);
    const a = dx * t - at[0], b = dy * t - at[1], c = t - at[2];
    at2[0] = a * right[0] + b * right[1] + c * right[2];
    at2[1] = a * down[0] + b * down[1] + c * down[2];
  };
  const behind = new Float32Array(width * height).fill(55);
  for (const c of room) for (let y = Math.ceil(c.y); y < Math.min(height, c.y + c.h); y++) behind.fill(c.v, y * width + Math.min(width, Math.ceil(c.x)), y * width + Math.min(width, Math.floor(c.x + c.w)));
  const p = [0, 0];
  for (let py = 0; py < height; py++) for (let px = 0; px < width; px++) {
    const i = py * width + px;
    plane(px + 0.5, py + 0.5, p);
    if (Math.abs(p[0]) > 3.8 || p[1] < -4.3 || p[1] > 11.3) { raw[i] = behind[i]; continue; }
    let sum = 0;
    for (let sub = 0; sub < N * N; sub++) {
      plane(px + ((sub % N) + 0.5) / N, py + (Math.floor(sub / N) + 0.5) / N, p);
      const v = screen(p[0], p[1]);
      sum += v < 0 ? behind[i] : v;
    }
    raw[i] = sum / (N * N);
  }
  let soft = blur(raw, width, height, softness);
  const long = shake * width / 1280 * (0.5 + rnd());   // a hand moves evenly while one picture is taken
  if (long > 0.3) {
    const angle = rnd() * Math.PI, steps = Math.max(3, Math.ceil(long * 2) | 1), moved = new Float32Array(soft.length);
    for (let i = 0; i < steps; i++) {
      const s = (i / (steps - 1) - 0.5) * long, ox = Math.cos(angle) * s, oy = Math.sin(angle) * s;
      const ix = Math.floor(ox), iy = Math.floor(oy), fx = ox - ix, fy = oy - iy;
      for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
        const p = (u, v) => soft[Math.min(height - 1, Math.max(0, y + v)) * width + Math.min(width - 1, Math.max(0, x + u))];
        moved[y * width + x] += (p(ix, iy) * (1 - fx) * (1 - fy) + p(ix + 1, iy) * fx * (1 - fy) + p(ix, iy + 1) * (1 - fx) * fy + p(ix + 1, iy + 1) * fx * fy) / steps;
      }
    }
    soft = moved;
  }
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < soft.length; i++) {
    const v = soft[i] + gauss() * noise;
    data[i * 4] = data[i * 4 + 1] = data[i * 4 + 2] = v;
    data[i * 4 + 3] = 255;
  }
  return { data, width, height, modules: qr.size };
}

/** The same picture made smaller, by averaging, as drawImage() does. */
export function shrink({ data, width, height }, longest) {
  const scale = Math.min(1, longest / Math.max(width, height));
  if (scale === 1) return { data, width, height };
  const w = Math.round(width * scale), h = Math.round(height * scale);
  const out = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const x0 = x / w * width, x1 = (x + 1) / w * width, y0 = y / h * height, y1 = (y + 1) / h * height;
    let sum = 0, area = 0;
    for (let yy = Math.floor(y0); yy < y1; yy++) for (let xx = Math.floor(x0); xx < x1; xx++) {
      const a = (Math.min(xx + 1, x1) - Math.max(xx, x0)) * (Math.min(yy + 1, y1) - Math.max(yy, y0));
      sum += a * data[(Math.min(yy, height - 1) * width + Math.min(xx, width - 1)) * 4];
      area += a;
    }
    const i = (y * w + x) * 4;
    out[i] = out[i + 1] = out[i + 2] = sum / area;
    out[i + 3] = 255;
  }
  return { data: out, width: w, height: h };
}
