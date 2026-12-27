// Air hockey on a table made of two phones, lying top to top. Each shows its own half, with its goal at the bottom, and
// only one of them at a time has the puck: when it crosses the edge, that phone hands it over.
//
// Lengths are in widths of the table, whatever the size of the screens, and times in seconds.

import { el } from '../apps/dom.js';

export const WINS = 7;
export const PUCK = 0.065, MALLET = 0.1, GOAL = 0.42;   // radii, and how wide the goal is
const FASTEST = 5, SLOWEST = 0.02;
const FRICTION = 0.25;           // how much of its speed the puck loses in a second
const BOUNCE = 0.92;
const STEP = 1 / 480;            // physics in steps so small that nothing jumps over anything

// Moves: { goal: true } by whoever let one in. They get the puck.
export const rules = {
  start: () => ({ score: [0, 0], serves: 0, over: false, winner: null }),
  play(state, who, { goal } = {}) {
    if (state.over || goal !== true) return null;
    const score = state.score.with(1 - who, state.score[1 - who] + 1), over = score[1 - who] >= WINS;
    return { score, serves: who, over, winner: over ? 1 - who : null };
  },
};

/** One half of the table, `height` widths high. y counts from the edge to the other phone down to our goal. */
export class Half {
  puck = null;                   // { x, y, vx, vy } while it's here
  mallet = { x: 0.5, y: 0, vx: 0, vy: 0 };
  target = null;                 // where the finger is

  constructor(height) {
    this.height = height;
    this.mallet.y = height - 0.3;
  }

  serve() { this.puck = { x: 0.5, y: this.height * 0.45, vx: 0, vy: 0 }; }
  /** It comes over from the other half, where left is right. */
  take({ x, vx, vy }) { this.puck = { x: 1 - x, y: -PUCK, vx: -vx, vy: Math.max(0.05, -vy) }; }

  /** `seconds` later. Returns what has happened, in order: 'wall', 'hit', 'goal' or { over: puck }. */
  move(seconds) {
    const events = [];
    for (let t = 0; t < seconds; t += STEP) {
      this.#moveMallet(STEP);
      const what = this.puck && this.#movePuck(STEP);
      if (what) events.push(what);
    }
    return events;
  }

  // It follows the finger, but not through walls, nor over the edge, nor at any speed.
  #moveMallet(dt) {
    const m = this.mallet, to = this.target ?? m;
    const x = Math.min(1 - MALLET, Math.max(MALLET, to.x)), y = Math.min(this.height - MALLET, Math.max(MALLET, to.y));
    const dx = x - m.x, dy = y - m.y, far = Math.hypot(dx, dy), most = 6 * dt, k = far > most ? most / far : 1;
    // Its speed counts when it hits, and fingers are only measured every 8 to 16 ms, so smooth that out.
    const smooth = Math.min(1, dt / 0.02);
    m.vx += ((dx * k) / dt - m.vx) * smooth;
    m.vy += ((dy * k) / dt - m.vy) * smooth;
    m.x += dx * k;
    m.y += dy * k;
  }

  #movePuck(dt) {
    const p = this.puck, m = this.mallet;
    let what = null;
    const slower = 1 - FRICTION * dt;
    p.vx *= slower;
    p.vy *= slower;
    p.x += p.vx * dt;
    p.y += p.vy * dt;
    // The mallet weighs far more than the puck.
    const dx = p.x - m.x, dy = p.y - m.y, d = Math.hypot(dx, dy) || 1e-6, touch = PUCK + MALLET;
    if (d < touch) {
      const nx = dx / d, ny = dy / d, towards = (p.vx - m.vx) * nx + (p.vy - m.vy) * ny;
      if (towards < 0) {
        p.vx -= (1 + BOUNCE) * towards * nx;
        p.vy -= (1 + BOUNCE) * towards * ny;
        what = 'hit';
      }
      p.x = m.x + nx * touch;
      p.y = m.y + ny * touch;
    }
    const speed = Math.hypot(p.vx, p.vy);
    if (speed > FASTEST) { p.vx *= FASTEST / speed; p.vy *= FASTEST / speed; }
    if (speed < SLOWEST) p.vx = p.vy = 0;
    for (const [wall, way] of [[PUCK, 1], [1 - PUCK, -1]]) {
      if ((p.x - wall) * way >= 0) continue;
      p.x = wall;
      if (p.vx * way < 0) { p.vx *= -BOUNCE; what ??= 'wall'; }
    }
    const inGoal = Math.abs(p.x - 0.5) < GOAL / 2 - PUCK * 0.6;
    if (p.y > this.height - PUCK && !inGoal) {
      p.y = this.height - PUCK;
      if (p.vy > 0) { p.vy *= -BOUNCE; what ??= 'wall'; }
    }
    if (p.y > this.height + PUCK) { this.puck = null; return 'goal'; }
    // The mallet may have pushed it against the edge: it has to go over there, too.
    if (p.y < -PUCK && p.vy <= 0) { this.puck = null; return { over: { x: p.x, vx: p.vx, vy: Math.min(p.vy, -0.05) } }; }
    return what;
  }
}

const COLORS = { ink: '#101b3b', line: '#42528a', puck: '#ffc83d', us: '#4a78ff', them: '#e5484d' };

