// The QR reader, ready to use. Its WebAssembly is part of the app's own file, so it's there whenever the
// app is. (Apart from reader.js because only the bundler can import it.)

import wasm from './zxing/qr.wasm';
import { QRReader } from './reader.js';

let reader = null;

/** Resolves to the QRReader. */
export const qrReader = () => (reader ??= QRReader.create(wasm).catch(err => { reader = null; throw err; }));
