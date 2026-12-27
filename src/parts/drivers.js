// What the parts of this device do while another one uses them. Everything here answers to someone else, so orders
// are checked, and whatever is left on ends when they go.
//
// A driver is started in the tap that allowed it, which browsers want for cameras, sound and sensors, so it must not
// wait for anything before it asks the browser. It gets { data(reading), hand(file, reading), replace(track),
// stop(why) } and resolves to
//
//   can          what is special about this one, for the other side
//   stream       sound or picture to send there
//   view         an element that shows the person here what the other one sees
//   act(order)   do something. If it came with a file, that's order.file
//   hear(stream) sound or picture from there
//   back()       the page is in front again
//   stop()

import { Scanner } from '../qr/scanner.js';
import { makeVideo, still } from './media.js';
import { beHeard, openMicrophone, playStream, ring, wakeSound } from './sound.js';

const sleep = ms => new Promise(r => setTimeout(r, ms));
const problem = (name, message) => Object.assign(new Error(message), { name });
const stopAll = stream => stream?.getTracks().forEach(t => t.stop());

// ---------- camera and light ----------

const SMALL = { width: { ideal: 320 }, height: { ideal: 240 } };
const LARGE = { width: { ideal: 1280 }, height: { ideal: 720 } };

/** `which`: which camera, in the terms of getUserMedia. */
async function openCamera(which, size = LARGE) {
  const wanted = { audio: false, video: { ...which, ...size } };
  try { return await navigator.mediaDevices.getUserMedia(wanted); } catch (err) {
    if (err.name !== 'NotReadableError') throw err;
    await sleep(500);          // another one was on a moment ago, and Android may need this long to let go of it
    return navigator.mediaDevices.getUserMedia(wanted);
  }
}
const facing = side => ({ facingMode: { ideal: side } });

// Android tells what a camera can do only a moment after it has started.
const LIGHT_MS = 1500;
export async function findLight(track) {
  for (const t0 = Date.now(); track.readyState === 'live' && Date.now() - t0 < LIGHT_MS; await sleep(100)) {
    if (track.getCapabilities?.().torch) return true;
  }
  return false;
}
const setLight = (track, on) => track.applyConstraints({ advanced: [{ torch: on }] });
const RESUME_MS = 700;           // Android turns cameras off while the app is in the back, and then on again without the light

const PHOTO_MS = 6000;

/**
 * A photo at the camera's full size, which has many times the detail of its video. Browsers that can't do that, and
 * cameras that won't, give a picture from the video. `view` shows it.
 */
async function takePhoto(track, view) {
  try {
    const taker = new ImageCapture(track), { imageWidth, imageHeight } = await taker.getPhotoCapabilities();
    return await Promise.race([taker.takePhoto({ imageWidth: imageWidth.max, imageHeight: imageHeight.max }), sleep(PHOTO_MS).then(() => { throw problem('TimeoutError', 'no photo'); })]);
  } catch (err) { console.log('A photo from the video, because:', err?.name, err?.message); }
  return still(view);
}

async function camera({ data, hand, replace }) {
  const view = makeVideo();
  let stream = null, side = 'environment', turning = false, over = false;
  const track = () => stream.getVideoTracks()[0];
  const show = next => {
    stream = next;
    view.srcObject = next;
    view.classList.toggle('mirrored', track().getSettings().facingMode === 'user');
    const mine = track(), { width, height, frameRate } = mine.getSettings();
    console.log(`Camera: ${mine.label}, ${width}x${height}, ${Math.round(frameRate ?? 0)} pictures a second`);
    findLight(mine).then(has => { if (has && mine === track()) tell({ light: true }); });
  };
  const can = { light: false, photo: true };
  const tell = more => { Object.assign(can, more); data({ can }); };
  show(await openCamera(facing(side)));

  // Many phones run only one camera at a time, so the old one has to go first.
  async function reopen(next) {
    if (turning) return;
    turning = true;
    stopAll(stream);
    can.light = can.lit = false;
    try { show(await openCamera(facing(next))); side = next; } catch (err) {
      console.warn('The other camera did not start:', err?.name);
      show(await openCamera(facing(side)));
    } finally { turning = false; }
    if (over) return stopAll(stream);
    tell({});
    await replace(track());
  }
  return {
    can, view, stream,
    async act({ turn, light: on, photo }) {
      if (turn) await reopen(side === 'user' ? 'environment' : 'user');
      if (typeof on === 'boolean' && can.light) {
        await setLight(track(), on);
        tell({ lit: on });
      }
      if (photo) {
        const file = await takePhoto(track(), view).catch(() => null);
        if (!file || !await hand(file, { photo: true })) data({ photo: false });
        if (can.lit) await setLight(track(), true);   // taking one may have switched it off
      }
    },
    async back() {
      if (track().readyState === 'ended') return reopen(side);
      await sleep(RESUME_MS);
      if (can.lit && !over) await setLight(track(), true);
    },
    stop() { over = true; stopAll(stream); view.srcObject = null; },
  };
}

