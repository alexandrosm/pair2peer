// QR codes for pairing codes. Bytes go in byte mode; a link (a string) is split into the modes that
// store it in the fewest modules.
//
// As few modules as possible, because then they are bigger on screen: that's what decides from how far away a
// code can be read. Error correction gets the room that is left over. (One level more is worth about 2 cm, and it
// helps if a lamp is reflected in the screen, but it takes the room of 16 to 22 bytes. See lab/scan.)

import { generate, mode, correction } from 'lean-qr';

export function makeQR(content) {
  return generate(typeof content === 'string' ? content : mode.bytes(content), { minCorrectionLevel: correction.L, maxCorrectionLevel: correction.H });
}

export const qrVersion = qr => (qr.size - 17) / 4;

const BLACK = [0, 0, 0, 255];
const WHITE = [255, 255, 255, 255];

/**
 * How much white to draw around a code. The standard asks for 4 modules, but readers do as well with 2 (lab/scan), and
 * then the modules are a tenth bigger in the same space. With none at all hardly any reader finds the code.
 */
export const MARGIN = 2;

/** Draw `content` (bytes, or a link) into `canvas` at one pixel per module. Scale it up with CSS (`image-rendering: pixelated`). */
export function renderQR(canvas, content) {
  const qr = makeQR(content);
  qr.toCanvas(canvas, { on: BLACK, off: WHITE, pad: MARGIN });
  return { version: qrVersion(qr), modules: qr.size };
}

/** Grey-scale RGBA pixels of the code, for feeding straight to a decoder in tests. */
export function qrPixels(bytes, { scale = 4, pad = 4 } = {}) {
  const qr = makeQR(bytes);
  const width = (qr.size + 2 * pad) * scale;
  const data = new Uint8ClampedArray(width * width * 4);
  for (let y = 0; y < width; y++) {
    for (let x = 0; x < width; x++) {
      const mx = Math.floor(x / scale) - pad;
      const my = Math.floor(y / scale) - pad;
      const dark = mx >= 0 && my >= 0 && mx < qr.size && my < qr.size && qr.get(mx, my);
      const i = (y * width + x) * 4;
      data[i] = data[i + 1] = data[i + 2] = dark ? 0 : 255;
      data[i + 3] = 255;
    }
  }
  return { data, width, height: width, version: qrVersion(qr) };
}
