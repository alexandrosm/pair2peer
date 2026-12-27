// How far apart the devices of a room are, by the time that sound takes from one to the other (../ranging/). Every phone
// that takes part plays chirps and listens. With three or more it's a map.

import { openEar } from '../ranging/ear.js';
import { placesFor } from '../ranging/map.js';
import { Ranger } from '../ranging/ranger.js';
import { listed } from '../rooms/rooms.js';
import { button, el } from './dom.js';

const TOUCHING_M = 0.5;          // so close it may be that they touch
const RINGS = [0.25, 0.5, 1, 2, 5, 10, 20];
const PULSE_S = 0.6;

/** 84 cm, 1.24 m, 12.3 m */
export const inWords = far => (far < 0.995 ? `${Math.round(far * 100)} cm` : `${far.toFixed(far < 9.95 ? 2 : 1)} m`);

const stateOf = room => room.apps.distance ??= { ranger: null, others: new Set() };

/** Us in the middle, the others around, and rings that say how far away that is. */
function radar(canvas) {
  const pen = canvas.getContext('2d'), pulses = [];
  let reach = 1;                 // metres to the edge
  let seen = [];                 // where things were last, so that they glide
  return {
    pulse(id, seconds) { pulses.push({ id, at: performance.now() + seconds * 1000 }); },
    /** `points`: { id, name, x, y } in metres, we first. `lines`: { a, b, far } between two of them. */
    draw(points, lines) {
      const { width, height } = canvas.getBoundingClientRect(), scale = Math.min(3, devicePixelRatio || 1), style = getComputedStyle(canvas);
      if (canvas.width !== Math.round(width * scale) || canvas.height !== Math.round(height * scale)) { canvas.width = Math.round(width * scale); canvas.height = Math.round(height * scale); }
      pen.setTransform(scale, 0, 0, scale, 0, 0);
      pen.clearRect(0, 0, width, height);
      const edge = Math.min(width, height) / 2 - 34, [cx, cy] = [width / 2, height / 2];
      const furthest = Math.max(0.2, ...points.map(p => Math.hypot(p.x, p.y)));
      reach += (furthest * 1.12 - reach) * 0.12;
      const px = edge / reach, ring = RINGS.find(r => reach / r <= 3.4) ?? RINGS.at(-1);
      seen = points.map(p => { const old = seen.find(s => s.id === p.id) ?? p; return { ...p, x: old.x + (p.x - old.x) * 0.2, y: old.y + (p.y - old.y) * 0.2 }; });
      const at = id => { const p = seen.find(s => s.id === id); return p && [cx + p.x * px, cy + p.y * px]; };
      const [muted, text, accent] = ['--muted', '--text', '--accent'].map(name => style.getPropertyValue(name).trim());
      pen.textAlign = 'center';
      pen.textBaseline = 'middle';
      pen.font = '12px system-ui, sans-serif';
      for (let i = 1; i <= 4; i++) {
        const r = i * ring * px;
        if (r > Math.hypot(width, height) / 2) break;
        pen.strokeStyle = pen.fillStyle = muted;
        pen.globalAlpha = 0.35;
        pen.lineWidth = 1;
        pen.beginPath();
        pen.arc(cx, cy, r, 0, 7);
        pen.stroke();
        pen.globalAlpha = 0.9;
        if (r < height / 2 - 8) pen.fillText(inWords(i * ring).replace('.00', ''), cx, cy + r + 9);
      }
      const now = performance.now();
      for (let i = pulses.length - 1; i >= 0; i--) {
        const age = (now - pulses[i].at) / 1000, from = at(pulses[i].id);
        if (age > PULSE_S || !from) { if (age > 0) pulses.splice(i, 1); continue; }
        if (age < 0) continue;
        pen.globalAlpha = 0.5 * (1 - age / PULSE_S);
        pen.strokeStyle = accent;
        pen.lineWidth = 3;
        pen.beginPath();
        pen.arc(...from, 16 + 60 * age / PULSE_S, 0, 7);
        pen.stroke();
      }
      pen.globalAlpha = 1;
      for (const { a, b, far } of lines) {
        const [p, q] = [at(a), at(b)];
        if (!p || !q) continue;
        pen.strokeStyle = muted;
        pen.lineWidth = 1.5;
        pen.beginPath();
        pen.moveTo(...p);
        pen.lineTo(...q);
        pen.stroke();
        const [x, y] = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2], words = inWords(far), w = pen.measureText(words).width + 10;
        pen.fillStyle = style.getPropertyValue('--bg').trim();
        pen.fillRect(x - w / 2, y - 9, w, 18);
        pen.fillStyle = text;
        pen.fillText(words, x, y);
      }
      for (const [i, { id, name }] of points.entries()) {
        const p = at(id);
        pen.fillStyle = i ? '#0b7f4f' : '#2456e6';
        pen.beginPath();
        pen.arc(...p, 13, 0, 7);
        pen.fill();
        pen.fillStyle = text;
        pen.font = '600 14px system-ui, sans-serif';
        pen.fillText(name, Math.min(width - 50, Math.max(50, p[0])), p[1] - 24);
        pen.font = '12px system-ui, sans-serif';
      }
    },
  };
}

