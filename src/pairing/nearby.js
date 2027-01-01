// Which hubs are in this network? The phone's side of nameplate.js.

import { pageFrom } from '../codec/link.js';
import { decode, parseSDP, toSDP } from '../codec/sdp-codec-v3.js';
import { textToCode } from '../codec/text.js';
import { sameBytes } from './bytes.js';
import { PLATE, encodeCall } from './nameplate.js';
import { withNew } from './room.js';
import { HUB_UFRAG, portsIn } from './whisper.js';

const FIRST_MS = 3000;           // how long to wait for the first one to answer
const NEXT_MS = 1200;            // and for another one after that
const MOST = 5;

// If this page is from a computer in this network, that may well be a hub, so we ask there, too.
const places = () => [PLATE.group, PLATE.name, ...pageFrom() ? [location.hostname] : []].map(addr => ({ kind: 'host', addr, port: PLATE.port }));
const sdpOf = (type, ufrag) => ({ type, sdp: toSDP({ type, ufrag, pwd: PLATE.pwd, fpAlg: 'sha-256', fp: PLATE.fp, cands: places() }) });

function read(data) {
  try {
    const { type, name, code, found, serves } = JSON.parse(data);
    if (type !== 'nameplate') return null;
    const bytes = textToCode(code), info = decode(bytes);
    return info.type === 'offer' && info.ufrag === HUB_UFRAG && info.fpAlg === 'sha-256' ? { name: String(name ?? ''), code: bytes, info, fp: info.fp, found: found === 'guest' ? 'guest' : found === 'ask' ? 'ask' : 'no', serves: String(serves ?? '') } : null;
  } catch {
    return null;
  }
}

/** One of them, or null if none answers in time. */
async function readOne({ known, only, except, gathered, signal, ms }) {
  const opened = [];
  let timer, stop, over = false;
  try {
    return await new Promise((resolve, reject) => {
      stop = () => { over = true; resolve(null); };
      timer = setTimeout(stop, ms);
      signal?.addEventListener('abort', stop, { once: true });
      if (signal?.aborted) return stop();
      // They call the first one, and the second one says so. It has a certificate for this once, so nobody can tell that it's us.
      (async () => {
        const ours = await withNew({}, async pc => {
          opened.push(pc);
          pc.addEventListener('datachannel', ({ channel }) => channel.addEventListener('message', e => { const plate = read(e.data); if (plate) resolve(plate); }));
          await pc.setRemoteDescription(sdpOf('offer', PLATE.ufrag));
          await pc.setLocalDescription(await pc.createAnswer());
          await gathered(pc, ms, 100, false);
          return parseSDP(pc.localDescription.sdp);
        }, () => over);
        await withNew({}, async caller => {
          opened.push(caller);
          caller.createDataChannel('x');
          await caller.setLocalDescription();
          await caller.setRemoteDescription(sdpOf('answer', encodeCall({ ...ours, ports: portsIn(ours) }, { known, only, except })));
        }, () => over);
      })().catch(err => { if (over) stop(); else reject(err); });
    });
  } finally {
    over = true;
    clearTimeout(timer);
    signal?.removeEventListener('abort', stop);
    for (const pc of opened) pc.close();
  }
}

/**
 * Asks the hubs in this network, one after the other. Resolves to a list of { name, code, info, fp, found, serves }: its card as a code, and decoded, what becomes of
 * someone who has only found it, as in ../access/policy.js, and where it hands out the app, if it does. `onFound` gets each of them right away. `known`: fingerprints of hubs that answer us even if they hide
 * from strangers, and with `only` nobody else does. `gathered`: waitForGathering() in session.js.
 */
export async function findNearby({ known = [], only = false, gathered, signal = null, onFound = () => {}, ms = FIRST_MS }) {
  const hubs = [];
  while (hubs.length < MOST && !signal?.aborted) {
    const hub = await readOne({ known, only, except: hubs.map(h => h.fp), gathered, signal, ms: hubs.length ? NEXT_MS : ms });
    // (With only one of the two ways the same one may have answered again.)
    if (!hub || hubs.some(h => sameBytes(h.fp, hub.fp)) || (only && !known.some(fp => sameBytes(fp, hub.fp)))) break;
    hubs.push(hub);
    onFound(hub);
    if (only && hubs.length === known.length) break;
  }
  return hubs;
}
