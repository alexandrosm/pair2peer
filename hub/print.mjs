// A QR code for a terminal, black on white whatever its colours are: each character holds two squares, one above the other.

import { makeQR } from '../src/qr/render.js';

const PAD = 2;

export function qrText(content) {
  const qr = makeQR(content), dark = (x, y) => qr.get(x, y), lines = [];
  for (let y = -PAD; y < qr.size + PAD; y += 2) {
    let line = '';
    for (let x = -PAD; x < qr.size + PAD; x++) line += ' ▄▀█'[(dark(x, y) ? 0 : 2) + (dark(x, y + 1) ? 0 : 1)];
    lines.push(`\x1b[97;40m${line}\x1b[0m`);
  }
  return lines.join('\n');
}
