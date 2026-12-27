// Shared drawing canvas. Strokes travel in a coordinate space 400 wide and 540 high, whatever size the canvas is on
// each screen. The others see a stroke while it's being drawn (stroke-part), and get the whole of it when it's done
// (add-stroke), which is what counts. Versions before 3.18 only know the latter, and only show the upper 300.

import { MAX_MESSAGE_BYTES, encodeMessage, utf8ByteLength } from '../net/protocol.js';
import { el } from './dom.js';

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

/** The drawing of a room, whether or not anyone here is looking at it. `send(msg)`: to all in it. */
export class Board {
  strokes;
  #send;
  #live = new Map();            // who -> { number, last, count }, the strokes that others are drawing
  #number = 0;                  // of the stroke somebody draws here
  #view = null;

  constructor(send, strokes = []) {
    this.#send = send;
    this.strokes = strokes;
  }

  get strokeCount() { return this.strokes.length; }

  /** Show it, and let someone draw. Returns a function that ends that. */
  mount({ canvas, palette, clearButton }) {
    const scale = 2;              // sharp lines on high-density screens
    canvas.width = W * scale;
    canvas.height = H * scale;
    const ctx = canvas.getContext('2d');
    ctx.scale(scale, scale);

    let color = '#000000';
    let current = null;
    let activePointerId = null;
    let sent = 0;                 // how many of its points the others have
    let timer = null;

    function applyStrokeStyle(strokeColor) {
      ctx.strokeStyle = strokeColor;
      ctx.lineWidth = 2.5;
      ctx.lineCap = ctx.lineJoin = 'round';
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

    const sendPart = () => {
      timer = null;
      if (!current || sent === current.points.length) return;
      this.#send({ type: 'stroke-part', number: this.#number, color: current.color, points: current.points.slice(sent) });
      sent = current.points.length;
    };

    const paint = () => {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, W, H);
      this.strokes.forEach(drawStroke);
      if (current) drawStroke(current);
      this.#live.clear();         // what others are drawing right now comes back when they're done with it
    };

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
      this.#number++;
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
      if (!current || (event && event.pointerId !== activePointerId)) return;
      const stroke = current;
      current = null;
      activePointerId = null;
      if (this.strokes.length < MAX_STROKES) {
        this.strokes.push(stroke);
        this.#send({ type: 'add-stroke', number: this.#number, stroke });
      }
    };
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) canvas.addEventListener(type, finish);

    for (const button of palette.querySelectorAll('[data-color]')) {
      button.addEventListener('click', () => {
        color = button.dataset.color;
        for (const b of palette.querySelectorAll('[data-color]')) b.setAttribute('aria-pressed', String(b === button));
      });
    }

    clearButton.addEventListener('click', () => {
      this.strokes = [];
      paint();
      this.#send({ type: 'clear-canvas' });
    });

    paint();
    const view = this.#view = { segment, drawStroke, paint };
    return () => {
      finish();
      clearTimeout(timer);
      if (this.#view === view) this.#view = null;
    };
  }

  #part(who, msg) {
    const part = cleanStroke(msg);
    if (!part || !Number.isInteger(msg.number) || !this.#view) return;
    let stroke = this.#live.get(who);
    if (stroke?.number !== msg.number) this.#live.set(who, stroke = { number: msg.number, last: part.points[0], count: 0 });
    for (const p of part.points) {
      this.#view.segment(stroke.last, p, part.color);
      stroke.last = p;
      stroke.count++;
    }
  }

  /** `reply` sends to whoever `msg` came from, and `who` tells them from others. Returns whether it was for a board. */
  receive(msg, reply = this.#send, who = null) {
    switch (msg.type) {
      case 'stroke-part':
        this.#part(who, msg);
        return true;
      case 'add-stroke': {
        const stroke = cleanStroke(msg.stroke), seen = this.#live.get(who);
        this.#live.delete(who);
        if (stroke && this.strokes.length < MAX_STROKES) {
          this.strokes.push(stroke);
          if (seen?.number !== msg.number || seen?.count !== stroke.points.length) this.#view?.drawStroke(stroke);
        }
        return true;
      }
      case 'clear-canvas':
        this.strokes = [];
        this.#view?.paint();
        return true;
      case 'request-state':
        reply({ type: 'state-sync', state: { canvas: { strokes: fitStrokesForSync(this.strokes) } } });
        return true;
      case 'state-sync': {
        const list = msg.state?.canvas?.strokes;
        if (Array.isArray(list) && !this.strokes.length) {   // we have asked, and maybe someone has been faster
          this.strokes = list.map(cleanStroke).filter(Boolean).slice(0, MAX_STROKES);
          this.#view?.paint();
        }
        return true;
      }
      default:
        return false;
    }
  }
}

const COLORS = { Black: '#000000', Red: '#ef4444', Blue: '#3b82f6', Green: '#10b981' };
const boardOf = room => room.apps.draw ??= newBoard(room);
/** `strokes`: what somebody has kept (the hub in lab/super-hub). */
export const newBoard = (room, strokes) => new Board(msg => room.send(msg), strokes);

/** The app: see index.js for what it consists of. */
export const draw = {
  label: 'Draw',
  about: 'Everyone on the same sheet',
  receive(room, link, msg) {
    const board = boardOf(room), before = board.strokeCount;
    if (!board.receive(msg, answer => room.send(answer, link), link.id)) return false;
    if (msg.type === 'add-stroke' && board.strokeCount > before) room.news('draw', link, room.unread.draw ? '' : 'Draws something');
    return true;
  },
  /** Have `link` tell us what's on it so far, if there's nothing here yet. */
  catchUp(room, link) { if (!boardOf(room).strokeCount) room.send({ type: 'request-state' }, link); },
  count: room => boardOf(room).strokeCount,
  open(room) {
    const canvas = el('canvas', { id: 'board', className: 'board', 'aria-label': 'Shared drawing: changes appear on every screen' });
    const clearButton = el('button', { id: 'clear-canvas', type: 'button', className: 'secondary', textContent: 'Clear' });
    const palette = el('div', { id: 'palette', className: 'palette' }, ...Object.entries(COLORS).map(([label, color], i) => {
      const node = el('button', { type: 'button', 'data-color': color, 'aria-pressed': String(!i), 'aria-label': label });
      node.style.setProperty('--c', color);
      return node;
    }), clearButton);
    return { node: el('div', {}, palette, canvas), close: boardOf(room).mount({ canvas, palette, clearButton }) };
  },
};
