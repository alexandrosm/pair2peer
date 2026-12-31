// The nameplate: how a phone finds out which hubs are in its network, without having a code of any.
//
// A page can't look around in a network. But it may call another device, and what it calls can also be "whoever is listening": an address
// that all hubs listen at, one of those that stay within a network (multicast, RFC 2365), and a name that they all answer to (mDNS, RFC 6762).
// Some browsers take the one, some the other. And so that it doesn't matter which hub picks up, they all have the same key for this, which is
// published right here. Whoever connects gets to read the hub's name and its card, and that's it.
//
// The card is a code like the one that is printed on the hub, but with a password that follows from the hub's key. With that anyone can connect
// to the hub itself, and then it's up to its policy (../access/policy.js) whether they get in.
//
// Anybody may read a nameplate, and anybody could put one up. So it says where to go, and no more: who is there turns out with the hub's
// own key. And the phone says nothing about itself: it calls with a certificate for this once, and doesn't say in the open which hub it is after.
//
// The call. What a phone says to the hub (its reply, as in whisper.js) is in the name that it calls it by, its ICE ufrag there: "p2n1" and in
// base64
//   1 if it's only after the hubs that it knows, 0 if after any
//   how many of those it names, and a mark for each of them. A hub that hides from strangers still answers to its own. The mark is the first 6 bytes
//   of SHA-256("pair2peer nameplate", the phone's fingerprint, the hub's)
//   the same for hubs that needn't answer, as it has heard of them already
//   the reply
//   the first 16 bytes of HMAC-SHA-256 of all that, with the password of the nameplate as the key. That only tells whether it has got here in one piece

import { hexToBytes } from '../codec/sdp-codec-v3.js';
import { hmac256, sha256 } from '../codec/hash.js';
import { HUB_UFRAG, packReply, unpackReply } from './whisper.js';

export const PLATE = Object.freeze({
  port: 4435,
  group: '239.255.42.99',
  name: 'c21c0c48-67b5-4505-9e29-8e28195396f5.local',     // browsers only look up names like the ones that they give themselves: a UUID, version 4
  ufrag: 'hub0',
  pwd: 'pair2peerNameplateForAll',
  // Of the certificate in lab/super-hub/nameplate.mjs.
  fp: hexToBytes('e2e39114b4cc8cb12bba23f4f39e253c984adbb56c5f445c4c6e617c94098740'),
});

const PREFIX = 'p2n1', MARK = 6, MAC = 16, MOST = 5;
const text = new TextEncoder(), KEY = text.encode(PLATE.pwd);
const toB64 = bytes => btoa(String.fromCharCode(...bytes)).replace(/=+$/, '');
const mark = (hubFp, phoneFp) => sha256(Uint8Array.of(...text.encode('pair2peer nameplate'), ...phoneFp, ...hubFp)).slice(0, MARK);
const mac = body => hmac256(KEY, body).slice(0, MAC);
const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

/** The password on the card of the hub with this fingerprint. It's no secret. */
export const cardPwd = fp => toB64(sha256(Uint8Array.of(...text.encode('pair2peer card'), ...fp)).slice(0, 18));
/** Is this a hub's card, and not its own code? */
export const isCard = ({ ufrag, pwd, fp }) => ufrag === HUB_UFRAG && pwd === cardPwd(fp);

/** `known`: the fingerprints of hubs that we know, and `only` those are to answer, or any. `except`: of those that we've heard of already. */
export function encodeCall(reply, { known = [], only = false, except = [] } = {}) {
  const marks = hubs => [Math.min(hubs.length, MOST), ...hubs.slice(0, MOST).flatMap(fp => [...mark(fp, reply.fp)])];
  const body = Uint8Array.of(only ? 1 : 0, ...marks(known), ...marks(except), ...packReply(reply));
  return PREFIX + toB64(Uint8Array.of(...body, ...mac(body)));
}

/** The hub's side: { reply, means(fp, hides) }, or null if this isn't such a call. `means`: is the hub with this fingerprint to answer, if it `hides` from strangers? */
export function decodeCall(name) {
  try {
    if (!name.startsWith(PREFIX)) return null;
    const all = Uint8Array.from(atob(name.slice(PREFIX.length)), c => c.charCodeAt(0)), body = all.subarray(0, -MAC);
    if (!same(mac(body), all.subarray(-MAC))) return null;
    let at = 1;
    const list = () => { const start = at + 1; at = start + body[at] * MARK; return Array.from({ length: body[start - 1] }, (_, i) => body.slice(start + i * MARK, start + (i + 1) * MARK)); };
    const [known, except] = [list(), list()], reply = unpackReply(body.slice(at)), named = (marks, fp) => marks.some(m => same(m, mark(fp, reply.fp)));
    return reply && { reply, means: (fp, hides = false) => !named(except, fp) && (named(known, fp) || (body[0] === 0 && !hides)) };
  } catch {
    return null;
  }
}
