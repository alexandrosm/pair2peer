// The apps that use a part of the other phone (../parts/). Each opens inside the picture of that phone, waits until
// somebody there allows it, and ends when it's closed.
//
// An app is a function that gets the Use and what to call the other phone ("the Pixel 9"), and returns the elements to
// show and what to do when something changes: { body, change(), data(reading), stream(stream), stop() }.

import { PARTS, wordFor } from '../parts/catalogue.js';
import { makeVideo, still } from '../parts/media.js';
import { openMicrophone, playStream, wakeSound } from '../parts/sound.js';
import { button, copyFrom, el, holdButton } from './dom.js';
import { icon } from './icons.js';

const press = (node, on) => node.setAttribute('aria-pressed', String(!!on));
const pressed = node => node.getAttribute('aria-pressed') === 'true';
const iconButton = (name, label, onClick, props) => {
  const node = button('', onClick, { className: 'icon-button', 'aria-label': label, title: label, ...props });
  node.append(icon(name));
  return node;
};
const cap = name => name[0].toUpperCase() + name.slice(1);   // of a sentence

// ---------- see ----------

const PHOTO_MS = 15000;          // the camera focuses first, and then a few megabytes come over

function camera(use) {
  const video = makeVideo();
  video.className = 'picture';
  const light = iconButton('flashlight', 'Light', () => use.act({ light: !pressed(light) }), { hidden: true, 'aria-pressed': 'false' });
  // Their phone takes it, because its camera sees far more than the video that arrives here.
  let taking = null, since = 0, awaited = 0;
  const shoot = button('', () => {
    video.animate?.({ opacity: [0.2, 1] }, 250);
    if (!use.can.photo) return still(video).then(showPhoto);   // version 3.17 can't take one
    since = performance.now();
    awaited++;
    shoot.disabled = true;
    shoot.dataset.taking = '';
    clearTimeout(taking);
    taking = setTimeout(done, PHOTO_MS);
    use.act({ photo: true });
  }, { className: 'shutter', 'aria-label': 'Take a photo', disabled: true });
  const done = () => { shoot.disabled = false; delete shoot.dataset.taking; };
  const turn = iconButton('turn', 'Switch camera', () => use.act({ turn: true }));
  video.addEventListener('playing', () => { if (!('taking' in shoot.dataset)) shoot.disabled = false; });
  return {
    body: [video, el('div', { className: 'trigger' }, light, shoot, turn)],
    change() { light.hidden = use.can.light !== true; press(light, use.can.lit); },
    stream(stream) { video.srcObject = stream; },
    data({ photo, file }) {
      if (typeof photo !== 'boolean' || !awaited) return;
      awaited--;
      done();
      if (!file) return;
      console.log(`A photo, ${(file.size / 1e6).toFixed(1)} MB, ${((performance.now() - since) / 1000).toFixed(1)} s after the tap`);
      showPhoto(file);
    },
    stop() { clearTimeout(taking); video.srcObject = null; },
  };
}

// Over everything until it's closed, also if the connection ends meanwhile. It isn't saved by itself, because browsers
// want a tap for that. `blob`: from the camera, or a File with a name of its own.
export function showPhoto(blob) {
  const own = blob instanceof File, name = own ? blob.name : `photo-${new Date().toISOString().slice(0, 19).replace(/\D/g, '')}.${blob.type === 'image/png' ? 'png' : 'jpg'}`;
  const file = own ? blob : new File([blob], name, { type: blob.type }), url = URL.createObjectURL(file);
  const share = button('Share', () => navigator.share({ files: [file] }).catch(() => { /* they changed their mind */ }), { className: 'secondary', hidden: !navigator.canShare?.({ files: [file] }) });
  const photo = el('dialog', { className: 'photo', 'aria-label': 'Photo', onclose() {
    photo.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);   // it may still be on its way to the downloads
  } },
  iconButton('back', own ? 'Back' : 'Back to the camera', () => photo.close()),
  el('img', { src: url, alt: own ? name : 'What the camera saw' }),
  el('div', { className: 'keys' }, el('a', { className: 'button', href: url, download: name, textContent: 'Save' }), share));
  document.body.append(photo);
  photo.showModal();
}

