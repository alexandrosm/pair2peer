// The demo: what can be done with pair2peer.js, the package for connecting devices. That one finds the other device and decides who gets in, and this is
// the screen for it: the code and the camera, who is connected, and apps to use with one of them or with several (apps/index.js).

import './app.css';
import { installLogCapture, onLogEntry, logEntries, clearLog, logAsText, formatEntry } from './debug/log.js';
import { VERSION, COMMIT, BUILD_DATE, DEV } from './build-info.js';
import { loadSettings, saveSettings } from './settings.js';
import { EXPERIMENTS, loadFlags, saveFlags, describeFlags } from './flags.js';
import { Pair2Peer } from './pair2peer.js';
import { Scanner, drawCode } from './qr/index.js';
import { qrReader } from './qr/wasm.js';
import { FrameReader, canShowFrames, isFrame, toFrames } from './qr/frames.js';
import { codeToText, textToCode } from './codec/text.js';
import { codeToLink, lanBase, viaFromScan } from './codec/link.js';
import { bytesToFp } from './codec/sdp-codec-v3.js';
import { collectDiagnostics, formatEndpoint } from './net/diagnostics.js';
import { NO_NETWORK, RELAY } from './net/advice.js';
import { COMMON_RELAY, cleanRelay, hostOf, iceServersFor, letIn, relayFor, relayInWords, tryRelay } from './net/relay.js';
import { aboutDevice, describeDevice } from './net/trouble.js';
import { APPS, cleanApps } from './apps/index.js';
import { inCall, mountCalls } from './apps/call.js';
import { chat } from './apps/chat.js';
import { mountDevices } from './apps/devices.js';
import { doorView, mountDoor, weWait } from './apps/door.js';
import { mountLending } from './apps/lending.js';
import { askForReports, reportOf } from './apps/reports.js';
import { mountNotices } from './apps/notices.js';
import { gateView, mountExposed, waysInWords } from './apps/gate.js';
import { askForRelay, mountRelay } from './apps/relay.js';
import { openRoom } from './apps/room-view.js';
import { fill, row } from './apps/rows.js';
import { say } from './apps/say.js';
import { mountScreens } from './apps/screens.js';
import { Rooms, listed } from './rooms/rooms.js';
import { cleanParts, partsFound, partsHere } from './parts/catalogue.js';
import { makeDrivers } from './parts/drivers.js';
import { Uses } from './parts/uses.js';
import { runSelfTest } from './debug/selftest.js';
import { registerServiceWorker } from './pwa.js';

installLogCapture();

const $ = id => document.getElementById(id);
const settings = loadSettings();
const flags = loadFlags();
const params = new URLSearchParams(location.search);
const testMode = params.has('test');   // ?test: open with the report; it's also in Settings
let testing = testMode;                // the report is on screen

// ---------- where codes link to ----------

// Normally this page's own address. On a computer running `npm run serve`, the page is open at
// localhost, which means nothing to a phone, so the server tells us its address on the network.
// And a phone can point its codes at such a computer (?via=), for others without internet.
const VIA_KEY = 'pair2peer.via';   // sessionStorage: forgotten when the app is closed
let via = null;
try { via = sessionStorage.getItem(VIA_KEY); } catch { /* not available */ }

function linkBase() {
  const lan = document.querySelector('meta[name="pair2peer-lan"]')?.content;
  return lanBase(via) ?? (/^(localhost|127\.0\.0\.1)$/.test(location.hostname) ? lanBase(lan) : null);
}

function showVia(offered = null) {
  $('via').hidden = !via && !offered;
  $('via-text').textContent = offered
    ? `Use the computer at ${offered}? Phones that scan your code will open the app from it, so they need no internet. Only do this with a computer you trust.`
    : `Phones that scan your code open the app from ${via}.`;
  $('via-use').hidden = !offered;
  $('via-use').dataset.host = offered || '';
  $('via-stop').textContent = offered ? 'No thanks' : 'Stop';
}

function setVia(host) {
  via = host;
  try { if (host) sessionStorage.setItem(VIA_KEY, host); else sessionStorage.removeItem(VIA_KEY); } catch { /* this visit only */ }
  showVia();
  p.base = linkBase();
}
$('via-use').addEventListener('click', () => setVia($('via-use').dataset.host));
$('via-stop').addEventListener('click', () => setVia(null));

// ---------- the connection ----------

let ourParts = partsHere();      // what others can borrow of this device
partsFound().then(found => { ourParts = found; });

const p = new Pair2Peer({
  version: VERSION, policy: settings.policy, internet: settings.internet, relay: settings.relay, remember: settings.remember, quick: settings.quick, names: flags.has('names'),
  opened: !testMode, base: linkBase(), width: () => $('qr-card').clientWidth * (matchMedia('(pointer: fine)').matches ? 1.4 : 1),       // a computer's pixels are that much larger
  about: () => ({ has: ourParts, apps: Object.keys(APPS) }),
  prepare: () => (useCamera && !screens.depth ? startCamera() : null),
  faceToFace: () => faceToFace(),
  // A report may help to find out what's in the way. Everything else is for the app.
  early: (device, data) => uses.isReport(device, data),
});
if (!testMode) p.load().then(() => showPeers());

let scanner = null;
// Someone who came in through a link needs no camera: they show one code and the other phone scans
// it. The camera is asked for only if they want it, or if that attempt fails.
let useCamera = !p.opened;
let usedCamera = null;           // before anyone was connected. Then it's off until someone turns it on
let elsewhere = false;           // another tab is dealing with the link that has opened this one
const canUseCamera = () => !!navigator.mediaDevices?.getUserMedia;
// Our front camera is on. If theirs is too, the second scan takes no more than staying put.
const faceToFace = () => useCamera && !!scanner?.running && scanner.front;

// ---------- status line ----------

const SENT_TEXT = 'Link sent. It connects as soon as they open it';
const SENT_OFFLINE_TEXT = 'Link sent. It works as soon as this device is online';
const HUB_MS = 3000;
const HINT = 'Its normal camera app will do.';
const NEAR_HINT = 'Its normal camera app will do. Both phones need the same Wi-Fi.';
const KNOWN_HINT = name => `${name} connects by itself when this app is open there too.`;
let linkSent = false;

let holdUntil = 0;
let holdTimer = null;

