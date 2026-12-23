// Shared drawing canvas. Strokes travel in a 400x300 coordinate space (as in pair2peer 3.0),
// whatever size the canvas is on each screen.

import { MAX_MESSAGE_BYTES, encodeMessage, utf8ByteLength } from '../net/protocol.js';

const W = 400;
const H = 300;
const MAX_STROKES = 2000;
const MAX_POINTS = 4000;
const COLOR = /^#[0-9a-f]{6}$/i;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

function cleanStroke(stroke) {
  if (!stroke || !COLOR.test(stroke.color) || !Array.isArray(stroke.points)) return null;
  const points = stroke.points
    .slice(0, MAX_POINTS)
    .filter(p => p && Number.isFinite(p.x) && Number.isFinite(p.y))
    .map(p => ({ x: clamp(p.x, 0, W), y: clamp(p.y, 0, H) }));
  return points.length ? { color: stroke.color, points } : null;
}

/** Keeps the most recent strokes that fit inside the data channel message size limit. */
export function fitStrokesForSync(strokes, maxBytes = MAX_MESSAGE_BYTES) {
  const full = { type: 'state-sync', state: { canvas: { strokes } } };
  if (utf8ByteLength(encodeMessage(full)) <= maxBytes) return strokes;
  const kept = [];
  let bytes = utf8ByteLength('{"type":"state-sync","state":{"canvas":{"strokes":[]}}}');
  for (let i = strokes.length - 1; i >= 0; i--) {
    const cost = utf8ByteLength(JSON.stringify(strokes[i])) + (kept.length ? 1 : 0);
    if (bytes + cost > maxBytes) break;
    bytes += cost;
    kept.push(strokes[i]);
  }
  return kept.reverse();
}

export function mountCanvas({ canvas, palette, clearButton, send }) {
  const scale = 2;   // sharp lines on high-density screens
  canvas.width = W * scale;
  canvas.height = H * scale;
  const ctx = canvas.getContext('2d');
  ctx.scale(scale, scale);

  let strokes = [];
  let color = '#000000';
  let current = null;
  let activePointerId = null;

  function applyStrokeStyle(strokeColor) {
    ctx.strokeStyle = strokeColor;
    ctx.lineWidth = 2.5;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
  }

  function segment(a, b, strokeColor) {
    applyStrokeStyle(strokeColor);
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
  }

  function drawStroke(s) {
    if (!s.points.length) return;
    applyStrokeStyle(s.color);
    ctx.beginPath();
    ctx.moveTo(s.points[0].x, s.points[0].y);
    if (s.points.length === 1) {
      ctx.lineTo(s.points[0].x, s.points[0].y);
    } else {
      for (let i = 1; i < s.points.length; i++) ctx.lineTo(s.points[i].x, s.points[i].y);
    }
    ctx.stroke();
  }

  function paint() {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, W, H);
    strokes.forEach(drawStroke);
  }

  function toCanvas(event) {
    const r = canvas.getBoundingClientRect();
    if (!r.width || !r.height) return null;
    return {
      x: clamp(Math.round(((event.clientX - r.left) * W) / r.width), 0, W),
      y: clamp(Math.round(((event.clientY - r.top) * H) / r.height), 0, H),
    };
  }

  canvas.addEventListener('pointerdown', event => {
    if (activePointerId !== null) return;
    const p = toCanvas(event);
    if (!p) return;
    event.preventDefault();
    activePointerId = event.pointerId;
    canvas.setPointerCapture?.(event.pointerId);
    current = { color, points: [p] };
    segment(p, p, color);
  });

  canvas.addEventListener('pointermove', event => {
    if (!current || event.pointerId !== activePointerId) return;
    const p = toCanvas(event);
    if (!p) return;
    const prev = current.points[current.points.length - 1];
    if (p.x === prev.x && p.y === prev.y) return;
    if (current.points.length < MAX_POINTS) current.points.push(p);
    segment(prev, p, current.color);
  });

  const finish = event => {
    if (!current || event.pointerId !== activePointerId) return;
    const stroke = current;
    current = null;
    activePointerId = null;
    if (strokes.length < MAX_STROKES) {
      strokes.push(stroke);
      send({ type: 'add-stroke', stroke });
    }
  };
  canvas.addEventListener('pointerup', finish);
  canvas.addEventListener('pointercancel', finish);
  canvas.addEventListener('lostpointercapture', finish);

  for (const button of palette.querySelectorAll('[data-color]')) {
    button.addEventListener('click', () => {
      color = button.dataset.color;
      for (const b of palette.querySelectorAll('[data-color]')) b.setAttribute('aria-pressed', String(b === button));
    });
  }

  clearButton.addEventListener('click', () => {
    strokes = [];
    paint();
    send({ type: 'clear-canvas' });
  });

  paint();

  return {
    /** `reply` sends to whoever `msg` came from. */
    receive(msg, reply = send) {
      switch (msg.type) {
        case 'add-stroke': {
          const stroke = cleanStroke(msg.stroke);
          if (stroke && strokes.length < MAX_STROKES) {
            strokes.push(stroke);
            drawStroke(stroke);
          }
          return true;
        }
        case 'clear-canvas':
          strokes = [];
          paint();
          return true;
        case 'request-state':
          reply({ type: 'state-sync', state: { canvas: { strokes: fitStrokesForSync(strokes) } } });
          return true;
        case 'state-sync': {
          const list = msg.state?.canvas?.strokes;
          if (Array.isArray(list)) {
            strokes = list.map(cleanStroke).filter(Boolean).slice(0, MAX_STROKES);
            paint();
          }
          return true;
        }
        default:
          return false;
      }
    },
    get strokeCount() { return strokes.length; },
  };
}
