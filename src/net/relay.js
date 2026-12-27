// A relay passes on what two devices send each other when they can't reach each other directly: a TURN server that
// someone has entered in Settings. Without one, nothing here is used. It sees their addresses and how much they send, but
// can't read any of it.
//
// Only one of the two needs it. Its code then also says where the relay takes calls for it. A relay lets nobody in whose
// address it hasn't been told, though, and there are three ways to that:
//
//   The reply says where the other one calls from. To find out, it asks a STUN server, which it does only for a code
//   that says it can be answered from afar.
//   Both are behind the same router. Then their address out there is the same, so we name our own (letIn).
//   Both use the same relay. Then it's the relay's own address, and we name that.

import { candidateLine, ipv6ToBig } from '../codec/sdp-codec-v3.js';
import { PUBLIC_STUN } from '../settings.js';
import { classifyAddress } from './diagnostics.js';

const MOST = 4;                  // addresses of one relay. Browsers advise against more
const URL_LIKE = /\bturns?:(?:\/\/)?[a-z\d.-]+(?::\d{1,5})?(?:\?transport=(?:udp|tcp))?/gi;
const VALID = /^turns?:[a-z\d.-]+(?::\d{1,5})?(?:\?transport=(?:udp|tcp))?$/i;
const BARE = /^\s*((?:[a-z\d-]+\.)+[a-z\d-]+(?::\d{1,5})?)\s*$/im;
const field = names => new RegExp(`\\b(?:${names})["'\`]?\\s*[:=]\\s*["'\`]?([^\\s"'\`,;}\\]]+)`, 'i');

/**
 * What is in this text: all that a provider shows, in whatever form, or just the address. Resolves nothing and sends
 * nothing. Returns { urls, username, credential }, each empty if it isn't there.
 */
