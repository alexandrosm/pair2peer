// Reads QR codes in pictures. The work is done by ZXing, compiled to WebAssembly (zxing/). Against jsQR,
// which 3.13 and earlier used: it reads our code from half again as far, at steeper angles and with a
// less steady hand, in a fifth of the time (lab/scan).

const nothing = () => 0;   // it never prints, but the C library brings the functions along
const IMPORTS = { wasi_snapshot_preview1: { fd_close: nothing, fd_seek: nothing, fd_write: nothing } };

export class QRReader {
  #module;
  #zxing = null;

  /** `wasm`: the contents of zxing/qr.wasm. */
  static async create(wasm) {
    const reader = new QRReader();
    reader.#module = await WebAssembly.compile(wasm);
    await reader.#start();
    return reader;
  }

  async #start() {
    const { exports } = await WebAssembly.instantiate(this.#module, IMPORTS);
    exports.__wasm_call_ctors();
    this.#zxing = exports;
  }

  /**
   * The bytes of a QR code in `picture` (ImageData, or the like of it), or null. `inverted`: look for a
   * light code on a dark background.
   */
  read({ data, width, height }, { inverted = false } = {}) {
    const zxing = this.#zxing;
    if (!zxing) return null;   // starting again
    const at = zxing.room(data.length);
    new Uint8Array(zxing.memory.buffer).set(data, at);
    let length;
    try {
      length = zxing.read(width, height, inverted ? 1 : 0);
    } catch (err) {            // see qr.cpp
      console.warn('The QR reader stopped and starts again:', err.message);
      this.#zxing = null;
      this.#start().catch(e => console.error('The QR reader did not start again:', e));
      return null;
    }
    return length ? new Uint8Array(zxing.memory.buffer, zxing.result(), length).slice() : null;
  }
}
