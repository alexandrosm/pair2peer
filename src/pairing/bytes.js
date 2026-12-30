// Comparing fingerprints and codes byte by byte.

export function compareBytes(a, b) {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return a.length - b.length;
}

export const sameBytes = (a, b) => !!a && !!b && compareBytes(a, b) === 0;

/**
 * Does `said` mean this device? Codes name a certificate by its SHA-1 or by its SHA-256, so it depends on how long that is. `who`: { fp, sha1 }, as
 * hashesOf() in knock.js has it. One of the two may be missing if we don't know it.
 */
export const isThis = (said, who) => !!said && !!who && sameBytes(said, said.length === 20 ? who.sha1 : who.fp);