function setStatus(text, tone = 'info', holdMs = 0) {
  $('status').textContent = text;
  $('status').dataset.tone = $('todo').dataset.tone = tone;
  const start = !holdMs && p.phase === 'offering' && p.state !== 'scanned' && !p.connected;
  const here = start ? p.expected.filter(d => !d.hub) : [];
  $('hint').textContent = !start ? '' : p.state === 'no-network' ? NO_NETWORK.text : here.length ? KNOWN_HINT(here.length > 1 ? 'A device you know' : `Your other device (${here[0].name})`)
    : linkSent ? 'Or let another phone scan this code.' : p.anywhere || settings.relay ? HINT : NEAR_HINT;
  $('hint').hidden = !start;
  $('again').hidden = !start || !p.parted.length;
  $('again').textContent = `Reconnect to ${p.parted.at(-1)}`;
  if ($('no-camera').open) {
    $('paste-status').textContent = start ? '' : text;
    $('paste-status').hidden = start;
  }
  holdUntil = holdMs ? Date.now() + holdMs : 0;
  clearTimeout(holdTimer);
  if (holdMs) holdTimer = setTimeout(showPhase, holdMs);
}

function showPhase() {
  const wait = holdUntil - Date.now();
  if (wait > 0) {   // a message is being held on screen: show the phase once it expires
    clearTimeout(holdTimer);
    holdTimer = setTimeout(showPhase, wait + 20);
    return;
  }
  $('view-pair').toggleAttribute('data-visit', p.visiting);
  if (p.state === 'starting' && !p.phase && !waitsHere()) return;          // whoever has begun has said something about it
  const { text, tone } = linkSent && p.state === 'ready' ? { text: p.online ? SENT_TEXT : SENT_OFFLINE_TEXT, tone: 'info' } : say.state(p, { camera: useCamera, facing: faceToFace() });
  if (text) setStatus(text, tone);
}

function cameraProblem(err) {
  switch (err?.name) {
    case 'NotAllowedError': return 'The camera is blocked. Allow it for this site in the browser\'s settings, then try again.';
    case 'NotFoundError':
    case 'OverconstrainedError': return 'This device has no camera. Use “Can\'t scan?” below.';
    case 'NotReadableError': return 'Another app is using the camera. Close that app, then try again.';
    case 'InsecureContextError': return 'The browser only allows the camera on secure (https://) pages. Use “Can\'t scan?” below.';
    default: return `The camera didn't start (${err?.message || err}).`;
  }
}

// The lower half of the screen: the camera, or why there is none and what to do about it.
function showCamera(problem = null) {
  $('camera-wrap').hidden = !useCamera || !!problem;
  $('camera-off').hidden = !$('camera-wrap').hidden;
  $('camera-off-text').textContent = problem ?? (canUseCamera() ? 'Or scan their code with this phone.' : 'The browser only allows the camera on secure (https://) pages.');
  $('use-camera').textContent = problem ? 'Try again' : 'Turn on the camera';
  $('use-camera').hidden = !canUseCamera();
}

// ---------- a code, and the camera ----------

const ASKING_MS = 700;   // a camera that takes longer than this is waiting for permission

async function startCamera() {
  scanner ??= new Scanner($('camera'), { onCode: bytes => acceptCode(bytes), facing: settings.camera });
  if (scanner.running) return;
  showCamera();
  const asking = setTimeout(() => setStatus('Allow the camera, so this phone can read the other one\'s code'), ASKING_MS);
  try {
    await scanner.start();
    updateCameraSwitch();
    p.lookAgain();               // some browsers show where this device is only while the camera is on
  } catch (err) {
    console.warn('Camera unavailable:', err.name, err.message);
    showCamera(cameraProblem(err));
  } finally {
    clearTimeout(asking);
  }
}

// The switch button only makes sense with two or more cameras (device labels and the full list
// are available once camera permission has been granted).
async function updateCameraSwitch() {
  try {
    const cameras = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'videoinput');
    $('switch-camera').hidden = cameras.length < 2;
  } catch { /* keep the button */ }
}
navigator.mediaDevices?.addEventListener?.('devicechange', updateCameraSwitch);

function turnOnCamera() {
  useCamera = p.scanning = true;
  startCamera().then(showPhase);
}
$('use-camera').addEventListener('click', turnOnCamera);
/** Somebody has to scan now, if this device can. */
const scanNow = () => { if (!useCamera && !screens.depth && canUseCamera()) turnOnCamera(); };

// What to say about the next code, as [text, tone].
let nextNote = null, lastNote = [''];
/** Change something that the code on screen depends on, so that there's a new one. `note`: what to say about it. */
function renewCode(note, change = () => p.renew()) {
  if (!['off', 'full', 'unable'].includes(p.state)) nextNote = [note, p.connected ? 'info' : 'warn'];
  change();
}

p.on('preparing', ({ tries, back }) => {
  if (!p.connected) {
    pwa.applyUpdate();
    if (usedCamera !== null) [useCamera, usedCamera] = [usedCamera, null];
  }
  if (!tries) lastNote = nextNote ?? (back ? [`Trying to reach the ${back} again…`, 'info'] : ['']);
  nextNote = null;
  linkSent = false;
  p.scanning = useCamera;
  showView();
  $('qr-card').dataset.state = 'empty';
  $('view-pair').toggleAttribute('data-visit', p.visiting);
  showCamera();
  const [note, tone = 'warn'] = lastNote;
  if (waitsHere() && !note) showPhase();
  else setStatus(note || (p.connected ? 'Connected' : useCamera ? 'Starting the camera…' : 'Preparing your code…'), note ? tone : p.connected ? 'ok' : 'info', note ? 6000 : 0);
});
p.on('resting', () => scanner?.stop());

p.on('code', code => {
  // Offers are links, so a phone without the app open can start from its ordinary camera. Answers
  // are only ever read by the app, so they stay as raw bytes, which are smaller.
  const { kind, bytes, text, link } = code, { version, modules } = drawCode($('qr'), code);
  $('qr-card').dataset.state = 'ready';
  $('qr-card').dataset.kind = kind;
  $('qr').setAttribute('aria-label', kind === 'offer' ? 'Your pairing code' : 'Your answer code');
  $('my-code-text').value = text;
  $('code-info').textContent = `Showing ${kind}: ${bytes.length} bytes${link ? ' as a link' : ''}, QR version ${version} (${modules}×${modules} modules)`;
  console.log(`Showing ${kind} code: ${bytes.length} bytes, QR v${version}`);
});

p.on('phase', ({ phase, hub, quick, name }) => {
  if (phase === 'answered' && hub) setStatus('That is a hub. Connecting…', 'info', HUB_MS);   // then showPhase()
  else if (phase === 'answered' && quick) setStatus(`Got it. Connecting${name ? ` to ${name}` : ''}…`, 'info', p.patience);   // likewise
  else showPhase();
});
p.on('scanned', () => {
  scanNow();
  showPhase();
});
p.on('news', news => {
  const { text, tone, ms } = say.news(news), { kind } = news;
  // A link's code is used up, or no good. So the next one is scanned here.
  if (kind === 'unused') turnOnCamera();
  else if (kind === 'retry' && news.both) useCamera ||= !screens.depth;
  else if (kind === 'retry' || (kind === 'old' && news.sure)) scanNow();
  // The last one that was connected: there's a new code in a moment.
  if (['refused', 'other-app'].includes(kind) && p.links.length < 2) nextNote = [text, tone];
  else setStatus(text, tone, ms);
});

