// Why two devices that have each other's codes still don't connect. The browser gives no reason, so
// this works it out from what it does tell: whether it sent anything, whether anything came back, and
// which networks the two are on.

import { counted } from '../pairing/room.js';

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
 * `kept`: from keptOff(). `device`: from aboutDevice(). `via`: from sendsVia(). `there`: from answers(). Returns
 * all of it and `kind`, which is one of
 *
 *   android    this phone keeps the browser off the local network, or may do so if `kept` is null
 *   blocked    this browser doesn't let the page reach the local network
 *   networks   the two aren't on the same network
 *   mobile     this phone sends everything over mobile data
 *   theirs     the other phone answers, but its browser doesn't: it's kept off the network there
 *   apart      same network, but nothing gets through: guest Wi-Fi, a VPN, or if `there` is null, any of these
 *   hidden     their code has no address in it, so only they can call, and nothing came
 *   unknown    something got through, or we can't tell
 */
export function diagnose({ ours, theirs, seen, permission, kept = null, device = null, via = null, there = null }) {
  const [a, b] = [ours, theirs].map(list => list.filter(isV4));
  const shared = a.some(x => b.some(y => network(x) === network(y)));
  const through = !!seen && seen.answered + seen.heard > 0;
  const hidden = !theirs.some(isV4), silent = !through && (!!seen || hidden);   // where there's nobody to call, nothing is counted
  const kind = kept && silent ? 'android' : permission === 'denied' || (permission === 'prompt' && silent && seen?.counted && seen.sent === 0) ? 'blocked'
    : through ? 'unknown'
      : a.length && b.length && !shared ? 'networks'
        : !silent ? 'unknown'
          : via === 'cellular' ? 'mobile'
            : hidden ? 'hidden' : there ? 'theirs'
              : needsNearbyDevices(device) && kept === null ? 'android' : 'apart';
  return { kind, ours, theirs, seen, permission, kept, device, via, there };
}

/**
 * Why two devices that are connected through a relay have no direct way. Both have tried, and each says what it saw, as
 * from lookAround(), and in `outside`, which addresses it has as seen from the internet. Together that's more than either
 * can tell alone. Returns { kind, at }, `at` being 'here', 'there', 'both' or 'between':
 *
 *   android, blocked, mobile, hidden, networks, unknown: as for diagnose()
 *   mute       what that one sends doesn't arrive, though it gets what the other one sends
 *   deaf       that one answers, but its browser hears nothing
 *   apart      they are on the same network, and it keeps them apart
 */
export function compare(here, there) {
  const both = [here, there];
  const some = (kind, is) => {
    const [a, b] = both.map(is);
    return a || b ? { kind, at: a && b ? 'both' : a ? 'here' : 'there' } : null;
  };
  const [a, b] = both.map(x => x.ours.filter(isV4)), heard = both.map(x => (x.seen?.heard ?? 0) > 0), answered = both.map(x => (x.seen?.answered ?? 0) > 0);
  const shared = a.some(x => b.some(y => network(x) === network(y)));
  // Behind different routers? Most homes use the same few networks, so theirs may look like ours from the other end of the world.
  const outside = both.map(x => x.outside ?? []), away = outside.every(o => o.length) && !outside[0].some(o => outside[1].includes(o));
  const mobile = some('mobile', x => x.via === 'cellular');
  if (mobile && (shared || !away)) return mobile;
  if (away) return { kind: 'networks', at: 'between' };
  const known = some('android', x => x.kept === true)
    ?? some('blocked', x => x.permission === 'denied' || (x.permission === 'prompt' && !!x.seen?.counted && x.seen.sent === 0));
  if (known) return known;
  if (heard[0] && heard[1]) return { kind: 'unknown', at: 'between' };
  // It hears the other one, and that one gets neither calls nor answers.
  if (heard[0] || heard[1]) return answered[heard[0] ? 1 : 0] ? { kind: 'unknown', at: 'between' } : { kind: 'mute', at: heard[0] ? 'here' : 'there' };
  if (a.length && b.length && !shared) return { kind: 'networks', at: 'between' };
  return some('hidden', x => !x.ours.some(isV4))
    ?? (here.there && there.there ? { kind: 'unknown', at: 'between' } : null)
    ?? some('deaf', x => (x === here ? there : here).there === true)
    ?? { kind: 'apart', at: 'between' };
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
    // (Chrome says no more than that to a page that isn't secure, such as one from a hub. And a window of Android's own calls itself Safari as well.)
    const inApp = /; wv\)/.test(agent), [, browser = null, version = null] = (inApp ? /(Chrome)\/([\d.]+)/ : /(Firefox|CriOS|FxiOS|Version|SamsungBrowser|Chrome)\/([\d.]+)/).exec(agent) ?? [];
    return { android: Number(/Android (\d+)/.exec(agent)?.[1]) || null, model: null, browser: inApp ? 'WebView' : { CriOS: 'Chrome', FxiOS: 'Firefox', Version: 'Safari', SamsungBrowser: 'Samsung Internet' }[browser] ?? browser, version };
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
const AT_ONCE_MS = 1200, SOON_MS = 500;

