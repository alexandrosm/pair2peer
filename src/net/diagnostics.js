// What the connection actually looks like, from RTCPeerConnection.getStats().

export function classifyAddress(addr) {
  if (!addr) return 'hidden';
  if (/\.local$/i.test(addr)) return 'mdns';
  if (addr.includes(':')) {
    const a = addr.toLowerCase();
    if (a === '::1') return 'loopback';
    if (/^fe[89ab]/.test(a)) return 'link-local';
    if (/^f[cd]/.test(a)) return 'private';
    return 'public';
  }
  const p = addr.split('.').map(Number);
  if (p.length !== 4 || p.some(n => !(n >= 0 && n <= 255))) return 'unknown';
  const [a, b] = p;
  if (a === 127) return 'loopback';
  if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)) return 'private';
  if (a === 169 && b === 254) return 'link-local';
  if (a === 100 && b >= 64 && b <= 127) return 'carrier NAT';
  return 'public';
}

const LOCAL_KINDS = new Set(['private', 'link-local', 'loopback', 'mdns']);

export function describePath(local, remote) {
  if (!local || !remote) return 'Unknown';
  const types = [local.candidateType, remote.candidateType];
  if (types.includes('relay')) return 'Relayed through a TURN server';
  if (types.includes('srflx')) return 'Direct, across networks (found via STUN)';
  const localLan = LOCAL_KINDS.has(classifyAddress(local.address));
  const remoteKind = classifyAddress(remote.address);
  if (localLan && (remoteKind === 'hidden' || LOCAL_KINDS.has(remoteKind))) return 'Direct, on your local network';
  return 'Direct';
}

export function dtlsVersionName(v) {
  return { FEFF: 'DTLS 1.0', FEFD: 'DTLS 1.2', FEFC: 'DTLS 1.3' }[String(v || '').toUpperCase()] || (v ? `DTLS (${v})` : null);
}

export function formatEndpoint(c) {
  if (!c) return 'unknown';
  const where = c.address ? `${c.address.includes(':') ? `[${c.address}]` : c.address}:${c.port}` : `port ${c.port} (address hidden by the browser)`;
  return `${where} · ${c.protocol || 'udp'} · ${c.candidateType} · ${classifyAddress(c.address)}`;
}

export async function collectDiagnostics(pc) {
  const byId = new Map();
  (await pc.getStats()).forEach(s => byId.set(s.id, s));
  const all = [...byId.values()];
  const transport = all.find(s => s.type === 'transport') || null;
  let pair = transport?.selectedCandidatePairId ? byId.get(transport.selectedCandidatePairId) : null;
  pair ||= all.find(s => s.type === 'candidate-pair' && (s.selected || (s.nominated && s.state === 'succeeded'))) || null;
  const cand = id => {
    const c = id && byId.get(id);
    return c ? { address: c.address ?? c.ip ?? '', port: c.port, protocol: c.protocol, candidateType: c.candidateType } : null;
  };
  const local = cand(pair?.localCandidateId);
  const remote = cand(pair?.remoteCandidateId);
  return {
    path: describePath(local, remote),
    rttMs: pair?.currentRoundTripTime != null ? Math.round(pair.currentRoundTripTime * 1000) : null,
    local,
    remote,
    dtls: transport ? { version: dtlsVersionName(transport.tlsVersion), cipher: transport.dtlsCipher || null } : null,
  };
}