$('again').addEventListener('click', () => {
  p.reconnect();
  setStatus('Looking for it…', 'info', 4000);
});
$('stop-waiting').addEventListener('click', () => { useCamera = true; p.renew(); });

// The app was already open in this tab when a link brought another code.
p.on('opened', () => {
  useCamera = false;
  scanner?.stop();
  screens.reset();
});
// Someone has tapped a link again, to get back here, say.
p.on('elsewhere', () => {
  elsewhere = true;
  $('done-title').textContent = 'It\'s open already';
  $('done-text').textContent = 'You opened this link before, and it goes on in that tab. You can close this one.';
  $('view-done').hidden = false;
  showView();
  window.close();                // which browsers rarely allow
});
$('stay-here').addEventListener('click', () => {
  elsewhere = false;
  $('view-done').hidden = true;
  p.resume();
});

function showView() {
  const other = !testing && screens.depth > 0, pair = !testing && !other && !elsewhere;
  $('view-report').hidden = !testing;
  $('view-screen').hidden = !other;
  $('view-gate').hidden = !pair || !first;
  $('view-pair').hidden = !pair || !!first;
  $('view-pair').toggleAttribute('data-connected', p.connected);
  $('view-pair').toggleAttribute('data-door', !!waitsHere() && !p.devices.length);
  $('view-pair').toggleAttribute('data-no-code', ['off', 'full'].includes(p.state));
  $('view-pair').toggleAttribute('data-unable', p.state === 'unable');
  $('details').hidden = !p.connected;
  p.onScreen = !screens.depth && !first;
}

async function acceptCode(scanned) {
  if (isFrame(scanned)) return readReport(scanned);
  if (!p.phase || $('trouble').open) return 'ignored';
  const viaHost = viaFromScan(scanned);
  if (viaHost) {
    if (viaHost !== via) showVia(viaHost);
    return 'via';
  }
  return p.scan(scanned);
}

function showNearby() {
  const hubs = p.nearby;
  $('nearby').hidden = !hubs.length;
  fill($('nearby'), hubs.map(hub => row({
    image: 'hub', name: hub.name, about: hub.found === 'guest' ? 'Nearby. Tap to join as a guest' : 'Nearby. Tap to ask to be let in', 'data-key': hub.id, onclick: () => p.join(hub),
  })));
}

// ---------- when both codes were scanned and it still didn't connect ----------

let troubleShown = null;

p.on('trouble', trouble => {
  if (!trouble) return $('trouble').close();
  if (screens.depth && !trouble.early) return trouble.again();       // they have gone on to something else
  troubleShown = trouble;
  const { title, text, steps, allow } = say.trouble(trouble);
  $('trouble-title').textContent = title;
  $('trouble-text').textContent = text;
  const step = textContent => Object.assign(document.createElement('li'), { textContent }), relay = relayFor(settings, trouble.kind === 'outside'), ours = !!settings.relay;
  $('trouble-steps').replaceChildren(...steps.filter(text => !relay || text !== RELAY).map(step));
  // That should have helped. So what about it?
  if (relay && !trouble.early) {
    tryRelay(relay).catch(() => ({ ok: false })).then(result => {
      console.log('Relay:', JSON.stringify(result));
      if (troubleShown !== trouble) return;
      const its = ours ? 'Your relay' : 'The relay';
      $('trouble-steps').append(step(result.ok ? `${its} works, so try once more with a new code.` : `${its} didn't help. ${relayInWords(result, relay, ours)}`));
      if (!result.ok && !ours) $('trouble-steps').append(step(RELAY));
    });
  }
  $('trouble-allow').hidden = !allow;
  $('trouble-allow').textContent = allow ?? '';
  $('trouble-again').textContent = trouble.early ? 'Not now' : 'Try again';
  $('trouble-again').classList.toggle('secondary', !!allow);
  $('trouble-test').hidden = !!trouble.early;
  if (!$('trouble').open) $('trouble').showModal();
});
$('trouble-allow').addEventListener('click', async () => {
  if (troubleShown.kind === 'camera') { useCamera = true; return troubleShown.again(); }
  $('trouble-allow').disabled = true;
  await troubleShown.allow();
  $('trouble-allow').disabled = false;
});
$('trouble-again').addEventListener('click', () => $('trouble').close());
$('trouble').addEventListener('close', () => troubleShown?.again());
$('trouble-test').addEventListener('click', () => openReport());

// ---------- who gets in ----------

/** Someone who is waiting to be let in here, if anyone is. */
const waitsHere = () => p.links.find(l => l.door?.asks) ?? null;

const door = mountDoor($('door')), TRIES = 3;
function askAbout(d) {
  door.ask({ key: d.key, ...say.door(d), onNumber: d.canShow && (text => d.enter(text)), onNo: () => d.refuse() });
}
p.on('door', d => {
  const { key, name, hub } = d;
  if (!d.asks) {
    door.done(key);
    return notices.clear(k => k === key);
  }
  if (d.tries < TRIES) door.wrong(key, say.wrong(d));
  else if (hub && screens.depth) notices.show({ key, image: 'hub', name: `${name} wants to join ${hub.name}`, text: 'Tap to let it in', onOpen: () => askAbout(d) });
  else askAbout(d);
});

// ---------- connected ----------

/** Returns to how many it went out. To none if it's too much for one message. */
const send = (msg, links, how = 'send') => {
  try { return p[how](msg, links); } catch (err) { console.warn(`Not sent, ${msg?.type}:`, err.message); return 0; }
};

// Using each other's camera and so on. Whoever holds the phone is asked first.
// Sound and picture go the same way as the rest.
const media = link => ({ iceServers: p.serversFor(link), addresses: link.session?.addresses ?? [], prepare: letIn });
const lending = mountLending({ bar: $('lending'), sheet: $('lend'), here: p.name });
const uses = new Uses({
  send: (msg, link) => send(msg, link, 'sendEarly') > 0,         // a report may go out before there's a private connection
  confirm: lending.confirm,
  drivers: makeDrivers(ourParts, { reader: qrReader, test: tell => reportFor(tell) }),
  media,
});
uses.addEventListener('change', () => lending.show(uses, id => uses.distrust(id)));

// The devices that are here, one by one and together, and what to do with them. These stay as they are when somebody
// goes and comes back.
const rooms = new Rooms({ links: () => p.devices, me: () => p.id, send, media });
const screens = mountScreens({ view: $('view-screen'), onChange: onScreen });
const notices = mountNotices($('notices'));
mountDevices({ list: $('devices'), rooms, open: room => visit(room), shut: () => p.pending, look: link => openGate(link) });
let here = null;         // the room that is open

