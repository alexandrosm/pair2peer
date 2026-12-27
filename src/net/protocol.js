// Messages on the data channel: one JSON object per message with a string `type`.
//
//   hello        { app: 'pair2peer', version, device, keeps }   sent by both sides on open; keeps:
//                the sender's identity will be the same next time, so it can be remembered
//                kind: 'browser' or 'hub'; can: its abilities (group/capabilities.js); code: a hub's
//                has: the parts others can ask to use, such as 'camera' (parts/catalogue.js)
//   chat         { text }
//   stroke-part            { number, color, points }: what someone has drawn since the last one, while they draw
//   add-stroke   { stroke: { color, points: [{x, y}] } }  canvas coordinates are 400x540
//   clear-canvas {}
//   use, use-…             using the other one's camera and the like (parts/uses.js)
//   members, signal, bye   how a group forms (group/group.js)
//   request-state / state-sync { state: { canvas: { strokes } } }
//
// Plain (non-JSON) text is treated as chat, which is how pair2peer 3.0 and earlier sent it.

export const MAX_MESSAGE_BYTES = 256 * 1024;
const encoder = new TextEncoder();

export function utf8ByteLength(str) {
  return encoder.encode(str).byteLength;
}

export function encodeMessage(msg) {
  return JSON.stringify(msg);
}

export function decodeMessage(data) {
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
