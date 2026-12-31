// A relay passes on what two devices send each other when they can't reach each other directly: a TURN server that
// someone has entered in Settings, or the one for everyone (COMMON_RELAY), which is used only over the internet, for
// connections that are set up by mail (../pairing/afar.js) and for those that follow from them. It sees their addresses and how much
// they send, but can't read any of it.
//
// Only one of the two needs it. Its code then also says where the relay takes calls for it. A relay lets nobody in whose
// address it hasn't been told, though, and there are three ways to that:
//
//   The reply says where the other one calls from. To find out, it asks a STUN server, which it does only for a code
//   that says it can be answered from afar.
//   Both are behind the same router. Then their address out there is the same, so we name our own (letIn).
//   Both use the same relay. Then it's the relay's own address, and we name that.

import { candidateLine, ipv6ToBig, parseSDP } from '../codec/sdp-codec-v3.js';
import { classifyAddress } from './diagnostics.js';

// Tells a device its address on the internet, for connections that go there. It sees that address and nothing else.
export const PUBLIC_STUN = Object.freeze([{ urls: 'stun:stun.l.google.com:19302' }]);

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

/**
 * Free, for anybody's app, and it takes no account: an experiment by Evan Brass (https://turn.evan-brass.net, whose page says
 * to enter this). Nobody promises that it stays. Then it's as if there were none, and most homes find each other all the same.
 *
 * It does two things differently. It lets in whoever calls. And it has IPv6 addresses only, so nobody can call there who has
 * no IPv6, except through the same relay. So whoever gets a code with such an address uses this one, too (askWhereWeAre).
 */
const FREE_RELAY = { urls: ['turn:turn.evan-brass.net', 'turn:turn.evan-brass.net?transport=tcp', 'turns:turn.evan-brass.net:443?transport=tcp'], username: 'user', credential: 'password' };
/** What the relay for everyone is if this app was built with `text` as RELAY (README): that one, none, or else the free one. */
export const commonRelay = text => (text.trim() === 'none' ? null : cleanRelay(readRelay(text)) ?? FREE_RELAY);
export const COMMON_RELAY = commonRelay(typeof __P2P_RELAY__ === 'string' ? __P2P_RELAY__ : '');

export const serversOf = relay => (relay ? [{ urls: [...relay.urls], username: relay.username, credential: relay.credential }] : []);
/** Each server once. A browser would ask it as often as it's listed. */
export const once = servers => [...new Map(servers.map(s => [[s.urls].flat().join(), s])).values()];
/** The relay to use, or null. `outside`: for a connection over the internet, if the settings allow one. */
export const relayFor = (settings, outside = false) => cleanRelay(settings.relay) ?? (outside && settings.internet ? COMMON_RELAY : null);
/** What `iceServers` of our connections are, by the settings. */
export const iceServersFor = (settings, outside = false) => [...serversOf(relayFor(settings, outside)), ...(outside && settings.internet ? PUBLIC_STUN.map(s => ({ ...s })) : [])];
/** Can the one that shows a code with these addresses be reached from outside its own network? */
export const reachable = cands => cands.some(c => c.kind !== 'host');
/**
 * Does the relay in this code let in whoever calls, as the free one does? It's told by its IPv6 address. Then the browser there answers
 * long before it has the reply, so whoever replies must leave it to the other side to start the encryption: browsers give up on
 * that for good if nobody goes on with it for 160 seconds, and a link may well take longer to come back.
 */
export const answersEarly = cands => cands.some(c => c.kind === 'relay' && c.addr.includes(':'));
/** Its name, to show to people. */
export const hostOf = relay => /^turns?:([a-z\d.-]+)/i.exec(relay.urls[0])[1];

/**
 * For someone with the code `info`: servers that tell us the address we call from, if the code can be answered from afar. And
 * the relay for everyone, if it takes one to call the other device at its relay.
 */
export function askWhereWeAre({ cands }) {
  if (!reachable(cands)) return [];
  // A relay likely answers such questions too, at the usual port. (Those with IPv6 are of the kind that doesn't.)
  const relays = [...new Set(cands.filter(c => c.kind === 'relay' && !c.addr.includes(':')).map(c => c.addr))];
  return [{ urls: [...relays.map(a => `stun:${a}:3478`), ...PUBLIC_STUN.map(s => s.urls)] }, ...serversOf(answersEarly(cands) ? COMMON_RELAY : null)];
}