const SOS = [1, 1, 1, 3, 3, 3, 1, 1, 1];
const UNIT_MS = 220;             // a dot. Some phones take 100 ms to switch the light

// The light belongs to a camera, so that has to be on. Its picture goes nowhere. Phones have several on the back, and
// the browser may pick one that has no light.
async function openLight() {
  const tried = [];
  for (let stream = await openCamera(facing('environment'), SMALL);;) {
    const [track] = stream.getVideoTracks();
    if (await findLight(track)) return stream;
    tried.push(track.getSettings().deviceId);
    stopAll(stream);
    const others = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'videoinput' && !/front/i.test(d.label) && !tried.includes(d.deviceId));
    if (!others.length || tried.length > 5) throw problem('NotSupportedError', 'no light');
    stream = await openCamera({ deviceId: { exact: others[0].deviceId } }, SMALL);
  }
}

async function flashlight({ data }) {
  let stream = await openLight(), run = 0, lit = false;
  const set = async on => { await setLight(stream.getVideoTracks()[0], on); lit = on; data({ on }); };
  return {
    async act({ on, sos }) {
      const mine = ++run;
      if (typeof on === 'boolean') return set(on);
      while (sos === true && mine === run) {
        for (const units of SOS) {
          for (const lit of [true, false]) {
            if (mine !== run) return;
            await set(lit);
            await sleep(lit ? units * UNIT_MS : UNIT_MS);
          }
        }
        await sleep(6 * UNIT_MS);
      }
    },
    async back() {
      const mine = run;
      if (stream.getVideoTracks()[0].readyState === 'ended') stream = await openLight();
      else await sleep(RESUME_MS);
      if (mine === run) await set(lit);
    },
    stop() { run++; stopAll(stream); },
  };
}

async function scanner({ data }, { reader }) {
  const view = makeVideo();
  let last = null, at = 0;
  const eyes = new Scanner(view, { reader, onCode: bytes => {
    const text = textOf(bytes), again = text === last && Date.now() - at < 5000;   // still looking at it
    last = text;
    at = Date.now();
    if (!again) data({ code: text });
  } });
  await eyes.start();
  return {
    view,
    async back() { if (!eyes.running || view.srcObject?.getVideoTracks()[0].readyState === 'ended') await eyes.start(); },
    stop() { eyes.stop(); },
  };
}

/** What a QR code says: almost always UTF-8. */
export function textOf(bytes) {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { return new TextDecoder('latin1').decode(bytes); }
}

// ---------- sound ----------

async function microphone({ replace }) {
  // Everything there is to hear, not just the voice nearest to it.
  const open = () => openMicrophone({ echoCancellation: false, noiseSuppression: false });
  let stream = await open();
  return {
    stream,
    async back() {
      if (stream.getAudioTracks()[0].readyState !== 'ended') return;
      stream = await open();
      await replace(stream.getAudioTracks()[0]);
    },
    stop() { stopAll(stream); },
  };
}

const MOST_SAID = 500;           // characters

// iPhones let a page speak later only if it did so in a tap.
const unlockVoice = () => globalThis.speechSynthesis?.speak(new SpeechSynthesisUtterance(''));

async function speaker({ data }) {
  wakeSound();
  const voice = globalThis.speechSynthesis;
  unlockVoice();
  beHeard();
  let stopRing = null, playing = null, words = null;
  return {
    can: { voice: !!voice },
    act({ say, lang, ring: rings }) {
      if (typeof say === 'string' && voice) {
        if (voice.speaking || voice.pending) voice.cancel();
        words = new SpeechSynthesisUtterance(say.slice(0, MOST_SAID));   // kept, or Chrome forgets to tell when it's done
        words.onend = () => data({ said: true });
        words.onerror = ({ error }) => data({ said: ['canceled', 'interrupted'].includes(error) });   // by the next one
        if (/^[a-z]{2,3}(-\w{2,8})*$/i.test(lang)) words.lang = lang;
        voice.speak(words);
      }
      if (rings === true) stopRing ??= ring(() => { stopRing = null; data({ ring: false }); });
      else if (rings === false) stopRing?.();
      if (rings === true) data({ ring: true });
    },
    hear(stream) { playing?.stop(); playing = playStream(stream, { onHowl: () => data({ howl: true }) }); },
    stop() {
      stopRing?.();
      voice?.cancel();
      playing?.stop();
      beHeard(false);
    },
  };
}

// ---------- screen and vibration ----------

const COLOR = /^#[0-9a-f]{6}$/i;

