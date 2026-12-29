// Video calls on screen: who is in it, the buttons, the question when somebody calls, and a line at the top while a call
// goes on behind something else. What it does is in ../call/call.js.

import { Call } from '../call/call.js';
import { listenTo, openMicrophone, ring, wakeSound } from '../parts/sound.js';
import { makeVideo } from '../parts/media.js';
import { wordFor } from '../parts/catalogue.js';
import { listed } from '../rooms/rooms.js';
import { chat } from './chat.js';
import { button, el } from './dom.js';
import { icon } from './icons.js';

const PICTURE = { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } };
const RING_MS = 30000;
const TOO_SOON_MS = 600;         // the question may come up right under a finger that was after something else
const BUZZ = [500, 250, 500, 1600];

const the = link => `the ${link.name}`;
const clock = ms => { const s = Math.floor(ms / 1000), two = n => String(n).padStart(2, '0'); return `${Math.floor(s / 60)}:${two(s % 60)}`; };

// The microphone, and maybe the camera. With one question for both, and without a camera if there's only that problem.
async function open({ audio, video }) {
  if (video === 'screen') {
    const stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: 30 } } });
    for (const track of stream.getVideoTracks()) track.contentHint = 'detail';   // rather sharp than smooth
    return stream;
  }
  const picture = video && { facingMode: { ideal: video }, ...PICTURE };
  if (!audio) return navigator.mediaDevices.getUserMedia({ video: picture });
  const how = { echoCancellation: true, noiseSuppression: true };
  try { return await openMicrophone(how, picture); } catch (err) {
    if (!video) throw err;
    console.warn('Call: without a camera, because:', err.name, err.message);
    return openMicrophone(how);
  }
}

// ---------- one call at a time, whatever is on screen ----------

let current = null;              // the room with the call we are in
let shown = null;                // the room whose call is on screen
let ui = null;                   // from mountCalls()
let hushed = false;              // the call's sound is off here, because it howled
const calling = new Map();       // room -> the link that calls there, until someone here has reacted
const troubles = new WeakMap();  // room -> what went wrong, in words

/** The room with the call we are in, if any. */
export const inCall = () => current;

const callOf = room => room.apps.call ??= makeCall(room);
function makeCall(room) {
  const call = new Call({
    links: () => room.links.filter(l => l.apps?.includes('call')),
    send: (msg, link) => { if (link) room.send(msg, link); else for (const l of room.links) if (l.apps?.includes('call')) room.send(msg, l); },
    options: link => room.media(link), open,
  });
  // Everyone's sound. It isn't part of any screen, so it goes on behind all of them. (And it's an element that plays it,
  // because then all browsers know what not to pick up with the microphone.)
  const voices = new Map();      // link id -> { voice, ear }
  function speak(id, stream) {
    const { voice = new Audio(), ear } = voices.get(id) ?? {};
    ear?.stop();
    if (!voice.isConnected) document.body.append(voice);         // some browsers play only what is in the page
    voice.srcObject = stream;
    voice.play().catch(err => {
      if (err.name === 'NotAllowedError') document.addEventListener('click', () => voice.play().catch(() => {}), { once: true });
    });
    // In the same room each device hears the other one, and then it howls. It takes a quiet loudspeaker to end that.
    voices.set(id, { voice, ear: listenTo(stream, { onHowl() { if (!hushed) hush(room, true); } }) });
  }
  call.addEventListener('change', () => {
    for (const [id, { voice, ear }] of voices) if (!call.active || !call.members.has(id)) { ear.stop(); voice.pause(); voice.srcObject = null; voice.remove(); voices.delete(id); }
    if (call.active) for (const { id, stream } of call.members.values()) if (stream && voices.get(id)?.voice.srcObject !== stream) speak(id, stream);
    for (const { voice } of voices.values()) voice.muted = hushed;
    if (current === room && call.state === 'idle') current = null;
    if (calling.has(room) && !call.members.size) missed(room);
    ui?.draw();
    room.dispatchEvent(new CustomEvent('change'));
  });
  return call;
}

function hush(room, on) {
  hushed = on;
  callOf(room).dispatchEvent(new CustomEvent('change'));
}

