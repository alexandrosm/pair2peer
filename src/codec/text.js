// Text form of a pairing code, for copy/paste when one device has no camera:
// "pair2peer:" followed by the code bytes in base64url. Same bytes as the QR code.

import { InvalidCodeError } from './sdp-codec-v3.js';
import { linkToCode } from './link.js';

const PREFIX = 'pair2peer:';

export function codeToText(bytes) {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return PREFIX + btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function textToCode(text) {
  let s = String(text).trim();
  const fromLink = linkToCode(s);
  if (fromLink) return fromLink;
  if (s.toLowerCase().startsWith(PREFIX)) s = s.slice(PREFIX.length);
  s = s.replace(/\s+/g, '');
  if (!/^[A-Za-z0-9_-]+$/.test(s)) throw new InvalidCodeError('not a pair2peer code');
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4));
  return Uint8Array.from(bin, c => c.charCodeAt(0));
}
