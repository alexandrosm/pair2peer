// The parts of a phone that others can use while they are connected, and which of them this one has.

/**
 * `thing`: what to call it in "Let “Pixel 9” use this phone's …?". `means`: what that lets the other one do, for
 * whoever has to decide. `takes`: hardware that only one can use at a time. `get`: they get it rather than use it. That
 * isn't a part one can touch, so it's not on the launcher.
 */
export const PARTS = Object.freeze({
  camera: { label: 'Camera', thing: 'camera', takes: 'camera', means: 'Their screen shows what this camera sees.' },
  microphone: { label: 'Microphone', thing: 'microphone', means: 'They hear what is said around here.' },
  speaker: { label: 'Speaker', thing: 'speaker', means: 'They can talk, ring and play music here.' },
  screen: { label: 'Screen', thing: 'screen', means: 'They can fill this screen with words or a picture.' },
  flashlight: { label: 'Flashlight', thing: 'flashlight', takes: 'camera', means: 'They can switch the light on and off. The browser may ask about the camera, because the light is part of it. No picture leaves this phone.' },
  vibration: { label: 'Vibration', thing: 'vibration', means: 'They can make this phone buzz.' },
  motion: { label: 'Motion', thing: 'motion sensors', means: 'They see how you hold and turn this phone.' },
  location: { label: 'Location', thing: 'location', means: 'They see where you are.' },
  scanner: { label: 'Scanner', thing: 'camera as a scanner', takes: 'camera', means: 'Point this camera at a code, and they get what it says. They don\'t see the picture.' },
  nfc: { label: 'NFC', thing: 'NFC reader', means: 'Hold a tag to this phone, and they get what it says.' },
  report: { label: 'Test report', thing: 'test report', get: true, means: 'This phone tests itself, which takes half a minute, and they get the result: what this browser can do, this phone\'s addresses, and what happened in pair2peer here in the last few days.' },
});

export const isPart = name => typeof name === 'string' && Object.hasOwn(PARTS, name);

/** The parts to believe a device has, from the list it sent. */
export const cleanParts = list => (Array.isArray(list) ? Object.keys(PARTS).filter(name => list.includes(name)) : []);

const isMobile = nav => nav.userAgentData?.mobile ?? (/Android|iPhone|iPad/.test(nav.userAgent ?? '') || (/Macintosh/.test(nav.userAgent ?? '') && nav.maxTouchPoints > 1));

/**
 * What this device can lend, as far as the browser tells without asking anyone. Computers have the functions for
 * some of these too, but nothing behind them. Whether there really is a light shows once the camera is on.
 */
export function partsHere(win = globalThis) {
  const nav = win.navigator, mobile = isMobile(nav), camera = !!nav.mediaDevices?.getUserMedia;
  const has = {
    camera, microphone: camera, scanner: camera,
    speaker: true, screen: true,
    flashlight: camera && mobile && !!nav.mediaDevices.getSupportedConstraints?.().torch,
    vibration: mobile && typeof nav.vibrate === 'function',
    motion: mobile && 'DeviceOrientationEvent' in win,
    location: 'geolocation' in nav,
    nfc: 'NDEFReader' in win,
    report: true,
  };
  return Object.keys(PARTS).filter(name => has[name]);
}

const NEEDS = { videoinput: ['camera', 'scanner', 'flashlight'], audioinput: ['microphone'] };

/** The same without cameras and microphones that aren't there, as on some computers. Browsers tell that much without asking. */
export async function partsFound(win = globalThis) {
  const kinds = await Promise.resolve(win.navigator.mediaDevices?.enumerateDevices?.()).then(list => (list ?? []).map(d => d.kind), () => []);
  const lacks = kinds.length ? Object.keys(NEEDS).filter(kind => !kinds.includes(kind)).flatMap(kind => NEEDS[kind]) : [];
  return partsHere(win).filter(part => !lacks.includes(part));
}

/** What to call a device with this name: "this phone's camera", "this computer's camera". */
export const wordFor = name => (/iPad|tablet/i.test(name) ? 'tablet' : /computer|PC$|^Mac$|Chromebook/.test(name) ? 'computer' : 'phone');