// What somebody there points at: the newest on top.
function finds(hint, read) {
  const list = el('ol', { className: 'finds', 'aria-live': 'polite' });
  return {
    body: [el('p', { className: 'hint', textContent: hint }), list],
    data(reading) {
      const text = read(reading);
      if (!text) return;
      const row = el('div', { className: 'row' }, button('Copy', e => copyFrom(e.currentTarget, text), { className: 'secondary' }));
      if (/^https?:\/\/\S+$/i.test(text)) row.append(el('a', { className: 'button', href: text, target: '_blank', rel: 'noopener noreferrer', textContent: 'Open' }));
      list.prepend(el('li', {}, el('p', { textContent: text }), row));
      while (list.childElementCount > 50) list.lastElementChild.remove();
    },
  };
}
const scanner = (use, name) => finds(`Point ${name} at a QR code. What it says shows up here.`, ({ code }) => (typeof code === 'string' ? code.slice(0, 4000) : null));
const nfc = (use, name) => finds(`Hold a tag to the back of ${name}. What is on it shows up here.`, ({ tag, says }) => {
  const texts = (Array.isArray(says) ? says : []).filter(s => typeof s === 'string' && s).join('\n');
  return (texts || `An empty tag${typeof tag === 'string' ? `, number ${tag}` : ''}`).slice(0, 4000);
});

// ---------- hear ----------

const BARS = 60;

function microphone(use, name) {
  const bars = el('div', { className: 'wave', 'aria-hidden': 'true' }, ...Array.from({ length: BARS }, () => el('i')));
  const about = el('p', { className: 'hint', role: 'status' });
  const levels = Array(BARS).fill(0);
  let playing = null;
  const listen = on => {
    if (!playing) return;
    wakeSound();
    playing.volume = on ? 1 : 0;
    press(hear, on);
    hear.textContent = on ? 'Stop listening' : 'Listen';
    about.textContent = on ? 'Too close together, the phones start to squeal.' : `This is how loud it is at ${name}.`;
  };
  const hear = button('Listen', () => listen(!pressed(hear)), { className: 'wide', 'aria-pressed': 'false', disabled: true });
  return {
    body: [bars, about, hear],
    stream(stream) {
      playing?.stop();
      playing = playStream(stream, {
        volume: 0,
        onLevel(level) {
          levels.push(level);
          levels.shift();
          for (const [i, bar] of [...bars.children].entries()) bar.style.transform = `scaleY(${Math.max(0.03, levels[i])})`;
        },
        onHowl() {
          listen(false);
          about.textContent = 'It squealed, so the sound is off. Move the phones apart, then listen again.';
        },
      });
      hear.disabled = false;
      listen(false);
    },
    stop() { playing?.stop(); },
  };
}

const ASKED_MS = 1200;           // a microphone that may be used is on sooner than this

