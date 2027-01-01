// What to tell people about a connection that doesn't work, and what they can do about it. How the app finds out is in
// trouble.js.

import { mobileDataOn } from './trouble.js';

const netOf = list => [...new Set(list.filter(a => /^[\d.]+$/.test(a)).map(a => a.replace(/\d+$/, 'x')))].join(' and ');
const SAME_WIFI = 'Check that both show the same Wi-Fi name, and not a guest network. Guest Wi-Fi often keeps phones apart.';
const NO_VPN = 'Turn off any VPN on both phones.';
const WIFI_ONLY = ({ ours, theirs }) => (mobileDataOn([...ours, ...theirs]) ? 'Turn off mobile data and any VPN on both phones.' : NO_VPN);
const NEARBY = (browser = 'Chrome') => `Settings → Apps → ${browser} → Permissions → Nearby devices, and choose Allow.${browser === 'Chrome' ? '' : ' If there\'s no such setting, open pair2peer in Chrome instead.'}`;
// Chrome doesn't ask again what someone has answered for this page. It shows a message instead.
const HOW_TO_ALLOW = ({ browser }, permission) => (['granted', 'denied'].includes(permission) ? `${browser} asks at the top of the screen: tap Continue there, then choose Allow.` : `Two questions follow, one from ${browser} and one from Android. Choose Allow both times.`);
// The phone that shares a hotspot isn't on that network as far as its browser can tell: Android has the browser only see networks that lead to the internet.
// So it takes another one, and that's mobile data.
const HOTSPOT = 'Still nothing? Try another Wi-Fi, or one phone\'s hotspot: turn that on together with its mobile data, and join it with the other phone.';
/** The browser doesn't see any network that this device is on. */
export const NO_NETWORK = { title: 'This browser doesn\'t see any network', text: 'Join a Wi-Fi. If this phone shares its own as a hotspot, turn on its mobile data, too.' };
/** For those who don't have one. */
export const RELAY = 'Or enter a relay in Settings. Then they connect all the same, and find out together what\'s in the way.';

