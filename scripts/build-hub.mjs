// Packs the hub, so that one command starts it on any computer with Node:
//
//   npx https://alexandrosm.github.io/pair2peer/hub.tgz
//
// What's in it: the program as one file, the small one that it starts as root if it's to make a Wi-Fi, the app that it hands out, and its readme. What it needs besides that is in hub/package.json, and npx gets it.

import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { root, buildInfo } from './build-config.mjs';

const PROGRAM = 'pair2peer-hub.mjs', AS_ROOT = 'pair2peer-wifi.mjs';           // (hub/cli.mjs looks for the second one)
// Of what has been built: not what only a browser on the web needs, and not what's for other apps.
const APP = name => !/^(sw\.js|lib|example|hub\.tgz)$|\.map$/.test(name);

/** The program as one file: { code, needs }, or the part `hub/wifi-root.mjs`. needs: the packages that aren't in it. */
export async function bundleHub(entry = 'hub/cli.mjs') {
  const { dependencies } = JSON.parse(await fs.readFile(path.join(root, 'hub/package.json'), 'utf8')), info = buildInfo();
  const { outputFiles, metafile } = await build({
    absWorkingDir: root, entryPoints: [entry], outfile: PROGRAM, bundle: true, write: false, metafile: true, platform: 'node', target: 'node22', format: 'esm', external: Object.keys(dependencies),
    define: { __P2P_VERSION__: JSON.stringify(info.version), __P2P_COMMIT__: JSON.stringify(info.commit), __P2P_BUILD_DATE__: JSON.stringify(info.buildDate) }, logLevel: 'warning',
  });
  const needs = Object.values(metafile.outputs).flatMap(o => o.imports).filter(i => i.external && !i.path.startsWith('node:')).map(i => i.path);
  return { code: outputFiles[0].contents, needs: [...new Set(needs)] };
}

/** Writes hub.tgz into `out`, where the app has been built. Resolves to its size. */
export async function buildHub(out) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pair2peer-hub-')), { version } = buildInfo();
  try {
    await fs.writeFile(path.join(dir, PROGRAM), (await bundleHub()).code, { mode: 0o755 });
    await fs.writeFile(path.join(dir, AS_ROOT), (await bundleHub('hub/wifi-root.mjs')).code);
    for (const name of await fs.readdir(out)) if (APP(name)) await fs.cp(path.join(out, name), path.join(dir, 'app', name), { recursive: true });
    await fs.copyFile(path.join(root, 'hub/README.md'), path.join(dir, 'README.md'));
    const { private: _, ...about } = JSON.parse(await fs.readFile(path.join(root, 'hub/package.json'), 'utf8'));
    await fs.writeFile(path.join(dir, 'package.json'), JSON.stringify({ ...about, version: /^\d+\.\d+\.\d+/.test(version) ? version : '0.0.0-dev', bin: { 'pair2peer-hub': PROGRAM } }, null, 2));
    const [{ filename }] = JSON.parse(execFileSync('npm', ['pack', '--json', '--ignore-scripts'], { cwd: dir, stdio: ['ignore', 'pipe', 'ignore'], shell: process.platform === 'win32' }));
    await fs.copyFile(path.join(dir, filename), path.join(out, 'hub.tgz'));
    return (await fs.stat(path.join(out, 'hub.tgz'))).size;
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}