function speaker(use, name) {
  const about = el('p', { className: 'hint', role: 'status' });
  let out = null, mic = null, gate = null, song = null, talking = false;
  // All that is to be heard there leaves through here, whatever it is and whenever it comes.
  const sound = () => {
    const ctx = wakeSound();
    if (!out) { out = ctx.createMediaStreamDestination(); use.play(out.stream); }
    return ctx;
  };
  async function openGate(ctx) {
    const stream = await openMicrophone({ echoCancellation: true, noiseSuppression: true });
    if (use.state !== 'live') return stream.getTracks().forEach(t => t.stop());
    gate = ctx.createGain();
    gate.gain.value = 0;
    ctx.createMediaStreamSource(stream).connect(gate).connect(out);
    return stream;
  }
  const talk = holdButton('Hold to talk', {
    async start() {
      talking = true;
      const ctx = sound(), pressed = Date.now();
      try { await (mic ??= openGate(ctx)); } catch (err) {
        mic = null;
        about.textContent = err.name === 'NotAllowedError' ? 'This browser doesn\'t let the page use the microphone. You can change that in its settings for this site.' : 'The microphone did not start.';
        return;
      }
      // The browser has asked for the microphone, and who knows where the finger is by now.
      if (Date.now() - pressed > ASKED_MS) talking = false;
      if (gate) gate.gain.value = talking ? 1 : 0;
      about.textContent = talking ? `They hear you at ${name}.` : 'Now hold it down and talk.';
    },
    stop() {
      if (talking && gate) { gate.gain.value = 0; about.textContent = ''; }
      talking = false;
    },
  });
  const words = el('input', { placeholder: 'Type something', maxLength: 500, 'aria-label': 'What to say', autocomplete: 'off' });
  const say = el('form', { className: 'row', hidden: true, onsubmit(e) {
    e.preventDefault();
    if (!words.value.trim()) return;
    use.act({ say: words.value, lang: navigator.language });
    about.textContent = `${cap(name)} is reading it out.`;
    words.select();
  } }, words, el('button', { textContent: 'Say it' }));
  const bell = button('Ring', () => use.act({ ring: !pressed(bell) }), { className: 'secondary', 'aria-pressed': 'false' });
  const file = el('input', { type: 'file', accept: 'audio/*', hidden: true, onchange() {
    const [chosen] = file.files;
    if (!chosen) return;
    const ctx = sound();
    if (!song) {
      song = new Audio();
      ctx.createMediaElementSource(song).connect(out);
      song.onplaying = () => { music.textContent = 'Stop the music'; about.textContent = `Playing ${song.title}`; };
      song.onpause = song.onended = () => { music.textContent = 'Play a file'; about.textContent = ''; };
      song.onerror = () => { about.textContent = 'This browser can\'t play that file.'; };
    }
    URL.revokeObjectURL(song.src);
    song.title = chosen.name;
    song.src = URL.createObjectURL(chosen);
    song.play().catch(() => {});
    file.value = '';
  } });
  const music = button('Play a file', () => (song && !song.paused ? song.pause() : file.click()), { className: 'secondary' });
  return {
    body: [talk, about, say, el('div', { className: 'keys' }, bell, music), file],
    change() { say.hidden = use.can.voice !== true; },
    data({ said, ring, howl }) {
      if (typeof ring === 'boolean') { press(bell, ring); bell.textContent = ring ? 'Stop ringing' : 'Ring'; }
      if (typeof said === 'boolean') about.textContent = said ? '' : `${cap(name)} has no voice for that.`;
      if (howl && talking) {
        talking = false;
        gate.gain.value = 0;
        about.textContent = 'It squealed, so they don\'t hear you now. Move the phones apart and try again.';
      }
    },
    stop() {
      if (song) { song.pause(); URL.revokeObjectURL(song.src); }
      mic?.then(stream => stream?.getTracks().forEach(t => t.stop()), () => {});
    },
  };
}

// ---------- show ----------

const COLORS = { White: '#ffffff', Red: '#e5322d', Amber: '#ffc83d', Green: '#0b7f4f', Blue: '#2456e6', Ink: '#101b3b' };
const EDGE = 2560;               // of a picture. No phone shows more

/** The picture as a JPEG no larger than a screen can show, whatever it was before. Rejects if it isn't one. */
async function forScreen(file) {
  const image = await createImageBitmap(file), scale = Math.min(1, EDGE / Math.max(image.width, image.height));
  const small = el('canvas', { width: Math.round(image.width * scale), height: Math.round(image.height * scale) });
  const pen = small.getContext('2d');
  pen.fillStyle = '#fff';        // behind what is transparent
  pen.fillRect(0, 0, small.width, small.height);
  pen.drawImage(image, 0, 0, small.width, small.height);
  return new Promise(done => small.toBlob(done, 'image/jpeg', 0.88));
}

