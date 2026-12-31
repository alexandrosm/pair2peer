// The pictures, for any app: the code to show, and a camera that reads the ones on other screens. Apart from pair2peer.js, since this is larger than all the rest, and
// some apps have a scanner of their own: whatever that reads, scan() takes.
//
//   p.on('code', code => drawCode(canvas, code));
//   const camera = new Scanner(video, { onCode: bytes => p.scan(bytes) });
//   button.onclick = () => camera.start();

import { renderQR } from './render.js';
import { Scanner as Camera } from './scanner.js';
import { qrReader } from './wasm.js';

/** Draw a code in a canvas, with the white around it that it needs. `code`: as Pair2Peer gives it, or any text or bytes. */
export function drawCode(canvas, code) {
  canvas.style.imageRendering = 'pixelated';       // there's one pixel for each module, and the browser makes them larger
  return renderQR(canvas, code.qr ?? code);
}

/** A camera that reads codes. start(), once somebody has tapped, stop() and switchCamera(). `onCode(bytes)`: that's what it has read. */
export class Scanner extends Camera {
  constructor(video, options) {
    Object.assign(video, { playsInline: true, muted: true });
    super(video, { reader: qrReader, ...options });
  }
}
