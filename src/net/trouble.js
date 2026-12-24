// Why two devices that have each other's codes still don't connect. The browser gives no reason, so
// this works it out from what it does tell: whether it sent anything, whether anything came back, and
// which networks the two are on.

const isV4 = address => /^\d+(\.\d+){3}$/.test(address);
const network = address => address.split('.').slice(0, 3).join('.');

/** What went over a connection so far, from RTCPeerConnection.getStats(). */
export function traffic(stats) {
  const pairs = [...stats.values()].filter(s => s.type === 'candidate-pair');
  const sum = key => pairs.reduce((n, p) => n + (p[key] ?? 0), 0);
  return { pairs: pairs.length, counted: pairs.some(p => p.requestsSent !== undefined), sent: sum('requestsSent'), answered: sum('responsesReceived'), heard: sum('requestsReceived') };
}

/**
 * `ours` and `theirs`: addresses in the two codes. `seen`: from traffic(), or null. `permission`: of
 * this page to use the local network ('granted', 'denied', 'prompt', or null if the browser has none).
 * Returns { kind, ours, theirs, seen, permission }, where kind is one of
 *
 *   blocked    this browser doesn't let the page reach the local network
 *   networks   the two aren't on the same network
 *   apart      same network, but nothing gets through: guest Wi-Fi, a VPN
 *   unknown    something got through, or we can't tell
 */
export function diagnose({ ours, theirs, seen, permission }) {
  const [a, b] = [ours, theirs].map(list => list.filter(isV4));
  const shared = a.some(x => b.some(y => network(x) === network(y)));
  const through = !!seen && seen.answered + seen.heard > 0;
  const silent = !!seen && !through;
  const kind = permission === 'denied' || (permission === 'prompt' && silent && seen.counted && seen.sent === 0) ? 'blocked'
    : through ? 'unknown'
      : a.length && b.length && !shared ? 'networks'
        : silent ? 'apart' : 'unknown';
  return { kind, ours, theirs, seen, permission };
}

/** May this page use the local network? Null where the browser doesn't have that permission. */
export async function localNetworkPermission() {
  for (const name of ['local-network', 'local-network-access']) {
    try { return (await navigator.permissions.query({ name })).state; } catch { /* not this name */ }
  }
  return null;
}

/**
 * Have the browser ask the person. Chrome asks when a page fetches something from a local address, and
 * the answer counts for connections too. The request itself is meant to fail.
 */
export async function askForLocalNetwork(address) {
  if (!isV4(address ?? '')) return localNetworkPermission();
  await fetch(`http://${address}:9/`, { mode: 'no-cors', targetAddressSpace: 'local', cache: 'no-store', signal: AbortSignal.timeout?.(60000) }).catch(() => {});
  return localNetworkPermission();
}
