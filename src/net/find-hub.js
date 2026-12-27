// Finding a hub again after DHCP has moved it, with nothing but WebRTC.
//
// The hub listens on a fixed UDP port with ICE credentials the phone already knows (derived from
// the hub's fingerprint, see docs/design.md). The phone tries its last-known address on a
// connection of its own, and every other address of that /24 as remote host candidates spread
// over many RTCPeerConnections (Chrome checks about one candidate pair every 55-60 ms per
// connection, so parallel connections divide the time).
//
// The hub's candidates are ranked below the phone's own (rankBelowLocal). ICE orders candidate
// pairs by the lower of the two priorities: with ordinary host priorities Chrome checks every
// address from one network interface before the next, and if that interface can't reach the LAN
// (cellular, a VPN), even the right address waits for the whole search.
//
// This version stops at ICE; the browser report and the rediscovery lab use it to time the search.
// The app's search must accept the hub only when DTLS verifies its fingerprint, and keep searching
// otherwise: the ICE password follows from a public fingerprint.

import { counted } from '../pairing/room.js';

// The identity of the rediscovery lab's stand-in hub (lab/rediscovery/stand-in-hub.mjs), so the
// browser report can search for it. Its ICE credentials are deriveCreds(LAB_HUB_FINGERPRINT).
export const LAB_HUB_FINGERPRINT = Uint8Array.from({ length: 32 }, (_, i) => (i * 37 + 11) & 0xff);
export const LAB_HUB_PORT = 4433;

const sdpOf = (lines) => lines.join('\r\n') + '\r\n';

// The 253 other host addresses of last's /24, nearest to last first.
export function searchOrder(last, skip = []) {
  const prefix = last.split('.').slice(0, 3).join('.');
  const start = Number(last.split('.')[3]);
  const octets = [start];
  for (let d = 1; octets.length < 254; d++) {
    for (const o of [start + d, start - d]) if (o >= 1 && o <= 254) octets.push(o);
  }
  return octets.map(o => `${prefix}.${o}`).filter(a => !skip.includes(a));
}

function hubAnswer(mid, { ufrag, pwd, fingerprint }, candidates) {
  return sdpOf([
    'v=0', 'o=- 1 2 IN IP4 0.0.0.0', 's=-', 't=0 0', `a=group:BUNDLE ${mid}`, 'a=ice-lite',
    'm=application 9 UDP/DTLS/SCTP webrtc-datachannel', 'c=IN IP4 0.0.0.0', `a=mid:${mid}`,
    `a=ice-ufrag:${ufrag}`, `a=ice-pwd:${pwd}`, `a=fingerprint:sha-256 ${fingerprint}`,
    'a=setup:passive', 'a=sctp-port:5000',
    ...candidates.map((c, k) => `a=candidate:${k + 1} 1 udp ${c.priority} ${c.address} ${c.port} typ host`),
  ]);
}

/**
 * @param {object} o
 * @param {string[]} o.addresses   addresses to try, best guess first (see searchOrder)
 * @param {number} o.port          the hub's fixed UDP port
 * @param {{ufrag: string, pwd: string, fingerprint: string}} o.hub
 * @param {number} [o.connections] RTCPeerConnections to spread the search over
 * @param {boolean} [o.firstOnItsOwn] try addresses[0] on a connection of its own
 * @param {boolean} [o.rankBelowLocal]
 * @returns {Promise<{address: string|null, ms: number, connections: number, interfaces: number|null}>}
 */
export async function findHub({ addresses, port, hub, connections = 32, firstOnItsOwn = true, rankBelowLocal = true, timeoutMs = 10000 }) {
  const typePreference = rankBelowLocal ? 100 : 126;   // local host candidates use 126
  const ranked = addresses.map((address, j) => ({ address, port, priority: typePreference * 2 ** 24 + ((65535 - j) << 8) + 255 }));
  const groups = [];
  if (firstOnItsOwn) groups.push(ranked.slice(0, 1));
  const rest = firstOnItsOwn ? ranked.slice(1) : ranked;
  const n = Math.max(1, Math.min(connections, rest.length));
  for (let i = 0; i < n; i++) groups.push(rest.filter((_, j) => j % n === i));

  const pcs = [];
  const t0 = performance.now();
  const winner = await new Promise(resolve => {
    const timer = setTimeout(() => resolve(null), timeoutMs);
    for (const group of groups) {
      if (!group.length) continue;
      const pc = counted(new RTCPeerConnection());
      pcs.push(pc);
      pc.createDataChannel('find-hub');
      pc.addEventListener('iceconnectionstatechange', () => {
        if (pc.iceConnectionState === 'connected' || pc.iceConnectionState === 'completed') {
          clearTimeout(timer);
          resolve(pc);
        }
      });
      (async () => {
        await pc.setLocalDescription(await pc.createOffer());
        const mid = /a=mid:(\S+)/.exec(pc.localDescription.sdp)[1];
        await pc.setRemoteDescription({ type: 'answer', sdp: hubAnswer(mid, hub, group) });
      })().catch(() => {});
    }
  });
  const ms = Math.round(performance.now() - t0);
  let address = null;
  let interfaces = null;
  if (winner) {
    const stats = [...(await winner.getStats()).values()];
    const pair = stats.find(s => s.type === 'candidate-pair' && s.state === 'succeeded');
    address = stats.find(s => s.id === pair?.remoteCandidateId)?.address ?? '(hidden)';
    // Host candidates only: Chrome also learns a peer-reflexive one from the hub's reply.
    interfaces = stats.filter(s => s.type === 'local-candidate' && s.protocol === 'udp' && s.candidateType === 'host').length;
  }
  for (const pc of pcs) pc.close();   // real use keeps the winner and goes on to DTLS
  return { address, ms, connections: pcs.length, interfaces };
}
