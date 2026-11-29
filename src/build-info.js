/* global __P2P_VERSION__, __P2P_COMMIT__, __P2P_BUILD_DATE__, __P2P_DEV__ */
// Filled in by esbuild's `define` (scripts/build.mjs, scripts/dev.mjs). Plain Node sees the fallbacks.

export const VERSION = typeof __P2P_VERSION__ !== 'undefined' ? __P2P_VERSION__ : 'dev';
export const COMMIT = typeof __P2P_COMMIT__ !== 'undefined' ? __P2P_COMMIT__ : 'local';
export const BUILD_DATE = typeof __P2P_BUILD_DATE__ !== 'undefined' ? __P2P_BUILD_DATE__ : null;
export const DEV = typeof __P2P_DEV__ !== 'undefined' ? __P2P_DEV__ : true;
