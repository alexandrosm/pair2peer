// Camera + QR decoding loop. Reports each code's raw bytes through `onCode` (for text, its
// characters; codec/link.js turns links into pairing codes).

import jsQR from 'jsqr';
import { sameBytes } from '../pairing/roles.js';

const MAX_SCAN_EDGE = 720;    // frames are scaled down before decoding: faster, still plenty of pixels
const REPEAT_MS = 1500;       // the same code is reported at most this often

export function invert(rgba) {
  for (let i = 0; i < rgba.length; i += 4) {
    rgba[i] = 255 - rgba[i];
    rgba[i + 1] = 255 - rgba[i + 1];
    rgba[i + 2] = 255 - rgba[i + 2];
  }
}

export class Scanner {
  #video;
  #onCode;
  #facing;
  #stream = null;
  #timer = null;
  #canvas = null;
  #ctx = null;
  #frame = 0;
  #last = null;
  #lastAt = 0;
  #startId = 0;

  constructor(video, { onCode, facing = 'user' }) {
    this.#video = video;
    this.#onCode = onCode;
    this.#facing = facing;
  }

  get facing() { return this.#facing; }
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
    // Mirror front cameras only. Desktop webcams often report no facingMode: assume front.
    const actual = stream.getVideoTracks()[0]?.getSettings?.().facingMode;
    this.#video.classList.toggle('mirrored', (actual || facing) === 'user');
    await this.#video.play().catch(() => {});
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
    let found = false;
    if (v.readyState >= v.HAVE_CURRENT_DATA && v.videoWidth && v.videoHeight) {
      const scale = Math.min(1, MAX_SCAN_EDGE / Math.max(v.videoWidth, v.videoHeight));
      const w = Math.round(v.videoWidth * scale);
      const h = Math.round(v.videoHeight * scale);
      if (!this.#canvas) {
        this.#canvas = document.createElement('canvas');
        this.#ctx = this.#canvas.getContext('2d', { willReadFrequently: true });
      }
      if (this.#canvas.width !== w || this.#canvas.height !== h) Object.assign(this.#canvas, { width: w, height: h });
      this.#ctx.drawImage(v, 0, 0, w, h);
      const { data } = this.#ctx.getImageData(0, 0, w, h);
      // Every other frame, look for light-on-dark codes (what pair2peer 3.0 showed). Inverting the
      // pixels here is cheaper than jsQR's 'attemptBoth', and its 'onlyInvert' is broken in 1.4.0.
      if (this.#frame++ % 2) invert(data);
      const code = jsQR(data, w, h, { inversionAttempts: 'dontInvert' });
      if (code?.binaryData?.length) {
        found = true;
        this.#report(Uint8Array.from(code.binaryData));
      }
    }
    this.#schedule(found ? 100 : 150);
  }

  #report(bytes) {
    const now = Date.now();
    if (sameBytes(bytes, this.#last) && now - this.#lastAt < REPEAT_MS) return;
    this.#last = bytes;
    this.#lastAt = now;
    try { this.#onCode(bytes); } catch (err) { console.error('onCode failed:', err); }
  }
}
