// Why two devices that have each other's codes still don't connect. The browser gives no reason, so
// this works it out from what it does tell: whether it sent anything, whether anything came back, and
// which networks the two are on.

const isV4 = address => /^\d+(\.\d+){3}$/.test(address);
const network = address => address.split('.').slice(0, 3).join('.');
/** Addresses that home networks use. */
export const AT_HOME = /^(10|192\.168|172\.(1[6-9]|2\d|3[01]))\./;

/** What went over a connection so far, from RTCPeerConnection.getStats(). */
export function traffic(stats) {
  const pairs = [...stats.values()].filter(s => s.type === 'candidate-pair');
  const sum = key => pairs.reduce((n, p) => n + (p[key] ?? 0), 0);
  return { pairs: pairs.length, counted: pairs.some(p => p.requestsSent !== undefined), sent: sum('requestsSent'), answered: sum('responsesReceived'), heard: sum('requestsReceived') };
}

/**
 * `ours` and `theirs`: addresses in the two codes. `seen`: from traffic(), or null. `permission`: of
 * this page to use the local network ('granted', 'denied', 'prompt', or null if the browser has none).
 * `router`: from routerAnswers(). `device`: from aboutDevice(). `via`: from sendsVia(). Returns all of it
 * and `kind`, which is one of
 *
 *   blocked    this browser doesn't let the page reach the local network
 *   networks   the two aren't on the same network
 *   mobile     this phone sends everything over mobile data
 *   android    this phone may be keeping the browser off the local network
 *   apart      same network, but nothing gets through: guest Wi-Fi, a VPN, or the other phone's Android
 *   unknown    something got through, or we can't tell
 */
export function diagnose({ ours, theirs, seen, permission, router = null, device = null, via = null }) {
  const [a, b] = [ours, theirs].map(list => list.filter(isV4));
  const shared = a.some(x => b.some(y => network(x) === network(y)));
  const through = !!seen && seen.answered + seen.heard > 0;
  const silent = !!seen && !through;
  const kind = permission === 'denied' || (permission === 'prompt' && silent && seen.counted && seen.sent === 0) ? 'blocked'
    : through ? 'unknown'
      : a.length && b.length && !shared ? 'networks'
        : !silent ? 'unknown'
          : via === 'cellular' && !router ? 'mobile'
            : needsNearbyDevices(device) && !router ? 'android' : 'apart';
  return { kind, ours, theirs, seen, permission, router, device, via };
}

/**
 * What this phone sends everything over: 'wifi', 'cellular'… Null where the browser doesn't say. Android
 * picks one network for all. That is mobile data, if it is on, when the Wi-Fi has no internet. Then a
 * page can't reach anything on the Wi-Fi, although the phone has an address there.
 */
export const sendsVia = (nav = globalThis.navigator) => nav.connection?.type ?? null;

/** Is one of these addresses not from a home network? Then that phone has mobile data on. */
export const mobileDataOn = addresses => addresses.some(a => isV4(a) && !AT_HOME.test(a));

/**
 * Since Android 17 an app reaches the local network only if it may use nearby devices, which is off until
 * someone allows it. A page can't see that. Everything looks as if nobody answered, and the browser's own
 * permission may say 'granted' all the same. (Samsung's browser has no such switch, at least in 2026.)
 */
export const needsNearbyDevices = device => device?.android >= 17 && device.browser !== 'Samsung Internet';

/** What this runs on, as far as the browser tells: { android, model, browser, version }. Chrome's user agent says "Android 10" on every phone. */
export async function aboutDevice(nav = globalThis.navigator) {
  const data = nav.userAgentData, agent = nav.userAgent ?? '';
  if (!data?.getHighEntropyValues) {
    const [, browser = null, version = null] = /(Firefox|CriOS|FxiOS|Version)\/([\d.]+)/.exec(agent) ?? [];
    return { android: Number(/Android (\d+)/.exec(agent)?.[1]) || null, model: null, browser: { CriOS: 'Chrome', FxiOS: 'Firefox', Version: 'Safari' }[browser] ?? browser, version };
  }
  const { platform, platformVersion, model, fullVersionList = [] } = await data.getHighEntropyValues(['platformVersion', 'model', 'fullVersionList']).catch(() => ({}));
  const { brand = null, version = null } = fullVersionList.find(b => !/Not.?A.?Brand|Chromium/i.test(b.brand)) ?? fullVersionList.find(b => b.brand === 'Chromium') ?? {};
  return { android: platform === 'Android' ? parseInt(platformVersion) || null : null, model: model || null, browser: brand?.replace(/^(Google|Microsoft) /, '') ?? null, version };
}

export const describeDevice = ({ model, android, browser, version }) => [model, android && `Android ${android}`, browser && `${browser} ${version}`].filter(Boolean).join(' · ');

const ROUTER_MS = 2500;

/**
 * Does the router answer this page? Then this device lets the browser onto the local network. If not, that
 * proves nothing: not every router has a web page. `ours`: our addresses. Null if we can't ask, or only by
 * bothering the person with a question.
 */
export async function routerAnswers(ours) {
  const networks = [...new Set(ours.filter(a => isV4(a) && AT_HOME.test(a)).map(network))];
  if (!networks.length || await localNetworkPermission() !== 'granted') return null;
  const ask = address => fetch(`http://${address}/`, { mode: 'no-cors', targetAddressSpace: 'local', cache: 'no-store', signal: AbortSignal.timeout(ROUTER_MS) });
  return Promise.any(networks.flatMap(n => [ask(`${n}.1`), ask(`${n}.254`)])).then(() => true, () => false);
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
