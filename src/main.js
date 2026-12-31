// pair2peer app: wires the pairing session, camera scanner and QR display to the page, and what lies behind it: the
// devices that are connected, and the apps to use with one of them or with several (apps/index.js).

import './app.css';
import { installLogCapture, onLogEntry, logEntries, clearLog, logAsText, formatEntry } from './debug/log.js';
import { VERSION, COMMIT, BUILD_DATE, DEV } from './build-info.js';
import { loadSettings, saveSettings } from './settings.js';
import { EXPERIMENTS, loadFlags, saveFlags, describeFlags } from './flags.js';
import { answerTabs, openElsewhere } from './pairing/tabs.js';
import { HUB_UFRAG } from './pairing/whisper.js';
import { Invitations, isInvitation } from './pairing/invitations.js';
import { PairingSession, canChoose, waitForGathering } from './pairing/session.js';
import { findNearby } from './pairing/nearby.js';
import { placeOf } from './pairing/meet.js';
import { roomToPair, tidyUp } from './pairing/room.js';
import { Identity, deviceName, nameOfModel, canDerive } from './pairing/identity.js';
import { Group, MAX_MEMBERS, cleanName, codeOf, toHex } from './group/group.js';
import { Ways } from './group/ways.js';
import { EVERYONE, believe } from './group/capabilities.js';
import { Gate } from './access/gate.js';
import { decide, policyOf } from './access/policy.js';
import { checkCode } from './pairing/check-code.js';
import { isThis } from './pairing/bytes.js';
import { expectsNames, needsDoor, opensLate, ownCertificate, whoIsThere } from './pairing/knock.js';
import { Scanner } from './qr/scanner.js';
import { qrReader } from './qr/wasm.js';
import { FrameReader, canShowFrames, isFrame, toFrames } from './qr/frames.js';
import { renderQR } from './qr/render.js';
import { codeToText, textToCode } from './codec/text.js';
import { codeToLink, invitationToLink, linkToCode, scanToCode, lanBase, viaFromScan } from './codec/link.js';
import { roomsFor } from './qr/room.js';
import { bytesToFp, decode, encodeInfo } from './codec/sdp-codec-v3.js';
import { MAX_MESSAGE_BYTES, encodeMessage, utf8ByteLength } from './net/protocol.js';
import { collectDiagnostics, formatEndpoint } from './net/diagnostics.js';
import { NO_NETWORK, RELAY, TROUBLE } from './net/advice.js';
import { Mail, canMail } from './net/mail.js';
import { COMMON_RELAY, abroad, cleanRelay, hostOf, iceServersFor, letIn, once, reachable, relayFor, relayInWords, tryRelay, withoutRelay } from './net/relay.js';
import { aboutDevice, askForLocalNetwork, describeDevice, keptOff, localNetworkPermission, needsNearbyDevices } from './net/trouble.js';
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
let identity = testMode ? null : Identity.load({ keep: settings.remember });   // a promise
identity?.then(id => ownCertificate(id.certificate));  // looking at our certificate takes a moment, and our code needs that
let known = null;                                      // the Identity, once loaded

let pairing = false;     // there is a code on screen, or will be in a moment
let session = null;      // its pairing; once it connects it belongs to the group
let scanner = null;
let group = null;        // our links to other devices (group/group.js); often just one
let ways = null;         // whether they are direct (group/ways.js)
let gate = null;         // whether the app may use them (access/gate.js)
const connected = () => !!group?.size;
const openLinks = () => gate?.open ?? [];
const asIs = new Set();  // ids of the devices that someone here wants to use through a relay
const sure = new Set();  // and of those that somebody has just checked. They aren't asked again if they come back
let ourName = deviceName();   // what others call this device
// Letters to and from those who can't reach us, or whom we can't reach (net/mail.js). Nobody out there hears of us if that's off.
const letters = canMail() ? new Mail() : null;
const mail = () => (settings.internet ? letters : null);
let invitations = null;       // links that we've sent (pairing/invitations.js), once we know who we are
// Devices we know connect by themselves (pairing/meet.js), but not those someone has just pressed
// Disconnect for: we leave them alone until asked, or until the app is opened again. An update that
// reloads the page is no reason either.
const LEFT_KEY = 'pair2peer.left';   // sessionStorage: forgotten when the app is closed
const weLeft = new Map();       // id -> name
const leftUs = new Set();       // ids of those who did the same to us
try { for (const [id, name] of JSON.parse(sessionStorage.getItem(LEFT_KEY) ?? '[]')) weLeft.set(id, cleanName(name)); } catch { /* not available */ }
const keepLeft = () => { try { sessionStorage.setItem(LEFT_KEY, JSON.stringify([...weLeft])); } catch { /* this page only */ } };

// A code in the address: a phone's ordinary camera opened this page from the other screen. Take it
// out of the address bar right away, so it doesn't linger in history or get shared by accident.
function takeLinkCode() {
  const code = linkToCode(location.hash);
  if (code) history.replaceState(null, '', location.pathname + location.search);
  return code;
}
let linkCode = testMode ? null : takeLinkCode();
// Someone who waits for the sender of a link may look at something else meanwhile, and phones throw away pages that nobody
// looks at. When they come back, the page is loaded again, and goes on waiting.
const VISIT_KEY = 'pair2peer.visit';   // sessionStorage: for this tab
const keepVisit = code => { try { if (code) sessionStorage.setItem(VISIT_KEY, codeToText(code)); else sessionStorage.removeItem(VISIT_KEY); } catch { /* not available */ } };
if (!linkCode && !testMode) try { linkCode = textToCode(sessionStorage.getItem(VISIT_KEY) ?? ''); } catch { /* there's none */ }
const isHubs = code => { try { return decode(code).ufrag === HUB_UFRAG; } catch { return false; } };
const isLink = code => { try { return isInvitation(decode(code)); } catch { return false; } };

// Someone who came in through a link needs no camera: they show one code and the other phone scans
// it. The camera is asked for only if they want it, or if that attempt fails.
let useCamera = !linkCode;
let usedCamera = useCamera;   // before anyone was connected. Then it's off until someone turns it on

// ---------- where codes link to ----------

// Normally this page's own address. On a computer running `npm run serve`, the page is open at
// localhost, which means nothing to a phone, so the server tells us its address on the network.
// And a phone can point its codes at such a computer (?via=), for others without internet.
const VIA_KEY = 'pair2peer.via';   // sessionStorage: forgotten when the app is closed
let via = null;
try { via = sessionStorage.getItem(VIA_KEY); } catch { /* not available */ }

function linkBase() {
  const lan = document.querySelector('meta[name="pair2peer-lan"]')?.content;
  const here = location.origin + location.pathname;
  return lanBase(via) ?? (/^(localhost|127\.0\.0\.1)$/.test(location.hostname) ? lanBase(lan) : null) ?? here;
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
  if ($('qr-card').dataset.kind === 'offer' && session?.code) showCode(session.code, 'offer');
}
$('via-use').addEventListener('click', () => setVia($('via-use').dataset.host));
$('via-stop').addEventListener('click', () => setVia(null));

// ---------- status line ----------

const HUB_TEXT = 'The hub doesn\'t answer. Is this device on the same Wi-Fi as the hub? Join it, then scan again.';
const HUB_MS = 3000;
const PHASE_TEXT = {
  starting: 'Preparing your code…',
  offering: 'Scan this code with the other phone',
  answered: 'Got it. Now let their camera see this code',
  connecting: 'Connecting…',
};
const NEXT_TEXT = 'To add another device, scan this code with it';
const FULL_TEXT = `That's everyone there's room for: ${MAX_MEMBERS} devices.`;
const ALONE_TEXT = 'This browser can only connect to one device at a time.';

// On the phone that came in through a link, with its camera off.
const GUEST_TEXT = {
  offering: 'Let the other phone scan this code',
  answered: 'Almost there. Let the other phone scan this code',
};

// A link has brought us here, and whoever sent it may have closed the app meanwhile.
const WAITING_TEXT = 'Waiting for the other device. It connects as soon as pair2peer is open there';
const OFFLINE_TEXT = 'This device isn\'t online. The link works as soon as it is';
const SENT_TEXT = 'Link sent. It connects as soon as they open it';
const SENT_OFFLINE_TEXT = 'Link sent. It works as soon as this device is online';
const OFFLINE_MS = 6000;         // when to believe that
/** Nobody out there hears us, as far as we can tell. */
const alone = () => !mail() || navigator.onLine === false || mail().gaveUp || mail().silentFor > OFFLINE_MS;
let aloneTimer = null;
/** Is one scan or one link enough wherever they are, because they can write to each other? */
const byMail = () => (settings.quick || !!session?.visits) && !alone();

// Our front camera is on. If theirs is too, the second scan takes no more than staying put.
const FACING_TEXT = 'Got it. Stay face to face: their camera has to see this code too';
const faceToFace = () => useCamera && !!scanner?.running && scanner.front;