rooms.addEventListener('news', ({ detail: { room, app, link, text, at } }) => {
  showWaiting();
  const key = `${room.id} ${app}`;
  if (!link) notices.clear(k => k === key);
  else if (text && screens.depth && !testing) notices.show({ key, image: app, name: room.kind === 'one' ? link.name : room.kind === 'all' ? `${link.name} to everyone` : `${link.name} to ${room.title}`, text, onOpen: () => visit(room, app, at) });
});
for (const [type, what] of [['join', 'catchUp'], ['left', 'left'], ['moved', 'moved']]) {
  rooms.addEventListener(type, ({ detail: { room, link } }) => { for (const app of Object.values(APPS)) app[what]?.(room, link); });
}
mountCalls({ bar: $('calling'), sheet: $('ringing'), busy: () => testing, visit: room => visit(room, 'call'), freeCamera: () => scanner?.stop(), onChange: () => showExposed() });
uses.addEventListener('change', () => showExposed());

// ---------- no private connection ----------

const exposed = mountExposed({ bar: $('exposed'), onOpen: link => openGate(link) });
/** What goes on here, or behind this screen, over a connection that isn't private? */
function showExposed() {
  const all = p.devices, now = [...(here ? here.links : all), ...(inCall()?.links ?? []), ...uses.lent.map(u => u.link)].map(l => l.id);
  const links = testing ? [] : all.filter(l => l.direct === false && now.includes(l.id));
  exposed.show(links, links.length === all.length);
}

const lookAt = link => (weWait(link) ? doorView({ link, onDisconnect: () => p.disconnect(link) }) : gateView({ link, onReport: () => openReport(), onDisconnect: () => p.disconnect(link) }));
const sameView = (view, link) => view?.link === link && view.kind === (weWait(link) ? 'door' : 'gate');
// As long as nobody else is here, it's what the first screen is about. Otherwise it's a screen of its own.
let first = null, behind = null;
function showGate() {
  const shut = p.pending, link = shut.length === 1 && !p.devices.length && !shut[0].door?.asks ? shut[0] : null;
  if (link ? !sameView(first, link) : first) {
    first = link && lookAt(link);
    $('view-gate').replaceChildren(...(first ? [first.node] : []));
  }
  first?.draw();
  behind?.draw();
}
function openGate(link) {
  if (behind?.link === link || !p.links.includes(link)) return;
  if (link.door?.asks) return askAbout(link.door);
  const view = lookAt(link), { open } = link;
  const screen = screens.open({ name: 'gate', title: link.name, node: view.node, onClose() { behind = null; } });
  behind = { link, draw() {
    view.draw();
    // What it was about is settled.
    if ((view.kind === 'gate' && link.direct) || (!open && link.open) || !p.links.includes(link) || !sameView(view, link)) { behind = null; screen.close(); }
  } };
}
// Once for each, and not before it has said its name.
function tellOfGate(link) {
  if (link.direct !== false || link.open || link.told || !link.hello || !screens.depth || testing) return;
  link.told = true;
  notices.show({ key: `gate ${link.id}`, image: 'relay', name: link.name, text: 'There\'s no private connection to it yet', onOpen: () => openGate(link) });
}
p.on('way', tellOfGate);
p.on('direct', link => {
  note(rooms.with(link), 'Connected directly now, so this is private');
  rooms.tell('moved', link);
  exposed.relief(link);
  showExposed();
});

// ---------- who is here ----------

p.on('connected', link => {
  if (usedCamera === null) {
    usedCamera = useCamera;
    useCamera = false;
    scanner?.stop();
  }
  if (!link.via) $('no-camera').close();
  setTimeout(refreshDetails, 500);
});

p.on('hello', link => {
  // Nothing that others say can be relied on.
  Object.assign(link, { has: cleanParts(link.about.has), apps: cleanApps(link.about.apps) });
  const room = rooms.with(link);
  if (link.via) chat.note(room, `Added by ${link.via.name}`);
  if (link.version !== VERSION && link.version !== 'dev' && VERSION !== 'dev') chat.note(room, `${link.name} runs pair2peer ${link.version}; this one runs ${VERSION}.`);
  greet(link);
  tellOfGate(link);
});

// The app may use this one from now on.
p.on('device', link => {
  if (link.direct && !link.again) celebrateConnection();
  note(rooms.with(link), link.direct ? link.wasKnown ? 'Connected again' : 'Connected' : 'Connected through a relay, which isn\'t private');
  console.log(`${link.name}: ${link.direct ? 'connected directly' : 'through a relay, as someone wants it that way on both'}`);
  rooms.joined(link);
  relaySettings.draw();                  // it may be offered to this one
  greet(link);
});

function greet(link) {
  if (link.hello && link.open && !screens.depth && !testing) setStatus(`${link.name} is connected. Tap it to see what you can do together.`, link.direct ? 'ok' : 'info', 8000);
}

// Not any more: there is only a relay now. Or on one of the two, someone doesn't want to use that any longer.
p.on('left', ({ device: link, still }) => {
  if (!still) return;                    // see below
  uses.drop(link.id);
  rooms.tell('left', link);
  note(rooms.with(link), 'No private connection any more');
  if (here?.kind === 'one' && here.id === link.id) screens.reset();
});

p.on('gone', ({ device: link, reason, bye, back, ours, again }) => {
  uses.drop(link.id);                    // whatever went over that connection
  rooms.tell('left', link);
  relaySettings.draw();
  if (again) return;
  if (ours && p.links.includes(link)) return void screens.reset();       // we've said goodbye to everyone
  note(rooms.with(link), 'Disconnected');
  // If they left on purpose there's nothing more to do with it. Otherwise it goes on once they are back.
  if ((bye && here?.id === link.id) || ours) screens.reset();
  if (p.connected) {
    note(rooms.all, `${link.name} left`);
    if (!ours) setStatus(`${link.name} left.`, 'info', 5000);
  } else if (!ours) nextNote = [`Disconnected: ${reason}. ${back ? 'It connects by itself when it\'s back.' : 'Scan again to reconnect.'}`, 'warn'];
});

p.on('remembered', ({ device: link, first }) => {
  if (first) chat.note(rooms.with(link), `From now on this one and ${link.name} connect by themselves on this Wi-Fi.`);
  showPeers();
});

p.on('message', ({ device: link, data: msg }) => {
  if (msg?.type === 'relay') return onRelay(link, msg.relay);
  if (msg?.type === 'has-relay') { link.relay = true; return relaySettings.draw(); }
  if (typeof msg?.type !== 'string' || uses.receive(link, msg)) return;
  const room = rooms.receive(link, msg);
  if (msg.type === 'room' || (room && Object.values(APPS).some(app => app.receive?.(room, link, msg)))) return;
  console.log('Ignoring message of type', msg.type);
});

