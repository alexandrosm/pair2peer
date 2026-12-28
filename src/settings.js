// User settings, kept in localStorage when the browser allows it.

const KEY = 'pair2peer.settings';
const DEFAULTS = Object.freeze({
  internet: true,        // if there's no direct way, or someone is somewhere else (net/mail.js, net/relay.js). Off: nothing but the two devices takes part
  relay: null,           // or a TURN server, as { urls, username, credential }: for when they can't reach each other (net/relay.js)
  camera: 'environment', // the rear one, or 'user' for the front one. Up to 3.11 `facing`, front unless changed
  bothScan: false,       // on: whoever scans us must be scanned too, instead of getting in by knocking
  remember: true,        // keep our identity and the devices we pair with (pairing/identity.js)
  meetsRolls: false,     // has met a Chrome that can't choose names any more (pairing/names.js). Nobody sets this by hand
});

// Tells a device its address on the internet, for connections that go there. It sees that address and nothing else.
export const PUBLIC_STUN = Object.freeze([{ urls: 'stun:stun.l.google.com:19302' }]);

export function loadSettings() {
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) || '{}') };
  } catch {
    return { ...DEFAULTS };
  }
}

export function saveSettings(settings) {
  try { localStorage.setItem(KEY, JSON.stringify(settings)); } catch { /* private mode etc. */ }
}