// Someone has scanned our code (we can tell, even before we have scanned theirs).
const KNOCK_TEXT = 'Your turn: point this phone at their screen';
const HINT = 'Its normal camera app will do.';
const NEAR_HINT = 'Its normal camera app will do. Both phones need the same Wi-Fi.';
const KNOWN_HINT = name => `${name} connects by itself when this app is open there too.`;
let knocked = false;
let linkSent = false;
// Our code is on screen, but it doesn't say where we are, since the browser doesn't know. Safari may take a while to say.
const CUT_OFF_MS = 3000;
let cutOffSince = null;
const cutOff = () => ['offering', 'answered'].includes(session?.phase) && cutOffSince !== null && performance.now() - cutOffSince >= CUT_OFF_MS;
function lookAtNetwork(s) {
  const was = cutOff();
  if (s.onNetwork !== false) cutOffSince = null;
  else if (cutOffSince === null) {
    cutOffSince = performance.now();
    setTimeout(() => { if (cutOff()) showPhase(); }, CUT_OFF_MS + 50);
  }
  if (was && !cutOff()) showPhase();
}

// How long a scan may take to connect by itself before we ask for the second one. By mail it always does, but the page has to
// get to a server first, and has just been opened, perhaps.
const patience = () => (byMail() ? 6000 : 2500);

let holdUntil = 0;
let holdTimer = null;

function setStatus(text, tone = 'info', holdMs = 0) {
  $('status').textContent = text;
  $('status').dataset.tone = $('todo').dataset.tone = tone;
  const start = !holdMs && session?.phase === 'offering' && !knocked && !connected();
  const here = start ? friendsHere().filter(p => !p.code) : [];
  $('hint').textContent = !start ? '' : cutOff() ? NO_NETWORK.text : here.length ? KNOWN_HINT(here.length > 1 ? 'A device you know' : `Your other device (${here[0].name})`) : linkSent ? 'Or let another phone scan this code.' : byMail() || settings.relay ? HINT : NEAR_HINT;
  $('hint').hidden = !start;
  $('again').hidden = !start || !weLeft.size;
  $('again').textContent = `Reconnect to ${[...weLeft.values()].at(-1)}`;
  if ($('no-camera').open) {
    $('paste-status').textContent = start ? '' : text;
    $('paste-status').hidden = start;
  }
  holdUntil = holdMs ? Date.now() + holdMs : 0;
  clearTimeout(holdTimer);
  if (holdMs) holdTimer = setTimeout(showPhase, holdMs);
}

function showPhase() {
  if (!session && !connected()) return;
  const wait = holdUntil - Date.now();
  if (wait > 0) {   // a message is being held on screen: show the phase once it expires
    clearTimeout(holdTimer);
    holdTimer = setTimeout(showPhase, wait + 20);
    return;
  }
  $('view-pair').toggleAttribute('data-visit', session?.visits ?? false);
  const waits = waitsHere();
  if (waits) return setStatus(waits.known ? `${waits.name} is waiting. What number does it show?` : 'Someone is waiting', 'turn');
  if (!session) return void (pairing || setStatus(group.full ? FULL_TEXT : ALONE_TEXT));
  clearTimeout(aloneTimer);
  if (!alone() && !mail().up) aloneTimer = setTimeout(showPhase, OFFLINE_MS - mail().silentFor + 50);
  if (session.waiting) return setStatus(alone() ? OFFLINE_TEXT : WAITING_TEXT);
  if (cutOff() && !connected()) return setStatus(session.phase === 'offering' ? NO_NETWORK.title : `${NO_NETWORK.title}. ${NO_NETWORK.text}`, 'warn');
  const text = (session.phase === 'answered' && session.toHub && HUB_TEXT) || (knocked && session.phase === 'offering' && KNOCK_TEXT) || (linkSent && session.phase === 'offering' && (alone() ? SENT_OFFLINE_TEXT : SENT_TEXT)) || (connected() && session.phase === 'offering' && NEXT_TEXT) || (!useCamera && GUEST_TEXT[session.phase]) || (session.phase === 'answered' && faceToFace() && FACING_TEXT) || PHASE_TEXT[session.phase];
  // The other colour means: now you.
  if (text) setStatus(text, session.phase === 'answered' || (knocked && session.phase === 'offering') ? 'turn' : 'info');
}
letters?.addEventListener('change', () => showPhase());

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
  const canAsk = !!navigator.mediaDevices?.getUserMedia;
  $('camera-wrap').hidden = !useCamera || !!problem;
  $('camera-off').hidden = !$('camera-wrap').hidden;
  $('camera-off-text').textContent = problem ?? (canAsk ? 'Or scan their code with this phone.' : 'The browser only allows the camera on secure (https://) pages.');
  $('use-camera').textContent = problem ? 'Try again' : 'Turn on the camera';
  $('use-camera').hidden = !canAsk;
}

// ---------- pairing ----------

const ASKING_MS = 700;   // a camera that takes longer than this is waiting for permission

