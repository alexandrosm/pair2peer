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

const hmacKey = secret => crypto.subtle.importKey('raw', text.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
const covered = (body, hubFp) => Uint8Array.of(...text.encode('pair2peer whisper'), ...hubFp, ...body);
const b64url = bytes => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64url = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));

export async function encodeWhisper({ ufrag, pwd, fp, ports }, secret, hubFp) {
  const body = Uint8Array.of(ufrag.length, ...text.encode(ufrag), pwd.length, ...text.encode(pwd), ...fp, ...ports.slice(0, MAX_PORTS).flatMap(p => [p >> 8, p & 255]));
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', await hmacKey(secret), covered(body, hubFp)));
  return PREFIX + b64url(Uint8Array.of(...body, ...mac));
}

/** The hub's side: the reply, or null if it isn't one, or not from someone who read the code. */
export async function decodeWhisper(username, secret, hubFp) {
  try {
    if (!username.startsWith(PREFIX)) return null;
    const all = unb64url(username.slice(PREFIX.length));
    const body = all.subarray(0, -MAC);
    if (!await crypto.subtle.verify('HMAC', await hmacKey(secret), all.subarray(-MAC), covered(body, hubFp))) return null;
    const read = (at, n) => new TextDecoder().decode(body.subarray(at, at + n));
    const u = body[0];
    const p = body[1 + u];
    const rest = body.slice(2 + u + p);
    if (rest.length < FP || rest.length % 2) return null;
    const ports = [];
    for (let i = FP; i < rest.length; i += 2) ports.push(rest[i] << 8 | rest[i + 1]);
    return { ufrag: read(1, u), pwd: read(2 + u, p), fp: rest.slice(0, FP), ports };
  } catch {
    return null;
  }
}

/** Send the reply in `sdp` to the offer `info`. Resolves when it's on its way; closes after itself. */
export async function whisper(info, sdp, ms = 4000) {
  const reply = parseSDP(sdp);
  const ports = [...new Set(reply.cands.filter(c => c.kind === 'host').map(c => c.port))];
  const username = await encodeWhisper({ ...reply, ports }, info.pwd, info.fp);
  const urls = info.cands.filter(c => c.kind === 'host').map(c => `turn:${c.addr}:${c.port}?transport=udp`);
  const pc = new RTCPeerConnection({ iceServers: [{ urls, username, credential: 'pair2peer' }], iceTransportPolicy: 'relay' });
  pc.createDataChannel('x');
  setTimeout(() => pc.close(), ms);
  await pc.setLocalDescription();
}