/** The app: see index.js for what it consists of. */
export const distance = {
  label: 'Distance',
  about: 'How far apart you are, by sound',

  receive(room, link, msg) {
    if (!/^range(-(go|heard))?$/.test(msg.type)) return false;
    const state = stateOf(room);
    if (msg.type === 'range') {
      const already = state.others.has(link.id);
      if (msg.on === true) state.others.add(link.id); else state.others.delete(link.id);
      if (msg.on === true && !already) room.news('distance', link, 'Wants to measure how far apart you are');
    }
    state.ranger?.receive(link.id, msg);
    return true;
  },

  open(room) {
    const state = stateOf(room), able = () => room.links.filter(l => l.apps?.includes('distance'));
    const canvas = el('canvas', { 'aria-hidden': 'true' }), map = el('div', { className: 'fills', hidden: true }, canvas), number = el('p', { className: 'far', role: 'status' }), hint = el('p', { className: 'hint' });
    const start = button('Start', begin, { className: 'wide' });
    const touching = button('They touch now: call this 0', () => state.ranger?.zero(room.me, near().id), { className: 'secondary', hidden: true });
    const flip = button('Mirror the map', () => { mirrored = !mirrored; }, { className: 'secondary', hidden: true });
    const node = el('div', { className: 'distance' }, map, number, hint, el('div', { className: 'keys' }, touching, flip), start);
    const picture = radar(canvas);
    let places = new Map(), mirrored = false, frame = null, starting = false, problem = '';

    const farFrom = id => state.ranger?.between(room.me, id) ?? null;
    const near = () => able().map(l => ({ id: l.id, far: farFrom(l.id) })).filter(d => d.far !== null).sort((a, b) => a.far - b.far)[0] ?? null;

    async function begin() {
      if (starting) return;
      starting = true;
      problem = '';
      draw();
      try {
        const ear = await openEar();
        if (!node.isConnected) return ear.stop();
        const ranger = state.ranger = new Ranger({ me: room.me, ear, send: (msg, id) => room.send(msg, id ? room.links.find(l => l.id === id) : null) });
        ranger.addEventListener('change', draw);
        ranger.addEventListener('chirp', e => picture.pulse(e.detail.id, e.detail.seconds));
        ranger.start();
        map.hidden = false;
        frame = requestAnimationFrame(show);
      } catch (err) {
        console.warn('No microphone:', err?.name, err?.message);
        problem = err?.name === 'NotAllowedError' ? 'The microphone is blocked. Allow it for this site in the browser\'s settings, then try again.' : err?.name === 'NotFoundError' ? 'This device has no microphone.' : `The microphone didn't start (${err?.message || err}).`;
      }
      starting = false;
      draw();
    }

    function end() {
      cancelAnimationFrame(frame);
      state.ranger?.stop();
      state.ranger = null;
      places = new Map();
    }

    function draw() {
      const { ranger } = state, there = ranger && able().filter(l => ranger.peers.has(l.id)), names = list => listed(list.map(l => `the ${l.name}`));
      start.hidden = !!ranger;
      start.disabled = starting || !able().length;
      const known = near();
      number.textContent = !ranger ? '' : known && able().filter(l => farFrom(l.id) !== null).length === 1 ? inWords(known.far) : '';
      hint.textContent = problem || (!ranger ? 'Each phone plays short chirps and listens for those of the others. Turn up the volume. Nothing is recorded, and only the times leave this phone.'
        : ranger.deaf ? 'This phone doesn\'t hear its own chirps. Turn up its volume.'
          : ranger.state === 'starting' ? 'Listening…'
            : !there.length ? `Now open Distance on ${names(able())} and press Start there, too.`
              : !known ? 'Listening for each other…' : '');
      touching.hidden = !known || known.far > TOUCHING_M;
      flip.hidden = places.size < 3;
    }

    // Lay out those whose distances we know, and draw.
    let laidOut = 0;
    function show(now) {
      frame = requestAnimationFrame(show);
      const { ranger } = state;
      if (!ranger) return;
      const ids = [room.me, ...able().map(l => l.id).filter(id => farFrom(id) !== null)];
      if (now - laidOut > 250) {
        laidOut = now;
        const table = ids.map(a => ids.map(b => (a === b ? 0 : ranger.between(a, b)))), before = ids.map(id => places.get(id) ?? null);
        const next = ids.length === 2 ? [{ x: 0, y: 0 }, { x: 0, y: -table[0][1] }] : placesFor(table, before);
        places = new Map(ids.map((id, i) => [id, next[i]]));
        draw();
      }
      const us = places.get(room.me) ?? { x: 0, y: 0 };
      const points = ids.filter(id => places.has(id)).map(id => ({ id, name: room.nameOf(id), x: (places.get(id).x - us.x) * (mirrored ? -1 : 1), y: places.get(id).y - us.y }));
      const lines = ids.length < 3 ? [] : ids.flatMap((a, i) => ids.slice(i + 1).flatMap(b => { const far = ranger.between(a, b); return far === null ? [] : [{ a, b, far }]; }));
      picture.draw(points, lines);
    }

    const onChange = () => {
      for (const id of state.ranger?.peers ?? []) if (!room.links.some(l => l.id === id)) state.ranger.drop(id);
      for (const id of state.others) if (!room.links.some(l => l.id === id)) state.others.delete(id);
      draw();
    };
    // A page that nobody sees gets no sound.
    const onHide = () => { if (document.hidden && state.ranger) { end(); map.hidden = true; draw(); } };
    room.addEventListener('change', onChange);
    document.addEventListener('visibilitychange', onHide);
    draw();
    return { node, close() {
      room.removeEventListener('change', onChange);
      document.removeEventListener('visibilitychange', onHide);
      end();
    } };
  },
};
