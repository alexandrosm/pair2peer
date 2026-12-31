// What scripts/build.mjs, build-lib.mjs and dev.mjs have in common.
import { execSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function git(cmd) {
  try {
    return execSync(cmd, { cwd: root, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
  } catch {
    return '';
  }
}

export function buildInfo() {
  return {
    version: process.env.VERSION || 'dev',
    commit: (process.env.GITHUB_SHA || git('git rev-parse HEAD') || 'local').slice(0, 7),
    buildDate: new Date().toISOString(),
  };
}

/** The files of the package, and what each is made from. */
export const LIB = { pair2peer: 'src/pair2peer.js', panel: 'src/panel.js', qr: 'src/qr/index.js', words: 'src/words.js' };

/** The licenses of all that isn't ours and ends up in our files. */
export async function licenses() {
  const all = [];
  for (const name of ['lean-qr', '@noble/secp256k1']) {
    const dir = path.join(root, 'node_modules', name);
    const { version, license } = JSON.parse(await fs.readFile(path.join(dir, 'package.json'), 'utf8'));
    all.push(`${name} ${version} (${license})\n\n${(await fs.readFile(path.join(dir, 'LICENSE'), 'utf8')).trim()}\n`);
  }
  const zxing = path.join(root, 'src/qr/zxing');
  const zxingVersion = /ZXING_VERSION_STR "([^"]+)"/.exec(await fs.readFile(path.join(zxing, 'Version.h'), 'utf8'))[1];
  all.push(`zxing-cpp ${zxingVersion} (Apache-2.0)\n\n${(await fs.readFile(path.join(zxing, 'LICENSE'), 'utf8')).trim()}\n`);
  return `pair2peer bundles these libraries:\n\n${all.join('\n\n---\n\n')}`;
}

/** The oldest browsers that it's written for. (Naming a year of JavaScript as well would only make esbuild rewrite what all of these can do.) */
const TARGET = ['chrome90', 'firefox90', 'safari15'];

export function esbuildOptions({ dev }) {
  const info = buildInfo();
  return {
    absWorkingDir: root,
    entryPoints: { app: 'src/main.js' },
    bundle: true,
    format: 'esm',
    target: TARGET,
    loader: { '.wasm': 'binary' },
    define: {
      __P2P_VERSION__: JSON.stringify(info.version),
      __P2P_COMMIT__: JSON.stringify(info.commit),
      __P2P_BUILD_DATE__: JSON.stringify(info.buildDate),
      __P2P_DEV__: String(dev),
      __P2P_RELAY__: JSON.stringify(process.env.RELAY ?? ''),   // see "A relay for everyone" in the README
    },
    logLevel: 'warning',
  };
}