function screen(use, name) {
  const about = el('p', { className: 'hint', role: 'status', textContent: `Fill the screen of ${name}.` });
  const words = el('input', { placeholder: 'Big words', maxLength: 200, 'aria-label': 'Words to show', autocomplete: 'off' });
  let shared = null;
  const show = el('form', { className: 'row', onsubmit(e) {
    e.preventDefault();
    if (words.value.trim()) use.act({ text: words.value });
  } }, words, el('button', { textContent: 'Show' }));
  const swatches = Object.entries(COLORS).map(([label, color]) => {
    const node = button('', () => {
      for (const s of swatches) press(s, s === node);
      use.act({ color, text: words.value });
    }, { 'data-color': color, 'aria-label': label, 'aria-pressed': 'false' });
    node.style.setProperty('--c', color);
    return node;
  });
  const file = el('input', { type: 'file', accept: 'image/*', hidden: true, async onchange() {
    const [chosen] = file.files;
    if (!chosen) return;
    try {
      const picture = await forScreen(chosen);
      about.textContent = await use.hand(picture) ? `Fill the screen of ${name}.` : 'The picture didn\'t get there.';
    } catch { about.textContent = 'This browser can\'t open that picture.'; }
    file.value = '';
  } });
  const mine = button('My screen', async () => {
    if (shared?.readyState === 'live') { shared.stop(); return done(); }
    let stream;
    try { stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false }); } catch { return; /* they'd rather not */ }
    const [track] = stream.getVideoTracks();
    if (use.state !== 'live') return track.stop();
    if (shared) { use.media?.replace(track); use.act({ live: true }); } else use.play(stream);
    shared = track;
    track.addEventListener('ended', done);
    mine.textContent = 'Stop my screen';
  }, { className: 'secondary', hidden: !navigator.mediaDevices?.getDisplayMedia });
  const done = () => { mine.textContent = 'My screen'; use.act({ clear: true }); };
  return {
    body: [
      about, show, el('div', { className: 'palette' }, ...swatches),
      el('div', { className: 'keys' }, button('A picture', () => file.click(), { className: 'secondary' }), mine, button('Clear', () => use.act({ clear: true }), { className: 'secondary' })),
      file,
    ],
    stop() { shared?.stop(); },
  };
}

function flashlight(use, name) {
  const lamp = button('', () => use.act({ on: !pressed(lamp) }), { className: 'lamp', 'aria-label': `The light of ${name}`, 'aria-pressed': 'false' });
  lamp.append(icon('flashlight', 72));
  const sos = button('SOS', () => {
    press(sos, !pressed(sos));
    use.act(pressed(sos) ? { sos: true } : { on: false });
  }, { className: 'secondary', 'aria-pressed': 'false' });
  lamp.addEventListener('click', () => press(sos, false));
  return {
    body: [lamp, el('div', { className: 'keys' }, sos)],
    data({ on }) { if (typeof on === 'boolean') press(lamp, on); },
  };
}

const BUZZES = { Short: [120], Double: [120, 100, 120], Heartbeat: [90, 110, 60, 700, 90, 110, 60, 700, 90, 110, 60], SOS: [100, 100, 100, 100, 100, 300, 300, 100, 300, 100, 300, 300, 100, 100, 100, 100, 100] };

function vibration(use) {
  let timer = null;
  const buzz = () => use.act({ buzz: 3000 });
  const pad = holdButton('Hold to buzz', {
    start() { buzz(); timer = setInterval(buzz, 2500); },
    stop() { clearInterval(timer); use.act({ buzz: 0 }); },
  });
  return {
    body: [pad, el('div', { className: 'keys' }, ...Object.entries(BUZZES).map(([label, pattern]) => button(label, () => use.act({ buzz: pattern }), { className: 'secondary' })))],
    stop() { clearInterval(timer); },
  };
}

// ---------- sense ----------

function motion(use, name) {
  // Layers make it look solid from the side as well.
  const twin = el('div', { className: 'twin' }, ...Array.from({ length: 7 }, (_, i) => {
    const layer = el('i');
    layer.style.transform = `translateZ(${2 * i - 6}px)`;
    return layer;
  }));
  let latest = null, ahead = null;
  return {
    body: [
      el('div', { className: 'stage', 'aria-hidden': 'true' }, twin),
      el('p', { className: 'hint', textContent: `Turn ${name}, and this one follows.` }),
      el('div', { className: 'keys' }, button('Straighten', () => { ahead = latest; }, { className: 'secondary' })),
    ],
    data({ turn }) {
      if (!Array.isArray(turn) || turn.length !== 3 || !turn.every(Number.isFinite)) return;
      const [alpha, beta, gamma] = turn;
      latest = alpha;
      ahead ??= alpha;
      // Degrees around the axes of the earth, then of the phone, with y pointing up. On a page it points down.
      twin.style.transform = `rotateX(50deg) rotateZ(${ahead - alpha}deg) rotateX(${-beta}deg) rotateY(${gamma}deg)`;
    },
  };
}