/** When both codes were scanned and it still didn't connect: what to say about each kind from diagnose() in trouble.js. */
export const TROUBLE = {
  blocked: () => ({ title: 'The browser is blocking this', text: 'This page isn\'t allowed to reach other devices on your Wi-Fi, so the phones can\'t connect.',
    steps: ['Tap the icon to the left of the web address, then Permissions, and allow “Local network”.', 'Do the same on the other phone, then try again.'] }),
  networks: ({ ours, theirs }) => ({ title: 'The phones are on different networks', text: `This phone is on ${netOf(ours)}, the other one on ${netOf(theirs)}.`,
    steps: ['Connect both to the same Wi-Fi.', NO_VPN, RELAY] }),
  mobile: () => ({ title: 'This phone is using mobile data', text: 'It\'s on the Wi-Fi too, but Android sends everything over mobile data, so it can\'t reach the other phone. That happens when the Wi-Fi has no internet.',
    steps: ['Turn off mobile data on this phone. If Android asks whether to stay on a Wi-Fi without internet, say yes.', 'Do the same on the other phone, then try again.'] }),
  // `kept`: we know it does. `early`: found out before anyone scanned. `asked`: that didn't help.
  android: ({ device, kept, early, asked, permission, ...found }) => {
    const { browser } = device;
    if (!device.android) return { title: `This device keeps ${browser} off your Wi-Fi`, text: 'Both codes were read, but nothing got through.',
      steps: [`A firewall or a VPN on it may do that. Let ${browser} reach your local network there, then try again.`] };
    if (asked) return { title: `${browser} isn't allowed yet`, text: 'You can also allow it in Android\'s settings.', allow: 'Ask again',
      steps: [`Open ${NEARBY(browser)}`, 'Come back here. This goes away by itself.', 'Already allowed? Then turn off any VPN.'] };
    if (early) return { title: `Let ${browser} reach the other phone`, text: `Android keeps ${browser} off your Wi-Fi until you allow it. ${HOW_TO_ALLOW(device, permission)}`, allow: 'Continue', steps: [] };
    if (kept) return { title: `Android is blocking ${browser}`, text: `Nothing got through, because Android keeps ${browser} off your Wi-Fi until you allow it. ${HOW_TO_ALLOW(device, permission)}`, allow: 'Continue',
      steps: ['The other phone may need the same.'] };
    return { title: `Android may be blocking ${browser}`, text: `Both codes were read, but nothing got through. Since Android 17, ${browser} can only reach devices on your Wi-Fi if you allow it.`,
      steps: [`On this phone, open ${NEARBY(browser)}`, 'Do the same on the other phone, then try again.', `Already allowed? ${WIFI_ONLY(found)}`, 'Still nothing? The Wi-Fi may be keeping the phones apart, as guest networks do. Try another one, or one phone\'s hotspot with its mobile data on.'] };
  },
  // Before the camera is on, Safari doesn't let the page tell where this phone is.
  camera: () => ({ title: 'The other phone doesn\'t react yet', text: 'This browser hides your phone from it until the page may use the camera. Turn it on, and pair2peer tries again.', allow: 'Turn on the camera', steps: [] }),
  hidden: ({ ours, theirs }) => ({ title: 'Nothing comes from the other phone', text: 'Its code was read, but its browser left out where it is. So only that phone can make the connection, and nothing it sent got here.',
    steps: ['On the other phone, tap “Turn on the camera” in pair2peer and allow it. Then let this phone scan its new code.', SAME_WIFI, WIFI_ONLY({ ours, theirs })] }),
  theirs: () => ({ title: 'The other phone blocks its browser', text: 'The Wi-Fi is fine, because the other phone itself answers. But nothing from here gets through to its browser.',
    steps: ['Is it an Android phone? On it, open Settings → Apps → the browser with pair2peer → Permissions → Nearby devices, and choose Allow.', 'Is it an iPhone, with another browser than Safari? On it, open Settings → Privacy & Security → Local Network, and switch that browser on.', 'Allowed already? Then turn off any VPN, firewall or ad blocker there.'] }),
  apart: ({ kept, device, there, ...found }) => (there === false
    ? { title: 'This Wi-Fi keeps the phones apart', text: 'Both codes were read, but the other phone doesn\'t answer at all. Scanning again won\'t help until that changes.',
      steps: [SAME_WIFI, WIFI_ONLY(found), HOTSPOT, RELAY] }
    : { title: 'The phones can\'t reach each other', text: `Both codes were read, but nothing got through.${kept === false && device?.android >= 17 ? ' Android lets this phone through, so check the other one first.' : ''} Scanning again won't help until that changes.`,
      steps: [`Does the other phone have Android 17? On it, open ${NEARBY()}`, SAME_WIFI, WIFI_ONLY(found), HOTSPOT, RELAY] }),
  // They know of each other by mail (../pairing/afar.js), and have tried everything.
  outside: ({ hub }) => (hub ? { title: 'The hub can\'t be reached from here', text: 'It answers, but neither its router nor this network lets the two through to each other.',
    steps: ['Connect this device to the Wi-Fi that the hub is on.', 'Or try another network. Many mobile networks let nothing in, a Wi-Fi mostly does.',
      'Whoever runs the hub can have its router open a way by itself: look for UPnP in the router\'s settings.'] }
    : { title: 'They can\'t reach each other', text: 'Each knows where the other one is, but they get through to each other neither directly nor over the internet.',
    steps: ['Are both in the same place? Then put them on the same Wi-Fi, and not on a guest network.', 'Is one of them on mobile data? Many of those networks let nothing in, so try it on a Wi-Fi.', RELAY] }),
  unknown: () => ({ title: 'The connection didn\'t come up', text: 'Both codes were read, but the phones didn\'t manage to connect.',
    steps: [SAME_WIFI, NO_VPN, 'If it happens again, test both phones and share the reports.', RELAY] }),
};

// ---------- connected, but only through a relay ----------

