// Which QR reader, and at what size? Reads simulated camera frames of the app's own code (frames.mjs), or
// photos. Prints one JSON line per reading.
//
//   node lab/scan/bench.mjs frames [--cm 15,20,25] [--each 30] [--readers jsqr@720,app] [--set tilt=12]
//   node lab/scan/bench.mjs photos <folder> [--readers …]        needs `sharp`
//
// A reader is a name and, after an @, the longest side its picture is shrunk to. `app` is the
// app's own; the others (jsqr, qr, zxing-wasm) are looked for in $READERS/node_modules.

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { frame, shrink, pixelsPerModule } from './frames.mjs';
import { HEAD } from '../../src/codec/compact.js';
import { codeToLink } from '../../src/codec/link.js';
import { QRReader } from '../../src/qr/reader.js';

const [mode, ...rest] = process.argv.slice(2);
const option = (name, otherwise) => { const i = rest.indexOf(`--${name}`); return i < 0 ? otherwise : rest[i + 1]; };
const require = createRequire(path.join(process.env.READERS || process.cwd(), 'x.js'));
const load = async name => { const m = await import(pathToFileURL(require.resolve(name)).href); return m; };

const READERS = {
  async jsqr() {
    const m = await load('jsqr');
    const jsQR = m.default?.default ?? m.default;
    return ({ data, width, height }) => { const c = jsQR(data, width, height, { inversionAttempts: 'dontInvert' }); return c ? Buffer.from(c.binaryData).toString('latin1') : null; };
  },
  async qr(opts = {}) {
    const { decodeQR } = await load('qr/decode.js');
    return img => { try { return decodeQR(img, { textDecoder: b => Buffer.from(b).toString('latin1'), ...opts }); } catch { return null; } };
  },
  qrslow: () => READERS.qr({ effort: Infinity, timeLimit: Infinity }),
  async zxing(tryHarder = true) {
    const { prepareZXingModule, readBarcodes } = await load('zxing-wasm/reader');
    const wasm = fs.readFileSync(require.resolve('zxing-wasm/reader/zxing_reader.wasm'));
    await prepareZXingModule({ overrides: { wasmBinary: wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.length) }, fireImmediately: true });
    return async img => { const r = await readBarcodes({ data: img.data, width: img.width, height: img.height, colorSpace: 'srgb' }, { formats: ['QRCode'], tryHarder, tryRotate: tryHarder, tryInvert: false, maxNumberOfSymbols: 1 }); return r[0] ? Buffer.from(r[0].bytes).toString('latin1') : null; };
  },
  zxingfast: () => READERS.zxing(false),
  async app() {   // the one the app has
    const reader = await QRReader.create(fs.readFileSync(new URL('../../src/qr/zxing/qr.wasm', import.meta.url)));
    return img => { const read = reader.read(img); return read && Buffer.from(read).toString('latin1'); };
  },
};

// Making a frame takes seconds. With --keep <folder> it's made once, and the next reader gets the same.
const keep = option('keep', null);
function kept(link, o) {
  if (!keep) return frame(link, o);
  const file = path.join(keep, `${createHash('sha256').update(link + JSON.stringify(o)).digest('hex').slice(0, 24)}.grey`);
  if (!fs.existsSync(file)) {
    const { data, width, height, modules } = frame(link, o);
    const out = Buffer.alloc(6 + width * height);
    out.writeUInt16LE(width, 0); out.writeUInt16LE(height, 2); out.writeUInt16LE(modules, 4);
    for (let i = 0; i < width * height; i++) out[6 + i] = data[4 * i];
    fs.mkdirSync(keep, { recursive: true });
    fs.writeFileSync(file, out);
  }
  const from = fs.readFileSync(file), width = from.readUInt16LE(0), height = from.readUInt16LE(2);
  const data = new Uint8ClampedArray(width * height * 4).fill(255);
  for (let i = 0; i < width * height; i++) data[4 * i] = data[4 * i + 1] = data[4 * i + 2] = from[6 + i];
  return { data, width, height, modules: from.readUInt16LE(4) };
}

const readers = [];
for (const spec of option('readers', 'jsqr@720,app').split(',')) {
  const [name, longest] = spec.split('@');
  readers.push({ spec, longest: Number(longest) || Infinity, read: await READERS[name]() });
}
const settings = Object.fromEntries((option('set', '') || '').split(',').filter(Boolean).map(s => s.split('=')).map(([k, v]) => [k, Number(v)]));
const out = row => console.log(JSON.stringify(row));

if (mode === 'frames') {
  const each = Number(option('each', 30));
  // As many bytes as the code has that a phone shows: 42. With 70 or 97 it takes the next sizes, with 17 the one below.
  const sizes = option('bytes', '42').split(',').map(Number);
  for (const bytes of sizes) for (const cm of option('cm', '15,20,25,30,35,40').split(',').map(Number)) for (let i = 0; i < each; i++) {
    const seed = i * 1000 + cm * 7 + bytes;
    const code = Uint8Array.of(...HEAD, ...Uint8Array.from({ length: bytes }, (_, k) => (Math.imul(k + 1, 2654435761) >>> 13) ^ (seed * 31 + k)));
    const link = codeToLink(code, 'https://alexandrosm.github.io/pair2peer/');
    const image = kept(link, { cm, seed, ...settings });
    for (const { spec, longest, read } of readers) {
      const small = shrink(image, longest);
      const t = performance.now();
      const text = await read(small);
      out({ reader: spec, bytes, modules: image.modules, cm, seed, px: pixelsPerModule(image.modules, cm, small.width, settings.pad), ok: text === link, wrong: !!text && text !== link, ms: performance.now() - t, ...settings });
    }
  }
} else {
  const sharp = (await load('sharp')).default;
  const files = fs.readdirSync(rest[0], { recursive: true }).filter(f => /\.(jpe?g|png)$/i.test(f)).sort();
  for (const file of files) {
    const { data, info } = await sharp(path.join(rest[0], file)).rotate().ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    // Grey first, so that every reader starts from the same picture.
    for (let i = 0; i < data.length; i += 4) data[i] = data[i + 1] = data[i + 2] = Math.round(0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]);
    const image = { data: new Uint8ClampedArray(data.buffer, data.byteOffset, data.length), width: info.width, height: info.height };
    for (const { spec, longest, read } of readers) {
      const small = shrink(image, longest);
      const t = performance.now();
      const text = await read(small);
      out({ reader: spec, file, kind: file.split('/')[0], width: small.width, height: small.height, text: text && Buffer.from(text, 'latin1').toString('base64'), ms: performance.now() - t });
    }
  }
}
