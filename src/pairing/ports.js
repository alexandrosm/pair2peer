// Connections with many ports.
//
// Each media section of a connection has a port of its own until both sides have agreed to share one. So one connection can wait at ten of them, or call from eight. That way
// a hundred take ten connections, and that matters: Chrome lets a page have 500, and those that are closed go on counting for a while. The cheapest sections are for audio that
// nobody sends, with a single codec. (More of them in one connection wouldn't be better. For every port that it opens, Chrome writes the description of the whole connection anew.)
//
// Once one of the ports has found somebody, the connection goes on with that one alone, and with a data channel on it. The two sides needn't agree on anything for that: each browser
// gets descriptions of the other one that its own page has written, and what goes over the network is the same as if there had never been more than one. So either side may just as
// well be a connection with a single port.

import { bytesToFp, candidateLine, toSDP, withIceCreds } from '../codec/sdp-codec-v3.js';
import { newConnection } from './room.js';

/** Every socket that may have to knock goes by this name, because Firefox hears no others (knock.js). */
export const SOCKET_UFRAG = 'knck';
/** What they go by if nobody is to call them. No secret: Firefox only hears callers whose name it expects, and they're open before there is a code to agree on anything with. */
export const KNOCKER = { ufrag: SOCKET_UFRAG, pwd: 'pair2peerKnocksAtThisDoor' };
const NOBODY = 'nobody';

export const isUp = state => state === 'connected' || state === 'completed';
/** A fingerprint as an SDP says it. */
export const fpLine = ({ fpAlg = 'sha-256', fp }) => `${fpAlg} ${bytesToFp(fp)}`;

// ---------- descriptions ----------

const split = sdp => sdp.split(/^(?=m=)/m);      // what's for all of it, and then the sections
const midOf = section => /^a=mid:(\S+)/m.exec(section)?.[1];
/** The sections of a description as { mid, sdp }. Each has names and a fingerprint of its own, so parseSDP() understands them. */
export const sectionsOf = sdp => split(sdp).slice(1).map(s => ({ mid: midOf(s), sdp: s }));

/** With a single codec descriptions are short, and quick to make. */
export function silence(transceivers) {
  const codecs = globalThis.RTCRtpReceiver?.getCapabilities?.('audio')?.codecs.filter(c => /pcmu/i.test(c.mimeType)).slice(0, 1);
  for (const t of transceivers) {
    t.direction = 'inactive';
    if (codecs?.length) t.setCodecPreferences?.(codecs);
  }
}

/** An offer with such sections, as somebody would make it who goes by `names` and has that `fp` (see fpLine). `sections`: for each, where to call them, as candidateLine() has it. It says nothing of sharing a port. */
export const offerOf = (sections, { ufrag, pwd }, fp) => ['v=0', 'o=- 1 2 IN IP4 127.0.0.1', 's=-', 't=0 0', ...sections.flatMap((cands, mid) => [
  'm=audio 9 UDP/TLS/RTP/SAVPF 0', 'c=IN IP4 0.0.0.0', `a=ice-ufrag:${ufrag}`, `a=ice-pwd:${pwd}`, `a=fingerprint:${fp}`, 'a=setup:actpass', `a=mid:${mid}`, 'a=inactive', 'a=rtcp-mux', 'a=rtpmap:0 PCMU/8000',
  ...cands.map((c, i) => `a=${candidateLine(c, i)}`),
]), ''].join('\r\n');

/** One from nobody, to have something to answer. */
export const nobodysOffer = sections => ({ type: 'offer', sdp: offerOf(Array(sections).fill([]), { ufrag: NOBODY, pwd: 'nobodynobodynobodynobody' }, fpLine({ fp: new Uint8Array(32) })) });

/**
 * What the other side would answer, written from our own description: always allowed, unlike changing our own. They start the encryption, so nothing more comes of a knock. Only
 * sections in `calls` get addresses to call. Doing it all in one go matters: adding addresses one by one makes the browser rebuild the description every time, which froze the page for
 * most of a second. `ufrag` can also be a list, one for each section. `fp`: see fpLine().
 */
export function theirAnswer(own, { ufrag, pwd, fp }, calls = new Map()) {
  const [head, ...sections] = split(own
    .replace(/^a=(candidate|end-of-candidates|group:BUNDLE).*\r\n/gm, '')
    .replace(/^a=ice-pwd:.*$/gm, `a=ice-pwd:${pwd}`)
    .replace(/^a=fingerprint:.*$/gm, `a=fingerprint:${fp}`).replace(/^a=setup:.*$/gm, 'a=setup:active'));
  return head + sections.map((sdp, i) => sdp.replace(/^a=ice-ufrag:.*$/m, `a=ice-ufrag:${[ufrag].flat()[i] ?? ufrag}`) + (calls.get(i) ?? '')).join('');
}

const CHANNEL = 'channel';     // the section of the data channel, if there hasn't been one so far
/** Of all the sections in `sdp` only this one goes on, and the data channel on the same port. */
function only(mid, sdp) {
  const [head, ...sections] = split(sdp), there = sections.find(s => s.startsWith('m=application'));
  if (!there) sections.push(`${sections[0].replace(/^m=.*/, 'm=application 9 UDP/DTLS/SCTP webrtc-datachannel').replace(/^a=(candidate|mid|inactive|rtcp-mux|rtpmap).*\r\n/gm, '')}a=mid:${CHANNEL}\r\na=sctp-port:5000\r\na=max-message-size:262144\r\n`);
  const shared = [...new Set([mid, midOf(there ?? sections.at(-1))])];
  return `${head}a=group:BUNDLE ${shared.join(' ')}\r\n${sections.map(s => (shared.includes(midOf(s)) ? s : s.replace(/^(m=\w+) \d+/, '$1 0'))).join('')}`;
}