const here = name => (name ? `the ${name}` : 'this device');
const on = name => (name ? `On the ${name}, open` : 'Open');
const upper = text => text[0].toUpperCase() + text.slice(1);
// If the other one shows the same screen as this one (`guided`), there's a button for it.
const there = (name, guided, label, otherwise) => (name && guided ? `On the ${name}, tap “${label}” in pair2peer.` : otherwise);
const ALLOW = 'Allow', CAMERA = 'Turn on the camera';
const APP_SETTINGS = name => [`Is ${here(name)} an Android phone? ${on(name)} ${NEARBY()}`, `Is it an iPhone, with another browser than Safari? ${on(name)} Settings → Privacy & Security → Local Network, and switch that browser on.`];
const WAYS = {
  android: ({ device: { browser, android }, permission, name, guided }) => (android
    ? { text: `Android keeps ${browser} off the Wi-Fi on ${here(name)}.`, steps: [there(name, guided, ALLOW, `${on(name)} ${NEARBY(browser)}`)], allow: !name && { label: ALLOW, expect: HOW_TO_ALLOW({ browser }, permission), what: 'network' } }
    : { text: `Something on ${here(name)} keeps ${browser} off the Wi-Fi: a firewall, or a VPN.`, steps: [`Let ${browser} reach your local network there.`] }),
  blocked: ({ name, device: { browser }, permission, guided }) => ({ text: `${upper(here(name))} doesn't let this page reach the Wi-Fi.`, allow: !name && permission === 'prompt' && { label: ALLOW, expect: `${browser} asks next. Choose Allow.`, what: 'network' },
    steps: [there(name, guided && permission === 'prompt', ALLOW, `${name ? `On the ${name}, tap` : 'Tap'} the icon to the left of the web address, then Permissions, and allow “Local network”.`)] }),
  mobile: ({ name }) => ({ text: `${upper(here(name))} sends everything over mobile data, although it's on the Wi-Fi. That happens when the Wi-Fi has no internet.`,
    steps: [`Turn off mobile data on ${here(name)}. If Android asks whether to stay on a Wi-Fi without internet, say yes.`] }),
  mute: ({ name, other }) => ({ text: `Nothing that ${here(name)} sends gets to ${here(other)}, though it's fine the other way round.`,
    steps: [...APP_SETTINGS(name), `Otherwise turn off any VPN or firewall on ${here(name)}.`] }),
  deaf: ({ name, other }) => ({ text: `The Wi-Fi is fine, because ${here(name)} itself answers ${here(other)}. But nothing gets through to its browser.`,
    steps: [...APP_SETTINGS(name), `Otherwise turn off any VPN, firewall or ad blocker on ${here(name)}.`] }),
  hidden: ({ name, guided }) => ({ text: `The browser on ${here(name)} hides where it is on the Wi-Fi until this page may use the camera.`,
    steps: [there(name, guided, CAMERA, `On ${here(name)}, go back to the first screen and tap “${CAMERA}”.`)], allow: !name && { label: CAMERA, expect: 'Allow it when the browser asks. The picture goes nowhere.', what: 'camera' } }),
};
const ELSEWHERE = 'Not in the same place? Many networks let nobody in from outside. Then there\'s no direct way.';
const OWN_WIFI = 'No Wi-Fi around? Turn on one phone\'s hotspot, leave its mobile data on, and join it with the other.';
const BETWEEN = {
  networks: ({ ours, theirs, via, name }) => {
    const [a, b] = [ours, theirs].map(netOf), told = a && b && a !== b, [we, they] = via.map(v => v === 'cellular');
    if (we && they) return { text: 'Both are on mobile data, not on the same network.', steps: ['Connect both to the same Wi-Fi.', OWN_WIFI, ELSEWHERE] };
    if (we || they) {
      const [one, other] = we ? [null, name] : [name, null];
      return { text: `${upper(here(one))} is on mobile data, not on the same network as ${here(other)}.`, steps: [`Connect ${here(one)} to the Wi-Fi that ${here(other)} is on.`, ELSEWHERE] };
    }
    return { text: `They aren't on the same network${told ? `: this device is on ${a}, the ${name} on ${b}` : ''}.`, steps: ['Connect both to the same Wi-Fi.', NO_VPN, ELSEWHERE] };
  },
  apart: ({ ours, theirs }) => ({ text: 'Both are on the same Wi-Fi, but it keeps them apart: neither hears anything from the other.', steps: [SAME_WIFI, WIFI_ONLY({ ours, theirs }), HOTSPOT] }),
  unknown: () => ({ text: 'Something gets through both ways, but not enough for a connection.', steps: [NO_VPN, 'Move closer to the Wi-Fi router.'] }),
};

/**
 * Why there is no direct way to the device called `name`, going by compare() in trouble.js and what each of them saw. `guided`: that one
 * says the same on its screen, with buttons for what it can do about it.
 * Returns { text, steps, allow }; `allow`: something that this device can ask for, as { label, expect, what }: what to call it, what
 * happens then, and whether it's about the 'network' or the 'camera'. If the other one has to do something as well, `steps` has it.
 */
export function wayInWords({ kind, at }, ours, theirs, name, guided = false) {
  if (at === 'between') return { allow: null, ...BETWEEN[kind]({ ours: ours.ours, theirs: theirs.ours, via: [ours.via, theirs.via], name }) };
  const [one, other] = [ours, theirs].map(({ device }) => device), same = kind === 'android' && at === 'both' && one.android && other.android && one.browser === other.browser;
  const mine = at !== 'there' && WAYS[kind]({ ...ours, name: null, other: name }), its = at !== 'here' && WAYS[kind]({ ...theirs, name, other: null, guided });
  const parts = [mine, its].filter(Boolean), allow = (mine && mine.allow) || null;
  return { text: same ? `Android keeps ${one.browser} off the Wi-Fi on both of them.` : parts.map(p => p.text).join(' '), steps: [...(mine && !allow ? mine.steps : []), ...(its ? its.steps : [])], allow };
}
