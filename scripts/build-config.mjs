// Shared esbuild settings for scripts/build.mjs and scripts/dev.mjs.
import { execSync } from 'node:child_process';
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

export function esbuildOptions({ dev }) {
  const info = buildInfo();
  return {
    absWorkingDir: root,
    entryPoints: { app: 'src/main.js' },
    bundle: true,
    format: 'esm',
    target: ['es2020', 'chrome90', 'firefox90', 'safari15'],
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