export function readRelay(text) {
  const urls = [...new Set((text.match(URL_LIKE) ?? []).map(url => url.replace(/^(turns?):\/\//i, '$1:')))].slice(0, MOST);
  const [, bare] = (!urls.length && BARE.exec(text)) || [];
  return {
    urls: bare ? [`turn:${bare}`] : urls,
    username: field('user(?:[ _-]?name)?').exec(text)?.[1] ?? '',
    credential: field('credential|password').exec(text)?.[1] ?? '',
  };
}

/** Something from a file or another device, as a relay, or null if it isn't one. */
export function cleanRelay(relay) {
  const { urls, username, credential } = relay ?? {};
  const good = Array.isArray(urls) && urls.length > 0 && urls.length <= MOST && urls.every(url => typeof url === 'string' && url.length < 200 && VALID.test(url))
    && [username, credential].every(s => typeof s === 'string' && s.length > 0 && s.length < 500);
  return good ? { urls: [...urls], username, credential } : null;
}

/** A relay for everyone, if whoever has built this app has put one in. It's used only over the internet, see below. */
export const COMMON_RELAY = cleanRelay(readRelay(typeof __P2P_RELAY__ === 'string' ? __P2P_RELAY__ : ''));

export const serversOf = relay => (relay ? [{ urls: [...relay.urls], username: relay.username, credential: relay.credential }] : []);
/** The relay to use, or null. `outside`: someone here wants to connect over the internet, for now. */
export const relayFor = (settings, outside = false) => cleanRelay(settings.relay) ?? (outside ? COMMON_RELAY : null);
/** What `iceServers` of our connections are, by the settings. */
export const iceServersFor = (settings, outside = false) => [...serversOf(relayFor(settings, outside)), ...(settings.publicStun || outside ? PUBLIC_STUN.map(s => ({ ...s })) : [])];
/** Can the one that shows a code with these addresses be reached from outside its own network? */
export const reachable = cands => cands.some(c => c.kind !== 'host');
/** Its name, to show to people. */
export const hostOf = relay => /^turns?:([a-z\d.-]+)/i.exec(relay.urls[0])[1];

/** For someone with the code `info`: servers that tell us the address we call from, if the code can be answered from afar. */
export function askWhereWeAre({ cands }) {
  if (!reachable(cands)) return [];
  // A relay likely answers such questions too, at the usual port.
  const relays = [...new Set(cands.filter(c => c.kind === 'relay').map(c => c.addr))];
  return [{ urls: [...relays.map(a => `stun:${a}:3478`), ...PUBLIC_STUN.map(s => s.urls)] }];
}

const NOBODY = 65535;            // a port where nobody answers. Only the address counts, and Chrome wants one above 1023
/** Have the relay of this connection, if it has one, let in others from behind the same router, and from the same relay. */
export function letIn(pc) {
  const ours = new Set();
  const name = () => {
    if (!pc.remoteDescription) return;
    for (const addr of ours) pc.addIceCandidate({ candidate: candidateLine({ kind: 'srflx', addr, port: NOBODY, prio: 1 }), sdpMLineIndex: 0 }).catch(() => {});
    ours.clear();
  };
  pc.addEventListener('icecandidate', ({ candidate }) => {
    const [, address, kind] = /^candidate:\S+ 1 udp \d+ (\d[\d.]+) \d+ typ (srflx|relay)/i.exec(candidate?.candidate) ?? [];
    if (!kind) return;
    ours.add(address);
    name();
  });
  pc.addEventListener('signalingstatechange', name);
}

/** The addresses that `pc` has as seen from the internet, if anybody told it. */
export const outsideOf = pc => [...new Set([...(pc.localDescription?.sdp ?? '').matchAll(/^a=candidate:\S+ 1 udp \d+ (\d[\d.]+) \d+ typ srflx/gim)].map(([, address]) => address))];

// Our end of a connection, and theirs, going by its getStats(). Null if it isn't up yet.
function endsOf(stats) {
  const all = [...stats.values()], used = all.find(s => s.type === 'transport')?.selectedCandidatePairId;
  const pair = (used && stats.get(used)) ?? all.find(s => s.type === 'candidate-pair' && (s.selected || (s.nominated && s.state === 'succeeded')));
  return pair ? [pair.localCandidateId, pair.remoteCandidateId].map(id => stats.get(id) ?? {}) : null;
}
const sameHomeV6 = (...addresses) => new Set(addresses.map(a => (ipv6ToBig(a) ?? 0n) >> 64n)).size === 1;
/** Does this connection go through a relay? Null if it isn't up yet. */
export const relayed = stats => endsOf(stats)?.some(end => end.candidateType === 'relay') ?? null;
/**
 * Does it go over the internet, through a relay or not? Both may be on networks that look the same from inside, so the
 * addresses alone don't tell. `maybe`: what to say if the browser hides where the other end is.
 */
export function abroad(stats, maybe = false) {
  const ends = endsOf(stats);
  if (!ends) return null;
  const [{ address: ours }, { candidateType, address }] = ends;
  // With IPv6 the addresses are the same from outside as at home. But those of one home begin alike.
  if ([ours, address].every(a => a?.includes(':')) && sameHomeV6(ours, address)) return false;
  return ends.some(end => ['srflx', 'relay'].includes(end.candidateType)) || (candidateType === 'prflx' && (address ? classifyAddress(address) === 'public' : maybe));
}

const TRY_MS = 10000;
/**
 * Does it work? Connects this device to itself through it, like another one behind the same router. Resolves to
 * { ok, ms, reached, code }: how long a message takes there and back, whether it has given us an address, and the last error it
 * or the browser reported.
 */
export async function tryRelay(relay, ms = TRY_MS) {
  const servers = serversOf(relay), result = { ok: false, ms: null, reached: false, code: null };
  const ours = new RTCPeerConnection({ iceServers: servers, iceTransportPolicy: 'relay' }), other = new RTCPeerConnection({ iceServers: servers });
  try {
    ours.addEventListener('icecandidateerror', e => { result.code = e.errorCode; });
    const channel = ours.createDataChannel('try');
    const done = new Promise(resolve => {
      other.addEventListener('datachannel', ({ channel: c }) => c.addEventListener('message', e => c.send(e.data)));
      ours.addEventListener('icegatheringstatechange', () => { if (ours.iceGatheringState === 'complete' && !result.reached) resolve(); });
      channel.addEventListener('open', async () => {
        for (let i = 0; i < 5; i++) {          // the first ones take longer
          const since = performance.now();
          channel.send('x');
          await new Promise(r => channel.addEventListener('message', r, { once: true }));
          result.ms = Math.min(result.ms ?? Infinity, performance.now() - since);
        }
        result.ok = true;
        resolve();
      });
      setTimeout(resolve, ms);
    });
    const pass = to => ({ candidate }) => { if (candidate?.candidate) to.addIceCandidate(candidate).catch(() => {}); };
    ours.addEventListener('icecandidate', e => { if (e.candidate?.candidate) result.reached = true; });
    ours.addEventListener('icecandidate', pass(other));
    other.addEventListener('icecandidate', pass(ours));
    await ours.setLocalDescription(await ours.createOffer());
    await other.setRemoteDescription({ type: 'offer', sdp: ours.localDescription.sdp.replace(/^a=candidate.*\r\n/gm, '') });
    const answer = await other.createAnswer();
    await ours.setRemoteDescription(answer);
    await other.setLocalDescription(answer);
    await done;
    return result;
  } finally {
    ours.close();
    other.close();
  }
}

/** The outcome in words. */
export function relayInWords({ ok, ms, reached, code }, relay) {
  const host = hostOf(relay);
  if (ok) return `It works: ${host} answers within ${Math.max(1, Math.round(ms))} ms.`;
  if (reached) return `${host} answers, but nothing came back through it. It may still work between two devices.`;
  if (code === 401 || code === 403) return `${host} doesn't accept this name and password.`;
  if (code === 486 || code === 508) return `${host} has no room right now. The allowance for this month may be used up.`;
  return `${host} doesn't answer. Check the address, and that this device is online.`;
}