async function startCamera() {
  scanner ??= new Scanner($('camera'), { onCode: bytes => acceptCode(bytes), reader: qrReader, facing: settings.camera });
  if (scanner.running) return;
  showCamera();
  const asking = setTimeout(() => setStatus('Allow the camera, so this phone can read the other one\'s code'), ASKING_MS);
  try {
    await scanner.start();
    updateCameraSwitch();
    ways?.nowAll();              // some browsers show where this device is only while the camera is on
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

function drawCode(bytes, kind) {
  // Offers are links, so a phone without the app open can start from its ordinary camera. Answers
  // are only ever read by the app, so they stay as raw bytes, which are smaller.
  const link = kind === 'offer' ? codeToLink(bytes, linkBase()) : null;
  if ($('qr-card').dataset.state === 'ready' && $('my-code-text').value === codeToText(bytes) && $('qr').dataset.link === String(link)) return;
  $('qr').dataset.link = String(link);
  const { version, modules } = renderQR($('qr'), link ?? bytes);
  $('qr-card').dataset.state = 'ready';
  $('qr-card').dataset.kind = kind;
  $('qr').setAttribute('aria-label', kind === 'offer' ? 'Your pairing code' : 'Your answer code');
  $('my-code-text').value = codeToText(bytes);
  $('code-info').textContent = `Showing ${kind}: ${bytes.length} bytes${link ? ' as a link' : ''}, QR version ${version} (${modules}×${modules} modules)`;
  console.log(`Showing ${kind} code: ${bytes.length} bytes, QR v${version}`);
}

const inWords = minutes => {
  const [n, unit] = minutes < 60 ? [minutes, 'minute'] : minutes < 48 * 60 ? [Math.floor(minutes / 60), 'hour'] : [Math.floor(minutes / 1440), 'day'];
  return n > 1 ? `${n} ${unit}s` : unit === 'hour' ? 'an hour' : `a ${unit}`;
};

// Someone has just connected: how long until the code for the next one. Their camera may still be on this screen, and
// would take it for the one they are after.
const SETTLE_MS = 2500;

let generation = 0;   // a newer startPairing() call supersedes an older one still in progress

// `tries`: how often in a row it hasn't even started.
// Chrome is going to stop pages choosing the names of their connections. Then one scan of a Firefox takes another way
// (pairing/names.js), and both find out by themselves when it's time for that: Chrome because it can't any more, and
// Firefox once it has met such a Chrome.
let rolls = false;               // we are one

async function startPairing(note = '', { tone = 'warn', tries = 0 } = {}) {
  const gen = ++generation;
  const offer = linkCode;
  pairing = true;
  session?.close();
  session = null;
  if (!connected()) pwa.applyUpdate();
  showView();
  $('qr-card').dataset.state = 'empty';
  $('view-pair').toggleAttribute('data-visit', !!offer && isLink(offer));
  showCamera();
  if (waitsHere() && !note) showPhase();
  else setStatus(note || (connected() ? 'Connected' : useCamera ? 'Starting the camera…' : 'Preparing your code…'), note ? tone : connected() ? 'ok' : 'info', note ? 6000 : 0);

  if (useCamera && !screens.depth) await startCamera();
  known = await identity;
  invitations ??= new Invitations(known.kept ? localStorage : null, known.kept ? sessionStorage : null);
  if (connected() && !offer) await new Promise(r => setTimeout(r, SETTLE_MS));
  rolls = !needsDoor() && await canChoose().then(can => !can, () => false);
  await roomToPair();
  if (gen !== generation) return;
  knocked = linkSent = false;
  keepVisit(offer && isLink(offer) ? offer : null);
  // While others are connected, or have just gone, those we know may call at any time.
  const s = session = newSession({ knownPeers: () => known.peers.map(p => p.fp), friends, knock: settings.quick, scanning: useCamera || connected() || !!screens.depth, faceToFace, names: rolls || settings.meetsRolls || flags.has('names'),
    mail: mail(), afar: () => iceServersFor(settings, true), invitations, more: () => !!known.certificate && (group?.size ?? 0) < MAX_MEMBERS - 2, ...(mail() && settings.quick && { iceServers: [] }) });     // by mail the code needs no address from outside
  s.onScreen = !screens.depth && !first;
  answerDoor();   // this one does, so nobody else has to
  s.addEventListener('code', e => {
    if (s !== session) return;
    showCode(e.detail.bytes, e.detail.kind);
    lookAtNetwork(s);
    if (!connected()) askToReach(s, offer).catch(err => console.warn('Could not tell whether we may reach others:', err));
  });
  s.addEventListener('phase', e => {
    if (s !== session) return;
    console.log('Phase:', e.detail.phase);
    if (e.detail.phase !== 'offering') somethingElse();
    if (e.detail.phase === 'answered' && s.toHub) setStatus('That is a hub. Connecting…', 'info', HUB_MS);   // likewise
    else if (e.detail.phase === 'answered' && s.sending) setStatus(`Got it. Connecting${s.theirName ? ` to ${s.theirName}` : ''}…`, 'info', patience());   // then showPhase()
    else showPhase();
  });
  s.addEventListener('open', e => { if (s === session) onOpen(s, e.detail); });
  s.addEventListener('knock', () => {
    if (s !== session) return;
    console.log('Someone scanned our code');
    // Their reply may come by mail. If not, we have to scan it.
    setTimeout(() => {
      if (s !== session || s.phase !== 'offering') return;
      knocked = true;
      if (!useCamera && !screens.depth && navigator.mediaDevices?.getUserMedia) turnOnCamera();
      showPhase();
    }, byMail() ? patience() : 0);
  });
  s.addEventListener('gone', () => {
    if (s !== session) return;
    keepVisit(null);
    setStatus(offer && isLink(offer) ? 'Someone else has used that link. Ask them for a new one.' : 'That code has just been used. Scan the new one on their screen.', 'warn', 8000);
  });
  s.addEventListener('silence', e => { if (s === session) onSilence(s, e.detail.code).catch(err => console.warn('Could not tell whether we may reach others:', err)); });
  s.addEventListener('old', e => {
    if (s !== session) return;
    const { minutes, sure } = e.detail, how = `That code is more than ${inWords(minutes)} old`;
    console.log(`That code is at least ${minutes} minutes old`);
    if (!sure) return setStatus(`${how}. If it's only a picture, ask them for a new one.`, 'warn', 8000);
    if (!useCamera && !screens.depth && navigator.mediaDevices?.getUserMedia) turnOnCamera();
    setStatus(`${how}, so nobody answers there. Ask them for a new one.`, 'warn', 12000);
  });
  s.addEventListener('slow', () => {
    if (s !== session) return;
    setStatus(byMail() ? 'Still connecting…' : 'Still connecting… Both devices need to be on the same network; guest Wi-Fi often keeps devices apart.', byMail() ? 'info' : 'warn', 10000);
  });
  s.addEventListener('retry', e => {
    if (s !== session) return;
    console.warn('Pairing attempt failed:', e.detail.reason);
    knocked = false;
    if (e.detail.both && !screens.depth) useCamera = true;   // a link's code is used up: the next one is scanned here
    if (e.detail.both) return void setStatus('It didn\'t connect. Looking for the reason…', 'warn', 6000);   // then 'trouble'
    const hint = e.detail.failures >= 2 && !byMail() ? ' Are both devices on the same Wi-Fi?' : '';
    if (!useCamera && !screens.depth && navigator.mediaDevices?.getUserMedia) turnOnCamera();   // the link's code is used up: scan the new one here
    setStatus(`That attempt didn't connect, so here is a fresh code.${hint}`, 'warn', 6000);
  });
  s.addEventListener('trouble', e => {
    if (s !== session) return;
    if (screens.depth) startPairing();   // they have gone on to something else
    else showTrouble(e.detail);
  });
  try {
    // Such a link says nothing but how to write to whoever sent it.
    const mute = !!offer && isLink(offer) && !mail(), started = await s.start(mute ? null : offer), outcome = mute ? { result: 'offline' } : started;
    if (outcome) console.log('Code from the link:', outcome.result, outcome.error?.message || '');
    if (outcome && outcome.result !== 'answered' && gen === generation) {
      turnOnCamera();
      setStatus(outcome.result === 'own-code' ? isLink(offer) ? 'That is your own link. Open it on the other device.' : "That was this device's own code. Scan it with the other one."
        : outcome.result === 'offline' ? 'That link needs the internet, and that is switched off in Settings.'
        : outcome.result === 'unsupported' ? 'That code comes from a newer version of pair2peer. Reload this page to update.'
        : "That link's code couldn't be used. Scan the other screen instead.", 'warn', 6000);
    }
  } catch (err) {
    console.error('Failed to start pairing:', err);
    if (gen !== generation) return;
    setStatus(`Couldn't prepare a pairing code (${err?.message || err}).`, 'error');
    // Chrome may still be counting connections that are long gone.
    if (tidyUp() && tries < 5) setTimeout(() => { if (gen === generation) { linkCode ??= offer; startPairing(note, { tone, tries: tries + 1 }); } }, 500 * (tries + 1));
    return;
  } finally {
    if (offer === linkCode) linkCode = null;
  }
  if (gen !== generation) return;
  if (!connected()) callHub();
  searchHubs();
}

function stopPairing() {
  pairing = false;
  somethingElse();
  generation++;   // in case it was still starting
  session?.close();
  session = null;
  scanner?.stop();
}

/** There is a code for as long as there's room for one more, also behind other screens. `note`: see startPairing(). */
function tendCode(note, options) {
  const wanted = !testing && (!connected() || (group.enabled && !group.full));
  if (wanted && !pairing) return void startPairing(note, options);
  if (!wanted && pairing) stopPairing();
  if (note) setStatus(note, options?.tone ?? 'warn', 6000);
  showView();
  showPhase();
  answerDoor();
}
/** A setting has changed that the code on screen depends on. */
function renewCode(note) {
  if (pairing) startPairing(note, { tone: connected() ? 'info' : 'warn' });
}

// Whom to connect to without a scan, and where to look for them. Not those who are here, unless their link is interrupted:
// they may have started over.
const interrupted = link => link.session?.phase === 'interrupted';
const present = id => connected() && group.links.some(l => l.id === id && !interrupted(l));
const friends = () => known.peers.map(p => ({ ...p, id: toHex(p.fp) })).filter(p => !weLeft.has(p.id) && !present(p.id));
const friendsHere = () => (session && known ? friends().filter(p => !leftUs.has(p.id) && session.canFind(p)) : []);
$('again').addEventListener('click', () => {
  weLeft.clear();
  keepLeft();
  session?.meet();
  callHub();
  setStatus('Looking for it…', 'info', 4000);
});

// A hub is always there, and its code always works. So one we know here needs no scan either. One call at a time: a hub takes another one for a new start.
let calling = null;              // { id, at, heard, close }
const placesIn = code => { try { return decode(code).cands.map(c => `${c.addr}:${c.port}`).join(); } catch { return ''; } };
/** `heard`: it has just told us that it's there, and where. Otherwise that's where it was the last time. */
function callHub(hub = friendsHere().find(p => p.code), { heard = false } = {}) {
  if (!hub) return;
  const at = placesIn(hub.code);
  if (calling?.heard || (calling?.id === hub.id && calling.at === at)) return;
  calling?.close();
  const s = newSession({ scanning: false }), over = () => { clearTimeout(timer); if (calling === mine) calling = null; showNearby(); };
  const mine = calling = { id: hub.id, at, heard, close() { over(); s.close(); } }, timer = setTimeout(mine.close, HUB_MS);
  s.addEventListener('open', e => {
    over();
    if (session?.phase !== 'offering') return s.close();   // something else came first
    session.close();
    onOpen(s, e.detail);
  });
  s.start(hub.code).catch(err => { mine.close(); console.warn('The hub could not be called:', err); });
}
/** Somebody is connecting, or has something else in mind. Looking for hubs goes on with the next code. */
function somethingElse() {
  searching?.stop?.abort();
  calling?.close();
}

// ---------- hubs in this network ----------

// Hubs tell anyone in their network that they're here (pairing/nameplate.js). So nobody needs a code to find one. Whether we get in is up to it.
// We look as long as our code is on screen, less and less often, and not while somebody is connecting: it takes connections of its own.
const NEARBY_MS = [800, 5000, 10000, 20000, 40000];
const NEARBY_FOR_MS = 90000;     // a hub that hasn't been heard of for so long is gone
const nearby = new Map();        // id -> { id, name, code, found, at }
let searching = null, searches = 0;
const searchable = () => !testing && !document.hidden && !screens.depth && !linkCode && !group?.links.some(l => l.hub) && session?.phase === 'offering';

/** Look from now on, as often as at first. */
function searchHubs() {
  searches = 0;
  clearTimeout(searching?.timer);
  searching?.stop?.abort();
  searching = { timer: setTimeout(search, NEARBY_MS[0]), stop: null };
  showNearby();
}
async function search() {
  const mine = searching;
  if (searchable()) {
    mine.stop = new AbortController();
    const ours = connected() ? [] : friends().filter(p => p.code && !leftUs.has(p.id));
    await findNearby({ known: ours.map(p => p.fp), gathered: waitForGathering, signal: mine.stop.signal, onFound(hub) {
      const id = toHex(hub.fp), name = cleanName(hub.name);
      if (hub.found !== 'no') nearby.set(id, { id, name, code: hub.code, found: hub.found, at: performance.now() });
      // One that we know is as good as scanned, wherever the router has put it.
      const friend = !connected() && ours.find(p => p.id === id);
      if (friend) callHub({ ...friend, code: encodeInfo({ ...decode(friend.code), cands: hub.info.cands }, 'offer') }, { heard: true });
      showNearby();
    } }).catch(err => console.warn('Could not look for hubs:', err));
  }
  if (mine === searching) mine.timer = setTimeout(search, NEARBY_MS[Math.min(++searches, NEARBY_MS.length - 1)]);
}
function showNearby() {
  for (const [id, { at }] of nearby) if (performance.now() - at > NEARBY_FOR_MS || present(id)) nearby.delete(id);
  const hubs = group?.links.some(l => l.hub) ? [] : [...nearby.values()].filter(({ id }) => id !== calling?.id);
  $('nearby').hidden = !hubs.length;
  fill($('nearby'), hubs.map(({ id, name, code, found }) => row({
    image: 'hub', name, about: found === 'guest' ? 'Nearby. Tap to join as a guest' : 'Nearby. Tap to ask to be let in', 'data-key': id, onclick: () => joinHub(code),
  })));
}
async function joinHub(code) {
  searching?.stop?.abort();
  const result = await acceptCode(code);
  if (!['answered', 'duplicate'].includes(result)) searchHubs();
}

// ---------- back after changing to another network ----------

// Two that are connected only through a relay may be told to change to another Wi-Fi, and that ends the connection. So one of them gets
// a code for that, like the one in a link (pairing/invitations.js), and with it they find each other again. It goes on trying for minutes, and
// if its page is loaded again meanwhile, that one goes on.
const BACK_KEY = 'pair2peer.back';       // sessionStorage: for this tab
const BACK_MS = 10 * 60 * 1000, LOST_MS = 1500, BACK_AGAIN_MS = 5000;
let returning = null;    // { id, session, timer } while we're on our way back to someone
// (It takes a moment to find out whether there's a relay in between, and we may lose them before that.)
const canReturn = link => link.way?.relayed !== false && !!mail() && !!(link.back || link.arranged);

/** Where to go if we lose `link` from now on, or null. */
function keepBack(link) {
  try {
    if (link) sessionStorage.setItem(BACK_KEY, JSON.stringify({ id: link.id, name: link.name, back: codeToText(link.back), until: Date.now() + BACK_MS }));
    else sessionStorage.removeItem(BACK_KEY);
  } catch { /* not available */ }
}
/** The same, as long as it's worth trying: { id, name, back, until } or null. */
function savedBack() {
  try {
    const { id, name, back, until } = JSON.parse(sessionStorage.getItem(BACK_KEY));
    return until > Date.now() ? { id, name: cleanName(name), back: textToCode(back), until } : null;
  } catch {
    return null;
  }
}
/** This page is going away, or somewhere where it may be thrown away: the minutes begin now. */
function keepBackOpen() {
  const link = group?.links.find(l => l.back && canReturn(l));
  if (link) keepBack(link);
}
/** We were on our way back to someone, or connected to them, when something else came first. */
function goBack() {
  const to = savedBack();
  if (to && !present(to.id)) comeBack(to, to.until);
}

function arrangeReturn(link) {
  if (link.arranged || !link.asks || !mail() || !invitations || group.id < link.id) return;    // (Before 4.9 it wouldn't know what that is.)
  link.arranged = true;
  const code = invitations.expect(link.fp, known.fp);
  session?.invite(decode(code).pwd);
  send({ type: 'way', back: codeToText(code) }, [link]);
}
function onWayBack(link, text) {
  try {
    const code = textToCode(text), info = decode(code);
    if (!isInvitation(info) || toHex(info.fp) !== link.id) return;
    link.back = code;
    if (canReturn(link)) keepBack(link);
  } catch { /* it isn't one */ }
}
/** There's a direct way now. From here on they know each other. */
function endReturn(link) {
  if (link.arranged) invitations?.unexpect(link.fp);
  if (savedBack()?.id === link.id) keepBack(null);
  Object.assign(link, { arranged: false, back: null });
}

function stopReturning(close = true) {
  if (!returning) return;
  clearTimeout(returning.timer);
  if (close) returning.session.close();
  returning = null;
}
function comeBack({ id, name, back }, until = Date.now() + BACK_MS) {
  if (!back || !mail() || testing || returning?.id === id || Date.now() > until) return;
  stopReturning();
  console.log(`On our way back to ${name}`);
  const s = newSession({ knock: false, scanning: false, mail: mail(), afar: () => iceServersFor(settings, true) });
  const mine = fn => e => { if (returning?.session === s) fn(e); };
  returning = { id, session: s, timer: setTimeout(stopReturning, until - Date.now()) };
  s.addEventListener('open', mine(e => {
    stopReturning(false);
    if (connected()) return void group.addSession(s, e.detail);
    session?.close();
    onOpen(s, e.detail);
  }));
  s.addEventListener('gone', mine(() => { stopReturning(); keepBack(null); }));
  s.addEventListener('trouble', mine(() => { stopReturning(); setTimeout(() => { if (!present(id)) comeBack({ id, name, back }, until); }, BACK_AGAIN_MS); }));
  s.start(back).catch(err => console.warn('No way back:', err));
}
// It may be a moment's silence only.
function onInterrupted(link) {
  if (!link.back || !canReturn(link) || !interrupted(link)) return void (returning?.id === link.id && !interrupted(link) && stopReturning());
  setTimeout(() => { if (group?.links.includes(link) && interrupted(link)) comeBack(link); }, LOST_MS);
}

// Without a code there's still someone to wait for, if their link is interrupted.
let doorbell = null;
function answerDoor() {
  const wanted = connected() && !pairing && !testing && known.kept && group.links.some(interrupted);
  if (wanted === !!doorbell) return;
  doorbell?.close();
  doorbell = null;
  if (!wanted) return;
  const here = group;
  const s = doorbell = newSession({ friends: () => friends().filter(p => here.links.some(l => l.id === p.id)) });
  s.addEventListener('open', e => {
    if (s !== doorbell) return;
    doorbell = null;
    here.addSession(s, e.detail);
  });
  s.start().catch(err => console.warn('Nobody can call now:', err));
}

// Those from our settings. And if someone here can't be reached directly, those that got us connected all the same.
// And for someone who is somewhere else, or may be (`far`), what it takes to find each other over the internet.
const serversFor = (links, far = false) => once([
  ...iceServersFor(settings, far || links.some(l => l.way?.outside)),
  ...links.filter(l => l.way?.relayed && l.pc).flatMap(l => l.pc.getConfiguration().iceServers ?? []),
]);
const newSession = options => new PairingSession({
  iceServers: serversFor(group?.links ?? []), useDerivedCreds: canDerive(),
  certificate: connected() ? group.certificate : known.certificate,   // the group knows us by this one
  rooms: () => roomsFor($('qr-card').clientWidth * (matchMedia('(pointer: fine)').matches ? 1.4 : 1), linkBase()), name: () => ourName,   // a computer's pixels are that much larger
  ...options,
});

function showView() {
  const other = !testing && screens.depth > 0, pair = !testing && !other;
  $('view-report').hidden = !testing;
  $('view-screen').hidden = !other;
  $('view-gate').hidden = !pair || !first;
  $('view-pair').hidden = !pair || !!first;
  $('view-pair').toggleAttribute('data-connected', connected());
  $('view-pair').toggleAttribute('data-door', !!waitsHere() && !openLinks().length);
  $('view-pair').toggleAttribute('data-no-code', !pairing);
  $('details').hidden = !connected();
}

// With a hub in the group, show its code rather than ours: it always works, whatever browser this is.
function showCode(bytes, kind) {
  const hub = kind === 'offer' && group?.hub;
  drawCode(hub ? hub.code : bytes, kind);
}

function turnOnCamera() {
  useCamera = true;
  if (session) session.scanning = true;
  startCamera().then(showPhase);
}
$('use-camera').addEventListener('click', turnOnCamera);

// Someone has tapped a link again, to get back here, say. No need to wait for the answer: it takes a moment if there is one,
// and until then nothing is lost. (A hub's code is scanned time and again, and always works.)
const isOurs = code => !!session?.answers(code) || hereAlready(code);
answerTabs(isOurs);
async function askTabs(code) {
  if (isHubs(code) || !await openElsewhere(code) || connected()) return;
  stopPairing();
  linkCode = null;
  $('view-pair').hidden = true;
  $('done-title').textContent = 'It\'s open already';
  $('done-text').textContent = 'You opened this link before, and it goes on in that tab. You can close this one.';
  $('view-done').hidden = false;
  window.close();                // which browsers rarely allow
}
$('stay-here').addEventListener('click', () => { $('view-done').hidden = true; startPairing(); });
$('stop-waiting').addEventListener('click', () => { useCamera = true; startPairing(); });

// The app was already open in this tab when a link brought another code.
window.addEventListener('hashchange', () => {
  const code = testing ? null : takeLinkCode();
  if (!code) return;
  if (isOurs(code)) return void (hereAlready(code) && setStatus('That one is connected already.', 'info', 4000));
  if (connected() && (!group.enabled || group.full)) return;
  linkCode = code;
  useCamera = false;
  scanner?.stop();
  screens.reset();
  startPairing();
});

function hereAlready(bytes) {
  try { const { fp } = decode(bytes); return connected() && group.links.some(l => isThis(fp, l) && !interrupted(l)); } catch { return false; }
}

async function acceptCode(scanned) {
  if (isFrame(scanned)) return readReport(scanned);
  const s = session;
  if (!s || $('trouble').open) return 'ignored';
  const viaHost = viaFromScan(scanned);
  if (viaHost) {
    if (viaHost !== via) showVia(viaHost);
    return 'via';
  }
  const bytes = scanToCode(scanned);
  if (hereAlready(bytes)) {
    setStatus('That one is connected already. Scan the next one.', 'info', 3000);
    return 'connected';
  }
  const { result, error } = await s.accept(bytes);
  if (s !== session) return result;
  if (result !== 'duplicate') console.log('Scanned code:', result, error?.message || '');
  if (result === 'invalid') setStatus("That QR code isn't a pair2peer code.", 'warn', 2500);
  else if (result === 'unsupported') setStatus('That code comes from a newer version of pair2peer. Reload this page to update.', 'error', 8000);
  else if (result === 'stale') setStatus('That code answers an older one. Point their phone at this screen instead', 'turn', 5000);
  else if (result === 'error') setStatus(`Couldn't use that code: ${error?.message || 'unknown error'}.`, 'warn', 4000);
  return result;
}

// ---------- when both codes were scanned and it still didn't connect ----------

let troubleWith = null;

function showTrouble(trouble) {
  console.warn(trouble.early ? 'Not allowed yet:' : 'Why it failed:', trouble);
  troubleWith = trouble;
  const { title, text, steps, allow } = TROUBLE[trouble.kind](trouble);
  $('trouble-title').textContent = title;
  $('trouble-text').textContent = text;
  const step = textContent => Object.assign(document.createElement('li'), { textContent }), relay = relayFor(settings, trouble.kind === 'outside'), ours = !!settings.relay;
  $('trouble-steps').replaceChildren(...steps.filter(text => !relay || text !== RELAY).map(step));
  // That should have helped. So what about it?
  if (relay && !trouble.early) {
    tryRelay(relay).catch(() => ({ ok: false })).then(result => {
      console.log('Relay:', JSON.stringify(result));
      if (troubleWith !== trouble) return;
      const its = ours ? 'Your relay' : 'The relay';
      $('trouble-steps').append(step(result.ok ? `${its} works, so try once more with a new code.` : `${its} didn't help. ${relayInWords(result, relay, ours)}`));
      if (!result.ok && !ours) $('trouble-steps').append(step(RELAY));
    });
  }
  // Once refused, only the browser's own settings can change it. Before that, it can ask.
  $('trouble-allow').hidden = !allow && !(trouble.kind === 'blocked' && trouble.permission === 'prompt');
  $('trouble-allow').textContent = allow ?? 'Allow the local network';
  $('trouble-again').textContent = trouble.early ? 'Not now' : 'Try again';
  $('trouble-again').classList.toggle('secondary', !$('trouble-allow').hidden);
  $('trouble-test').hidden = !!trouble.early;
  if ($('trouble').open) return;
  $('trouble').showModal();
  if (trouble.kind === 'android' && trouble.kept) waitUntilAllowed(trouble);
}
$('trouble-allow').addEventListener('click', async () => {
  const { kind, ours, theirs } = troubleWith;
  if (kind === 'camera') { useCamera = true; return $('trouble').close(); }
  $('trouble-allow').disabled = true;
  lookNow();
  const permission = await askForLocalNetwork(ours, theirs);
  $('trouble-allow').disabled = false;
  console.log('Local network permission:', permission);
  if (!$('trouble').open) return;
  if (kind === 'android' ? await keptOff(ours, theirs) : permission !== 'granted') showTrouble({ ...troubleWith, permission, asked: true });
  else $('trouble').close();
});
$('trouble-again').addEventListener('click', () => $('trouble').close());
$('trouble').addEventListener('close', () => {
  linkCode = troubleWith.link ?? linkCode;   // it was in vain so far, but it's still good
  if (!testing) startPairing();
});
$('trouble-test').addEventListener('click', () => openReport());

// Android 17 keeps browsers off the Wi-Fi until someone allows it, and until then all scanning is in vain.
// So look into that as soon as we have a code to show, once. `link`: the code that a link brought. Before anyone has
// allowed the camera there's no telling. But if `silent`, the other phone doesn't react to us, that's the likely reason.
let lookedInto = false;
// But if they can write to each other, they connect in any case, and then find out about that (group/ways.js). So nobody has to do
// anything first.
const MAIL_MS = 4000;
const canWrite = async () => {
  for (const until = performance.now() + MAIL_MS; byMail() && !mail().up && mail().silentFor < MAIL_MS && performance.now() < until;) await new Promise(r => setTimeout(r, 100));
  return byMail() && mail().up;
};
const home = code => decode(code).cands.filter(c => c.kind === 'host').map(c => c.addr);
async function askToReach(s, link, silent = false) {
  const device = await aboutDevice();
  if (lookedInto || !needsNearbyDevices(device)) return;
  const [ours, theirs] = [s.code, link].map(code => (code ? home(code) : []));
  const [kept, writes] = await Promise.all([keptOff(ours, theirs), canWrite()]);
  console.log(`Android ${kept ? 'keeps us off' : kept === false ? 'lets us onto' : 'may or may not let us onto'} the Wi-Fi`);
  if ((kept === null && !silent) || writes || (byMail() && mail().up) || s !== session || $('trouble').open) return;
  lookedInto = true;
  if (kept !== false) showTrouble({ kind: 'android', early: true, kept, ours, theirs, link, device, permission: await localNetworkPermission() });
}

// We've answered the code that a link brought, and the other phone doesn't react. Safari hides a phone's address from the
// page until it may use the camera, so the other phone can't call it either. And as long as it does, what the page sends
// may not get out onto the Wi-Fi.
let wantedCamera = false;
async function onSilence(s, code) {
  if (s.far || await canWrite()) return;     // there's another way, whatever keeps them apart here
  const hidden = !home(s.code).some(address => /^[\d.]+$/.test(address));
  if (!hidden || useCamera || wantedCamera || !opensLate() || !navigator.mediaDevices?.getUserMedia) return askToReach(s, code, true);
  if ($('trouble').open) return;
  wantedCamera = true;
  showTrouble({ kind: 'camera', early: true, link: code });
}

// They may also allow it in Android's settings, and come back. Look less and less often, but at once when they do.
let lookNow = () => {};
async function waitUntilAllowed({ ours, theirs }) {
  for (let wait = 1000; $('trouble').open; wait = Math.min(wait * 1.3, 15000)) {
    await new Promise(resolve => {
      setTimeout(resolve, wait);
      lookNow = () => { wait = 1000; resolve(); };
    });
    if (!document.hidden && $('trouble').open && await keptOff(ours, theirs) === false && $('trouble').open) $('trouble').close();
  }
}
window.addEventListener('focus', () => { lookNow(); ways?.nowAll(); });
// On another network there may be a direct way.
window.addEventListener('online', () => ways?.nowAll());
navigator.connection?.addEventListener?.('change', () => ways?.nowAll());

// ---------- who gets in ----------

// How somebody has got connected to us is the session's business (pairing/session.js). Whether they're welcome is decided here, by our policy
// (access/policy.js) and what we know about them.
function factsOf(link) {
  const before = known.find(link.fp), { read, code } = link.session.shown;
  return { known: before?.checked || sure.has(link.id) ? 'checked' : before ? 'member' : null, ...(link.via ? { via: true } : { read, code }) };
}

/** Someone who is waiting to be let in here, if anyone is. */
const waitsHere = () => group?.links.find(l => Gate.atDoor(l) && !weWait(l)) ?? null;

const door = mountDoor($('door'));
/** Something about a device at the door is new, here or there. */
function onDoor(link) {
  const { asks, shows } = link.gate, key = link.id;
  if (shows?.outcome === false) {
    leftUs.add(link.id);               // we don't try again by ourselves
    return goAway(link, { no: `They didn't let this device in.`, number: 'That was the wrong number too often. Try again.', closed: `The ${link.name} lets nobody new in.` }[shows.why]);
  }
  if (asks?.outcome === false) {
    door.done(key);
    return goAway(link, asks.why === 'number' ? 'That wasn\'t the number on its screen, so it didn\'t get in.' : `The ${link.name} didn't get in.`);
  }
  if (asks?.outcome) {
    sure.add(key);
    door.done(key);
  } else if (asks && link.known) {
    // Up to 4.10 it can't show any.
    const can = link.hello?.door === true, name = link.name;
    door.ask({
      key, title: `${name} wants to connect`, no: 'Don\'t connect',
      text: can ? `It ${link.session.shown.code ? 'has your code' : 'has been here before'}, and shows a number now. Type that in to connect it.` : `It runs pair2peer ${link.version ?? ''}, which can't show a number yet. It updates itself when it's opened there with internet.`,
      onNumber: can && (text => { if (asks.enter(text)) asks.letIn('member'); else if (asks.outcome === null) door.wrong(key, asks.tries); }),
      onNo: () => asks.turnAway('no'),
    });
  }
  if ((asks || shows)?.outcome) rememberPeer(link);
  showDevices();
}

/** Someone is waiting to be let in at a hub that we're in, and it asks everybody who is. */
function onVisitor(hub, { who, name, left, gone }) {
  if (!hub.hub || typeof who !== 'string') return;
  const key = `${hub.id} ${who}`, say = msg => send({ type: 'door', who, ...msg }, [hub]);
  const ask = () => door.ask({
    key, title: `${cleanName(name)} wants to join ${hub.name}`, text: 'It shows a number. Type that in to let it in.', no: 'Don\'t let it in',
    onNumber: number => say({ number }), onNo() { say({ no: true }); door.done(key); },
  });
  if (gone) {
    door.done(key);
    notices.clear(k => k === key);
  } else if (Number.isInteger(left)) door.wrong(key, left);
  else if (screens.depth) notices.show({ key, image: 'hub', name: `${cleanName(name)} wants to join ${hub.name}`, text: 'Tap to let it in', onOpen: ask });
  else ask();
}

/** One of the two doesn't want this. */
function goAway(link, note) {
  if (!group?.links.includes(link)) return;
  if (group.size > 1) {
    group.drop(link);
    return setStatus(note, 'warn', 8000);
  }
  endGroup();
  screens.reset();
  startPairing(note);
}

// ---------- connected ----------

/** Returns how many of `links` it went out to. */
function send(msg, links = openLinks()) {
  if (!connected()) return 0;
  if (utf8ByteLength(encodeMessage(msg)) > MAX_MESSAGE_BYTES) {
    console.warn('Refusing to send oversized message:', msg?.type);
    return 0;
  }
  return group.send(msg, links);
}

// Using each other's camera and so on. Whoever holds the phone is asked first.
let ourParts = partsHere();
partsFound().then(found => { ourParts = found; });
// Sound and picture go the same way as the rest: through no relay, if that doesn't.
const media = link => ({ iceServers: link.way?.relayed ? serversFor([link]) : withoutRelay(serversFor([link])), addresses: link.session?.addresses ?? [], prepare: letIn });
const lending = mountLending({ bar: $('lending'), sheet: $('lend'), here: deviceName() });
const uses = new Uses({
  send: (msg, link) => send(msg, [link]) > 0,
  confirm: lending.confirm,
  drivers: makeDrivers(ourParts, { reader: qrReader, test: tell => reportFor(tell) }),
  media,
});
uses.addEventListener('change', () => lending.show(uses, id => uses.distrust(id)));

// The devices that are here, one by one and together, and what to do with them. These stay as they are when somebody
// goes and comes back.
const rooms = new Rooms({ links: openLinks, me: () => group?.id, send, media });
const screens = mountScreens({ view: $('view-screen'), onChange: onScreen });
const notices = mountNotices($('notices'));
mountDevices({ list: $('devices'), rooms, open: room => visit(room), shut: () => gate?.shut ?? [], look: link => openGate(link) });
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
  const all = openLinks(), now = [...(here ? here.links : all), ...(inCall()?.links ?? []), ...uses.lent.map(u => u.link)].map(l => l.id);
  const links = testing ? [] : all.filter(l => l.way?.relayed && now.includes(l.id));
  exposed.show(links, links.length === all.length);
}

const lookAt = link => (weWait(link) ? doorView({ link, onDisconnect: () => disconnect([link]) }) : gateView({ link, ways, gate, onReport: () => openReport(), onDisconnect: () => disconnect([link]) }));
const sameView = (view, link) => view?.link === link && view.kind === (weWait(link) ? 'door' : 'gate');
// As long as nobody else is here, it's what the first screen is about. Otherwise it's a screen of its own.
let first = null, behind = null;
function showGate() {
  const shut = gate?.shut ?? [], link = shut.length === 1 && !openLinks().length && (!Gate.atDoor(shut[0]) || weWait(shut[0])) ? shut[0] : null;
  if (link ? !sameView(first, link) : first) {
    first = link && lookAt(link);
    $('view-gate').replaceChildren(...(first ? [first.node] : []));
  }
  first?.draw();
  behind?.draw();
}
function openGate(link) {
  if (behind?.link === link || !link.gate) return;
  if (Gate.atDoor(link) && !weWait(link)) return onDoor(link);
  const view = lookAt(link), { open } = link.gate;
  const screen = screens.open({ name: 'gate', title: link.name, node: view.node, onClose() { behind = null; } });
  behind = { link, draw() {
    view.draw();
    // What it was about is settled.
    if ((view.kind === 'gate' && link.way?.relayed === false) || (!open && link.gate.open) || !group?.links.includes(link) || !sameView(view, link)) { behind = null; screen.close(); }
  } };
}

/** The app may use this one from now on. */
function onOpened(link) {
  const direct = link.way?.relayed === false;
  link.usedOver = link.channel;
  if (direct && !link.again) celebrateConnection();
  note(rooms.with(link), direct ? link.wasKnown ? 'Connected again' : 'Connected' : 'Connected through a relay, which isn\'t private');
  console.log(`${link.name}: ${direct ? 'connected directly' : 'through a relay, as someone wants it that way on both'}`);
  rooms.joined(link);
  greet(link);
  showDevices();
  for (const msg of gate.release(link)) onMessage(link, msg);
}

/** Not any more: there is only a relay now. Or on one of the two, someone doesn't want to use that any longer. */
function onShut(link) {
  uses.drop(link.id);
  rooms.tell('left', link);
  note(rooms.with(link), 'No private connection any more');
  if (here?.kind === 'one' && here.id === link.id) screens.reset();
  showDevices();
}

function greet(link) {
  if (link.hello && link.gate?.open && !screens.depth && !testing) setStatus(`${link.name} is connected. Tap it to see what you can do together.`, link.way?.relayed ? 'info' : 'ok', 8000);
}

/** Open this room, and maybe an app in it, and something in that. */
async function visit(room, app = null, at = null) {
  await screens.reset();
  if (!room.links.length) return;
  here = room;
  const view = openRoom({ room, screens, tools: { screens, uses, ways, here: ourName }, onDisconnect: disconnect, onClose() { here = null; } });
  if (app) view.start(app, at);
}

// Another screen is up. The camera is only for the first one, and only until someone has moved on.
function onScreen() {
  if (screens.depth) {
    if (connected()) useCamera = false;
    scanner?.stop();
  } else {
    showCamera();
    notices.clear();
    if (!connected() && useCamera && session) turnOnCamera();
  }
  if (session) session.onScreen = !screens.depth && !first;
  showView();
  showLinkState();
  showWaiting();
  showExposed();
}

function showWaiting() {
  screens.waiting(rooms.list.some(room => room.anyUnread && !(room === here && screens.depth === 1)));
}

function showLinkState() {
  const waiting = here?.links.filter(interrupted).map(l => l.name) ?? [], gone = here?.missing ?? [];
  const shut = (gate?.shut ?? []).map(l => l.name).filter(name => gone.includes(name));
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

function onOpen(s, detail) {
  somethingElse();
  session = null;
  pairing = false;
  linkCode = null;               // it has done its work, even if start() isn't back yet. It's not for the next one
  keepVisit(null);
  if (!connected()) {
    group = newGroup();
    usedCamera = useCamera;
    useCamera = false;
    scanner?.stop();
  }
  group.addSession(s, detail);
  $('no-camera').close();
  tendCode();
}

function newGroup() {
  const g = new Group({
    fp: known.fp ?? new Uint8Array(32),
    enabled: !!known.certificate,
    without: weLeft.keys(),
    // Someone a member introduces, or a hub: no camera involved, so no guessing or getting ready.
    connect: ({ knock, direct, far }) => newSession({ knock: knock && settings.quick, scanning: false, patient: true, iceServers: direct ? [] : serversFor(group?.links ?? [], far) }),
  });
  g.certificate = known.certificate;
  const mine = fn => e => { if (g === group) fn(e.detail); };
  ways = new Ways({ group: g, urgent: link => !link.gate?.open });      // it comes first, so that link.way is up to date for the others
  g.addEventListener('join', mine(({ link, again }) => onJoin(link, again)));
  g.addEventListener('leave', mine(({ link, reason, bye }) => onLeave(link, reason, bye)));
  g.addEventListener('message', mine(({ link, msg }) => onMessage(link, msg)));
  g.addEventListener('state', mine(({ link }) => { onInterrupted(link); showDevices(); }));
  g.addEventListener('moved', mine(({ link }) => {
    if (link.usedOver === link.channel) return;            // it hasn't been used before
    link.usedOver = link.channel;
    note(rooms.with(link), 'Connected directly now, so this is private');
    rooms.tell('moved', link);
    exposed.relief(link);
    showExposed();
  }));
  ways.addEventListener('change', mine(({ link }) => {
    if (link.way?.relayed === false && !link.via && link.placed === false) rememberPeer(link);
    if (link.way?.relayed) arrangeReturn(link);
    else if (link.way?.relayed === false && (link.arranged || link.back)) endReturn(link);
    if (link.way?.relayed && !link.gate?.open && !link.told && screens.depth && !testing) {
      link.told = true;
      notices.show({ key: `gate ${link.id}`, image: 'relay', name: link.name, text: 'There\'s no private connection to it yet', onOpen: () => openGate(link) });
    }
    showDevices();
  }));
  gate = new Gate({ group: g, ways, yes: asIs, ours: known.fp });
  gate.addEventListener('open', mine(({ link }) => onOpened(link)));
  gate.addEventListener('shut', mine(({ link }) => onShut(link)));
  gate.addEventListener('change', mine(showDevices));
  gate.addEventListener('door', mine(({ link }) => onDoor(link)));
  return g;
}

function onJoin(link, again) {
  const { session: s } = link;
  link.sha1 = s.peerSha1;        // its next code may say no more than that of its certificate
  if (!link.sha1 && link.pc) whoIsThere(link.pc).then(who => { link.sha1 = who?.sha1 ?? null; }, () => {});
  if (again) { uses.drop(link.id); rooms.tell('left', link); }   // whatever went over the old connection
  const back = savedBack();
  if (nearby.has(link.id)) link.name = nearby.get(link.id).name;       // that's what it said when we found it
  Object.assign(link, { again, wasKnown: !!known.find(link.fp), back: back?.id === link.id ? back.back : null });      // it's still good
  gate.admit(link, decide(policyOf(settings.policy), factsOf(link)));
  if (link.way?.relayed === false) endReturn(link);
  if (returning?.id === link.id) stopReturning();          // we've met in another way
  send({
    type: 'hello', app: 'pair2peer', version: VERSION, device: ourName, keeps: known.kept, has: ourParts, apps: Object.keys(APPS), relay: !!settings.relay, asks: true, door: true, ...(rolls && { rolls }),
    ...(known.kept && s.place && { place: s.place }),
    ...(group.enabled && { kind: 'browser', can: Object.keys(EVERYONE) }),
  }, [link]);
  for (const left of [leftUs, weLeft]) left.delete(link.id);
  keepLeft();
  console.log(`Connected as ${s.role}${s.met ? ', without a scan' : ''}${link.via ? `, introduced by ${link.via.name}` : ''}`);
  if (s.fingerprint) checkCode(s.fingerprint, link.fp).then(code => { link.check = code; showDevices(); });
  showDevices();
  setTimeout(refreshDetails, 500);
}

const note = (room, text) => chat.note(room, `${text} at ${new Date().toLocaleTimeString()}`);

function onLeave(link, reason, bye) {
  const back = !bye && canReturn(link);
  if (bye) { leftUs.add(link.id); asIs.delete(link.id); endReturn(link); }
  else if (back && link.back) { keepBack(link); comeBack(link); }
  uses.drop(link.id);
  rooms.tell('left', link);
  note(rooms.with(link), 'Disconnected');
  // If they left on purpose there's nothing more to do with it. Otherwise it goes on once they are back.
  if ((bye && here?.id === link.id) || weLeft.has(link.id)) screens.reset();
  if (connected()) {
    note(rooms.all, `${link.name} left`);
    showDevices();
    if (!weLeft.has(link.id)) setStatus(`${link.name} left.`, 'info', 5000);
    return;
  }
  endGroup();
  const again = back || (!bye && known.find(link.fp)?.places?.length);
  startPairing(`Disconnected: ${reason}. ${again ? 'It connects by itself when it\'s back.' : 'Scan again to reconnect.'}`);
}

function endGroup() {
  for (const link of group?.links ?? []) { uses.drop(link.id); rooms.tell('left', link); }
  group?.leave();
  ways?.close();
  group = ways = gate = null;
  useCamera = usedCamera;
  rooms.changed();
  showLinkState();
  showGate();
  showExposed();
  answerDoor();
}

function disconnect(links) {
  const all = links.length === group.size;
  if (all) keepBack(null);
  if (all || links.some(l => l.id === returning?.id)) stopReturning();
  for (const link of links) {
    endReturn(link);           // this is on purpose
    asIs.delete(link.id);
    if (known.find(link.fp)) weLeft.set(link.id, link.name);
  }
  keepLeft();
  if (!all) return links.forEach(link => group.drop(link));
  endGroup();
  screens.reset();
  startPairing();
}

// Who is here, or what we know of them, has changed.
function showDevices() {
  if (!connected()) return;
  rooms.changed();
  showLinkState();
  showNearby();
  showGate();
  showExposed();
  if (session?.code && $('qr-card').dataset.kind === 'offer') showCode(session.code, 'offer');
  tendCode();
}

function onMessage(link, msg) {
  if (msg.type === 'hello') return onHello(link, msg);
  if (['knock-proof', 'meet'].includes(msg.type)) return;   // about how to connect, and we have
  if (msg.type === 'way') {
    if (typeof msg.back === 'string') onWayBack(link, msg.back);
    gate.receive(link, msg);
    return void ways.receive(link, msg);
  }
  if (msg.type === 'door') return msg.who === undefined ? gate.receiveDoor(link, msg) : onVisitor(link, msg);
  // A report may help to find out what's in the way. Everything else is for the app.
  if (!uses.isReport(link, msg) && gate.holds(link, msg)) return;
  if (msg.type === 'relay') return onRelay(link, msg.relay);
  if (msg.type === 'has-relay') { link.relay = true; return relaySettings.draw(); }
  if (uses.receive(link, msg)) return;
  const room = rooms.receive(link, msg);
  if (msg.type === 'room' || (room && Object.values(APPS).some(app => app.receive?.(room, link, msg)))) return;
  console.log('Ignoring message of type', msg.type);
}

function onHello(link, hello) {
  const theirs = String(hello.version ?? 'unknown').slice(0, 40);
  // Only a device whose own code we used can be a hub: anyone can say they are one.
  const hub = hello.kind === 'hub' && link.byCode;
  group.describe(link, {
    name: cleanName(hello.device), version: theirs, hub, can: believe(hello.can, hub), code: hub ? codeOf(hello.code, link.id) : null,
    has: cleanParts(hello.has), apps: cleanApps(hello.apps),
    joins: !!hello.kind,   // or it can't be introduced to anyone
    relay: typeof hello.relay === 'boolean' ? hello.relay : null,   // does it have one? Null: it doesn't know of such things
    asks: hello.asks === true,                                      // does it ask someone before it uses one for the app?
    guest: hub && hello.as === 'guest',                             // are we only a guest there?
    hello,
  });
  relaySettings.draw();
  if (Gate.atDoor(link)) onDoor(link);
  else if (!link.via) rememberPeer(link);
  if (hello.rolls === true && expectsNames() && !settings.meetsRolls) {
    console.log(`${link.name} can't choose names any more. From now on we listen for that`);
    settings.meetsRolls = true;
    saveSettings(settings);
  }
  const chatHere = rooms.with(link);
  if (link.via) chat.note(chatHere, `Added by ${link.via.name}`);
  if (theirs !== VERSION && theirs !== 'dev' && VERSION !== 'dev') chat.note(chatHere, `${link.name} runs pair2peer ${theirs}; this one runs ${VERSION}.`);
  greet(link);
  if (link.way?.relayed) arrangeReturn(link);
}

// Both sides are proven by now: DTLS matched the fingerprints from the codes. Remember the other
// device only if it keeps its identity too; otherwise it would be a stranger next time anyway. And
// not if a member introduced it: we haven't met it ourselves.
async function rememberPeer(link) {
  const { fp, name, hello, pc, session: s } = link;
  if (hello?.keeps !== true || !known.kept || Gate.atDoor(link) || link.guest) return;
  // Over the internet it may be anywhere, even if its address looks like one from here.
  const far = await (async () => abroad(await pc.getStats(), !!s?.code && reachable(decode(s.code).cands)))().catch(() => null);
  const ours = s?.addresses ?? [], isNew = !known.find(fp)?.places?.length;
  const place = far ? null : link.hub ? { from: ours[0] } : placeOf(hello.place, ours);
  link.placed = !!place;
  await known.remember(fp, name, place, link.hub ? link.code : null, sure.has(link.id) || (s?.shown.read && !s.shown.found && !link.via));
  if (place && isNew) chat.note(rooms.with(link), `From now on this one and ${name} connect by themselves on this Wi-Fi.`);
  showPeers();
}

async function refreshDetails() {
  const link = group?.links[0];
  if (!link?.pc) return;
  const d = await collectDiagnostics(link.pc);
  if (link !== group?.links[0]) return;
  const rows = [
    ['Path', d.path],
    ['Round trip', d.rttMs != null ? `${d.rttMs} ms` : 'measuring…'],
    ['This device', formatEndpoint(d.local)],
    ['Other device', formatEndpoint(d.remote)],
    ['Encryption', [d.dtls?.version, d.dtls?.cipher].filter(Boolean).join(', ') || 'DTLS'],
    ['Servers it asked', [...new Set(link.pc.getConfiguration().iceServers.flatMap(s => s.urls).map(url => /^\w+:([^:?]+)/.exec(url)?.[1]))].join(', ') || 'none'],
    ['Letters go through', mail()?.through.map(url => new URL(url).hostname).join(', ') || 'nobody'],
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
  if (alone() || !invitations) return swapCodes();
  const code = invitations.make(known.fp), url = invitationToLink(code, location.origin + location.pathname);
  session?.invite(decode(code).pwd);
  const [sent, text] = await sendLink(url);
  if (!sent) invitations.drop(code);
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
  $('no-link-text').textContent = !settings.internet ? 'A link needs the internet, and that is switched off in Settings.' : mail() ? 'This device isn\'t online, and a link needs that.' : 'Links work only on secure (https://) pages.';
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
  settings.policy = $('check-new').checked ? 'careful' : 'home';
  saveSettings(settings);
});

$('internet').checked = settings.internet;
$('internet').addEventListener('change', () => {
  settings.internet = $('internet').checked;
  saveSettings(settings);
  if (!settings.internet) letters?.close();
  renewCode(settings.internet ? 'Here is a new code that works on any network.' : 'Here is a new code. It works on the same Wi-Fi only.');
});

const relaySettings = mountRelay({
  root: $('relay'),
  common: COMMON_RELAY && hostOf(COMMON_RELAY),
  get: () => cleanRelay(settings.relay),
  set(relay) {
    settings.relay = relay;
    saveSettings(settings);
    renewCode(relay ? 'Here is a new code that others can reach through the relay.' : 'Here is a new code without the relay.');
  },
  others: () => openLinks().filter(l => l.relay === false),
  give: links => send({ type: 'relay', relay: cleanRelay(settings.relay) }, links),
});

// A device we're connected to offers its relay. It's theirs to give, and ours to take.
async function onRelay(link, offered) {
  const relay = cleanRelay(offered);
  if (!relay || settings.relay || !await askForRelay({ sheet: $('gift'), link, relay })) return;
  settings.relay = relay;
  saveSettings(settings);
  relaySettings.draw();
  send({ type: 'has-relay' }, [link]);
}

// ---------- remembered devices ----------

function showPeers() {
  const peers = known?.peers ?? [];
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
    button.addEventListener('click', async () => { await known.forget(peer.fp); showPeers(); });
    li.append(text, button);
    return li;
  }));
}
identity?.then(id => { known ??= id; showPeers(); });