/** Join the call in this room, or start one. Right in the tap that wants it. What goes wrong is in `troubles`. */
async function join(room, video) {
  const call = callOf(room);
  if (current && current !== room) callOf(current).leave();
  current = room;
  hushed = false;
  calling.delete(room);
  troubles.delete(room);
  wakeSound();
  ui?.quiet();
  await call.join({ video }).catch(err => {
    console.warn('Call:', err.name, err.message);
    troubles.set(room, err.name === 'NotAllowedError' ? 'The browser doesn\'t let this page use the microphone. Allow it in the browser\'s settings for this page, then try again.'
      : err.name === 'NotFoundError' ? 'This device has no microphone.' : 'The microphone didn\'t start. Another app may be using it.');
    call.dispatchEvent(new CustomEvent('change'));
  });
}

const at = () => new Date().toLocaleTimeString([], { timeStyle: 'short' });
/** They've given up, and nobody here has said anything. */
function missed(room) {
  const link = calling.get(room);
  calling.delete(room);
  chat.note(room, `Missed a call from ${the(link)} at ${at()}`);
  room.seen('call');             // that they are calling
  room.news('call', link, `Missed call, ${at()}`);
}

/**
 * `bar`: a line for the call that goes on behind something else. `sheet`: the question when somebody calls, see
 * index.html. `busy()`: is this no time for questions? `visit(room)`: go to the call there. `freeCamera()`: stop whatever
 * else uses it, since many phones run only one at a time.
 */
export function mountCalls({ bar, sheet, busy, visit, freeCamera, onChange = () => {} }) {
  const $ = name => sheet.querySelector(`#ringing-${name}`);
  const text = el('span'), line = el('p', {}, icon('call', 20), text);
  let stop = null;
  // An iPhone lets a page start its sound only in a tap, and after that by itself. So the first tap has to do, whatever it
  // was for, or it couldn't ring.
  if (navigator.audioSession) document.addEventListener('click', () => wakeSound(), { once: true });
  bar.append(el('div', { className: 'lent' }, line, button('Open', () => visit(current)), button('Hang up', () => callOf(current).leave())));

  return ui = {
    draw() {
      const room = current, call = room && callOf(room);
      bar.hidden = !call?.active || shown === room;
      if (!bar.hidden) text.textContent = call.members.size ? `In a call with ${listed([...call.members.keys()].map(id => `the ${room.nameOf(id)}`))}` : 'Nobody else is in the call yet';
      if (stop && !calling.has(stop.room)) this.quiet();
      onChange();
    },
    /** Somebody calls. Ask, and make some noise. Returns whether there was room for the question. */
    ring(room, link) {
      if (busy() || document.querySelector('dialog[open]')) return false;
      const yes = $('yes'), other = $('other'), { video } = callOf(room).members.get(link.id);
      yes.textContent = video ? 'Answer with video' : 'Answer';
      other.textContent = video ? 'Answer without video' : 'Answer with video';
      $('title').textContent = `The ${link.name} is calling${room.kind === 'one' ? '' : room.kind === 'all' ? ' everyone' : ` ${listed(['you', ...room.links.filter(l => l !== link).map(the)])}`}`;
      let bell = null, ended = false;
      const touched = navigator.userActivation?.hasBeenActive !== false;     // or the browser allows neither
      const buzz = () => { if (touched) navigator.vibrate?.(BUZZ); };
      const chime = () => { if (!ended) bell = ring(chime); };
      if (touched && !current) chime();
      buzz();
      const again = setInterval(buzz, BUZZ.reduce((a, b) => a + b)), over = setTimeout(() => {
        this.quiet();
        room.news('call', link, 'Is calling');
      }, RING_MS);
      stop = { room, end() { ended = true; bell?.(); clearInterval(again); clearTimeout(over); if (touched) navigator.vibrate?.(0); } };
      for (const b of [yes, other]) b.disabled = true;
      setTimeout(() => { for (const b of [yes, other]) b.disabled = false; }, TOO_SOON_MS);
      $('exposed').hidden = !room.links.some(l => l.way?.relayed);
      const answer = video => { freeCamera(); join(room, video); visit(room); };
      yes.onclick = () => answer(video);
      other.onclick = () => answer(!video);
      const no = () => {
        calling.delete(room);
        callOf(room).refuse();
        this.quiet();
      };
      $('no').onclick = no;
      sheet.oncancel = no;       // Esc, or Back
      sheet.showModal();
      return true;
    },
    quiet() {
      stop?.end();
      stop = null;
      if (sheet.open) sheet.close();
    },
  };
}

