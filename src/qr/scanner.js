// Camera + QR decoding loop. Reports each code's raw bytes through `onCode` (for text, its
// characters; codec/link.js turns links into pairing codes).

import { sameBytes } from '../pairing/bytes.js';

const MAX_SCAN_EDGE = 1280;   // what we ask cameras for. Some give more, which takes longer to read
// Between frames: a few times as long as reading one took, within these limits. Often, so that one sharp
// picture in a shaky row is enough. But a page that is busy for more than 30% of the time keeps Chrome
// from getting to other work after it starts, such as looking for a new version of this app.
const PAUSE = 4;
const PAUSE_MS = [60, 400];
const REPEAT_MS = 1500;       // the same code is reported at most this often

// Lying on a table, there is nothing new to find: once the picture has stood still for a while, only
// check whether it moves, and decode a frame now and then to be sure.
const STILL_AFTER_MS = 10000;
const STILL_EVERY = 8;        // frames
const THUMB = { width: 32, height: 24 };
const MOVED = 6;              // average difference in brightness, of 255

/** Average difference in brightness between two RGBA pictures of the same size. */
export function difference(a, b) {
  let sum = 0;
  for (let i = 0; i < a.length; i += 4) sum += Math.abs(a[i] + a[i + 1] + a[i + 2] - b[i] - b[i + 1] - b[i + 2]);
  return sum / 3 / (a.length / 4);
}

export class Scanner {
  #video;
  #loading;
  #reader = null;
  #onCode;
  #facing;
  #front = false;
  #stream = null;
  #timer = null;
  #canvas = null;
  #ctx = null;
  #frame = 0;
  #last = null;
  #thumb = null;       // context of the small copy
  #seen = null;        // its pixels when the picture last moved
  #movedAt = 0;
  #lastAt = 0;
  #startId = 0;

  /** `reader`: a function that resolves to a QRReader. */
  constructor(video, { onCode, reader, facing = 'environment' }) {
    this.#video = video;
    this.#loading = reader;
    this.#onCode = onCode;
    this.#facing = facing;
  }

  get facing() { return this.#facing; }
  /** Is this the camera on the side of the screen? */
  get front() { return this.#front; }
  get running() { return this.#stream !== null; }

  async start(facing = this.#facing) {
    this.stop();
    const id = ++this.#startId;
    this.#facing = facing;
    if (!navigator.mediaDevices?.getUserMedia) {
      const err = new Error('Camera access needs a secure page (HTTPS or localhost).');
      err.name = 'InsecureContextError';
      throw err;
    }
    const reader = this.#loading();   // while the camera starts
    reader.catch(() => {});
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: { ideal: facing }, width: { ideal: 1280 }, height: { ideal: 720 } },
    });
    if (id !== this.#startId) {
      stream.getTracks().forEach(t => t.stop());
      return;
    }
    this.#stream = stream;
    this.#video.srcObject = stream;
    // Computers often don't say which way their camera faces, and it's hardly ever away from the screen.
    const actual = stream.getVideoTracks()[0]?.getSettings?.().facingMode;
    this.#front = actual ? actual === 'user' : facing === 'user' || matchMedia('(pointer: fine)').matches;
    this.#video.style.transform = this.#front ? 'scaleX(-1)' : '';       // as in a mirror
    await this.#video.play().catch(() => {});
    try {
      this.#reader = await reader;
    } catch (err) {
      if (id === this.#startId) this.stop();
      throw err;
    }
    if (id !== this.#startId) return;
    this.#schedule(0);
  }

  stop() {
    this.#startId++;
    clearTimeout(this.#timer);
    this.#timer = null;
    this.#stream?.getTracks().forEach(t => t.stop());
    this.#stream = null;
    this.#video.srcObject = null;
  }

  async switchCamera() {
    const prev = this.#facing;
    const next = prev === 'user' ? 'environment' : 'user';
    try {
      await this.start(next);
      return this.#facing;
    } catch (err) {
      this.#facing = prev;
      throw err;
    }
  }

  #schedule(ms) {
    this.#timer = setTimeout(() => this.#tick(), ms);
  }

  #tick() {
    if (!this.#stream) return;
    const v = this.#video;
    const from = performance.now();
    if (v.readyState >= v.HAVE_CURRENT_DATA && v.videoWidth && v.videoHeight && this.#worthALook(v)) {
      const scale = Math.min(1, MAX_SCAN_EDGE / Math.max(v.videoWidth, v.videoHeight));
      const w = Math.round(v.videoWidth * scale);
      const h = Math.round(v.videoHeight * scale);
      if (!this.#canvas) {
        this.#canvas = document.createElement('canvas');
        this.#ctx = this.#canvas.getContext('2d', { willReadFrequently: true });
      }
      if (this.#canvas.width !== w || this.#canvas.height !== h) Object.assign(this.#canvas, { width: w, height: h });
      this.#ctx.drawImage(v, 0, 0, w, h);
      // Now and then, look for light-on-dark codes (3.0 showed them, and some dark modes make them).
      const code = this.#reader.read(this.#ctx.getImageData(0, 0, w, h), { inverted: this.#frame % 4 === 3 });
      if (code) this.#report(code);
    }
    this.#frame++;
    const [least, most] = PAUSE_MS;
    this.#schedule(Math.min(most, Math.max(least, PAUSE * (performance.now() - from))));
  }

  #worthALook(video) {
    this.#thumb ??= Object.assign(document.createElement('canvas'), THUMB).getContext('2d', { willReadFrequently: true });
    this.#thumb.drawImage(video, 0, 0, THUMB.width, THUMB.height);
    const { data } = this.#thumb.getImageData(0, 0, THUMB.width, THUMB.height);
    const now = Date.now();
    if (!this.#seen || difference(data, this.#seen) > MOVED) {
      this.#seen = data;
      this.#movedAt = now;
    }
    // An odd number, so that both kinds of code get their turn.
    return now - this.#movedAt < STILL_AFTER_MS || this.#frame % (STILL_EVERY + 1) === 0;
  }

  #report(bytes) {
    const now = Date.now();
    if (sameBytes(bytes, this.#last) && now - this.#lastAt < REPEAT_MS) return;
    this.#last = bytes;
    this.#lastAt = now;
    try { this.#onCode(bytes); } catch (err) { console.error('onCode failed:', err); }
  }
}
