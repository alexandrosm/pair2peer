// The files of end-to-end tests that one of several machines runs, so that all of them are done at about the same time:
//
//   node scripts/share.mjs 2/6
//
// Each machine runs two files at once.

import fs from 'node:fs';

// Seconds on GitHub's machines, January 2027. Any other counts as a minute.
const TAKES = { private: 211, afar: 204, app: 181, trouble: 176, parts: 124, relay: 109, group: 99, meet: 66, package: 65, steps: 56, compact: 48, call: 44, distance: 30, door: 24, games: 24, files: 21, camera: 9, 'one-scan': 6 };
const AT_ONCE = 2;

const [which, machines] = process.argv[2].split('/').map(Number);
const lanes = Array.from({ length: machines * AT_ONCE }, () => ({ files: [], takes: 0 })), dir = new URL('../test/e2e/', import.meta.url);
const files = fs.readdirSync(dir).filter(f => f.endsWith('.test.mjs')).map(f => ({ file: `test/e2e/${f}`, takes: TAKES[f.replace('.test.mjs', '')] ?? 60 })).sort((a, b) => b.takes - a.takes);
for (const { file, takes } of files) {
  const lane = lanes.reduce((least, next) => (next.takes < least.takes ? next : least));
  lane.files.push(file);
  lane.takes += takes;
}
// The fullest one and the emptiest one go together.
lanes.sort((a, b) => b.takes - a.takes);
console.log([lanes[which - 1], lanes.at(-which)].flatMap(lane => lane.files).join(' '));
