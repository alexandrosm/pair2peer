// Messages on the data channel: one JSON object per message with a string `type`. Bytes go as they are.
//
// These are about the connection:
//
//   hello        { app, version, device, keeps }   sent by both sides on open; app: what they run; keeps:
//                the sender's identity will be the same next time, so it can be remembered
//                kind: 'browser' or 'hub'; can: its abilities (group/capabilities.js); code: a hub's
//                And whatever else the app wants others to know about this device
//   members, signal, moved, bye   how a group forms (group/group.js)
//   way          which way it goes, and what's in the way of a better one (group/ways.js, access/gate.js, pairing/way-back.js),
//                and where the sender can be called from now on, if the line breaks (pairing/meet.js)
//   door         who gets in (access/door.js)
//   meet, knock-proof      before any of that (pairing/)
//   app          { data }: what an app sends, unless it's an object with a type of its own
//
// All others belong to the app. Those of the demo:
//
//   chat         { text }
//   stroke-part            { number, color, points }: what someone has drawn since the last one, while they draw
//   add-stroke   { stroke: { color, points: [{x, y}] } }  canvas coordinates are 400x540
//   clear-canvas {}
//   use, use-…             using the other one's camera and the like (parts/uses.js)
//   request-state / state-sync { state: { canvas: { strokes } } }
//
// Plain (non-JSON) text is treated as chat, which is how pair2peer 3.0 and earlier sent it.

export const MAX_MESSAGE_BYTES = 256 * 1024;
const encoder = new TextEncoder();

export function utf8ByteLength(str) {
  return encoder.encode(str).byteLength;
}

// Nothing is ever added to these, since an app may have a message of that name by then. What's new goes inside one of them.
const OURS = ['hello', 'members', 'signal', 'moved', 'bye', 'way', 'door', 'meet', 'knock-proof', 'app'];
const isBytes = data => data instanceof ArrayBuffer || ArrayBuffer.isView(data);

/** What an app sends, as a message. It arrives as it was: bytes, or anything that JSON can say. */
export const messageOf = data => (isBytes(data) || (typeof data?.type === 'string' && !OURS.includes(data.type)) ? data : { type: 'app', data });
/** And back. */
export const dataOf = msg => (msg.type === 'app' ? msg.data : msg);

/** How many bytes it takes. */
export const sizeOf = msg => (isBytes(msg) ? msg.byteLength : utf8ByteLength(encodeMessage(msg)));

export function encodeMessage(msg) {
  return isBytes(msg) ? msg : JSON.stringify(msg);
}

/** A message, or bytes, or null if it's neither. */
export function decodeMessage(data) {
  if (data instanceof ArrayBuffer) return data.byteLength <= MAX_MESSAGE_BYTES ? new Uint8Array(data) : null;
  if (typeof data !== 'string' || data.length > MAX_MESSAGE_BYTES) return null;
  // Multi-byte UTF-8 chars can be up to 4 bytes per UTF-16 code unit (3 bytes in BMP);
  // only measure UTF-8 byte length when the string could possibly exceed the byte limit.
  if (data.length > MAX_MESSAGE_BYTES / 3 && utf8ByteLength(data) > MAX_MESSAGE_BYTES) return null;
  if (data.startsWith('{')) {
    try {
      const msg = JSON.parse(data);
      if (msg && typeof msg === 'object' && typeof msg.type === 'string') return msg;
    } catch { /* not JSON: fall through to chat */ }
  }
  return { type: 'chat', text: data };
}
