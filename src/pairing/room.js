// Room for many connections.
//
// Chrome lets a page have 500, and one that is closed counts until the memory is tidied up, which can take minutes. So
// keep count of them all. When it gets tight, drop something big: that makes it tidy up. How big it has to be depends on the
// version and perhaps on the device: 64 MB were enough in Chrome 159, and do nothing in 162. So if one does nothing, the next one is bigger.

const MOST = 350;                // leaves plenty for everything that isn't one of dozens
const ALL = 470;
const BIG = [128, 256, 512, 1024].map(mb => mb * 2 ** 20);     // never written to, so they take no memory
const TAKES_MS = 150;            // to tidy up. Some 50 ms on a computer
const LOOK_MS = 50, LOOKS = 24, ONCE_MORE = 12;
export const isChrome = () => /Chrom(e|ium)\//.test(navigator.userAgent);
let remaining = 0;
let big = 0;                     // which of those it takes here
let droppedAt = -Infinity;
let tidied = true;               // has the last one done anything?
const collected = new FinalizationRegistry(() => { remaining--; tidied = true; });

/** Count `pc`, for as long as Chrome does. */
export function counted(pc) {
  remaining++;
  collected.register(pc);
  return pc;
}

/** Closing hundreds takes a while, so other things come first. */
export async function closeAll(pcs) {
  for (const pc of pcs) {
    pc?.close();
    await new Promise(r => setTimeout(r));
  }
}

/** Have the browser tidy up its memory soon. Returns whether that may help. */
export function tidyUp() {
  if (!isChrome()) return false;
  if (!tidied) {
    if (performance.now() - droppedAt < TAKES_MS) return true;    // it's at it
    if (big < BIG.length - 1) big++;
  }
  tidied = false;
  droppedAt = performance.now();
  try { return new ArrayBuffer(BIG[big]).byteLength > 0; } catch {
    if (big) big--;              // that's more than there is
    tidied = true;
    return true;                 // then wait and see
  }
}

/**
 * A new connection, counted. There may be none left, since those of this page from before it was loaded again count as well, and nobody has
 * counted them. Then it says so, and there will be some in a moment.
 */
export function newConnection(config) {
  try {
    return counted(new RTCPeerConnection(config));
  } catch (err) {
    tidyUp();
    throw err;
  }
}

const TIMES = 8, AGAIN_MS = 150;
/**
 * Resolves to what `use(connection)` does with a new one of these, and tries that with another one if it doesn't work. While Chrome is busy opening many, as it is
 * just after the page has opened, it may say of a new one that it has no certificate, even if we've given it one. `stop()`: whether nobody wants it any more. Then
 * no other one is opened. Closing those that `use` has got is up to whoever calls this.
 */
export async function withNew(config, use, stop = () => false) {
  for (let i = 1; ; i++) {
    let pc = null;
    try {
      if (stop()) throw new Error('Nobody wants it any more');
      pc = newConnection(config);
      return await use(pc);
    } catch (err) {
      pc?.close();
      if (i === TIMES || stop()) throw err;
      await new Promise(r => setTimeout(r, AGAIN_MS));
    }
  }
}

/** Resolves to whether there's room for `count` more, after making some if need be. */
export async function roomFor(count, most = MOST) {
  const enough = () => remaining + count <= most;
  if (!isChrome()) return true;
  for (let i = 0; i < LOOKS && !enough(); i++) {
    if (i % ONCE_MORE === 0 || !tidied) tidyUp();
    await new Promise(r => setTimeout(r, LOOK_MS));
  }
  return enough();
}

/** The same for the few that nothing works without. */
export const roomToPair = () => roomFor(20, ALL);
