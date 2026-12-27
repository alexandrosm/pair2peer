// Where devices are, from how far apart they are. That leaves open which way is up, and whether it's mirrored.

const ROUNDS = 200, STARTS = 12;

/** How badly these places fit: the average error in metres, with more weight on large ones. */
export function misfit(places, distances) {
  let sum = 0, n = 0;
  places.forEach((p, i) => places.forEach((q, j) => {
    const d = i < j && distances[i][j];
    if (typeof d !== 'number') return;
    sum += (Math.hypot(p.x - q.x, p.y - q.y) - d) ** 2;
    n++;
  }));
  return n ? Math.sqrt(sum / n) : 0;
}

// Stress majorization: everyone moves to where the others, on average, would have them, over and over.
function settle(places, distances) {
  const now = places.map(p => ({ ...p }));
  for (let round = 0; round < ROUNDS; round++) {
    let moved = 0;
    now.forEach((p, i) => {
      let x = 0, y = 0, n = 0;
      now.forEach((q, j) => {
        const d = i !== j && distances[i][j];
        if (typeof d !== 'number') return;
        const dx = p.x - q.x, dy = p.y - q.y, far = Math.hypot(dx, dy) || 1e-6;
        x += q.x + d * dx / far;
        y += q.y + d * dy / far;
        n++;
      });
      if (!n) return;
      moved = Math.max(moved, Math.hypot(x / n - p.x, y / n - p.y));
      p.x = x / n;
      p.y = y / n;
    });
    if (moved < 1e-4) break;
  }
  return now;
}

/**
 * Places { x, y } in metres for devices with these `distances`: distances[i][j], or null for those that nobody knows.
 * `before`: their places so far, or null for new ones. Then the picture doesn't jump. `random()`: from 0 to 1.
 */
export function placesFor(distances, before = [], random = Math.random) {
  const count = distances.length, size = Math.max(0.5, ...distances.flat().filter(d => typeof d === 'number'));
  const anywhere = () => ({ x: (random() - 0.5) * size, y: (random() - 0.5) * size });
  let best = null, least = Infinity;
  for (let i = 0; i < STARTS; i++) {
    const start = Array.from({ length: count }, (_, k) => (i < STARTS / 2 && before[k] ? { ...before[k] } : anywhere()));
    const places = settle(start, distances), error = misfit(places, distances);
    // Another picture has to be a lot better to take the place of the one people know.
    if (error < least * 0.7 - (i >= STARTS / 2 && before.some(Boolean) ? 0.05 : 0)) { best = places; least = error; }
    if (least < 0.02 && i < STARTS / 2 && before.every(Boolean) && before.length === count) break;
  }
  const middle = best.reduce((m, p) => ({ x: m.x + p.x / count, y: m.y + p.y / count }), { x: 0, y: 0 });
  return best.map(p => ({ x: p.x - middle.x, y: p.y - middle.y }));
}
