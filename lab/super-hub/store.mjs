// The hub's 'store' ability: the shared drawing outlives everyone who made it.

import fs from 'node:fs';
import { fitStrokesForSync } from '../../src/apps/canvas.js';

const MAX_STROKES = 2000;
const usable = s => typeof s?.color === 'string' && Array.isArray(s.points) && s.points.length > 0 && s.points.length <= 4000;

export function mountStore(file) {
  let strokes = [];
  try { strokes = JSON.parse(fs.readFileSync(file, 'utf8')).filter(usable); } catch { /* nothing yet */ }
  const save = () => fs.writeFileSync(file, JSON.stringify(strokes));
  return {
    get strokeCount() { return strokes.length; },
    receive(msg, reply) {
      if (msg.type === 'add-stroke' && usable(msg.stroke) && strokes.length < MAX_STROKES) { strokes.push(msg.stroke); save(); }
      else if (msg.type === 'clear-canvas') { strokes = []; save(); }
      else if (msg.type === 'request-state') reply({ type: 'state-sync', state: { canvas: { strokes: fitStrokesForSync(strokes) } } });
    },
  };
}