// ---------- connections ----------

/** The ICE transport of a section. (That of a data channel is known only once somebody has answered, and not in every browser.) */
export const iceOf = (pc, section) => (pc.getTransceivers().find(t => t.mid === String(section))?.sender ?? pc.sctp)?.transport?.iceTransport;

/** A connection-to-be with `count` ports: { pc, channel, early, listen }, early being what arrives before anyone listens. */
export function newSocket(config, count = 1) {
  const pc = newConnection(count > 1 ? { ...config, bundlePolicy: 'max-compat' } : config);
  silence(Array.from({ length: count - 1 }, () => pc.addTransceiver('audio', { direction: 'inactive' })));
  const channel = pc.createDataChannel('pair2peer', { negotiated: true, id: 0 });   // both ends know of it
  const early = [];
  const keep = e => early.push(e.data);
  channel.addEventListener('message', keep);
  return { pc, channel, early, listen: () => channel.removeEventListener('message', keep) };
}

/** One that waits under these `names`: ICE credentials. Without them, under those that the browser has made up. */
export async function openSocket(config, names = null, count = 1) {
  const socket = newSocket(config, count), { pc } = socket;
  try {
    const { sdp } = await pc.createOffer();
    await pc.setLocalDescription({ type: 'offer', sdp: names ? withIceCreds(sdp, names) : sdp });
  } catch (err) {
    pc.close();
    throw err;
  }
  return socket;
}

/**
 * Where has somebody called one that waits? In which sections, that is. Chrome says so at once: the state of the connection turns to `checking`. (Not in which one, if it's that of the
 * data channel. So it is that one if it's none of the others.)
 */
export function calledAt(pc) {
  const called = pc.getTransceivers().filter(t => (t.sender.transport?.iceTransport?.state ?? 'new') !== 'new').map(t => t.mid);
  return called.length ? called : [midOf(split(pc.localDescription.sdp).at(-1))];
}

/**
 * Go on with whoever has called there, if that's somebody who calls by `names`, with a certificate that has this `fp`. Resolves to whether it is, after `ms` at most. If not, try somebody else, or another
 * section: when somebody has hit two of our ports at the same moment, one of the calls may be over by now. (They hear nothing of this from any other section, and so they know which one it is.)
 */
export async function goOnWith({ pc }, mid, { names, fp }, ms) {
  const own = pc.localDescription.sdp, mids = split(own).slice(1).map(midOf), who = { ...names, fp: fpLine({ fp }) };
  await pc.setRemoteDescription({ type: 'pranswer', sdp: theirAnswer(own, { ...who, ufrag: mids.map(m => (m === mid ? names.ufrag : NOBODY)) }) });
  if (!await comesUp(iceOf(pc, mid), ms)) return false;
  await pc.setRemoteDescription({ type: 'answer', sdp: mids.length > 1 ? only(mid, theirAnswer(own, who)) : theirAnswer(own, who) });
  return true;
}

const comesUp = (ice, ms) => new Promise(resolve => {
  if (isUp(ice.state)) return resolve(true);
  const done = yes => { clearTimeout(timer); ice.removeEventListener('statechange', look); resolve(yes); };
  const look = () => { if (isUp(ice.state)) done(true); else if (ice.state === 'closed') done(false); };
  const timer = setTimeout(done, ms, false);
  ice.addEventListener('statechange', look);
});

/**
 * Call somebody who waits under the names `theirs`, and whose certificate has this `fp`. `sections`: for each port of ours, where to call, one after the other. `ours`: the names that we go by. Once somebody
 * answers there's `onSign()`, and soon after that the channel opens.
 */
export async function callFrom({ pc }, sections, { fp, theirs, ours }, onSign = () => {}) {
  const say = async sdp => {
    await pc.setRemoteDescription({ type: 'offer', sdp });
    await pc.setLocalDescription({ type: 'answer', sdp: withIceCreds((await pc.createAnswer()).sdp, ours) });
  };
  if (sections.length === 1) {
    pc.addEventListener('iceconnectionstatechange', () => { if (isUp(pc.iceConnectionState)) onSign(); });
    return say(toSDP({ type: 'offer', ...theirs, fpAlg: 'sha-256', fp, cands: sections[0] }));
  }
  const offer = offerOf(sections, theirs, fpLine({ fp }));
  await say(offer);
  // Browsers answer by themselves, and at two ports at once if we have hit two. The one that counts is where they go on, with the encryption.
  let chosen = null;
  for (const { mid, sender: { transport } } of pc.getTransceivers()) {
    const look = () => {
      if (isUp(transport.iceTransport.state)) onSign();
      if (chosen !== null || transport.state !== 'connected') return;
      chosen = mid;
      say(only(mid, offer)).catch(err => { if (pc.signalingState !== 'closed') console.warn('Going on with one port failed:', err); });
    };
    for (const x of [transport, transport.iceTransport]) x.addEventListener('statechange', look);
    look();
  }
}