// ---------- the app ----------

const inIt = (room, name) => { const all = [...callOf(room).members.keys()].map(name); return `${listed(all)} ${all.length > 1 ? 'are' : 'is'} in a call`; };

/** The app: see index.js for what it consists of. */
export const call = {
  label: 'Call',
  dark: true,
  about(room) {
    const { active, members } = callOf(room);
    return active ? 'Going on now' : members.size ? inIt(room, id => room.nameOf(id)) : room.unread.call ? 'You missed a call' : 'See and hear each other';
  },

  receive(room, link, msg) {
    if (!/^call(-no|-media)?$/.test(msg.type)) return false;
    const result = callOf(room).receive(link, msg);
    if (result === 'ringing') {
      calling.set(room, link);
      if (!ui?.ring(room, link)) room.news('call', link, 'Is calling');
    }
    return true;
  },
  catchUp(room, link) { room.apps.call?.joined(link); },
  left(room, link) { room.apps.call?.left(link); },
  moved(room, link) { room.apps.call?.moved(link); },

  open(room, { here }) {
    const us = callOf(room), tiles = new Map(), sizes = new ResizeObserver(() => { for (const { suit } of tiles.values()) suit(); });
    const words = el('p', { className: 'call-text', role: 'status' }), problem = el('p', { className: 'notice', hidden: true });
    const withVideo = button('', () => join(room, true), { className: 'wide' }), voice = button('', () => join(room, false), { className: 'secondary wide' });
    const relayed = el('p', { className: 'hint', textContent: 'You\'re connected through a relay. With video, that uses up to 0.8 GB an hour of what it allows.' });
    const lobby = el('div', { className: 'lobby' }, words, withVideo, voice, relayed);
    const howled = el('p', { className: 'notice', role: 'status', hidden: true }, 'It squealed, because the devices are close together. So the sound is off here.', button('Turn it on', () => hush(room, false)));
    const stage = el('div', { className: 'call-stage' });
    const round = (name, label, onclick, props = {}) => el('button', { type: 'button', className: 'call-key', 'aria-label': label, title: label, onclick, ...props }, icon(name, 26));
    const mic = round('microphone', 'Microphone', () => us.mute(us.audio)), cam = round('camera', 'Camera', () => see(us.video && !us.screen ? null : us.side));
    // A phone has two cameras. A computer has a screen that it can share.
    const computer = wordFor(here) === 'computer', turn = round('turn', 'Other camera', () => see(us.side === 'user' ? 'environment' : 'user')), screen = round('present', 'Show the screen', () => see(us.screen ? null : 'screen'), { className: 'call-key present' });
    const keys = el('div', { className: 'call-keys' }, mic, cam, computer ? screen : turn, round('hangup', 'Hang up', () => us.leave(), { className: 'call-key hang-up' }));
    const time = el('span', { className: 'call-time' }), head = el('p', { className: 'call-head' }, time), busy = el('div', { className: 'call-on' }, head, howled, stage, keys);
    const node = el('div', { className: 'call' }, problem, lobby, busy);

    async function see(what) {
      for (const b of [cam, turn, screen]) b.disabled = true;
      troubles.delete(room);
      await us.show(what).catch(err => {
        console.warn('Call: the picture:', err.name, err.message);
        if (what !== 'screen') troubles.set(room, 'The camera didn\'t start.');    // or nobody picked one
      });
      for (const b of [cam, turn, screen]) b.disabled = false;
      draw();
    }

    // `mine`: what the others see of us. Its sound isn't played here, and neither is theirs: that's what the voices are for.
    function tileFor(id, mine = false) {
      let tile = tiles.get(id);
      if (!tile) {
        const video = makeVideo(), name = el('span', { className: 'call-name' });
        tile = { video, name, node: el('div', { className: `call-tile${mine ? ' mine' : ''}`, 'data-id': id }, el('span', { className: 'call-face' }, icon(wordFor(mine ? here : room.nameOf(id)), 44)), video, name) };
        tiles.set(id, tile);
        // It fills its place, unless that would leave next to nothing of an upright picture. A tap shows it the other way.
        // A screen is there to be read, so all of it.
        const { node } = tile;
        let tapped = false;
        tile.suit = () => { if (!tapped) node.toggleAttribute('data-whole', !!tile.screen || (video.videoHeight > video.videoWidth && node.clientWidth > node.clientHeight)); };
        video.addEventListener('resize', tile.suit);
        sizes.observe(node);
        if (!mine) node.onclick = () => { tapped = true; node.toggleAttribute('data-whole'); };
      }
      return tile;
    }
    function fill(tile, { stream, video, audio, screen }, name) {
      const [track] = stream?.getVideoTracks() ?? [];
      if (tile.video.srcObject !== stream || tile.track !== track) tile.video.srcObject = stream;   // or it may go on showing the last one
      Object.assign(tile, { track, screen });
      tile.suit();
      tile.node.toggleAttribute('data-dark', !video || !stream);
      tile.name.replaceChildren(...(audio ? [] : [icon('muted', 16)]), name);
    }

    function draw() {
      const { members } = us, able = room.links.filter(l => l.apps?.includes('call')), trouble = troubles.get(room);
      problem.hidden = !trouble;
      problem.textContent = trouble ?? '';
      lobby.hidden = us.state !== 'idle';
      busy.hidden = us.state === 'idle';
      words.textContent = !navigator.mediaDevices ? 'Here the browser gives this page no microphone. That takes an address with https.'
        : members.size ? inIt(room, id => `the ${room.nameOf(id)}`).replace(/^t/, 'T') : able.length ? `Call ${listed(able.map(the))}?` : 'Nobody here can take a call. That needs a newer pair2peer on the other device.';
      withVideo.textContent = members.size ? 'Join with video' : 'Video call';
      voice.textContent = members.size ? 'Join without video' : 'Voice only';
      for (const b of [withVideo, voice]) b.hidden = !able.length || !navigator.mediaDevices;
      relayed.hidden = !able.some(l => l.way?.relayed);
      if (us.state === 'idle') return;
      for (const [id, tile] of tiles) if (id !== 'mine' && !members.has(id)) { tile.video.srcObject = null; tile.node.remove(); tiles.delete(id); }
      const mine = tileFor('mine', true), wanted = able.filter(l => !us.refused.includes(l.id));
      fill(mine, us, 'You');
      mine.video.classList.toggle('mirrored', us.side === 'user' && !us.screen);
      for (const m of members.values()) fill(tileFor(m.id), m, `${room.nameOf(m.id)}${m.stream ? '' : ', connecting…'}`);
      const nodes = [...[...members.keys()].map(id => tiles.get(id).node), mine.node];
      if (nodes.length !== stage.childElementCount || nodes.some((n, i) => stage.children[i] !== n)) stage.replaceChildren(...nodes);
      stage.dataset.count = members.size;
      // Taken out of the page and put back in, or with something new to show, they stand still.
      for (const { video } of tiles.values()) if (video.srcObject && video.paused) video.play().catch(() => {});
      mic.setAttribute('aria-pressed', String(us.audio));
      cam.setAttribute('aria-pressed', String(us.video && !us.screen));
      screen.setAttribute('aria-pressed', String(us.screen));
      mic.firstChild.replaceWith(icon(us.audio ? 'microphone' : 'muted', 26));
      cam.firstChild.replaceWith(icon(us.video && !us.screen ? 'camera' : 'nocamera', 26));
      howled.hidden = !hushed;
      turn.hidden = !us.video;
      screen.hidden = !navigator.mediaDevices.getDisplayMedia;
      const waiting = us.state === 'starting' ? `Allow the microphone${us.video ? ' and the camera' : ''}` : members.size ? null
        : wanted.length ? `Calling ${listed(wanted.map(the))}…` : able.length ? `${listed(able.map(the))} can't talk right now`.replace(/^t/, 'T') : 'Nobody is here any more';
      head.replaceChildren(waiting ?? time);
      tick();
    }
    const tick = () => { if (us.active) time.textContent = clock(performance.now() - us.since); };

    shown = room;
    const timer = setInterval(tick, 1000);
    room.addEventListener('change', draw);
    draw();
    ui?.draw();
    return {
      node,
      close() {
        clearInterval(timer);
        sizes.disconnect();
        room.removeEventListener('change', draw);
        for (const { video } of tiles.values()) video.srcObject = null;
        shown = null;
        ui?.draw();
      },
    };
  },
};
