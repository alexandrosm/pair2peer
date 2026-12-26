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
 * `kept`: from keptOff(). `device`: from aboutDevice(). `via`: from sendsVia(). Returns all of it and `kind`,
 * which is one of
 *
 *   android    this phone keeps the browser off the local network, or may do so if `kept` is null
 *   blocked    this browser doesn't let the page reach the local network
 *   networks   the two aren't on the same network
 *   mobile     this phone sends everything over mobile data
 *   apart      same network, but nothing gets through: guest Wi-Fi, a VPN, or the other phone's Android
 *   unknown    something got through, or we can't tell
 */
export function diagnose({ ours, theirs, seen, permission, kept = null, device = null, via = null }) {
  const [a, b] = [ours, theirs].map(list => list.filter(isV4));
  const shared = a.some(x => b.some(y => network(x) === network(y)));
  const through = !!seen && seen.answered + seen.heard > 0;
  const silent = !!seen && !through;
  const kind = kept && silent ? 'android' : permission === 'denied' || (permission === 'prompt' && silent && seen.counted && seen.sent === 0) ? 'blocked'
    : through ? 'unknown'
      : a.length && b.length && !shared ? 'networks'
        : !silent ? 'unknown'
          : via === 'cellular' ? 'mobile'
            : needsNearbyDevices(device) && kept === null ? 'android' : 'apart';
  return { kind, ours, theirs, seen, permission, kept, device, via };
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
 * someone allows it. A page isn't told. Everything looks as if nobody answered, and the browser's own
 * permission may say 'granted' all the same.
 */
export const needsNearbyDevices = device => device?.android >= 17;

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

/**
 * The networks that these addresses are on, as '192.168.1', if they may be the Wi-Fi at home. Mobile data can
 * look like one too, mostly 10.something. So the kinds in use at home most come first, and only one counts.
 */
export function homeNetworks(addresses) {
  for (const kind of [/^192\.168\./, /^172\.(1[6-9]|2\d|3[01])\./, /^10\./]) {
    const found = addresses.filter(a => isV4(a) && kind.test(a));
    if (found.length) return [...new Set(found.map(network))];
  }
  return [];
}

const TRIES = 3;
const AT_ONCE_MS = 1200;

// Name these as STUN or TURN servers, so that the browser contacts them. That's something a page can do without
// anyone being asked or shown anything. Resolves to what it says about it, soon if there's nothing more to come.
async function contact(urls, only) {
  const since = performance.now(), failed = new Map();
  const pc = new RTCPeerConnection({ iceServers: urls.map(url => ({ urls: url, username: 'nobody', credential: 'nobody' })), iceTransportPolicy: only });
  try {
    await new Promise((resolve, reject) => {
      setTimeout(resolve, AT_ONCE_MS);
      pc.addEventListener('icegatheringstatechange', () => { if (pc.iceGatheringState === 'complete') resolve(); });
      pc.addEventListener('icecandidateerror', ({ url, errorText }) => {
        failed.set(url, errorText);
        if (/closed/i.test(errorText)) resolve();
      });
      pc.createDataChannel('try');
      pc.createOffer().then(offer => pc.setLocalDescription(offer)).catch(reject);
    });
    return { failed: [...failed.values()], over: pc.iceGatheringState === 'complete', ms: Math.round(performance.now() - since) };
  } finally {
    pc.close();
  }
}

/**
 * Does this device let the browser onto the local network? Android 17 may not, and then it refuses at once
 * whatever we try:
 *
 *   sending      Chrome then closes the socket for good, and says so. (Without IPv6 it may say the same of a
 *                socket for that, so compare with what we send ourselves.)
 *   connecting   To an address that nobody has, that takes 3 seconds to fail otherwise. Someone who has it may
 *                refuse as well, but hardly at several of them. On several networks at once, it tries all of
 *                them on each, and it isn't over until all have failed. Without camera permission it says nothing.
 *
 * `ours` and `theirs`: addresses in the two codes. Theirs count only if ours are hidden. Resolves to
 * { refused, sending, connecting }, or null if we don't know where to try, or this isn't Chrome.
 */
export async function tryNetwork(ours, theirs = []) {
  const visible = ours.some(isV4), networks = homeNetworks(visible ? ours : theirs);
  if (!networks.length || !/Chrom(e|ium)\//.test(navigator.userAgent)) return null;
  const hosts = new Set();
  while (hosts.size < TRIES) hosts.add(2 + Math.floor(Math.random() * 252));
  const nobody = networks.flatMap(n => [...hosts].map(host => `${n}.${host}`)).filter(a => !ours.includes(a));
  const [sending, connecting] = await Promise.all([
    contact(nobody.map(a => `stun:${a}:3478`)),
    contact(nobody.map(a => `turn:${a}:3478?transport=tcp`), 'relay'),
  ]);
  const closed = found => found.failed.some(text => /closed/i.test(text));
  // On mobile data, it's someone else out there who refuses.
  const refused = (sendsVia() !== 'cellular' && connecting.over && connecting.failed.length === nobody.length)
    || (closed(sending) && !closed(await contact(['stun:127.0.0.1:3478'])));
  return { refused: refused || (visible ? false : null), sending, connecting };
}

/** The same in one word: true if it doesn't let us, false if it does, null if there's no telling. */
export const keptOff = async (ours, theirs) => (await tryNetwork(ours, theirs))?.refused ?? null;

/** May this page use the local network? Null where the browser doesn't have that permission. */
export async function localNetworkPermission() {
  for (const name of ['local-network', 'local-network-access']) {
    try { return (await navigator.permissions.query({ name })).state; } catch { /* not this name */ }
  }
  return null;
}

/**
 * Have the browser ask the person. Chrome asks when a page fetches something from a local address, and
 * then has Android ask too, if need be. The answer counts for connections as well. `ours` and `theirs`:
 * addresses in the two codes. What we ask for is the router's web page, but whether it has one doesn't matter.
 */
export async function askForLocalNetwork(ours, theirs = []) {
  const addresses = ours.some(isV4) ? ours : theirs;
  const near = homeNetworks(addresses)[0] ?? addresses.filter(isV4).map(network)[0];
  if (near) await fetch(`http://${near}.1/`, { mode: 'no-cors', targetAddressSpace: 'local', cache: 'no-store', signal: AbortSignal.timeout?.(60000) }).catch(() => {});
  return localNetworkPermission();
}
