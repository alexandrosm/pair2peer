import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FrameReader, isFrame, toFrames } from '../../src/qr/frames.js';
import { qrPixels } from '../../src/qr/render.js';

const report = `pair2peer browser report\n${Array.from({ length: 150 }, (_, i) => `12-27 09:${10 + (i % 50)}:${10 + (i % 49)}.${100 + i} log   Knocking from ${i} ports “…” ${(i * 7919).toString(36)}`).join('\n')}`;

test('frames: a report arrives whole, whatever order its codes are seen in', async () => {
  const frames = await toFrames(report);
  assert.ok(frames.length > 2 && frames.length < 12, `${frames.length}`);
  assert.ok(frames.every(f => isFrame(f) && f.length <= 508));
  assert.ok(qrPixels(frames[0]).version <= 15);

  const reader = new FrameReader(), order = [...frames.slice(1), frames[2], frames[1], frames[0]];
  const seen = [];
  for (const f of order) seen.push(await reader.add(f));
  assert.deepEqual(seen.slice(0, 2), [{ got: 1, of: frames.length, text: null }, { got: 2, of: frames.length, text: null }]);
  assert.equal(seen.at(-2).text, null);
  assert.equal(seen.at(-1).text, report);
});

test('frames: another report starts anew, and what is wrong isn\'t taken', async () => {
  const [one, two] = [await toFrames(report), await toFrames(`${report}\nmore`)], reader = new FrameReader();
  for (const f of one.slice(1)) await reader.add(f);
  let last;
  for (const f of two) last = await reader.add(f);
  assert.equal(last.text, `${report}\nmore`);

  const broken = one.map(f => f.slice());
  broken[1][100] ^= 1;
  for (const f of broken) last = await reader.add(f);
  assert.deepEqual(last, { got: 0, of: one.length, text: null });
  for (const f of one) last = await reader.add(f);
  assert.equal(last.text, report, 'the next round');

  assert.equal(isFrame(Uint8Array.of(1, 2, 3)), false);
  assert.equal(isFrame(new TextEncoder().encode('https://example.com/some/page')), false);
});

test('frames: a few codes can\'t unpack to more than fits', async () => {
  const frames = await toFrames('a'.repeat(5_000_000)), reader = new FrameReader();
  let last;
  for (const f of frames) last = await reader.add(f);
  assert.equal(last.text, null);
});