// A new identity also means devices that remember us no longer recognise us.
async function newIdentity(note) {
  invitations?.clear();
  invitations = null;            // the links say who we were
  await known?.reset();
  identity = Identity.load({ keep: settings.remember });
  known = await identity;
  showPeers();
  if (connected()) setStatus('This applies once nobody is connected any more.', 'info', 6000);
  else startPairing(note);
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
    if (!testing) renewCode('Experiment setting changed, so here is a new code.');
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
  report.own = `${text}${waysInWords(group?.links ?? [])}${report.done ? '' : '\n\n(The test was still running.)'}${before ? `${LOG_TITLE}${before}` : ''}`;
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
  stopPairing();         // it would get in the way of the test
  showView();
  making = startReport().catch(err => {
    console.error('Report failed:', err);
    clearInterval(reportTimer);
    $('report-wait').hidden = true;
    reportStatus(`The test stopped: ${err?.message || err}`, 'error');
    $('report-again').disabled = false;
    return null;
  });
  if (!alone && connected()) others = askForReports({ uses, links: () => group.links.filter(l => !l.hub), list: $('report-others'), onChange() { showReports(); if (report.done) tellDone(); } });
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
    renderQR($('report-code'), frames[i % frames.length]);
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
  tendCode();
  goBack();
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
aboutDevice().then(device => {
  console.log('Running on', describeDevice(device));
  ourName = nameOfModel(device.model) ?? ourName;
});

// What an update would interrupt. Reports and open sheets count too: someone is reading or typing there.
const busy = () => connected() || !!returning || !!linkCode || knocked || testing || ['answered', 'connecting'].includes(session?.phase)
  || !!document.querySelector('dialog[open]');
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

// Closing the page: say goodbye, or others wait half a minute to be sure we're gone. Browsers may keep
// it frozen, connections included, in case someone comes back to it. Nobody can use it meanwhile, so
// that's a goodbye too, and coming back is like opening the app.
window.addEventListener('pagehide', () => {
  keepBackOpen();
  group?.send({ type: 'bye', closing: true });
});
window.addEventListener('pageshow', e => {
  if (!e.persisted || testing) return;
  endGroup();
  screens.reset();
  begin();
});
/** Show a code, and if we were connected to someone through a relay a moment ago, look for that one, too. */
function begin() {
  const to = !linkCode && mail() && savedBack();
  startPairing(to ? `Trying to reach the ${to.name} again…` : '', { tone: 'info' });
  if (to) identity.then(loaded => { known = loaded; goBack(); });
}

document.addEventListener('visibilitychange', () => {
  uses.setAway(document.hidden);
  if (document.visibilityState === 'visible') {
    keepAwake();
    lookNow();
    ways?.nowAll();              // they may have allowed something in the settings
    for (const s of [doorbell, (useCamera || connected()) && session]) if (s) s.scanning = true;
    if (session && useCamera && !screens.depth) startCamera().then(showPhase);
    if (pairing) searchHubs();
  } else {
    keepBackOpen();
    for (const s of [doorbell, session]) if (s) s.scanning = false;
    if (session) scanner?.stop();   // the OS would cut the camera off anyway; restart cleanly on return
  }
});

// A small API for debugging from the console, and for the end-to-end tests.
window.pair2peer = {
  version: VERSION,
  /** Of the code on screen. */
  get phase() { return session?.phase ?? null; },
  /** Who scanned whom, on our first link or else the code on screen. */
  get role() { return (group?.links[0]?.session ?? session)?.role ?? null; },
  get connected() { return connected(); },
  get members() { return group?.links.map(l => ({ name: l.name, fp: bytesToFp(l.fp), hub: l.hub, can: l.can, has: l.has, via: l.via?.name ?? null, relayed: l.way?.relayed ?? null, open: !!l.gate?.open })) ?? []; },
  /** Why some of them aren't connected directly, as far as we know. */
  get ways() { return waysInWords(group?.links ?? []).trim(); },
  get lending() { return uses.lent.map(u => u.part); },
  get code() { return session?.code ?? null; },
  get codeText() { return session?.code ? codeToText(session.code) : null; },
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
  get iceServers() { return (group?.links[0]?.pc ?? session?.peerConnection)?.getConfiguration().iceServers ?? null; },
  accept: bytes => acceptCode(Uint8Array.from(bytes)),
  /** To everyone. */
  send: text => (openLinks().length > 1 ? rooms.all : rooms.list[0])?.send({ type: 'chat', text }) ?? false,
  diagnostics: () => (connected() ? collectDiagnostics(group.links[0].pc) : null),
  selfTest: () => runSelfTest({ iceServers: iceServersFor(settings) }),
  /** Is someone being waited for, whose link opened this page? */
  get waiting() { return session?.waiting ?? false; },
  /** The servers out there that letters go through right now (net/mail.js). */
  get mail() { return letters?.through ?? []; },
  /** To our code, or once we've answered someone, to our reply. */
  get link() { return session?.code ? codeToLink(group?.hub ? group.hub.code : session.code, linkBase()) : null; },
  get peers() { return known?.peers.map(p => ({ name: p.name, fp: bytesToFp(p.fp) })) ?? []; },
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
  if (linkCode) askTabs(linkCode);
  begin();
}