// Name these as STUN or TURN servers, so that the browser contacts them. That's something a page can do without
// anyone being asked or shown anything. Resolves to what it says about it, soon if there's nothing more to come.
async function contact(urls, only, ms = AT_ONCE_MS) {
  const since = performance.now(), failed = new Map();
  const pc = counted(new RTCPeerConnection({ iceServers: urls.map(url => ({ urls: url, username: 'nobody', credential: 'nobody' })), iceTransportPolicy: only }));
  try {
    await new Promise((resolve, reject) => {
      setTimeout(resolve, ms);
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

const door = address => `turn:${address}:3478?transport=tcp`;
/** Some addresses on these networks that most likely nobody has, other than `known`. */
function nobodys(networks, known) {
  const hosts = new Set();
  while (hosts.size < TRIES) hosts.add(2 + Math.floor(Math.random() * 252));
  return networks.flatMap(n => [...hosts].map(host => `${n}.${host}`)).filter(a => !known.includes(a));
}

// The same by fetching, for pages that may use the local network. (Others would make the browser ask.)
async function fetchRefused(addresses) {
  const refused = await Promise.all(addresses.map(a => fetch(`http://${a}/`, { mode: 'no-cors', targetAddressSpace: 'local', cache: 'no-store', signal: AbortSignal.timeout(SOON_MS) })
    .then(() => false, err => err.name !== 'TimeoutError')));
  return refused.every(Boolean);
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
 * Ours are hidden as long as nobody has allowed the camera. Then neither says anything, and only fetching does.
 *
 * `ours` and `theirs`: addresses in the two codes. Theirs count only if ours are hidden. Resolves to
 * { refused, sending, connecting }, or null if we don't know where to try, or this isn't Chrome.
 */
export async function tryNetwork(ours, theirs = []) {
  const visible = ours.some(isV4), networks = homeNetworks(visible ? ours : theirs);
  if (!networks.length || !/Chrom(e|ium)\//.test(navigator.userAgent)) return null;
  const nobody = nobodys(networks, ours);
  const fetching = !visible && /Android/.test(navigator.userAgent) && await localNetworkPermission() === 'granted' ? await fetchRefused(nobody) : null;
  const [sending, connecting] = await Promise.all([
    contact(nobody.map(a => `stun:${a}:3478`)),
    contact(nobody.map(door), 'relay'),
  ]);
  const closed = found => found.failed.some(text => /closed/i.test(text));
  // On mobile data, it's someone else out there who refuses.
  const refused = (sendsVia() !== 'cellular' && connecting.over && connecting.failed.length === nobody.length)
    || (closed(sending) && !closed(await contact(['stun:127.0.0.1:3478'])));
  return { refused: refused || (visible ? false : fetching), sending, connecting };
}

/** The same in one word: true if it doesn't let us, false if it does, null if there's no telling. */
export const keptOff = async (ours, theirs) => (await tryNetwork(ours, theirs))?.refused ?? null;

const ANSWER_MS = 1500;          // a phone that saves power may take half a second, and what gets lost is sent again after one

/**
 * Does the device at `address` answer, whatever its browser may do there? Its system does: at a port where nothing
 * listens it refuses, at once. If the Wi-Fi keeps the two apart, or nobody has that address, it takes the system here two
 * or three seconds to give up. We may come in at the end of that, after trying to connect for so long, but not twice in a
 * row. (Computers may be set to keep silent.)
 * Resolves to true, false, or null if there's no telling: this isn't Chrome, or somebody refuses for everyone.
 */
export async function answers(address) {
  if (!isV4(address) || !/Chrom(e|ium)\//.test(navigator.userAgent)) return null;
  const refuses = async a => {   // each on its own, because Chrome tells how it went only once it's done with all
    let inARow = 0;
    for (let left = 3; inARow < 2 && inARow + left >= 2; left--) inARow = (await contact([door(a)], 'relay', ANSWER_MS)).over ? inARow + 1 : 0;
    return inARow === 2;
  };
  const [there, everyone] = await Promise.all([address, nobodys([network(address)], [address])[0]].map(refuses));
  return there && everyone ? null : there;
}

/** Theirs on a network that we are on, too. */
export const near = (ours, theirs) => theirs.find(t => isV4(t) && ours.some(o => isV4(o) && network(o) === network(t))) ?? null;
/** Does that one answer? See answers(). */
export async function reach({ ours, theirs }) {
  const at = near(ours, theirs);
  return at && answers(at);
}

/** What this device can tell without calling the other one. That's the quicker part of lookAround(). */
export async function glance({ ours, theirs, seen = null }) {
  const [permission, kept, device] = await Promise.all([localNetworkPermission(), keptOff(ours, theirs), aboutDevice()]);
  return { ours, theirs, seen, permission, kept, device, via: sendsVia(), there: null };
}

/**
 * All that this device can tell about a connection that didn't work. `ours`, `theirs`, `seen`: see diagnose(), which
 * takes the result.
 */
export async function lookAround(attempt) {
  const [saw, there] = await Promise.all([glance(attempt), reach(attempt)]);
  return { ...saw, there };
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
 * then has Android ask too, if need be. The answer counts for connections as well. `ours` and `theirs`:
 * addresses in the two codes. What we ask for is the router's web page, but whether it has one doesn't matter.
 */
export async function askForLocalNetwork(ours, theirs = []) {
  const addresses = ours.some(isV4) ? ours : theirs;
  const near = homeNetworks(addresses)[0] ?? addresses.filter(isV4).map(network)[0];
  if (near) await fetch(`http://${near}.1/`, { mode: 'no-cors', targetAddressSpace: 'local', cache: 'no-store', signal: AbortSignal.timeout?.(60000) }).catch(() => {});
  return localNetworkPermission();
}
