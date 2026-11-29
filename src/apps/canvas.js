// Shared drawing canvas. Strokes travel in a 400x300 coordinate space (as in pair2peer 3.0),
// whatever size the canvas is on each screen.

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

export function mountCanvas({ canvas, palette, clearButton, send }) {
  const scale = 2;   // sharp lines on high-density screens
  canvas.width = W * scale;
  canvas.height = H * scale;
  const ctx = canvas.getContext('2d');
  ctx.scale(scale, scale);

  let strokes = [];
  let color = '#000000';
  let current = null;

  function segment(a, b, strokeColor) {
    ctx.strokeStyle = strokeColor;
    ctx.lineWidth = 2.5;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
  }

  function drawStroke(s) {
    s.points.forEach((p, i) => segment(s.points[Math.max(0, i - 1)], p, s.color));
  }

  function paint() {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, W, H);
    strokes.forEach(drawStroke);
  }

  function toCanvas(event) {
    const r = canvas.getBoundingClientRect();
    return {
      x: clamp(Math.round(((event.clientX - r.left) * W) / r.width), 0, W),
      y: clamp(Math.round(((event.clientY - r.top) * H) / r.height), 0, H),
    };
  }

  canvas.addEventListener('pointerdown', event => {
    event.preventDefault();
    canvas.setPointerCapture?.(event.pointerId);
    const p = toCanvas(event);
    current = { color, points: [p] };
    segment(p, p, color);
  });

  canvas.addEventListener('pointermove', event => {
    if (!current) return;
    const p = toCanvas(event);
    const prev = current.points[current.points.length - 1];
    if (p.x === prev.x && p.y === prev.y) return;
    if (current.points.length < MAX_POINTS) current.points.push(p);
    segment(prev, p, current.color);
  });

  const finish = () => {
    if (!current) return;
    const stroke = current;
    current = null;
    strokes.push(stroke);
    send({ type: 'add-stroke', stroke });
  };
  canvas.addEventListener('pointerup', finish);
  canvas.addEventListener('pointercancel', finish);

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
    receive(msg) {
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
          send({ type: 'state-sync', state: { canvas: { strokes } } });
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
