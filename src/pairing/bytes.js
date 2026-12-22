// Comparing fingerprints and codes byte by byte.

export function compareBytes(a, b) {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return a.length - b.length;
}

export const sameBytes = (a, b) => !!a && !!b && compareBytes(a, b) === 0;