// Who is here, or what we know of them, or how it stands with the next one.
p.on('change', () => {
  rooms.changed();
  showLinkState();
  showNearby();
  showGate();
  showExposed();
  showView();
  showPhase();
});

/** Open this room, and maybe an app in it, and something in that. */
async function visit(room, app = null, at = null) {
  await screens.reset();
  if (!room.links.length) return;
  here = room;
  const view = openRoom({ room, screens, tools: { screens, uses, here: p.name }, onDisconnect: links => p.disconnect(links), onClose() { here = null; } });
  if (app) view.start(app, at);
}

// Another screen is up. The camera is only for the first one, and only until someone has moved on.
function onScreen() {
  if (screens.depth) {
    if (p.connected) useCamera = false;
    scanner?.stop();
  } else {
    showCamera();
    notices.clear();
    if (!p.connected && useCamera && p.phase) turnOnCamera();
  }
  showView();
  showLinkState();
  showWaiting();
  showExposed();
}

function showWaiting() {
  screens.waiting(rooms.list.some(room => room.anyUnread && !(room === here && screens.depth === 1)));
}

function showLinkState() {
  const waiting = here?.links.filter(l => l.session?.phase === 'interrupted').map(l => l.name) ?? [], gone = here?.missing ?? [];
  const shut = p.pending.map(l => l.name).filter(name => gone.includes(name));
  const the = names => listed(names.map(name => `the ${name}`));
  $('link-status').hidden = !waiting.length && !gone.length && !(here && !here.links.length);
  $('link-status').textContent = waiting.length ? `Trying to reach ${the(waiting)} again…`
    : shut.length ? `No private connection to ${the(shut)}. This goes on as soon as there is one.`
    : gone.length ? `No connection to ${the(gone)} any more. This goes on as soon as ${gone.length > 1 ? 'they are' : 'it is'} back.` : 'Nobody else is here any more.';
}

// Tell both people it worked, even though neither can see their own screen right now.
let flashTimer = null;
function celebrateConnection() {
  const flash = $('connect-flash');
  flash.dataset.count = String(Number(flash.dataset.count || 0) + 1);
  flash.hidden = false;   // un-hiding restarts the CSS animation
  clearTimeout(flashTimer);
  flashTimer = setTimeout(() => { flash.hidden = true; }, 1200);
  // Haptics where the browser allows them: Android Chrome, after the person has touched the page.
  // (iOS has no Vibration API.)
  if (navigator.userActivation?.hasBeenActive) navigator.vibrate?.([40, 60, 40]);
}

const note = (room, text) => chat.note(room, `${text} at ${new Date().toLocaleTimeString()}`);

async function refreshDetails() {
  const [link] = p.links;
  if (!link?.pc) return;
  const d = await collectDiagnostics(link.pc);
  if (link !== p.links[0]) return;
  const rows = [
    ['Path', d.path],
    ['Round trip', d.rttMs != null ? `${d.rttMs} ms` : 'measuring…'],
    ['This device', formatEndpoint(d.local)],
    ['Other device', formatEndpoint(d.remote)],
    ['Encryption', [d.dtls?.version, d.dtls?.cipher].filter(Boolean).join(', ') || 'DTLS'],
    ['Servers it asked', [...new Set(link.pc.getConfiguration().iceServers.flatMap(s => s.urls).map(url => /^\w+:([^:?]+)/.exec(url)?.[1]))].join(', ') || 'none'],
    ['Letters go through', p.letters.map(url => new URL(url).hostname).join(', ') || 'nobody'],
    ['Their fingerprint', `${bytesToFp(link.fp).slice(0, 23)}…`],
    ['Their app version', link.version || 'unknown'],
    ...(link.can.length ? [['They can', link.can.join(', ')]] : []),
  ];
  $('diagnostics').replaceChildren(...rows.flatMap(([k, v]) => {
    const dt = document.createElement('dt');
    const dd = document.createElement('dd');
    dt.textContent = k;
    dd.textContent = v;
    return [dt, dd];
  }));
}

// ---------- controls ----------

$('switch-camera').addEventListener('click', async () => {
  if (!scanner?.running) return;
  try {
    settings.camera = await scanner.switchCamera();
    saveSettings(settings);
  } catch (err) {
    setStatus(cameraProblem(err), 'warn', 6000);
    await scanner.start().catch(() => {});
  }
});

// ---------- sheets ----------

$('open-settings').addEventListener('click', () => $('settings').showModal());
// One tap, and one link: it works wherever they are, and also if this page has been closed and opened again meanwhile
// (pairing/invitations.js). It takes the internet, though.
$('cant-scan').addEventListener('click', async () => {
  const invitation = p.invite({ base: location.origin + location.pathname });
  if (!invitation) return swapCodes();
  const [sent, text] = await sendLink(invitation.link);
  if (!sent) invitation.cancel();
  else linkSent = true;
  if (text) setStatus(text, sent ? 'info' : 'warn', 5000);
  else showPhase();
});
/** Resolves to whether someone may get it now, and what to say about that. */
async function sendLink(url) {
  try {
    if (navigator.share) return await navigator.share({ title: 'Connect with me', url }).then(() => [true, null]);
    await navigator.clipboard.writeText(url);
    return [true, 'Link copied. Send it to them. It connects as soon as they open it'];
  } catch (err) {
    return [false, err.name === 'AbortError' ? null : `The link couldn't be shared (${err.message || err.name}).`];
  }
}
function swapCodes() {
  $('paste-status').hidden = true;
  $('no-link-text').textContent = !settings.internet ? 'A link needs the internet, and that is switched off in Settings.' : isSecureContext ? 'This device isn\'t online, and a link needs that.' : 'Links work only on secure (https://) pages.';
  $('no-camera').showModal();
}
for (const id of ['settings', 'no-camera']) {
  $(id).addEventListener('click', e => { if (e.target === $(id)) $(id).close(); });   // a tap beside it
}

$('copy-code').addEventListener('click', async () => {
  const text = $('my-code-text').value;
  try {
    await navigator.clipboard.writeText(text);
    $('copy-code').textContent = 'Copied';
    setTimeout(() => { $('copy-code').textContent = 'Copy'; }, 1500);
  } catch {
    $('my-code-text').select();
  }
});

$('paste-form').addEventListener('submit', async event => {
  event.preventDefault();
  const input = $('their-code-text');
  let bytes;
  try {
    bytes = textToCode(input.value);
  } catch {
    setStatus("That text isn't a pair2peer code.", 'warn', 3000);
    return;
  }
  const result = await acceptCode(bytes);
  if (['answered', 'connecting'].includes(result)) input.value = '';
  if (result === 'answered') setStatus('Got their code. Send them your new code (it changed) and they paste it.', 'info', 15000);
  else if (result === 'own-code') setStatus("That's your own code. Paste the code from the other device.", 'warn', 4000);
  else if (result === 'duplicate') setStatus('You already used that code.', 'info', 3000);
});