const NOBODY = 65535;            // a port where nobody answers. Only the address counts, and Chrome wants one above 1023
/** Have the relay of this connection, if it has one, let in others from behind the same router, and from the same relay. */
export function letIn(pc) {
  const ours = new Set();
  const name = () => {
    if (pc.signalingState === 'closed' || !pc.remoteDescription) return;      // (Firefox won't even be asked once it's closed)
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
const isRelay = ({ urls }) => [urls].flat().some(url => /^turns?:/i.test(url));
/** `iceServers` without any relay: for something that may only go directly. */
export const withoutRelay = servers => servers.filter(s => !isRelay(s));
/** Is it certain that `pc` uses none, as far as we know, because it hasn't been told of any? (If only the other device has one, that one has to say so.) */
export const knowsNoRelay = pc => {
  const servers = pc.getConfiguration?.().iceServers;
  return !!servers && !servers.some(isRelay) && !/^a=candidate:.* typ relay/im.test(pc.remoteDescription?.sdp ?? '');
};
/** The addresses of both ends on their own networks, as far as the two have told each other. */
export function homesOf(pc) {
  const [ours, theirs] = [pc.localDescription, pc.remoteDescription].map(d => (d?.sdp ? [...new Set(parseSDP(d.sdp).cands.filter(c => c.kind === 'host').map(c => c.addr))] : []));
  return { ours, theirs };
}
/**
 * Does it go over the internet, through a relay or not? Both may be on networks that look the same from inside, so the
 * addresses alone don't tell. `maybe`: what to say if the browser hides where the other end is.
 */
export function abroad(stats, maybe = false) {
  const ends = endsOf(stats);
  if (!ends) return null;
  const [{ address: ours }, { candidateType, address }] = ends;
  if (ends.some(end => end.candidateType === 'relay')) return true;
  // With IPv6 the addresses are the same from outside as at home. But those of one home begin alike.
  if ([ours, address].every(a => a?.includes(':')) && sameHomeV6(ours, address)) return false;
  return ends.some(end => end.candidateType === 'srflx') || (candidateType === 'prflx' && (address ? classifyAddress(address) === 'public' : maybe));
}

/**
 * How a device with these candidates is seen from outside: by IPv4, by IPv6, and whether that changes with who is looking. Then
 * its router, or the mobile network, uses another port for every address, and nobody can find it by IPv4.
 */
export function fromOutside(cands) {
  const [v4, v6] = [/^[\d.]+$/, /^[23][0-9a-f]{3}:/i].map(like => cands.filter(c => c.kind !== 'relay' && like.test(c.addr))), seen = v4.filter(c => c.kind === 'srflx');
  return { v4: seen.length > 0, v6: v6.length > 0, moves: seen.some(c => seen.some(o => o.addr === c.addr && o.port !== c.port)) };
}
const LOOK_MS = 6000;
/** The same for this device: asks Google's server, and `relay` if there is one. `sure`: both have answered, so `moves` says something. */
export async function lookFromOutside(relay, ms = LOOK_MS) {
  const [, host, port = 3478] = /^turns?:([^:?]+)(?::(\d+))?/i.exec(relay?.urls[0]) ?? [], failed = new Set();
  const pc = new RTCPeerConnection({ iceServers: [{ urls: [...PUBLIC_STUN.map(s => s.urls), ...(host ? [`stun:${host}:${port}`] : [])] }] });
  try {
    pc.addEventListener('icecandidateerror', e => failed.add(e.url));
    pc.createDataChannel('x');
    const all = new Promise(resolve => {
      pc.addEventListener('icegatheringstatechange', () => { if (pc.iceGatheringState === 'complete') resolve(true); });
      setTimeout(resolve, ms, false);
    });
    await pc.setLocalDescription(await pc.createOffer());
    const complete = await all;
    return { ...fromOutside(parseSDP(pc.localDescription.sdp).cands), sure: complete && !!host && !failed.size };
  } finally {
    pc.close();
  }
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

/** The outcome in words. `ours`: someone here has entered it, so there may be something wrong with that. */
export function relayInWords({ ok, ms, reached, code }, relay, ours = true) {
  const host = hostOf(relay);
  if (ok) return `It works: ${host} answers within ${Math.max(1, Math.round(ms))} ms.`;
  if (reached) return `${host} answers, but nothing came back through it. It may still work between two devices.`;
  if (code === 401 || code === 403) return `${host} doesn't accept this name and password.`;
  if (code === 486 || code === 508) return `${host} has no room right now. The allowance for this month may be used up.`;
  return `${host} doesn't answer. ${ours ? 'Check the address, and that this device is online.' : 'Is this device online?'}`;
}
