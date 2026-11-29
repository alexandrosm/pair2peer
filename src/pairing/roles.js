// Who answers in symmetric pairing.
//
// Both devices show an offer at the same time and both scan. If each answered the first offer it
// saw, two people scanning at once would both become answerers and neither would connect. So the
// rule is fixed by the fingerprints alone: the device with the smaller fingerprint answers, the
// other keeps its offer on screen and waits for that answer. Both sides reach the same decision
// no matter who scans first.

export function compareBytes(a, b) {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return a.length - b.length;
}

export const sameBytes = (a, b) => !!a && !!b && compareBytes(a, b) === 0;

/** True when the device with fingerprint `mine` should answer the offer from `theirs`. */
export function shouldAnswer(mine, theirs) {
  return compareBytes(mine, theirs) < 0;
}