$('refresh-details').addEventListener('click', refreshDetails);
$('details').addEventListener('toggle', () => { if ($('details').open) refreshDetails(); });

// That's about who gets in, not about how to connect. So the code on screen stays as it is.
$('check-new').checked = settings.policy === 'careful';
$('check-new').addEventListener('change', () => {
  p.policy = settings.policy = $('check-new').checked ? 'careful' : 'home';
  saveSettings(settings);
});

$('internet').checked = settings.internet;
$('internet').addEventListener('change', () => {
  settings.internet = $('internet').checked;
  saveSettings(settings);
  renewCode(settings.internet ? 'Here is a new code that works on any network.' : 'Here is a new code. It works on the same Wi-Fi only.', () => { p.internet = settings.internet; });
});

const relaySettings = mountRelay({
  root: $('relay'),
  common: COMMON_RELAY && hostOf(COMMON_RELAY),
  get: () => cleanRelay(settings.relay),
  set(relay) {
    settings.relay = relay;
    saveSettings(settings);
    renewCode(relay ? 'Here is a new code that others can reach through the relay.' : 'Here is a new code without the relay.', () => { p.relay = relay; });
  },
  others: () => p.devices.filter(l => l.relay === false),
  give: links => send({ type: 'relay', relay: cleanRelay(settings.relay) }, links),
});

// A device we're connected to offers its relay. It's theirs to give, and ours to take.
async function onRelay(link, offered) {
  const relay = cleanRelay(offered);
  if (!relay || settings.relay || !await askForRelay({ sheet: $('gift'), link, relay })) return;
  p.relay = settings.relay = relay;
  saveSettings(settings);
  relaySettings.draw();
  send({ type: 'has-relay' }, [link]);
}

// ---------- remembered devices ----------

function showPeers() {
  const peers = p.known;
  $('remember').checked = settings.remember;
  $('forget-all').hidden = !peers.length;
  $('peers').replaceChildren(...peers.map(peer => {
    const li = document.createElement('li');
    const text = document.createElement('span');
    text.textContent = `${peer.name} · ${bytesToFp(peer.fp).slice(0, 5)} · last seen ${new Date(peer.lastSeen).toLocaleDateString()}`;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'secondary';
    button.textContent = 'Forget';
    button.addEventListener('click', async () => { await p.forget(peer.id); showPeers(); });
    li.append(text, button);
    return li;
  }));
}

// A new identity also means devices that remember us no longer recognise us.
async function newIdentity(note) {
  if (!p.connected) nextNote = [note];
  await p.forgetAll({ remember: settings.remember });
  showPeers();
  if (p.connected) setStatus('This applies once nobody is connected any more.', 'info', 6000);
}
$('forget-all').addEventListener('click', () => newIdentity('Everything is forgotten, so here is a new code.'));
$('remember').addEventListener('change', () => {
  settings.remember = $('remember').checked;
  saveSettings(settings);
  newIdentity(settings.remember ? 'New devices will be remembered. Here is a new code.' : 'Nothing is remembered now. Here is a new code.');
});

// ---------- experiments ----------

function showFlags() {
  const on = describeFlags(flags);
  $('flags-badge').hidden = !on;
  $('flags-badge').textContent = on ? `Experiments on: ${on}` : '';
}

$('experiment-list').replaceChildren(...Object.entries(EXPERIMENTS).map(([name, { label, about }]) => {
  const wrap = document.createElement('div');
  wrap.className = 'experiment';
  wrap.innerHTML = '<label class="toggle"><input type="checkbox"><span></span></label><p class="fine"></p>';
  const box = wrap.querySelector('input');
  box.checked = flags.has(name);
  box.dataset.flag = name;
  wrap.querySelector('span').textContent = label;
  wrap.querySelector('p').textContent = about;
  box.addEventListener('change', () => {
    if (box.checked) flags.add(name); else flags.delete(name);
    saveFlags(flags);
    showFlags();
    renewCode('Experiment setting changed, so here is a new code.', () => { p.names = flags.has('names'); });
  });
  return wrap;
}));
showFlags();
$('experiments').hidden = !Object.keys(EXPERIMENTS).length;

// ---------- the report (Settings, or ?test) ----------

const LOG_TITLE = '\n\nWhat happened before the test\n';
// `own`: about this phone. `text`: that and what the others sent.
const report = { done: false, own: '', text: '' };
let others = null;       // whom we've asked for their reports, see apps/reports.js
let making = null;       // the test that's running, or was the last one: a promise of `own`, or of null if someone left it
const reportStatus = (text, tone = 'info') => { $('report-status').textContent = text; $('report-status').dataset.tone = tone; };
// What there is so far, ready to copy at any time: a check that never ends must not keep the rest from you.
const showReport = text => {
  report.own = `${text}${waysInWords(p.links)}${report.done ? '' : '\n\n(The test was still running.)'}${before ? `${LOG_TITLE}${before}` : ''}`;
  showReports();
};
const showReports = () => {
  report.text = report.own + (others?.text ?? '') + (seenReport ? reportOf(seenReport.name, seenReport.text) : '');
  $('report-text').textContent = report.text;
};

// What happened before the test is what someone wants to know about, so it goes in too.
let before = '';
/** Where the last device was that we couldn't reach. */
const missed = () => { try { return JSON.parse([...before.matchAll(/ Why it failed: (\{.*\})$/gm)].at(-1)[1]).theirs; } catch { return []; } };

// `alone`: another phone wants this report, so there's no need to ask anyone for theirs.
function openReport({ alone = false } = {}) {
  before = logAsText();
  testing = true;
  others?.stop();
  others = null;
  for (const id of ['settings', 'trouble', 'no-camera']) $(id).close();
  p.pause();             // it would get in the way of the test
  showView();
  making = startReport().catch(err => {
    console.error('Report failed:', err);
    clearInterval(reportTimer);
    $('report-wait').hidden = true;
    reportStatus(`The test stopped: ${err?.message || err}`, 'error');
    $('report-again').disabled = false;
    return null;
  });
  if (!alone && p.connected) others = askForReports({ uses, links: () => p.links.filter(l => !l.hub), list: $('report-others'), onChange() { showReports(); if (report.done) tellDone(); } });
  return making;
}

// ---------- a report from the screen of one phone to the camera of another, for when they can't connect ----------

const CODE_MS = 350;             // for each code. The camera there looks 3 to 6 times a second, and gets another chance soon
const LOG_LINES = 150;           // the last ones will do
let frameReader = new FrameReader(), seenReport = null;

