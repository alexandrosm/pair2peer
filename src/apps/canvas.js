// Shared drawing canvas. Strokes travel in a coordinate space 400 wide and 540 high, whatever size the canvas is on
// each screen. The others see a stroke while it's being drawn (stroke-part), and get the whole of it when it's done
// (add-stroke), which is what counts. Versions before 3.18 only know the latter, and only show the upper 300.

import { MAX_MESSAGE_BYTES, encodeMessage, utf8ByteLength } from '../net/protocol.js';

const W = 400;
const H = 540;
const MAX_STROKES = 2000;
const MAX_POINTS = 4000;
const PART_MS = 30;             // how often to send what has been drawn since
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
  let number = 0;               // of the stroke
  let sent = 0;                 // how many of its points the others have
  let timer = null;
  const live = new Map();       // who -> { number, color, last, count }, the strokes that others are drawing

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

  function sendPart() {
    timer = null;
    if (!current || sent === current.points.length) return;
    send({ type: 'stroke-part', number, color: current.color, points: current.points.slice(sent) });
    sent = current.points.length;
  }

  function drawPart(who, msg) {
    const part = cleanStroke(msg);
    if (!part || !Number.isInteger(msg.number)) return;
    let stroke = live.get(who);
    if (stroke?.number !== msg.number) live.set(who, stroke = { number: msg.number, last: part.points[0], count: 0 });
    for (const p of part.points) {
      segment(stroke.last, p, part.color);
      stroke.last = p;
      stroke.count++;
    }
  }

  function paint() {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, W, H);
    strokes.forEach(drawStroke);
    if (current) drawStroke(current);
    live.clear();               // what others are drawing right now comes back when they're done with it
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
    number++;
    sent = 0;
    sendPart();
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
    timer ??= setTimeout(sendPart, PART_MS);
  });

  const finish = event => {
    if (!current || event.pointerId !== activePointerId) return;
    const stroke = current;
    current = null;
    activePointerId = null;
    if (strokes.length < MAX_STROKES) {
      strokes.push(stroke);
      send({ type: 'add-stroke', number, stroke });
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
    /** `reply` sends to whoever `msg` came from, and `who` tells them from others. */
    receive(msg, reply = send, who = null) {
      switch (msg.type) {
        case 'stroke-part':
          drawPart(who, msg);
          return true;
        case 'add-stroke': {
          const stroke = cleanStroke(msg.stroke), seen = live.get(who);
          live.delete(who);
          if (stroke && strokes.length < MAX_STROKES) {
            strokes.push(stroke);
            if (seen?.number !== msg.number || seen?.count !== stroke.points.length) drawStroke(stroke);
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
