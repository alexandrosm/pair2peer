// A text that goes from one phone's screen to another one's camera, as a few QR codes shown over and over. For when the
// two can't connect, which is when their reports matter most.
//
//   "p2r1"         4 bytes
//   id             2 bytes, the start of the SHA-256 of all the data
//   no, of         1 byte each
//   data           a piece of the text, which is UTF-8 and deflated

const MAGIC = [0x70, 0x32, 0x72, 0x31], HEAD = MAGIC.length + 4;
const PIECE = 500;               // that makes QR version 15, which a phone's camera reads well from another one's screen
const MOST_TEXT = 1_000_000;     // bytes of text to unpack. A few codes could hold far more than that of nothing at all

const bytesOf = async stream => {
  const parts = [], reader = stream.getReader();
  for (let size = 0, r; !(r = await reader.read()).done; parts.push(r.value)) if ((size += r.value.length) > MOST_TEXT) throw new RangeError('too long');
  return new Uint8Array(await new Blob(parts).arrayBuffer());
};
const through = (bytes, transform) => bytesOf(new Blob([bytes]).stream().pipeThrough(transform));
const idOf = async data => new Uint8Array(await crypto.subtle.digest('SHA-256', data)).slice(0, 2);

export const canShowFrames = () => 'CompressionStream' in globalThis;

/** Resolves to the contents of the codes to show, a Uint8Array each. */
export async function toFrames(text) {
  const data = await through(new TextEncoder().encode(text), new CompressionStream('deflate-raw')), of = Math.ceil(data.length / PIECE);
  if (of > 255) throw new RangeError('too long');
  const id = await idOf(data);
  return Array.from({ length: of }, (_, no) => Uint8Array.of(...MAGIC, ...id, no, of, ...data.subarray(no * PIECE, (no + 1) * PIECE)));
}

export const isFrame = bytes => bytes.length > HEAD && MAGIC.every((b, i) => bytes[i] === b) && bytes[6] < bytes[7];

/** Puts together what a camera sees, in whatever order. */
export class FrameReader {
  #id = null;
  #pieces = new Map();

  /** `bytes`: for which isFrame() is true. Resolves to { got, of, text }, where `text` is null until all of them are here. */
  async add(bytes) {
    const [no, of] = bytes.subarray(6, 8), id = `${bytes[4]} ${bytes[5]} ${of}`;
    if (id !== this.#id) { this.#id = id; this.#pieces.clear(); }   // another report
    this.#pieces.set(no, bytes.slice(HEAD));
    const got = this.#pieces.size;
    if (got < of) return { got, of, text: null };
    const data = new Uint8Array(await new Blob(Array.from({ length: of }, (_, i) => this.#pieces.get(i))).arrayBuffer());
    const right = (await idOf(data)).every((b, i) => b === bytes[4 + i]);
    const text = right ? await through(data, new DecompressionStream('deflate-raw')).then(b => new TextDecoder().decode(b), () => null) : null;
    this.#pieces.clear();        // done, or something in there is wrong and it takes another round
    return { got: text === null ? 0 : got, of, text };
  }
}