async function showAsCodes() {
  const [checks, log = ''] = report.own.split(LOG_TITLE), lines = log.split('\n');
  const frames = report.frames = await toFrames(`${checks}${log && LOG_TITLE}${lines.length > LOG_LINES ? '(The older part is left out.)\n' : ''}${lines.slice(-LOG_LINES).join('\n')}`);
  $('report-codes-of').textContent = frames.length;
  $('report-codes').showModal();
  for (let i = 0; $('report-codes').open; i++) {
    drawCode($('report-code'), frames[i % frames.length]);
    await new Promise(r => setTimeout(r, CODE_MS));
  }
}

// The camera is on a report. Once all of it is here, this phone tests itself and adds it to its own.
async function readReport(frame) {
  const { got, of, text } = await frameReader.add(frame);
  if (text === null) setStatus(`Reading the other phone's report: ${got} of ${of}. Keep the camera on it`, 'ok', 3000);
  else {
    navigator.vibrate?.(60);
    seenReport = { name: text.split('\n')[2]?.slice(0, 80) || 'The other phone', text };
    openReport();
  }
  return 'report';
}

// Another phone wants our report, and someone here has allowed it. They see the test, and then what was there before.
let toldSteps = null;
async function reportFor(tell) {
  if (testing) return report.done ? report.own : making;
  toldSteps = tell;
  const own = await openReport({ alone: true });
  toldSteps = null;
  if (own !== null) closeReport();
  return own;
}

function closeReport() {
  if (testMode) return void location.assign('./');
  reportRun++;
  others?.stop();
  others = seenReport = null;
  clearInterval(reportTimer);
  testing = false;
  p.resume();
}

// A check that takes a while looks like one that hangs, so say when the test moves on.
const SLOW_CHECK_MS = 4000;
let reportRun = 0;       // going back and starting again leaves the old run behind
let reportTimer = null;

function showProgress(step, { done, total, until }) {
  $('report-progress').max = total;
  $('report-progress').value = done;
  if (done < total) reportStatus(`Step ${done + 1} of ${total}: ${step}…`);
  toldSteps?.({ done, total });
  const since = performance.now();
  clearInterval(reportTimer);
  $('report-wait').hidden = true;
  if (done === total) return;
  reportTimer = setInterval(() => {
    const now = performance.now();
    if (now - since < SLOW_CHECK_MS) return;
    $('report-wait').textContent = `Still waiting for an answer. The test moves on by itself within ${Math.max(1, Math.ceil((until - now) / 1000))} s.`;
    $('report-wait').hidden = false;
  }, 1000);
}

async function startReport() {
  const run = ++reportRun;
  report.done = false;
  $('report-progress').value = 0;
  $('report-again').disabled = true;
  $('report-copy').textContent = 'Copy report';
  $('report-share').hidden = !navigator.share;
  showReport('');
  const { runReport } = await import('./debug/report.js');
  const t0 = performance.now();
  reportStatus('Running the checks…');
  const result = await runReport({ flags, missed: missed(), relay: relayFor(settings, true), outside: settings.internet, onProgress: (text, step, progress) => {
    if (run !== reportRun) return;
    showReport(text);
    showProgress(step, progress);
  } });
  if (run !== reportRun) return null;
  report.done = true;
  showReport(result.text);
  const took = ((performance.now() - t0) / 1000).toFixed(1);
  // The next report shows what this one found.
  console.log(`Test done, ${result.failures} failed:`, result.text.split('\n').filter(l => /^ +(no|FAIL) /.test(l)).map(l => l.trim()).join('; ') || 'everything works');
  tellDone = () => reportStatus(others?.waiting ? 'This phone is done. Wait for the other one, or copy what there is.'
    : others?.count ? 'Done. Copy or share it all at once.' : `Done in ${took} s. Copy or share the report.`, result.failures ? 'warn' : 'ok');
  tellDone();
  $('report-again').disabled = false;
  return report.own;
}
let tellDone = () => {};

async function searchHub() {
  const address = $('report-hub-address').value.trim();
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(address)) return reportStatus('Enter the IPv4 address the stand-in hub printed, like 192.168.1.20.', 'warn');
  const { runHubSearch } = await import('./debug/report.js');
  reportStatus(`Searching for the stand-in hub at ${address}…`);
  report.text += `\n${await runHubSearch(address)}`;
  $('report-text').textContent = report.text;
  reportStatus('Done. Copy or share the report.', 'ok');
}
$('report-hub-form').addEventListener('submit', e => { e.preventDefault(); searchHub(); });
$('open-report').addEventListener('click', () => openReport());
$('report-again').addEventListener('click', () => openReport());
$('report-back').addEventListener('click', closeReport);
$('report-show').hidden = !canShowFrames();
$('report-show').addEventListener('click', () => showAsCodes().catch(err => reportStatus(`That didn't work: ${err?.message || err}`, 'error')));
$('report-read').addEventListener('click', () => {
  useCamera = true;
  closeReport();
  setTimeout(() => setStatus('Point this camera at the codes on the other phone', 'info', 15000), 1000);
});

// The clipboard can be refused, or never answer. The older way often still works, and else it's selected to copy by hand.
async function copyReport() {
  try {
    await Promise.race([navigator.clipboard.writeText(report.text), new Promise((_, reject) => setTimeout(() => reject(new Error('no answer')), 1500))]);
    return true;
  } catch (err) {
    console.warn('Clipboard:', err?.message || err);
    getSelection().selectAllChildren($('report-text'));
    return document.execCommand('copy');
  }
}
$('report-copy').addEventListener('click', async () => {
  const copied = await copyReport();
  $('report-copy').textContent = copied ? 'Copied' : 'Selected: copy it';
  setTimeout(() => { $('report-copy').textContent = 'Copy report'; }, 3000);
});
$('report-share').addEventListener('click', () => navigator.share({ title: 'pair2peer report', text: report.text }).catch(() => {}));

// ---------- debug ----------

const logView = $('log');
function appendLog(entry) {
  const line = document.createElement('div');
  line.className = entry.level;
  line.textContent = formatEntry(entry);
  logView.append(line);
  while (logView.childElementCount > 500) logView.firstElementChild.remove();
}
$('debug').addEventListener('toggle', () => {
  logView.replaceChildren();
  if ($('debug').open) logEntries().forEach(appendLog);
});
onLogEntry(entry => { if ($('debug').open) appendLog(entry); });

$('copy-log').addEventListener('click', async () => {
  const button = $('copy-log');
  const say = text => {
    button.textContent = text;
    setTimeout(() => { button.textContent = 'Copy log'; }, 1500);
  };
  if (!navigator.clipboard?.writeText) return say('Not available');
  try {
    await navigator.clipboard.writeText(logAsText());
    say('Copied');
  } catch {
    say('Copy failed');
  }
});
$('clear-log').addEventListener('click', () => { clearLog(); logView.replaceChildren(); });

