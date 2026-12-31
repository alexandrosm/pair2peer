#!/usr/bin/env node
// Builds the package for other apps into lib/ (docs/package.md): one file each for what they may want, so that whoever has no build step can copy it next
// to their page. npm runs this by itself for those who install from GitHub ("prepare" in package.json).

import { build } from 'esbuild';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LIB, buildInfo, esbuildOptions, licenses, root } from './build-config.mjs';

/** Build it into the folder `out`. Returns the names of the files and how large they are. */
export async function buildLib(out) {
  await fs.rm(out, { recursive: true, force: true });
  const { version, commit } = buildInfo();
  await build({
    ...esbuildOptions({ dev: false }), entryPoints: LIB, outdir: out, minify: true, legalComments: 'none',
    banner: { js: `/* pair2peer ${version} (${commit}), https://github.com/alexandrosm/pair2peer. Its own licenses and those of what is in here: licenses.txt */` },
  });
  for (const name of Object.keys(LIB)) await fs.copyFile(path.join(root, `src/types/${name}.d.ts`), path.join(out, `${name}.d.ts`));
  await fs.writeFile(path.join(out, 'licenses.txt'), await licenses());
  return Promise.all((await fs.readdir(out)).map(async name => [name, (await fs.stat(path.join(out, name))).size]));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  for (const [name, size] of await buildLib(path.join(root, 'lib'))) if (name.endsWith('.js')) console.log(`  lib/${name}  ${(size / 1024).toFixed(1)} KiB`);
}