/** See apps/games.js. */
export function view({ match, name, tick, changed }) {
  const canvas = el('canvas', { className: 'hockey', 'aria-label': 'Your half of the table' }), pen = canvas.getContext('2d');
  const node = el('div', { className: 'fills hockey-table' }, canvas);
  const other = 1 - match.me;
  let half = null, unit = 1, frame = null, before = 0, flash = 0, seen = -1;
  let there = false;             // do they have the table open?

  const goals = () => match.state.score[0] + match.state.score[1];
  function size() {
    const { width, height } = node.getBoundingClientRect(), scale = Math.min(3, devicePixelRatio || 1);
    if (!width || !height) return;
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    unit = canvas.width;
    const h = canvas.height / canvas.width;
    if (!half) half = new Half(h);
    half.height = h;
  }

  function paint() {
    const h = canvas.height, circle = (x, y, r) => { pen.beginPath(); pen.arc(x * unit, y * unit, r * unit, 0, 7); };
    pen.fillStyle = flash > 0 ? '#1b2850' : COLORS.ink;
    pen.fillRect(0, 0, unit, h);
    pen.strokeStyle = COLORS.line;
    pen.lineWidth = unit / 130;
    circle(0.5, 0, 0.2);
    pen.stroke();
    pen.beginPath();
    pen.moveTo(0, 0);
    pen.lineTo(unit, 0);
    pen.stroke();
    // Our goal, and the score as each of the two sees it from its end.
    pen.fillStyle = COLORS.them;
    pen.fillRect((0.5 - GOAL / 2) * unit, h - unit / 60, GOAL * unit, unit / 60);
    pen.fillStyle = COLORS.line;
    pen.font = `700 ${unit * 0.22}px system-ui, sans-serif`;
    pen.textAlign = 'center';
    pen.textBaseline = 'middle';
    pen.fillText(match.state.score[match.me], 0.5 * unit, h * 0.62);
    pen.font = `700 ${unit * 0.09}px system-ui, sans-serif`;
    pen.fillText(match.state.score[other], 0.5 * unit, unit * 0.09);
    const { mallet, puck } = half;
    pen.fillStyle = COLORS.us;
    circle(mallet.x, mallet.y, MALLET);
    pen.fill();
    pen.fillStyle = COLORS.ink;
    circle(mallet.x, mallet.y, MALLET * 0.45);
    pen.fill();
    if (puck) { pen.fillStyle = COLORS.puck; circle(puck.x, puck.y, PUCK); pen.fill(); }
  }

  function step(now) {
    frame = requestAnimationFrame(step);
    const dt = Math.min(0.1, (now - before) / 1000);
    before = now;
    flash -= dt;
    if (!match.state.over) for (const what of half.move(dt)) {
      if (what === 'goal') { match.play({ goal: true }); flash = 0.4; tick(1); navigator.vibrate?.(120); }
      else if (what.over) match.tell({ puck: what.over, goals: goals() });
      else tick(what === 'hit' ? Math.min(1, Math.hypot(half.puck?.vx ?? 1, half.puck?.vy ?? 1) / 3) : 0.25);
    }
    paint();
  }
  const onLive = ({ detail: { who, here, puck, goals: when } }) => {
    if (who !== other) return;
    if (typeof here === 'boolean') {
      if (here && !there) match.tell({ here: true });
      if (here !== there || !here) seen = -1;        // whoever serves starts again: the puck may have been there
      there = here;
      result.draw();
      changed();
    } else if (half && when === goals() && [puck?.x, puck?.vx, puck?.vy].every(Number.isFinite)) half.take({ x: Math.min(1, Math.max(0, puck.x)), vx: puck.vx, vy: puck.vy });
  };
  const at = e => { const r = canvas.getBoundingClientRect(); half.target = { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.width }; };
  canvas.addEventListener('pointerdown', e => { canvas.setPointerCapture(e.pointerId); at(e); });
  canvas.addEventListener('pointermove', e => { if (e.pressure || e.buttons) at(e); });
  const watcher = new ResizeObserver(size);
  watcher.observe(node);
  match.addEventListener('live', onLive);
  match.tell({ here: true });

  const result = {
    node,
    draw() {
      if (!half) size();
      if (!half) return void requestAnimationFrame(() => { if (!result.closed) result.draw(); });
      // A new round: whoever let one in serves.
      if (goals() !== seen) {
        seen = goals();
        half.puck = null;
        if (there && match.state.serves === match.me && !match.state.over) half.serve();
      }
      if (!frame) { before = performance.now(); frame = requestAnimationFrame(step); }
    },
    says: () => (there || match.state.over ? null : `Waiting for ${name(other)} to open it`),
    close() {
      result.closed = true;
      cancelAnimationFrame(frame);
      watcher.disconnect();
      match.removeEventListener('live', onLive);
      match.tell({ here: false });
    },
    half: () => half,
  };
  return result;
}

export const hockey = {
  label: 'Air hockey', about: 'Two phones, top to top, make the table', seats: 2, rules, view, dark: true, players: true,
  how: 'Put the two phones on a table with their top edges touching. Each plays from the bottom of their own phone.',
};
