/* global __P2P_VERSION__, __P2P_COMMIT__, __P2P_BUILD_DATE__, __P2P_DEV__ */
// Filled in by esbuild's `define` (scripts/build.mjs, scripts/dev.mjs). Plain Node sees the fallbacks.

export const VERSION = typeof __P2P_VERSION__ !== 'undefined' ? __P2P_VERSION__ : 'dev';
export const COMMIT = typeof __P2P_COMMIT__ !== 'undefined' ? __P2P_COMMIT__ : 'local';
export const BUILD_DATE = typeof __P2P_BUILD_DATE__ !== 'undefined' ? __P2P_BUILD_DATE__ : null;
export const DEV = typeof __P2P_DEV__ !== 'undefined' ? __P2P_DEV__ : true;

/** Does version `a` lack something that `b` has? 3.17.4 does, next to 3.18.0, and 3.18.0 next to 3.18.1 doesn't. */
export function isOlder(a, b) {
  const [[a1, a2], [b1, b2]] = [a, b].map(v => (/^(\d+)\.(\d+)\./.exec(v) ?? []).slice(1).map(Number));
  return a1 < b1 || (a1 === b1 && a2 < b2);
}
