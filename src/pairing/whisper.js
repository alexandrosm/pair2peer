// Whispering: how a phone hands its reply to a hub, in one request instead of about 170 knocks.
//
// A page may name a TURN server and a username for it, and the browser sends both to any address. So
// the "server" is the hub's own port, and the "username" is our reply. No media is relayed, nothing
// listens for an answer, and no browser-made credentials are changed. Only a hub can hear it: a page
// that shows a code never sees requests like this. (There, knocking does the same job: knock.js.)
//
// The username: "p2p1." and in base64url: ICE ufrag length (1), ufrag, password length (1), password,
// SHA-256 of the certificate (32), the ports it will connect from (2 each), then HMAC-SHA-256 (32) of all that and the hub's fingerprint, with
// the password from the hub's code as the key.
//
// So a whisper also shows which code of the hub it goes by. The one that is printed on it holds a password that nobody else knows. Its card, which
// anybody in the network can have (nameplate.js), holds one that follows from its key. With either the two connect; whether that's enough to get
// in is up to the hub's policy (../access/policy.js).

import { hmac, verifies } from '../codec/hash.js';
import { withNew } from './room.js';
import { parseSDP } from '../codec/sdp-codec-v3.js';

/**
 * The ICE ufrag of every hub. Hubs choose theirs, and browsers' are random, so this tells from the
 * code alone whom it belongs to: whisper to a hub, knock at a phone.
 */
export const HUB_UFRAG = 'hub1';

const PREFIX = 'p2p1.';
const FP = 32;
const MAC = 32;
const MAX_PORTS = 8;
const text = new TextEncoder();

const covered = (body, hubFp) => Uint8Array.of(...text.encode('pair2peer whisper'), ...hubFp, ...body);
const b64url = bytes => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64url = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));

/** A reply as bytes: how to reach a phone, and with which certificate it will answer. */
export const packReply = ({ ufrag, pwd, fp, ports }) => Uint8Array.of(ufrag.length, ...text.encode(ufrag), pwd.length, ...text.encode(pwd), ...fp, ...ports.slice(0, MAX_PORTS).flatMap(p => [p >> 8, p & 255]));
/** And back, or null if it isn't one. */
export function unpackReply(body) {
  const read = (at, n) => new TextDecoder().decode(body.subarray(at, at + n));
  const u = body[0], p = body[1 + u], rest = body.slice(2 + u + p);
  if (!(rest.length >= FP) || rest.length % 2) return null;
  const ports = [];
  for (let i = FP; i < rest.length; i += 2) ports.push(rest[i] << 8 | rest[i + 1]);
  return { ufrag: read(1, u), pwd: read(2 + u, p), fp: rest.slice(0, FP), ports };
}
/** The ports in a reply that others on this network can call. */
export const portsIn = reply => [...new Set(reply.cands.filter(c => c.kind === 'host').map(c => c.port))];

export async function encodeWhisper(reply, secret, hubFp) {
  const body = packReply(reply);
  const mac = await hmac(text.encode(secret), covered(body, hubFp));
  return PREFIX + b64url(Uint8Array.of(...body, ...mac));
}

/** The hub's side: the reply, or null if it isn't one, or not from someone who read the code. */
export async function decodeWhisper(username, secret, hubFp) {
  try {
    if (!username.startsWith(PREFIX)) return null;
    const all = unb64url(username.slice(PREFIX.length));
    const body = all.subarray(0, -MAC);
    return await verifies(text.encode(secret), covered(body, hubFp), all.subarray(-MAC)) ? unpackReply(body) : null;
  } catch {
    return null;
  }
}

/** Send the reply in `sdp` to the offer `info`. Resolves when it's on its way; closes after itself. */
export async function whisper(info, sdp, ms = 4000) {
  const reply = parseSDP(sdp), username = await encodeWhisper({ ...reply, ports: portsIn(reply) }, info.pwd, info.fp);
  const urls = info.cands.filter(c => c.kind !== 'relay').map(c => `turn:${c.addr}:${c.port}?transport=udp`);      // at home, and where its router passes calls on
  await withNew({ iceServers: [{ urls, username, credential: 'pair2peer' }], iceTransportPolicy: 'relay' }, async pc => {
    pc.createDataChannel('x');
    await pc.setLocalDescription();
    setTimeout(() => pc.close(), ms);
  });
}
