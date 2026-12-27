// Files between two devices, such as a photo at its full size. They go in pieces, since a message can't be that big.
//
//   { no, of, data }           a piece, in base64
//   { …, about, mime }         the first one also says what it is

import { MAX_MESSAGE_BYTES } from '../net/protocol.js';

const PIECE = Math.floor((MAX_MESSAGE_BYTES - 4096) / 4) * 3;   // base64 makes 4 characters of 3 bytes
const MOST = 200;                // pieces: 37 MB
const WAITING = 1_000_000;       // bytes in the channel's queue. More would only hold up what is said meanwhile
const IMAGE = /^image\/(jpeg|png|webp)$/;

const sleep = ms => new Promise(r => setTimeout(r, ms));

function toText(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(s);
}

/**
 * Sends `file`, a Blob, with `about`, a plain object. `send` takes a message and returns whether it went out, `queued`
 * tells how many bytes are waiting to. Resolves to whether all of it went.
 */
export async function sendParcel(file, about, { send, queued = () => 0 }) {
  const of = Math.ceil(file.size / PIECE);
  if (!of || of > MOST) return false;
  for (let no = 0; no < of; no++) {
    const data = toText(new Uint8Array(await file.slice(no * PIECE, (no + 1) * PIECE).arrayBuffer()));
    while (queued() > WAITING) await sleep(5);
    if (!send({ no, of, data, ...(!no && { about, mime: file.type }) })) return false;
  }
  return true;
}

/** Puts the pieces back together. They arrive in order, or something is wrong with whoever sends them. */
export class Unpacker {
  #parcel = null;

  /** Returns { about, file } with the last piece, else null. */
  add({ no, of, about, mime, data }) {
    if (no === 0) this.#parcel = { of, about: about && typeof about === 'object' ? about : {}, mime, pieces: [] };
    const parcel = this.#parcel;
    if (!parcel || no !== parcel.pieces.length || of !== parcel.of || !(of > 0 && of <= MOST) || typeof data !== 'string') return this.#parcel = null;
    try { parcel.pieces.push(Uint8Array.from(atob(data), c => c.charCodeAt(0))); } catch { return this.#parcel = null; }
    if (parcel.pieces.length < of) return null;
    this.#parcel = null;
    // What a browser would do with other kinds is up to whoever sent them, so there are none.
    return { about: parcel.about, file: new Blob(parcel.pieces, { type: IMAGE.test(parcel.mime) ? parcel.mime : 'application/octet-stream' }) };
  }
}
