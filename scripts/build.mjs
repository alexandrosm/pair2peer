#!/usr/bin/env node
// Builds the app into dist/: a content-hashed JS bundle and stylesheet, the static files, and a
// service worker that precaches exactly that set, so the app starts with no network after one visit.
//
// VERSION (set by CI from GitVersion) and GITHUB_SHA end up in the app's footer. RELAY: see "A relay for everyone" in the
// README. OUT: another folder.

import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { root, esbuildOptions, buildInfo } from './build-config.mjs';
import { cleanRelay, hostOf, readRelay } from '../src/net/relay.js';

const out = path.resolve(process.env.OUT ?? path.join(root, 'dist'));
const rel = p => path.relative(out, p).split(path.sep).join('/');
const relay = process.env.RELAY?.trim();
if (relay && relay !== 'none' && !cleanRelay(readRelay(relay))) throw new Error('RELAY has to hold the address, the name and the password of a TURN server, or say none');

await fs.rm(out, { recursive: true, force: true });

const result = await build({
  ...esbuildOptions({ dev: false }),
  outdir: out,
  entryNames: '[name]-[hash]',
  minify: true,
  sourcemap: 'linked',
  metafile: true,
});

const [jsOut, meta] = Object.entries(result.metafile.outputs).find(([, o]) => o.entryPoint === 'src/main.js');
const js = rel(path.join(root, jsOut));
const css = rel(path.join(root, meta.cssBundle));

// index.html with the hashed asset names
let html = await fs.readFile(path.join(root, 'index.html'), 'utf8');
for (const [from, to] of [['src="app.js"', `src="${js}"`], ['href="app.css"', `href="${css}"`]]) {
  if (!html.includes(from)) throw new Error(`index.html: expected ${from}`);
  html = html.replace(from, to);
}
await fs.writeFile(path.join(out, 'index.html'), html);

// static files
await fs.copyFile(path.join(root, 'manifest.json'), path.join(out, 'manifest.json'));
await fs.cp(path.join(root, 'icons'), path.join(out, 'icons'), { recursive: true });
const icons = (await fs.readdir(path.join(out, 'icons'))).filter(f => /\.(png|svg)$/.test(f)).map(f => `icons/${f}`);

// licenses of the bundled libraries
const licenses = [];
for (const name of ['lean-qr', '@noble/secp256k1']) {
  const dir = path.join(root, 'node_modules', name);
  const { version, license } = JSON.parse(await fs.readFile(path.join(dir, 'package.json'), 'utf8'));
  licenses.push(`${name} ${version} (${license})\n\n${(await fs.readFile(path.join(dir, 'LICENSE'), 'utf8')).trim()}\n`);
}
const zxing = path.join(root, 'src/qr/zxing');
const zxingVersion = /ZXING_VERSION_STR "([^"]+)"/.exec(await fs.readFile(path.join(zxing, 'Version.h'), 'utf8'))[1];
licenses.push(`zxing-cpp ${zxingVersion} (Apache-2.0)\n\n${(await fs.readFile(path.join(zxing, 'LICENSE'), 'utf8')).trim()}\n`);
await fs.writeFile(path.join(out, 'third-party-licenses.txt'), `pair2peer bundles these libraries:\n\n${licenses.join('\n\n---\n\n')}`);

// service worker: precache list + a build id that changes whenever any precached byte changes
const assets = ['index.html', js, css, 'manifest.json', ...icons];
const hash = createHash('sha256');
for (const a of assets) hash.update(a).update(await fs.readFile(path.join(out, a)));
const buildId = hash.digest('hex').slice(0, 12);
let sw = await fs.readFile(path.join(root, 'sw.js'), 'utf8');
const swBefore = sw;
sw = sw.replace(/const BUILD = '[^']*';/, `const BUILD = '${buildId}';`)
       .replace(/const ASSETS = \[[^\]]*\];/, `const ASSETS = ${JSON.stringify(['./', ...assets])};`);
if (sw === swBefore) throw new Error('sw.js: BUILD/ASSETS markers not found');
await fs.writeFile(path.join(out, 'sw.js'), sw);

const info = { ...buildInfo(), build: buildId, files: assets };
await fs.writeFile(path.join(out, 'version.json'), JSON.stringify(info, null, 2) + '\n');

const size = async f => (await fs.stat(path.join(out, f))).size;
console.log(`Built pair2peer ${info.version} (${info.commit}) into ${path.relative(process.cwd(), out) || '.'}/, build ${buildId}${relay ? `, with ${relay === 'none' ? 'no relay' : hostOf(readRelay(relay))} for everyone` : ''}`);
console.log(`  ${js}  ${((await size(js)) / 1024).toFixed(1)} KiB`);
console.log(`  ${css}  ${((await size(css)) / 1024).toFixed(1)} KiB`);