function location(use, name) {
  const at = el('p', { className: 'figures', role: 'status', textContent: 'Looking…' });
  const about = el('p', { className: 'hint', textContent: `The browser there may ask about it too. Inside a building it can take a minute.` });
  const map = el('a', { className: 'button', target: '_blank', rel: 'noopener noreferrer', textContent: 'Open a map' });
  const copy = button('Copy', () => copyFrom(copy, at.textContent), { className: 'secondary' });
  const keys = el('div', { className: 'keys', hidden: true }, map, copy);
  return {
    body: [at, about, keys],
    data({ at: place, within, when, lost }) {
      if (lost) { about.textContent = `${cap(name)} can't find its position at the moment.`; return; }
      if (!Array.isArray(place) || place.length !== 2 || !place.every(Number.isFinite)) return;
      const [lat, lon] = place.map(v => v.toFixed(5));
      at.textContent = `${lat}, ${lon}`;
      about.textContent = `Within ${Number.isFinite(within) ? `${within} m` : 'an unknown distance'}, at ${new Date(Number.isFinite(when) ? when : Date.now()).toLocaleTimeString()}`;
      map.href = `https://www.openstreetmap.org/?mlat=${lat}&mlon=${lon}#map=17/${lat}/${lon}`;
      keys.hidden = false;
    },
  };
}

// ---------- asking, and what became of it ----------

const APPS = { camera, microphone, speaker, screen, flashlight, vibration, motion, location, scanner, nfc };
const QUIET_MS = 3000;

/** Why there is nothing to use, and what to do about it. */
function reasonText(why, name, { label, thing }) {
  const word = wordFor(name);
  return {
    refused: `They said “Not now” on ${name}.`,
    silent: `Nobody answered on ${name}.`,
    busy: `Someone else is using it.`,
    missing: `That ${word} has no ${thing} that its browser can use.`,
    blocked: `The browser on ${name} doesn't let this page use it. That can be changed there, in the browser's settings for this site.`,
    stopped: `They stopped it on ${name}.`,
    gone: 'The connection is gone.',
  }[why] ?? `${label} didn't work on ${name}.`;
}

/**
 * Opens the app for a part of another device in `root`. Call it in the tap that wants it. `link`: returns the
 * connection to that device, which may be a new one later. Returns { close() }.
 */
export function openPart({ root, uses, link, part }) {
  const about = PARTS[part], name = `the ${link().name}`;
  let use = null, app = null;
  const away = el('p', { className: 'notice', textContent: `${cap(name)} is asleep, or shows something else. Open pair2peer there.`, hidden: true });
  const message = el('div', { className: 'asking' });
  const running = el('div', { className: `app app-${part}` });

  // Usually they tell when someone has to be asked. If they don't say anything, that's most likely why.
  let quiet = false, patience = null;
  const show = () => {
    away.hidden = !use.away || use.state === 'ended';
    if (use.state === 'live') {
      if (!app) {
        app = APPS[part](use, name);
        running.replaceChildren(...app.body);
        root.replaceChildren(away, running);
      }
      return app.change?.();
    }
    app?.stop?.();
    app = null;
    message.dataset.state = use.state;
    message.replaceChildren(icon(part, 56), el('p', { role: 'status', textContent: use.state === 'ended' ? reasonText(use.why, name, about)
      : use.asked || quiet ? `Someone has to allow it on ${name}.` : 'Just a moment…' }));
    if (use.state === 'ended') message.append(button('Ask again', ask));
    root.replaceChildren(away, message);
  };
  function ask() {
    if (['microphone', 'speaker'].includes(part)) wakeSound();
    quiet = false;
    clearTimeout(patience);
    patience = setTimeout(() => { quiet = true; if (use.state === 'asking') show(); }, QUIET_MS);
    const mine = use = uses.ask(link(), part);
    mine.addEventListener('change', () => { if (mine === use && !closed) show(); });
    mine.addEventListener('data', e => { if (mine === use) app?.data?.(e.detail); });
    mine.addEventListener('stream', () => { if (mine === use) app?.stream?.(mine.stream); });
    show();
  }
  let closed = false;
  ask();
  return {
    close() {
      closed = true;
      clearTimeout(patience);
      use.end();
      app?.stop?.();
      root.replaceChildren();
    },
  };
}
