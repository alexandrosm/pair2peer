// The real camera path: Chrome's fake camera plays a video of a pair2peer QR code, and the app has
// to read it through getUserMedia, frame downscaling and ZXing, exactly as on a phone. Covers the
// current dark-on-light codes and the light-on-dark ones pair2peer 3.0 showed.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';
import { startServer, chromePath } from './helpers.mjs';
import { qrPixels } from '../../src/qr/render.js';
import { codeToLink } from '../../src/codec/link.js';
import { toFrames } from '../../src/qr/frames.js';

const golden = JSON.parse(fs.readFileSync(new URL('../fixtures/v3-golden.json', import.meta.url), 'utf8')).vectors;
const offer = Uint8Array.from(Buffer.from(golden[0].hex, 'hex'));   // a 58-byte offer from 3.0

// A Y4M video (YUV 4:2:0) showing the code on a grey background, as a camera would see a screen.
function videoOf(bytes, { lightOnDark = false } = {}) {
  const W = 640, H = 480;
  const img = qrPixels(bytes, { scale: 6, pad: 4 });
  const Y = Buffer.alloc(W * H, 170);
  const ox = (W - img.width) >> 1, oy = (H - img.height) >> 1;
  for (let y = 0; y < img.height; y++) for (let x = 0; x < img.width; x++) Y[(oy + y) * W + ox + x] = img.data[(y * img.width + x) * 4];
  if (lightOnDark) for (let i = 0; i < Y.length; i++) Y[i] = 255 - Y[i];
  const chroma = Buffer.alloc((W * H) / 4, 128);
  const frame = Buffer.concat([Buffer.from('FRAME\n'), Y, chroma, chroma]);
  return Buffer.concat([Buffer.from(`YUV4MPEG2 W${W} H${H} F15:1 Ip A1:1 C420jpeg\n`), frame, frame]);
}

let server;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p2p-camera-'));
before(async () => { server = await startServer(); });
after(async () => { await server?.close(); fs.rmSync(dir, { recursive: true, force: true }); });

const link = codeToLink(offer, 'https://alexandrosm.github.io/pair2peer/');
for (const [name, content, lightOnDark] of [['light-on-dark (3.0)', offer, true], ['dark-on-light (3.1 to 3.3)', offer, false], ['link', link, false]]) {
  test(`the camera reads a ${name} code`, async () => {
    const file = path.join(dir, `code-${name.length}.y4m`);
    fs.writeFileSync(file, videoOf(content, { lightOnDark }));
    const browser = await puppeteer.launch({
      executablePath: chromePath(),
      args: ['--headless=new', '--no-sandbox', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${file}`],
    });
    try {
      const page = await browser.newPage();
      await page.goto(server.url);
      await page.waitForFunction(() => window.pair2peer?.phase === 'answered', { timeout: 20000 });
      const status = await page.$eval('#status', el => el.textContent);
      assert.match(status, /Got it/);
    } finally {
      await browser.close();
    }
  });
}

test('the camera reads a report off another phone\'s screen, code by code', async () => {
  const report = `pair2peer browser report\n3.99.0 (abcdef0)\nSafari 26.2\n${Array.from({ length: 120 }, (_, i) => `12-27 09:10:${i} log   something that happened ${(i * 7919).toString(36)} ${i * i}`).join('\n')}`;
  const frames = await toFrames(report), W = 1280, H = 720, picture = [];
  // Each code for a third of a second, as the app shows them. The code takes up 60% of the height.
  for (const bytes of frames) {
    const img = qrPixels(bytes, { scale: 5, pad: 4 }), Y = Buffer.alloc(W * H, 170), ox = (W - img.width) >> 1, oy = (H - img.height) >> 1;
    for (let y = 0; y < img.height; y++) for (let x = 0; x < img.width; x++) Y[(oy + y) * W + ox + x] = img.data[(y * img.width + x) * 4];
    const frame = Buffer.concat([Buffer.from('FRAME\n'), Y, Buffer.alloc(W * H / 2, 128)]);
    for (let i = 0; i < 5; i++) picture.push(frame);
  }
  const file = path.join(dir, 'report.y4m');
  fs.writeFileSync(file, Buffer.concat([Buffer.from(`YUV4MPEG2 W${W} H${H} F15:1 Ip A1:1 C420jpeg\n`), ...picture]));
  const browser = await puppeteer.launch({
    executablePath: chromePath(),
    args: ['--headless=new', '--no-sandbox', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${file}`],
  });
  try {
    const page = await browser.newPage(), since = Date.now();
    await page.goto(server.url);
    await page.waitForFunction(() => !document.querySelector('#view-report').hidden, { timeout: 40000 });
    console.log(`${frames.length} codes read in ${((Date.now() - since) / 1000).toFixed(1)} s, including starting the app`);
    await page.waitForFunction(() => pair2peer.report.text.includes('========== Safari 26.2 =========='), { timeout: 5000 });
    assert.ok((await page.evaluate(() => pair2peer.report.text)).endsWith(report));
  } finally {
    await browser.close();
  }
});