$('run-selftest').addEventListener('click', async () => {
  const button = $('run-selftest');
  button.disabled = true;
  button.textContent = 'Testing…';
  const { ok, results } = await runSelfTest({ iceServers: iceServersFor(settings) });
  $('selftest-results').replaceChildren(...results.map(r => {
    const li = document.createElement('li');
    // An optional check that fails isn't an error: this device is just not recognised after one scan.
    li.className = r.ok ? 'pass' : (r.optional ? 'na' : 'fail');
    li.textContent = `${r.name}: ${r.detail}`;
    return li;
  }));
  const extra = results.filter(r => r.optional);
  const extraNote = extra.length ? `; recognising devices ${extra.every(r => r.ok) ? 'works' : 'unavailable'}` : '';
  console.log(`Self-test ${ok ? 'passed' : 'FAILED'}${extraNote} (${navigator.userAgent}):`, results);
  button.disabled = false;
  button.textContent = 'Run self-test';
});

// Tools for when something is wrong stay out of the way: the version at the bottom shows them.
$('version').addEventListener('click', () => { $('debug').hidden = !$('debug').hidden; });
if (params.has('debug')) { $('debug').hidden = false; $('debug').open = true; $('settings').showModal(); }

// ---------- page lifecycle ----------

const built = BUILD_DATE ? ` · built ${new Date(BUILD_DATE).toISOString().slice(0, 10)}` : '';
$('version').textContent = `pair2peer ${VERSION} · ${COMMIT}${built}`;
console.log(`pair2peer ${VERSION} (${COMMIT})${built}`);
aboutDevice().then(device => console.log('Running on', describeDevice(device)));

// What an update would interrupt. Reports and open sheets count too: someone is reading or typing there.
const busy = () => p.busy || testing || !!document.querySelector('dialog[open]');
const pwa = DEV ? { applyUpdate() {} } : registerServiceWorker({
  isBusy: busy,
  onUpdateWaiting: () => { $('update-banner').hidden = false; },
});

// Keep the screen on while the app is in front: phones held up to each other shouldn't dim.
let wakeLock = null;
async function keepAwake() {
  if (wakeLock && !wakeLock.released) return;
  try {
    const lock = await navigator.wakeLock?.request('screen');
    if (!lock) return;
    wakeLock = lock;
    lock.addEventListener('release', () => { if (wakeLock === lock) wakeLock = null; });
  } catch {
    wakeLock = null;
  }
}

// (Back from where browsers keep pages: that's like opening the app.)
window.addEventListener('pageshow', e => { if (e.persisted && !testing) screens.reset(); });

document.addEventListener('visibilitychange', () => {
  uses.setAway(document.hidden);
  if (document.visibilityState === 'visible') {
    keepAwake();
    if (p.phase && useCamera && !screens.depth) startCamera().then(showPhase);
  } else if (p.phase) scanner?.stop();   // the OS would cut the camera off anyway; restart cleanly on return
});

// A small API for debugging from the console, and for the end-to-end tests.
window.pair2peer = {
  version: VERSION,
  /** Of the code on screen. */
  get phase() { return p.phase; },
  /** Who scanned whom, on our first link or else the code on screen. */
  get role() { return (p.links[0]?.session ?? p.session)?.role ?? null; },
  get connected() { return p.connected; },
  get members() { return p.links.map(l => ({ name: l.name, fp: bytesToFp(l.fp), hub: l.hub, can: l.can, has: l.has, via: l.via?.name ?? null, relayed: l.way?.relayed ?? null, open: l.open })); },
  /** Why some of them aren't connected directly, as far as we know. */
  get ways() { return waysInWords(p.links).trim(); },
  get lending() { return uses.lent.map(u => u.part); },
  get code() { return p.session?.code ?? null; },
  get codeText() { return this.code && codeToText(this.code); },
  /** The rooms (rooms/rooms.js), with what has been said and drawn in them. */
  get rooms() { return rooms.list.map(r => ({ id: r.id, kind: r.kind, title: r.title, unread: { ...r.unread }, said: (r.apps.chat?.messages ?? []).map(([, text]) => text), strokes: r.apps.draw?.strokeCount ?? 0, score: r.apps.games?.matches.hockey?.state.score,
    files: [...r.apps.files?.theirs.values() ?? []].flatMap(b => b.items.map(({ about: { name }, size, done, state }) => ({ name, size, done, state }))) })); },
  /** The call we are in, and who else is. */
  get call() {
    const room = inCall(), { active, audio, video, members } = room?.apps.call ?? {};
    return active ? { room: room.title, audio, video, members: [...members.values()].map(m => ({ name: room.nameOf(m.id), audio: m.audio, video: m.video, screen: m.screen, here: !!m.stream })) } : null;
  },
  /** What Distance has measured in the open room: { a, b, far } for any two. */
  get distances() { return here?.apps.distance?.ranger?.all ?? null; },
  get strokeCount() { return this.rooms.reduce((n, r) => n + r.strokes, 0); },
  /** Those that are open behind the first one. */
  get screens() { return screens.names; },
  get iceServers() { return (p.links[0]?.pc ?? p.session?.peerConnection)?.getConfiguration().iceServers ?? null; },
  accept: bytes => acceptCode(Uint8Array.from(bytes)),
  /** To everyone. */
  send: text => (p.devices.length > 1 ? rooms.all : rooms.list[0])?.send({ type: 'chat', text }) ?? false,
  diagnostics: () => (p.connected ? collectDiagnostics(p.links[0].pc) : null),
  selfTest: () => runSelfTest({ iceServers: iceServersFor(settings) }),
  /** Is someone being waited for, whose link opened this page? */
  get waiting() { return p.session?.waiting ?? false; },
  /** The servers out there that letters go through right now (net/mail.js). */
  get mail() { return p.letters; },
  /** To our code, or once we've answered someone, to our reply. */
  get link() { return p.session?.code ? codeToLink(p.group?.hub?.code ?? p.session.code, p.base) : null; },
  get peers() { return p.known.map(({ name, fp }) => ({ name, fp: bytesToFp(fp) })); },
  get wakeLock() { return wakeLock; },
  get flags() { return [...flags]; },
  report,
};

if (testMode) {
  openReport().then(() => {
    const hub = params.get('hub');
    if (hub) { $('report-hub-address').value = hub; $('report-hub').open = true; $('report-hub-form').requestSubmit(); }
  });
} else {
  const offered = params.get('via');
  if (offered !== null) {
    params.delete('via');
    history.replaceState(null, '', location.pathname + (params.size ? `?${params}` : ''));
  }
  showVia(lanBase(offered) && offered !== via ? offered : null);
  keepAwake();
  p.start();
}