async function screen({ stop }) {
  const cover = document.createElement('div');
  cover.className = 'cover';
  cover.setAttribute('role', 'status');
  cover.hidden = true;
  const words = document.createElement('p'), image = document.createElement('img'), video = makeVideo(), done = document.createElement('button');
  image.alt = '';
  Object.assign(done, { type: 'button', textContent: 'Stop' });
  done.addEventListener('click', () => stop('stopped'));
  cover.append(words, image, video, done);
  document.body.append(cover);

  // As large as it goes.
  const fit = () => {
    if (cover.hidden || words.hidden) return;
    let least = 16, most = 400;
    while (most - least > 1) {
      const size = (least + most) / 2;
      words.style.fontSize = `${size}px`;
      if (words.scrollHeight <= cover.clientHeight && words.scrollWidth <= cover.clientWidth) least = size; else most = size;
    }
    words.style.fontSize = `${least}px`;
  };
  addEventListener('resize', fit);
  const only = what => {
    for (const el of [words, image, video]) el.hidden = el !== what;
    cover.hidden = false;
  };
  return {
    act({ text, color, file, live, clear }) {
      if (typeof color === 'string' && COLOR.test(color)) {
        const [r, g, b] = [1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16));
        Object.assign(cover.style, { backgroundColor: color, color: 0.3 * r + 0.59 * g + 0.11 * b > 140 ? '#101b3b' : '#ffffff' });
      }
      if (typeof text === 'string') { words.textContent = text.slice(0, MOST_SAID); only(words); fit(); }
      if (file) {
        URL.revokeObjectURL(image.src);
        image.src = URL.createObjectURL(file);
        only(image);
      }
      if (live && video.srcObject) only(video);
      if (clear) cover.hidden = true;
    },
    hear(stream) { video.srcObject = stream; only(video); },
    stop() { removeEventListener('resize', fit); URL.revokeObjectURL(image.src); cover.remove(); },
  };
}

async function vibration() {
  // The most a phone does in one go. Longer than that takes another order, so it can't get stuck.
  const clean = pattern => (Array.isArray(pattern) ? pattern : [pattern]).slice(0, 60).map(ms => (ms > 0 ? Math.min(5000, Math.round(ms)) : 0));
  return {
    act({ buzz }) { if (buzz !== undefined) navigator.vibrate(clean(buzz)); },
    stop() { navigator.vibrate(0); },
  };
}

// ---------- senses ----------

const TURN_MS = 30;              // between readings
const SENSE_MS = 3000;           // a phone without the sensor says nothing at all

async function motion({ data, stop }) {
  if (await DeviceOrientationEvent.requestPermission?.() === 'denied') throw problem('NotAllowedError', 'denied');
  let at = 0;
  const onTurn = ({ alpha, beta, gamma }) => {
    if (beta === null || performance.now() - at < TURN_MS) return;
    at = performance.now();
    data({ turn: [alpha ?? 0, beta, gamma].map(a => Math.round(a * 10) / 10) });
  };
  addEventListener('deviceorientation', onTurn);
  const timer = setTimeout(() => { if (!at) stop('missing'); }, SENSE_MS);
  return { stop() { clearTimeout(timer); removeEventListener('deviceorientation', onTurn); } };
}

async function location({ data, stop }) {
  // The browser asks for permission here, and says nothing until it has a position. That can take a while.
  const watch = navigator.geolocation.watchPosition(
    ({ coords: { latitude, longitude, accuracy }, timestamp }) => data({ at: [latitude, longitude], within: Math.round(accuracy), when: timestamp }),
    ({ code }) => (code === 1 ? stop('blocked') : data({ lost: true })),
    { enableHighAccuracy: true, maximumAge: 10000 },
  );
  return { stop() { navigator.geolocation.clearWatch(watch); } };
}

async function nfc({ data }) {
  const tags = new NDEFReader(), over = new AbortController();
  tags.addEventListener('reading', ({ serialNumber, message }) => {
    const says = message.records.map(record => {
      if (record.recordType === 'text') return new TextDecoder(record.encoding).decode(record.data);
      if (['url', 'absolute-url'].includes(record.recordType)) return textOf(record.data);
      return record.mediaType || record.recordType;
    });
    data({ tag: serialNumber || null, says: says.slice(0, 10).map(s => s.slice(0, 2000)) });
  });
  await tags.scan({ signal: over.signal });
  return { stop() { over.abort(); } };
}

/** What browsers allow only in a tap, ahead of time, for someone who has just allowed all there is. */
export function getReady() {
  wakeSound();
  unlockVoice();
}

/** The drivers for these parts. `reader`: a function that resolves to a QRReader. */
// ---------- the browser itself ----------

async function report({ data, hand }, { test }) {
  test(data).then(async text => { if (!text || !await hand(new Blob([text]), { report: true })) data({ report: false }); }, () => data({ report: false }));
  return { stop() {} };
}

/**
 * `reader`: for QR codes, see ../qr/scanner.js. `test(onStep)`: test this phone, and resolve to the report, or to null if
 * somebody here stopped it. onStep gets { step, done, total }.
 */
export function makeDrivers(parts, { reader, test }) {
  const all = { camera, microphone, speaker, screen, flashlight, vibration, motion, location, scanner, nfc, report };
  return Object.fromEntries(parts.map(part => [part, io => all[part](io, { reader, test })]));
}
