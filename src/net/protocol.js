// Messages on the data channel: one JSON object per message with a string `type`.
//
//   hello        { app: 'pair2peer', version }            sent by both sides on open
//   chat         { text }
//   add-stroke   { stroke: { color, points: [{x, y}] } }  canvas coordinates are 400x300
//   clear-canvas {}
//   request-state / state-sync { state: { canvas: { strokes } } }
//
// Plain (non-JSON) text is treated as chat, which is how pair2peer 3.0 and earlier sent it.

export const MAX_MESSAGE_BYTES = 256 * 1024;

export function encodeMessage(msg) {
  return JSON.stringify(msg);
}

export function decodeMessage(data) {
  if (typeof data !== 'string' || data.length > MAX_MESSAGE_BYTES) return null;
  if (data.startsWith('{')) {
    try {
      const msg = JSON.parse(data);
      if (msg && typeof msg === 'object' && typeof msg.type === 'string') return msg;
    } catch { /* not JSON: fall through to chat */ }
  }
  return { type: 'chat', text: data };
}
