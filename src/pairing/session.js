// PairingSession: one phone shows a code, whoever scans it shows a reply.
//
// Every device keeps an offer connection open for as long as it is unpaired, and shows its code.
//   - Scan an offer: answer it on a second connection and show that reply. Our offer stays open.
//   - Scan a reply: apply it to our offer connection.
// That is two scans, in either order, and nobody has to decide who goes first. If both scan at the
// same moment, both show replies and up to two connections form; both devices keep the one whose
// offer came from the larger fingerprint (see #accept).
//
// Remembered devices (knownPeers) need one scan. A reply with derived credentials says nothing its
// fingerprint doesn't, so we can write the reply of a device we know ourselves: when something
// connects to our offer, try the ones we remember. The right one connects, and DTLS proves who it is.
//
// All this is about how two devices connect. Whether the other one is welcome is decided elsewhere (../access/policy.js), once we're connected
// and know who it is; `shown` says what it has shown for that.
//
// One scan is usually enough for strangers too (unless the `knock` option is off): whoever scans also sends its reply in
// the ports it connects from (knock.js), and whoever is shown a code listens for that. It is the same
// reply, so if it doesn't get through, scanning it still works.
//
// And where both have met before (`friends`), often none: each calls the other where it was last time,
// on connections of their own (meet.js). Whatever a person scans meanwhile comes first.
//
// With `mail` that holds wherever the two are. Whoever scans also writes its reply to the other one (afar.js), and if there
// is no sign of a direct way, they connect over the internet. A link that someone was sent (invitations.js) goes that way
// from the start.
//
// Events (CustomEvent, details in brackets):
//   code   { bytes, kind }   a new code to display ('offer' or 'answer'); an offer is shown again
//                            with the new address if the device changes networks meanwhile
//   phase  { phase }         starting | offering | answered | connecting | connected | interrupted | closed
//   knock  {}                someone we don't know has scanned our offer: scan their reply
//   open   { channel, pc, early }   the data channel is open; early: messages that already arrived
//   slow   {}                a reply was applied a while ago and there is still no connection
//   silence { code }  we have answered this code, and nobody there reacts
//   old    { minutes, sure }  likewise, and it was made at least that long ago: a picture of it, probably. If `sure`, our offer is on screen
//                            again. Otherwise they may only have to scan our reply
//   gone   {}                the code that we have answered isn't good any more: someone else was quicker, say
//   called {}                a device that we know calls, but we can't tell which one
//   retry  { reason, failures }  an attempt failed before connecting; our offer is on screen again
//   closed { reason }        an established connection ended

import { SEED, credsOf, madeNow, minutesSince, pack, startsAs, withCreds } from '../codec/compact.js';
import { candidateLine, encodeInfo, decode, parseSDP, toSDP, deriveCreds, withIceCreds, hexToBytes, offerId } from '../codec/sdp-codec-v3.js';
import { codeToText } from '../codec/text.js';
import { Guest, Host } from './afar.js';
import { compareBytes, isThis, sameBytes } from './bytes.js';
import { isInvitation } from './invitations.js';
import { findNearby } from './nearby.js';
import { isCard } from './nameplate.js';
import { HUB_UFRAG, whisper } from './whisper.js';
import { answersEarly, askWhereWeAre, letIn, once, withoutRelay } from '../net/relay.js';
import { diagnose, lookAround, traffic } from '../net/trouble.js';
import { Meeting, breathe, getWord, giveWord, placeFrom, portRange, portsOf, waitingCreds } from './meet.js';
import { newConnection } from './room.js';
import { Sockets } from './sockets.js';
import { DOORS, Knocker, KnockReader, LONG, SHORT, agreedCreds, deskId, deskOf, enough, expectsNames, fits, freshCreds, isProof, knockTargets, doorAddresses, goesQuiet, introduction, isAbout, needsDoor, openDoors, opensLate, ownCertificate, ownSha1, proof, proves, splitDoors, wantsNames, whoIsThere } from './knock.js';
import { Reception, Roller } from './names.js';

const GATHER_TIMEOUT_MS = 2500;
const GATHERED_MS = 300;         // no more addresses for this long: Safari takes 3 s to say it has them all
const SOCKETS_MS = 3000;         // give up on knocking if the sockets aren't open by then
const LATE_MS = 8000;            // how much longer to wait for an address if there is none yet
const CALL_AFTER_MS = 300;       // when to connect to a Firefox that has heard our knocks
const SLOW_AFTER_MS = 12000;
const STALL_MS = 10000;          // the network path works but the encrypted channel doesn't open
const KNOCK_POLL_MS = 250;       // how often to look for someone connecting to our offer
const LISTEN_POLL_MS = 25;       // the same, when knocks may carry a reply
const UNSEEN_POLL_MS = 500;      // and while our code isn't on screen
const FEW_KNOCKS = 8;            // more than this is someone sending a reply
const KNOCKS_SETTLE_MS = 400;    // how long to tell the two apart
const KNOCKS_LOST_MS = 2000;     // nothing new for this long: the reply isn't coming that way
const PROOF_AGAIN_MS = 400;
const KNOCK_FOR_MS = 15000;      // when to stop knocking if nobody listens
const DRAW_AFTER_MS = 150;       // when to show our reply, even if we haven't knocked yet
const NOTE_AFTER_MS = 2000;      // still not connected by then: note how the knocks went, for the log
const GUESS_MS = 150;            // how long to try each remembered device, and how many times over
const GUESS_ROUNDS = 3;
const SETTLED_MS = 4000;         // after this long without a channel, believe a new reply instead
const GIVE_UP_MS = 10000;        // both codes scanned, but no path: a browser that blocks us never says so
const REPLY_FOR_MS = 180000;     // how long to keep a reply on screen for the other phone to scan
const FAR_FOR_MS = 20 * 60000;   // the same, if it may have to be sent to someone
const CALL_ON_MS = 2000;         // how often to call at a relay until it lets us in. Firefox gives up after 5 s without news
const LOOK_MS = 1000;            // how often to note what goes over a connection, for when it fails
const WHERE_MS = 400;            // when to ask where a hub is, if it doesn't answer where its code says. It takes a tenth of a second there
const RIVAL_MS = 350;            // two connections formed: how long to wait for the preferred one
const CONNECTED_MS = 700;        // we're connected: how long to put off anything that nobody waits for
// If a device that we know comes later, it calls us. So once is enough. But a browser that can't be called itself has to try until the other one is there.
const CALLS_ONLY = { times: 10, pause: 2000 };
const CALL_AGAIN_MS = 10000;     // at most this often, for someone who keeps switching between apps
const BUSY_MS = 15000;           // someone has scanned our code: how long until we call again
// They know that we're here, by mail. How long the direct way gets before we try everything else: if nothing of us seems to
// get there, if some of our knocks were answered, and if there's a path that only needs to be encrypted.
const NO_SIGN_MS = 1200, SIGN_MS = 4000, PATH_MS = 8000;
const VISIT_MS = 5000;           // whoever was connecting by mail has failed: how long to wait for another try
const MOST_CODES = 3;            // of ours whose owners may still write to us
// A code on a screen is made anew every five minutes. So one that is older comes from a picture, and if nothing happens then, that's why.
const OLD_MIN = 15, OLD_AFTER_MS = 3000, OLD_AFTER_LETTERS_MS = 4000;

const sleep = ms => new Promise(r => setTimeout(r, ms));
// A reply names the code that it answers by this id, or by this one if it leaves the start of the encryption to us.
const youStart = id => id ^ 0xffff;
const iceUp = pc => pc.iceConnectionState === 'connected' || pc.iceConnectionState === 'completed';
const isHome = c => c.kind === 'host';
const isV4 = c => /^[\d.]+$/.test(c.addr);
// Chrome sometimes loses the first message on a new channel. And Safari may say that one is open that no longer is.
const sayTwice = (channel, message) => {
  const say = () => { try { if (channel.readyState === 'open') channel.send(message); } catch { /* they have gone */ } };
  say();
  setTimeout(say, PROOF_AGAIN_MS);
};
const toB64 = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes)));
/** The same code, whenever it was made? */
const sameOffer = (a, b) => !!a && a.ufrag === b.ufrag && a.pwd === b.pwd && sameBytes(a.fp, b.fp) && JSON.stringify(a.cands) === JSON.stringify(b.cands);
// Has this one been told to ask a server where it is?
const asks = pc => (pc.getConfiguration?.().iceServers ?? []).length > 0;
/**
 * An IPv6 address is good everywhere: no router puts another one in its place, or picks a port of its own. So where both have
 * one, two devices can call each other even on mobile networks that let nobody in otherwise. At home it isn't needed, and it
 * makes the code a good deal longer. So it's in a code only if that is to work from outside, as a place where we are seen; and
 * not before a server has answered, since until then it's the one for those who are here.
 */
const GLOBAL_V6 = /^[23][0-9a-f]{3}:/i, MOST_V6 = 2;    // of the Wi-Fi and of a mobile network
export const placesToCall = (cands, anywhere) => {
  const rest = cands.filter(c => c.kind === 'relay' || !c.addr.includes(':'));    // a relay may have nothing else
  if (!anywhere || cands.every(isHome)) return rest;
  const v6 = cands.filter(c => c.kind !== 'relay' && GLOBAL_V6.test(c.addr));
  return [...rest, ...v6.filter((c, i) => v6.findIndex(o => o.addr === c.addr) === i).slice(0, MOST_V6).map(c => ({ ...c, kind: 'srflx' }))];
};
/** With a single relay a code is short enough: they all lead to us. The first one was the quickest. */
const oneRelay = cands => cands.filter((c, i) => c.kind !== 'relay' || cands.findIndex(o => o.kind === 'relay') === i);

/** One certificate for every connection, so every code this device shows has the same fingerprint. */
export async function makeCertificate({ expires } = {}) {
  try {
    return await RTCPeerConnection.generateCertificate({ name: 'ECDSA', namedCurve: 'P-256', ...(expires && { expires }) });
  } catch {
    return null;   // each connection then gets its own certificate; pairing still works
  }
}

/** Resolves once `pc` knows its addresses. `all`: also those that only a server can tell, if it has any. */
export function waitForGathering(pc, ms = GATHER_TIMEOUT_MS, quietMs = GATHERED_MS, all = true) {
  if (pc.iceGatheringState === 'complete' || pc.signalingState === 'closed') return Promise.resolve();
  return new Promise(resolve => {
    let quiet;
    const servers = all && asks(pc) ? pc.getConfiguration().iceServers.flatMap(s => s.urls) : [];
    const last = servers.some(url => /^turn/.test(url)) ? 'relay' : servers.length ? 'srflx' : null;
    let enough = !last;
    const found = e => {
      if (!e.candidate?.candidate) return;
      enough ||= e.candidate.candidate.includes(` typ ${last}`);
      if (!enough) return;
      clearTimeout(quiet);
      quiet = setTimeout(done, quietMs);
    };
    const done = () => {
      clearTimeout(timer);
      clearTimeout(quiet);
      pc.removeEventListener('icecandidate', found);
      pc.removeEventListener('icegatheringstatechange', check);
      pc.removeEventListener('signalingstatechange', check);
      resolve();
    };
    const check = () => {
      if (pc.iceGatheringState === 'complete' || pc.signalingState === 'closed') done();
    };
    const timer = setTimeout(done, ms);
    pc.addEventListener('icecandidate', found);
    pc.addEventListener('icegatheringstatechange', check);
    pc.addEventListener('signalingstatechange', check);
  });
}

/** For one of many connections, on this network only. */
export const gatherQuickly = pc => waitForGathering(pc, GATHER_TIMEOUT_MS, 100);

/**
 * Applies `desc` as the local description with ICE credentials derived from the fingerprint, which
 * then needn't be sent: 21 bytes less, and a reply that a device knowing the fingerprint can write
 * itself. Falls back to the browser's own credentials if it refuses. Resolves to whether it worked.
 */
export async function setLocalDerived(pc, desc, expected = deriveCreds(parseSDP(desc.sdp).fp)) {
  try {
    await pc.setLocalDescription({ type: desc.type, sdp: withIceCreds(desc.sdp, expected) });
    const actual = parseSDP(pc.localDescription.sdp);
    return actual.ufrag === expected.ufrag && actual.pwd === expected.pwd;
  } catch {
    await pc.setLocalDescription(desc);
    return false;
  }
}

let choosing = null;
/**
 * Does this browser let a page choose its ICE credentials? Chrome is going to stop that (names.js). Asks it once, on a
 * connection that isn't used. Rejects if there's no telling, for lack of connections, say.
 */
export function canChoose() {
  return choosing ??= (async () => {
    const pc = newConnection();
    try {
      pc.createDataChannel('x');
      return await setLocalDerived(pc, await pc.createOffer());
    } finally {
      pc.close();
    }
  })().catch(err => { choosing = null; throw err; });
}

// `reply` for one of our offers, `info` for a reply of ours: what the other side's code says.
function attemptOf({ pc, reply, info = reply.info, seen = null }) {
  const home = cands => [...new Set(cands.filter(isHome).map(c => c.addr))];
  return { ours: home(pc.localDescription ? parseSDP(pc.localDescription.sdp).cands : []), theirs: home(info.cands), seen };
}

/** The reply a remembered device sends, written from its fingerprint alone. */
export const expectedReply = fp => ({ type: 'answer', ...deriveCreds(fp), fpAlg: 'sha-256', fp, cands: [] });

export class PairingSession extends EventTarget {
  #iceServers;
  #certificate;
  #canDerive;
  #knownPeers;
  #offer = null;       // { pc, doors, code, far, derived, reply: { info, bytes, scanned } | null, knocks: Set }
  #reply = null;       // { pc, code, to: <offer bytes>, fp }
  #link = null;        // the connection in use: { pc, channel, role, fp }
  #held = null;        // an open connection waiting to see whether the preferred one opens too
  #phase = 'starting';
  #shown = null;
  #fp = null;
  #sha1 = null;        // of our certificate, once a code of ours or someone else's says it
  #myFps = [];
  #failures = 0;
  #slowTimer = null;
  #queue = Promise.resolve();
  #closed = false;
  #knocking;
  #names;
  #faceToFace;         // () => do both cameras see the other screen? Then the second scan needs no one's help
  #scanning;           // is a scan likely? Then have the sockets to knock with ready
  #resting = false;    // can nobody see this page?
  #given;              // sockets that outlive this session (sockets.js),
  #own = null;         // or those that don't
  #knocker = null;
  #canAgree = null;    // resolves to whether we can use the credentials agreed for knocking
  #nameable = false;   // the same, once we know
  #friends;
  #meeting = null;
  #calledAt = -Infinity;
  #place = null;
  #patient;
  #mail; #afar; #invitations; #more; #compact; #rooms; #name;
  #hosts = new Map();  // the password of a code of ours, or of an invitation -> its Host
  #visitTimer = null;

  /**
   * `knownPeers`: fingerprints of the devices we remember, whose replies needn't be scanned. `friends`:
   * those of them to connect to without any scan, as { fp, places, name, quiet } (meet.js). `names`: someone may scan our
   * code with the Chrome that stops pages choosing ICE credentials (names.js). In Chrome: be that one. `sockets`: a Sockets to use, which
   * goes by our waitingCreds(). It's still there after this session. `iceServers`:
   * see ../net/relay.js. A code is shown before they have answered, and again after that, unless `patient`.
   * `mail`: see ../net/mail.js, or null: then only the two devices take part. `afar`: () => the `iceServers` for connections that are set up by
   * mail. `invitations`: see invitations.js. `more()`: once someone has got in, is there going to be another code for the next one?
   * `compact`: show codes of the kind in ../codec/compact.js where possible. `rooms()`: how many bytes such a code may have, in a picture of the size we
   * want and in the next larger ones; `name()`: what to call us.
   */
  constructor({ iceServers = [], certificate = null, useDerivedCreds = true, knownPeers = () => [], friends = () => [], knock = true, scanning = true, sockets = null, faceToFace = () => false, names = false, patient = false, mail = null, afar = () => [], invitations = null, more = () => false, compact = true, rooms = () => [], name = () => '' } = {}) {
    super();
    this.#mail = mail;
    this.#afar = afar;
    this.#invitations = invitations;
    this.#more = more;
    this.#compact = compact;
    this.#rooms = rooms;
    this.#name = name;
    this.#iceServers = iceServers;
    this.#certificate = certificate;
    this.#canDerive = useDerivedCreds;
    this.#knownPeers = knownPeers;
    this.#friends = friends;
    this.#scanning = scanning;
    this.#given = sockets;
    this.#faceToFace = faceToFace;
    this.#patient = patient;
    this.#knocking = knock;
    this.#names = names && this.#knocking;
    if (this.#rolls) this.#canDerive = false;
  }

  get phase() { return this.#phase; }
  /** Our addresses on this network, as far as the browser tells. */
  get addresses() {
    const { sdp } = (this.#link ?? this.#offer)?.pc.localDescription ?? {};
    return sdp ? [...new Set(parseSDP(sdp).cands.filter(c => isHome(c) && isV4(c)).map(c => c.addr))] : [];
  }
  /** Does the browser see a network that this device is on? Null until there's a code to show, as it takes a moment to find out. */
  get onNetwork() { const { code, pc } = this.#reply ?? this.#offer ?? {}; return code ? /^a=candidate:/m.test(pc.localDescription.sdp) : null; }
  /** How it stands with the connection we are trying to make: { ours, theirs, seen }, addresses at home and traffic() so far, or null. */
  get attempt() {
    const connection = this.#reply ?? (this.#offer?.reply && this.#offer);
    return connection?.pc ? attemptOf(connection) : null;
  }
  /** Did we connect without a scan? */
  get met() { return !!this.#link?.met; }
  /**
   * What the other one has shown apart from its key, for whoever decides about it (../access/policy.js). `code`: it has read ours, or it has a link
   * from here. `read`: we've read its. If neither is so, we've met as two that know each other. `found`: we've only read what it says in the network
   * (nameplate.js), and there anybody could say that.
   */
  get shown() { const { role, read, found } = this.#link ?? {}; return { code: role === 'offerer' && !this.met, read: !!read && !this.met, found: !!found }; }
  /** Once connected, what to tell the other one: where it can call us, as { at, ports, open } (sockets.js); without ports if we can only call; null if neither. */
  get place() { return this.#place; }
  /** Can we and a device we know find each other here without a scan? One of us has to be one that can be called. */
  canFind({ places, code }) {
    const place = placeFrom(places, this.addresses);
    return !!place && (!!code || (this.#canCall && (!!place.at || !needsDoor())));
  }
  // Safari's engine up to 26 goes deaf when it calls: then nobody could scan our code any more.
  get #canCall() { return this.#knocking && !!this.#certificate && this.#nameable && !goesQuiet(); }
  get role() { return this.#link?.role ?? (this.#offer?.reply ? 'offerer' : this.#reply ? 'answerer' : null); }
  get code() { return this.#shown; }
  /** Is our reply on its way over the network, so that the second scan may not be needed? */
  get sending() { return !!this.#reply?.knocks; }
  /** Are we answering someone with a relay? Then our reply does its work from anywhere, and for a good while. */
  get far() { return !!this.#reply?.far; }
  /** Has a link brought us here (invitations.js)? And isn't the one who sent it there yet? */
  get visits() { return !!this.#reply?.invited; }
  get waiting() { return this.visits && !this.#reply.heard; }
  /** Is this the code that we are answering? */
  answers(bytes) { return !!(this.#reply?.code || this.#reply?.invited) && sameBytes(bytes, this.#reply.to); }
  /** Are we answering a hub? It needs no second scan, only to be in reach. */
  get toHub() { return !!this.#reply?.hub; }
  get fingerprint() { return this.#fp; }
  get peerFingerprint() { return this.#link?.fp ?? null; }
  /** The SHA-1 of the same certificate, if that has come up. */
  get peerSha1() { return this.#link?.sha1 ?? null; }
  /** What the code that we are answering calls its device, or ''. */
  get theirName() { return this.#reply?.info.name ?? ''; }
  get peerConnection() { return (this.#link ?? this.#reply ?? this.#offer)?.pc ?? null; }
  get channel() { return this.#link?.channel ?? null; }
  get iceServers() { return this.#iceServers; }

  /**
   * Show our offer, or reply to `link` (the code from a link that opened the app). Resolves once a
   * code is on screen, to the result for `link` if there was one.
   */
  start(link = null) {
    return this.#enqueue(async () => {
      const outcome = link ? await this.#accept(link) : null;
      for (const { secret } of this.#invitations?.list ?? []) this.#hostAt(secret);
      if (this.#reply?.invited) return outcome;     // there's nothing to scan, neither here nor there
      await this.#makeOffer();
      return outcome;
    });
  }

  /**
   * Feed every scanned (or pasted) code here. Resolves to { result }: answered, connecting,
   * restarted, duplicate, stale (a reply to a code we no longer show), own-code, ignored, invalid, unsupported, error or closed.
   */
  accept(bytes) {
    return this.#enqueue(() => this.#accept(bytes));
  }

  /** Someone gets a link with this secret (invitations.js). */
  invite(secret) { this.#hostAt(secret); }

  /** Call the devices we know, again and now. */
  meet() {
    this.#stopMeeting();
    this.#calledAt = -Infinity;
    this.#getReady();
  }

  /** Can someone see our code? If not, look less often whether anybody has scanned it. */
  onScreen = true;

  /** The camera is on. Scanning works either way, but is quicker when we expect it. */
  set scanning(on) {
    this.#scanning = on;
    if (on && this.#offer?.code) this.#getReady();
  }
  /** Nobody can see this page now, and it may stop at any time: call nobody, and don't answer anyone either. */
  rest() {
    this.#resting = true;
    this.#stopMeeting();
    if (!this.#knocker?.usedFor) this.#stopKnocker();
  }
  /** And now somebody can. */
  goOn() {
    this.#resting = false;
    if (this.#offer?.code) this.#getReady();
  }

  close() {
    this.#closed = true;
    clearTimeout(this.#slowTimer);
    for (const c of [this.#offer, this.#reply, this.#link]) this.#drop(c);
    this.#offer = this.#reply = this.#link = null;
    this.#stopKnocker();
    this.#stopMeeting();
    this.#closeHosts();
    this.#setPhase('closed');
  }

  // ---------- internals ----------

  #enqueue(fn) {
    const run = this.#queue.then(fn);
    this.#queue = run.catch(() => {});
    return run;
  }

  #emit(type, detail = {}) {
    this.dispatchEvent(new CustomEvent(type, { detail }));
  }

  #setPhase(phase) {
    if (phase === this.#phase) return;
    this.#phase = phase;
    clearTimeout(this.#slowTimer);
    if (phase === 'connecting') this.#slowTimer = setTimeout(() => this.#emit('slow'), SLOW_AFTER_MS);
    this.#emit('phase', { phase });
  }

  // What the screen shows: our reply if we have scanned someone, otherwise our offer. Nothing if a link has brought us here.
  #show() {
    if (this.#reply?.invited) return;
    const [source, kind] = this.#reply?.code ? [this.#reply, 'answer'] : [this.#offer, 'offer'];
    if (kind === 'offer' && source?.code && !source.derived && this.#knocking) this.#hostAt(source.secret, source);
    if (!source?.code || sameBytes(source.code, this.#shown)) return;
    this.#shown = source.code;
    this.#emit('code', { bytes: source.code, kind });
  }

  // A connection of ours, plus `fields`. Operations on a closed RTCPeerConnection never finish, and
  // we close connections whenever another one wins, so every wait on one goes through until().
  #open(fields, servers) {
    const pc = this.#newPc(servers);
    let drop;
    const dropped = new Promise((_, reject) => { drop = () => reject(new Error('replaced by another connection')); });
    dropped.catch(() => {});
    return { pc, drop, until: promise => Promise.race([promise, dropped]), ...fields };
  }

  #newPc(iceServers = this.#iceServers) {
    const config = { iceServers };
    if (this.#certificate) config.certificates = [this.#certificate];
    const pc = newConnection(config);
    if (iceServers.length) letIn(pc);
    this.#follow(pc);
    return pc;
  }

  #follow(pc) {
    const onState = () => this.#onState(pc);
    pc.addEventListener('connectionstatechange', onState);
    pc.addEventListener('iceconnectionstatechange', onState);   // some browsers report trouble here first
  }

  #drop(connection) {
    if (!connection) return;
    this.#stopTimers(connection);
    this.#stopListening(connection);
    connection.guest?.close();
    connection.search?.abort();
    if (!connection.pc) return;
    connection.pc.close();
    connection.drop?.();
    // close() fires no events (by spec), so wake waitForGathering() on this connection ourselves.
    connection.pc.dispatchEvent(new Event('signalingstatechange'));
  }

  // Nobody else is expected at this offer.
  #stopListening({ doors = [], reception = null }) {
    for (const door of doors) door.close();
    reception?.close();
  }

  #stopTimers(connection) {
    for (const timer of ['timer', 'stallTimer', 'giveUpTimer', 'busyTimer', 'lookTimer', 'callTimer', 'afarTimer', 'oldTimer', 'whereTimer']) clearTimeout(connection[timer]);
  }

  #noteFingerprint(pc) {
    this.#fp = parseSDP(pc.localDescription.sdp).fp;
    if (!this.#myFps.some(fp => sameBytes(fp, this.#fp))) this.#myFps.push(this.#fp);
  }

  // After a failure use the browser's own random credentials, so that nothing left over from the
  // last attempt can get mixed up with the next.
  // An offer that listens for knocks needs them too: its password is what the knocker proves to know.
  // A reply sent by knocking uses the credentials `agreed` for that instead, if the browser allows it, and so does an offer whose code
  // says only a number that they follow from. And a reply that has to have credentials of its own (`own`) uses the browser's, or those.
  async #setLocal(pc, desc, { agreed = null, own = false } = {}) {
    let derived = false;
    const secret = own || (this.#knocking && desc.type === 'offer');
    if (agreed && await this.#agreeable()) await setLocalDerived(pc, desc, agreed);
    else if (!secret && !agreed && this.#canDerive && this.#failures === 0) derived = this.#canDerive = await setLocalDerived(pc, desc);
    else await pc.setLocalDescription(desc);
    this.#noteFingerprint(pc);   // before anything can connect
    return derived;
  }

  // ---------- our offer ----------

  async #makeOffer() {
    if (this.#closed || this.#link) return;
    this.#drop(this.#offer);
    const offer = this.#offer = this.#open({ code: null, seed: null, sha1: null, said: null, made: 0, derived: false, ids: new Set(), deskIds: new Set(), reply: null, knocks: new Set(), reader: null, doors: [], reception: null });
    const { pc, until } = offer, shown = new Promise(resolve => { offer.onShown = resolve; });
    this.#watchChannel(offer, pc.createDataChannel('pair2peer'));
    // As soon as we know where we are, we can call whoever we've met there. Anything that takes long has to wait until there's a code.
    const look = () => { if (offer === this.#offer && !offer.code && this.#knowsSomebody) { pc.removeEventListener('icecandidate', look); this.#getReady(shown); } };
    pc.addEventListener('icecandidate', look);
    try {
      // (An offer that is to be reached at a relay needs the other kind of code, and shouldn't change from one to the other: whoever has scanned
      // it goes by what that said.)
      if (this.#compact && this.#knocking && !this.#iceServers.length) offer.sha1 = this.#sha1 ??= await until(ownSha1(this.#certificate));
      const seed = offer.sha1 && await until(this.#agreeable()) ? crypto.getRandomValues(new Uint8Array(SEED)) : null;
      const agreed = seed && await until(credsOf(seed, offer.sha1));
      offer.derived = await until(this.#setLocal(pc, await until(pc.createOffer()), { agreed }));
      offer.secret = parseSDP(pc.localDescription.sdp).pwd;
      if (offer.secret === agreed?.pwd) offer.seed = seed;
      const doors = this.#knocking && !this.#rolls ? this.#openDoors(offer) : null;
      if (offer.sha1) this.#rooms();                 // that takes a moment the first time, and now there's nothing to do but wait
      await until(waitForGathering(pc, GATHER_TIMEOUT_MS, GATHERED_MS, this.#patient));
      await until(doors);
      if (this.#knocking && (offer.doors.length || !needsDoor())) offer.reader = new KnockReader(parseSDP(pc.localDescription.sdp).pwd, offer.doors.length || 1);
    } catch (err) {
      if (offer === this.#offer) throw err;   // otherwise we connected or closed meanwhile
    }
    if (this.#closed || offer !== this.#offer) return;
    const publish = offer.publish = () => {
      if (offer !== this.#offer || this.#link) return;
      const info = parseSDP(pc.localDescription.sdp);
      offer.far = !info.cands.every(isHome);
      const home = placesToCall(info.cands.filter(isHome), false), others = doorAddresses([...offer.doors, ...offer.reception?.desk ?? []], home);
      const { sha1, seed } = offer, made = offer.made = madeNow();
      // Only addresses at which someone can knock, if there are any: one more may be a moment behind.
      const cands = [...others.length ? home.filter(c => others.some(o => o.addr === c.addr)) : home, ...others];
      const compact = sha1 && pack({ ...info, cands, sha1, seed, made, quiet: expectsNames(), name: this.#name() }, this.#rooms());
      info.cands = [...oneRelay(placesToCall(info.cands, asks(pc))), ...others];
      offer.code = compact || encodeInfo(info, 'offer', { derived: offer.derived, includeIPv6: true });
      const shown = decode(offer.code);
      offer.said = shown.fp;
      offer.ids.add(offerId(shown));
      if (offer.reception) offer.deskIds.add(deskId(shown));
      this.#show();
    };
    // An address found later: the phone changed networks (Chrome gathers again when it does), or
    // gathering was slow. Same connection and credentials, so the earlier code still works too. And there may be somebody we know where we are now.
    pc.addEventListener('icecandidate', e => { if (!e.candidate) return; publish(); if (offer === this.#offer) this.#getReady(); });
    publish();
    if (!this.#reply) this.#setPhase('offering');
    offer.onShown();
    this.#getReady();
    this.#watchForKnocks(offer);
  }

  async #openDoors(offer) {
    const doors = await openDoors(offer.pc, waitForGathering);
    const reception = this.#names && expectsNames() && doors.length === DOORS
      ? await new Reception(reply => offer.onReply?.({ ...reply, setup: 'passive' })).open(offer.pc, waitForGathering).catch(err => console.warn('No reception:', err)) : null;
    if (offer === this.#offer) Object.assign(offer, { doors, reception });
    else for (const door of [...doors, ...reception ? [reception] : []]) door.close();
  }

  // Put a reply on our offer connection. A guess stays provisional, so it can be replaced.
  async #applyReply(offer, reply) {
    const { pc, until } = offer;
    const before = offer.reply;
    offer.reply = reply;   // first: the channel can open while we wait
    try {
      const apply = type => until(pc.setRemoteDescription({ type, sdp: toSDP(reply.info) }));
      try {
        await apply(reply.scanned ? 'answer' : 'pranswer');
      } catch (err) {
        // Firefox up to 146 has no provisional answers. A knocked reply has a checksum, so trust that.
        if (!reply.knocked || err.name !== 'NotSupportedError' || pc.signalingState !== 'have-local-offer') throw err;
        reply.final = true;
        await apply('answer');
      }
      if (iceUp(pc)) this.#settle(offer);
    } catch (err) {
      offer.reply = before;
      throw err;
    }
  }

  // The path works with the reply we applied: make it final, and expect the channel soon.
  #settle(offer) {
    const { pc, reply } = offer;
    if (!offer.settled) {
      offer.settled = performance.now();
      this.#setPhase('connecting');
      offer.stallTimer = setTimeout(() => this.#attemptFailed(offer, 'the encrypted channel did not open'), STALL_MS);
    }
    // The path can work before the browser is done with a provisional reply. Then #applyReply() comes here again.
    if (reply.scanned || reply.final || pc.signalingState !== 'have-remote-pranswer') return;
    reply.final = true;
    pc.setRemoteDescription({ type: 'answer', sdp: toSDP(reply.info) }).catch(err => this.#attemptFailed(offer, err.message));
  }

  // Whoever has our code checks our offer connection as soon as they answer, and the browser lists
  // them as a remote candidate even though we haven't scanned their reply. (In a browser that
  // doesn't, scanning works as always; there are just no hints and no shortcut.)
  #watchForKnocks(offer) {
    const waiting = () => offer === this.#offer && !this.#link && !offer.settled && !offer.reply?.scanned;
    let someoneNew = false, heard = -Infinity;
    const pause = () => (!this.onScreen && performance.now() - heard > KNOCK_FOR_MS ? UNSEEN_POLL_MS : offer.reader ? LISTEN_POLL_MS : KNOCK_POLL_MS);
    const onReply = offer.onReply = reply => this.#onKnocks(offer, reply, waiting).catch(err => console.warn('Reply by knocking not used:', err));
    const look = async () => {
      if (!waiting()) return;
      if (offer.sha1 && offer.made !== madeNow()) offer.publish();      // the same code, but whoever reads it can tell that it isn't an old one
      try {
        // Chrome also lists who calls the offer itself, such as a phone that doesn't knock.
        const atOffer = [...(await offer.pc.getStats()).values()].filter(s => s.type === 'remote-candidate');
        const atDoors = await Promise.all(offer.doors.map(door => door.callers()));
        for (const { id } of [...atOffer, ...atDoors.flat(), ...offer.reception?.visited ? [{ id: 'reception' }] : []]) {
          if (offer.knocks.has(id)) continue;
          offer.knocks.add(id);
          heard = performance.now();
          someoneNew = true;
          this.#stopMeeting();   // whoever is standing here comes first
          clearTimeout(offer.busyTimer);
          offer.busyTimer = setTimeout(() => this.#getReady(), BUSY_MS);
        }
        // From outside anyone may call the offer itself, and a relay may let them. Then it takes the second scan: nobody gets in
        // from out there who only has our code. (Doors are at home.)
        const reply = offer.doors.length || !offer.far ? await offer.reader?.hear(atDoors.length ? atDoors : [atOffer]) : null;
        if (reply && waiting()) await onReply(reply);
        if (someoneNew && waiting() && !this.#stillKnocking(offer)) {
          someoneNew = false;
          const known = !offer.far && !(needsDoor() && offer.doors.length) && await this.#recognise(offer, waiting).catch(err => { console.warn('Recognising failed:', err); return false; });
          if (!known && waiting()) {
            if (offer.reader?.count > FEW_KNOCKS) console.log(`Heard ${offer.reader.count} knocks, but no reply in them`);
            this.#emit('knock');
          }
        }
      } catch (err) {
        console.warn('Watching for connections stopped:', err);
        return;
      }
      offer.timer = setTimeout(look, pause());
    };
    offer.timer = setTimeout(look, pause());
  }

  // Is a reply coming in, so that anything else should wait? A plain connection knocks once or twice.
  #stillKnocking({ reader, reception }) {
    return !!reception?.busy || (!!reader && reader.quiet() < (reader.count > FEW_KNOCKS ? KNOCKS_LOST_MS : KNOCKS_SETTLE_MS));
  }

  // We've scanned someone's code, and they ours. Is it our offer that counts? It's the one whose code says the larger fingerprint: that's what both of us know.
  get #leads() { return compareBytes(this.#offer?.said ?? this.#fp, this.#reply.fp) > 0; }

  // The other device's reply, as if we had scanned it, but provisional and still to be proven.
  async #onKnocks(offer, info, waiting) {
    // If we have scanned someone as well, only one of us should listen: the one whose offer wins.
    if (this.#reply && !this.#leads) return;
    await this.#enqueue(async () => {
      if (waiting()) await this.#applyReply(offer, { info, bytes: null, scanned: false, knocked: true, at: performance.now() }).catch(err => { if (waiting()) throw err; });
    });
  }

  async #recognise(offer, waiting) {
    for (let round = 0; round < GUESS_ROUNDS; round++) {
      for (const fp of this.#knownPeers()) {
        await this.#enqueue(async () => {
          if (!waiting()) return;
          await this.#applyReply(offer, { info: expectedReply(fp), bytes: null, scanned: false }).catch(err => { if (waiting()) throw err; });
        });
        for (const until = Date.now() + GUESS_MS; Date.now() < until && waiting();) await sleep(10);
        if (!waiting()) return true;
      }
    }
    return false;
  }

  // ---------- codes we scan ----------

  async #accept(bytes) {
    if (this.#closed) return { result: 'closed' };
    let info;
    try {
      info = decode(bytes);
    } catch (error) {
      return { result: error.name === 'UnsupportedFormatError' ? 'unsupported' : 'invalid', error };
    }
    const mine = this.#certificate?.getFingerprints?.().find(f => f.algorithm === 'sha-256')?.value;
    if (info.fpAlg === 'sha-1') this.#sha1 ??= await ownSha1(this.#certificate);
    if (this.#isMine(info.fp) || (mine && sameBytes(hexToBytes(mine), info.fp))) return { result: 'own-code' };
    if (this.#link || this.#held) return { result: 'ignored' };
    if (info.type === 'answer') return this.#onReply(info, bytes);
    // A camera that goes on looking at it reads it again and again. So don't work out the password each time.
    if (sameBytes(bytes, this.#reply?.to) && !this.#reply.failed) return { result: 'duplicate' };
    info = await withCreds(info);
    return this.#closed || this.#link || this.#held ? { result: 'ignored' } : this.#onOffer(info, bytes);
  }

  async #onOffer(info, bytes, since = performance.now()) {
    const again = sameOffer(this.#reply?.info, info);
    if (again && !this.#reply.failed) return { result: 'duplicate' };
    if (isInvitation(info) && this.#mail) return this.#visit(info, bytes);
    // Firefox hears only those who go by the name it expects. If we can't, ask for the second scan now.
    const byName = this.#rolls && deskOf(info).length > 0;
    let knocks = this.#canKnockAt(info) && !(this.#faceToFace() && goesQuiet()) && (byName || !wantsNames(info) || await this.#agreeable());
    // A code that works from outside can be answered from anywhere, again and again, for as long as the connection lasts: someone taps
    // the link once more, say. If those replies had the same credentials, as they do when they follow from the code or the device,
    // the browser there would take the new one for us and send to that one from then on. So this takes credentials of its own,
    // and a longer message to knock with.
    const own = !info.cands.every(isHome), length = own ? LONG : SHORT;
    if (own && opensLate() && knockTargets(info).length < DOORS) knocks = false;     // that would take too many sockets there
    if (knocks && opensLate()) {
      await Promise.race([this.#prepareKnocker(length), sleep(SOCKETS_MS)]);
      if (this.#link || this.#closed) return { result: 'ignored' };
      const ready = this.#knocker?.sockets?.ready ?? 0;
      if (ready < enough(length)) {
        // An iPhone may open them one after the other. The connection for our reply would have to queue up behind them,
        // and a reply that says nothing of where we are is of no use to anyone.
        console.log(`Only ${ready} of ${this.#knocker?.size ?? 0} sockets were ready in time, so there's no knocking`);
        knocks = false;
        this.#stopKnocker();
      }
    }
    this.#stopMeeting();
    const guest = (again && this.#reply.guest) || this.#guestAt(info);   // the same one if we make the reply anew
    if (this.#reply) this.#reply.guest = null;
    this.#drop(this.#reply);
    // A hub hears us wherever we call from, so there it doesn't matter.
    const hub = info.ufrag === HUB_UFRAG, servers = hub ? [] : once([...this.#iceServers, ...askWhereWeAre(info)]), waits = answersEarly(info.cands);
    const old = info.compact && minutesSince(info.made) >= OLD_MIN;
    const reply = this.#reply = this.#open({ code: null, to: bytes, info, since, fp: info.fp, old, knocks, byName, waits, hub, guest }, servers);
    const { pc, until } = reply;
    pc.addEventListener('datachannel', e => this.#watchChannel(reply, e.channel));
    this.#noteTraffic(reply);
    try {
      // Firefox slows down for seconds when checks reach it before it has our reply. So don't send any,
      // and let it find us; unless our own addresses are hidden, and only we can find it. (Another
      // Firefox would rather give up than wait like this.) What takes so long is the encryption: we start
      // it as soon as there's a path, and then try again less and less often. If it has a desk, we can leave
      // that to Firefox, because it knows the reply to be ours by its id.
      const wait = !byName && (info.quiet || /^[0-9a-f]{8}$/.test(info.ufrag)) && !/Firefox/.test(navigator.userAgent);
      const { main, doors } = splitDoors(info.cands), far = main.filter(c => !isHome(c));
      // Under a new name each time, or Chrome and Safari take it for the one they have given up on.
      let named = 0;
      const add = cands => { for (const c of cands) pc.addIceCandidate({ candidate: candidateLine(c, named++), sdpMid: '0' }).catch(() => {}); };
      const call = () => add(main.filter(isHome));
      if (wait) reply.call = call;
      // A relay lets us in only once it has our reply, so there we can start calling right away. And we go on until then: a
      // connection that has given up can't be reached any more, or in some browsers comes back with another name.
      reply.far = far.length > 0;
      if (reply.far) reply.callTimer = setInterval(add, CALL_ON_MS, far);
      await until(pc.setRemoteDescription({ type: 'offer', sdp: toSDP({ ...info, cands: wait ? far : main, setup: byName || waits ? 'active' : null }) }));
      const ours = await until(pc.createAnswer());
      const agreed = !reply.knocks ? null : !own ? await agreedCreds(info.pwd) : fits(parseSDP(ours.sdp)) ? null : freshCreds();
      const derived = await until(this.#setLocal(pc, ours, { agreed, own }));
      // Now rather than when we knock: the channel mustn't open before we can prove ourselves.
      if (reply.knocks) {
        const { fp } = parseSDP(pc.localDescription.sdp);
        reply.proof = ownCertificate(this.#certificate).then(cert => proof(info.pwd, info.fp, fp, cert));
        if (doors.length) reply.knocking = this.#knock(reply, info);   // it doesn't matter there where we are ourselves
      }
      await until(waitForGathering(pc));
      if (opensLate() && !parseSDP(pc.localDescription.sdp).cands.length) await until(waitForGathering(pc, LATE_MS));
      const answer = parseSDP(pc.localDescription.sdp);
      if (wait && !answer.cands.some(c => isHome(c) && isV4(c))) call();
      if (reply.hub) {
        whisper(info, pc.localDescription.sdp).catch(err => console.warn('Whispering failed:', err));   // it names our ports
        reply.whereTimer = setTimeout(() => this.#askWhere(reply).catch(err => console.warn('Could not ask where the hub is:', err)), WHERE_MS);
      }
      if (this.#link) return { result: 'answered' };   // a device that knows us was that quick
      if (this.#closed || reply !== this.#reply) return { result: 'ignored' };
      const sha1 = info.compact && !derived ? this.#sha1 : null;      // they know us by what our own code says, and that's what it is
      reply.code = encodeInfo({ ...answer, cands: oneRelay(placesToCall(answer.cands, asks(pc))) }, 'answer', { derived, sha1, includeIPv6: true, replyTo: byName ? deskId(info) : waits ? youStart(offerId(info)) : offerId(info) });
    } catch (error) {
      if (this.#link) return { result: 'answered' };
      if (reply === this.#reply) this.#withdrawReply();
      return { result: 'error', error };
    }
    this.#setPhase('answered');
    if (reply.knocks) {
      // Knock first: on a slow phone drawing the reply takes longer than sending it.
      await Promise.race([reply.knocking ?? this.#knock(reply, info), sleep(DRAW_AFTER_MS)]);
    }
    if (reply === this.#reply) this.#show();
    reply.guest?.hail(codeToText(reply.code));
    if (old) reply.oldTimer = setTimeout(() => this.#isOld(reply), guest ? OLD_AFTER_LETTERS_MS : OLD_AFTER_MS);
    else if (!knocks && opensLate()) setTimeout(() => { if (reply === this.#reply && !this.#link) this.#emit('silence', { code: bytes }); }, NOTE_AFTER_MS);
    return { result: 'answered' };
  }

  // The code of a hub is good for years, but the address in it only until the router gives the hub another one. The hub itself knows where it is
  // now, and tells everyone who asks (nameplate.js).
  async #askWhere(reply) {
    if (reply !== this.#reply || iceUp(reply.pc)) return;
    reply.search = new AbortController();
    const [hub] = await findNearby({ known: [reply.info.fp], only: true, gathered: waitForGathering, signal: reply.search.signal });
    const { cands } = hub?.info ?? {}, was = reply.info.cands;
    if (!cands || reply !== this.#reply || this.#link || iceUp(reply.pc) || cands.every(c => was.some(o => o.addr === c.addr && o.port === c.port))) return;
    console.log('The hub is somewhere else now');
    for (const c of cands) reply.pc.addIceCandidate({ candidate: candidateLine(c, was.length), sdpMid: '0' }).catch(() => {});
    await whisper({ ...reply.info, cands }, reply.pc.localDescription.sdp);
  }

  // We've answered a code that isn't on anyone's screen any more, by the look of it. If nobody reacts to our knocks, there's no use in having
  // them scan ours. Where we can't knock, nobody would have reacted yet, and perhaps it's their clock that is wrong.
  #isOld(reply) {
    if (reply !== this.#reply || this.#link || this.#closed || reply.heard || iceUp(reply.pc) || this.#knocker?.answered > 0) return;
    this.#emit('old', { minutes: minutesSince(reply.info.made), sure: reply.knocks });
    if (reply.knocks) this.#withdrawReply();
  }

  // Do we need names that spell ports? Only Chrome can roll them.
  get #rolls() { return this.#names && !needsDoor(); }

  // Open the sockets while the person is still aiming the camera. Resolves when they are open. `length`: of the message.
  #prepareKnocker(length = SHORT) {
    if (!this.#knocking || this.#closed || this.#link || (this.#knocker && [undefined, this.#reply].includes(this.#knocker.usedFor))) {
      return length === SHORT ? this.#knocker?.opened : this.#knocker?.opened.then(() => this.#knocker?.open(length));
    }
    this.#knocker?.close();
    ownSha1(this.#certificate);   // so that we know it by then
    const since = performance.now(), knocker = this.#knocker = new Knocker({ roller: this.#rolls ? new Roller({ certificate: this.#certificate }) : null });
    return knocker.opened = this.#agreeable().then(can => {
      if (knocker !== this.#knocker) return;
      knocker.sockets = this.#waitWith(can);
      const before = knocker.size;
      return (can ? knocker.open(length, { hold: this.#hold }) : knocker.open(LONG, { parts: 1 })).then(() => {      // if we can't, the other phone likely has no doors either
        this.#emit('sockets');
        if (knocker.size > before) console.log(`${knocker.size} sockets ready after ${Math.round(performance.now() - since)} ms${before ? `, ${before} of them from before` : ''}`);
      });
    }).catch(err => console.warn('Opening sockets failed:', err));
  }
  // Opening sockets keeps the page busy, so it waits for anything that is more important, and for a moment once we're connected. Unless there's something to say.
  #hold = async () => {
    if (!this.#reply) await this.#meeting?.hold();
    await (this.#link ? sleep(CONNECTED_MS) : breathe());
  };
  // The sockets that wait for us to knock, and for those who know us. If we can't choose their names, nobody can call them.
  #waitWith(can) {
    const sockets = this.#given ?? (this.#own ??= new Sockets({ certificate: this.#certificate, names: !can ? null : this.#fp ? waitingCreds(this.#fp) : undefined, gathered: gatherQuickly }));
    sockets.onCall = this.#listener ??= socket => this.#onCall(socket).catch(err => console.warn('Answering failed:', err));
    return sockets;
  }
  #listener = null;
  #stopKnocker() {
    this.#knocker?.close();
    this.#knocker = null;
    this.#own?.rest();
    this.#own = null;
    if (this.#given?.onCall === this.#listener && this.#listener) this.#given.onCall = null;
  }

  // Devices we know may be here already, so call them first. Then open the sockets to knock with, and for those of them who come later. `first`: a promise of what comes before anything that takes long.
  #getReady(first = null) {
    this.#meet(first, () => { if (!this.#resting && !opensLate() && (this.#scanning || (!needsDoor() && this.#nameable && this.#knowsSomebody))) this.#prepareKnocker(); }).catch(err => console.warn('Looking for devices we know failed:', err));
  }
  // Have we met anybody here who could come?
  get #knowsSomebody() { return this.#friends().some(friend => placeFrom(friend.places, this.addresses)); }

  // ---------- by mail ----------

  #isMine(fp) { return this.#myFps.some(mine => isThis(fp, { fp: mine, sha1: this.#sha1 })) || isThis(fp, { fp: this.#fp, sha1: this.#sha1 }); }

  // Whoever has this code of ours, or an invitation (then there's no `offer`), may write to us.
  #hostAt(secret, offer = null) {
    if (!this.#mail || !this.#certificate || this.#closed || this.#link || this.#hosts.has(secret)) return;
    const codes = [...this.#hosts].filter(([, host]) => host.offer);
    if (offer) for (const [old, host] of codes.slice(0, Math.max(0, codes.length - MOST_CODES + 1))) { host.close('gone'); this.#hosts.delete(old); }
    const host = new Host({
      mail: this.#mail, secret, certificate: this.#certificate, servers: this.#afar,
      card: ownCertificate(this.#certificate).then(cert => cert && toB64(cert)),
      // If each of us has the other one's code, the one whose offer counts is the host, as always.
      admits: fp => (this.#isMine(fp) || (this.#reply?.heard && isThis(fp, this.#reply.guest?.who) && !this.#leads) ? null : !!offer || this.#invitations.admits(secret, fp)),
      on: {
        hi: code => {
          if (!offer || !code || !this.#mayUse(offer, decode(code))) return false;
          this.#onMail(offer, code).catch(err => console.warn('Reply by mail not used:', err));
          return true;
        },
        trying: () => {
          console.log('Someone connects by mail');
          this.#stopVisitTimer();
          clearTimeout(this.#offer?.giveUpTimer);
          this.#stopMeeting();
          if (!this.#link) this.#setPhase('connecting');
        },
        open: (socket, fp) => {
          const taken = this.#adopt(socket, { fp }, 'offerer');
          if (taken && !offer) this.#invitations.used(secret, fp);
          return taken;
        },
        over: why => this.#visitOver(why),
      },
    });
    this.#hosts.set(secret, Object.assign(host, { offer }));
  }

  #stopVisitTimer() { clearTimeout(this.#visitTimer); this.#visitTimer = null; }

  // `who` has got in, if anyone has.
  #closeHosts(who = null) {
    this.#stopVisitTimer();
    const more = !!who && !!this.#invitations && this.#more();
    for (const [secret, { offer }] of this.#hosts) if (offer && more) this.#invitations.linger(secret);      // so the next session answers there
    const goOn = this.#invitations?.list.map(i => i.secret) ?? [];
    for (const [secret, host] of this.#hosts) host.close(goOn.includes(secret) ? 'wait' : 'gone', who);
    this.#hosts.clear();
  }

  // Is somebody connecting by mail, or about to try once more?
  get #visited() { return this.#visitTimer !== null || [...this.#hosts.values()].some(h => h.busy); }

  #visitOver(why) {
    this.#stopVisitTimer();
    this.#visitTimer = setTimeout(() => {
      this.#visitTimer = null;
      if (this.#closed || this.#link || this.#visited) return;
      this.#failures++;
      this.#emit('retry', { reason: why, failures: this.#failures, both: false });
      this.#enqueue(() => (this.#reply?.invited ? null : this.#makeOffer())).then(() => this.#getReady());
    }, VISIT_MS);
  }

  // Is this offer still waiting for a reply, or has it got this very one? (If each has scanned the other one, only one listens. Likewise.)
  #mayUse(offer, { type, fp }) {
    if (type !== 'answer' || this.#isMine(fp) || offer !== this.#offer || this.#link || this.#closed) return false;
    if ((sameBytes(this.#reply?.fp, fp) || isThis(fp, this.#reply?.guest?.who)) && !this.#leads) return false;
    const { reply } = offer;
    return !reply?.scanned || sameBytes(reply.info.fp, fp);    // one that was knocked doesn't tell, as it names the certificate by another hash
  }

  // Someone has scanned our code, and their reply came by mail: as good as scanned.
  async #onMail(offer, bytes) {
    await this.#enqueue(async () => {
      const info = decode(bytes);
      if (!this.#mayUse(offer, info) || offer.settled || offer.reply?.scanned || offer.reply?.knocked) return;
      const { result } = await this.#onReply(info, bytes, true);
      console.log('Their reply came by mail:', result);
    });
  }

  // Calls on whoever made this code. Null if they don't expect letters. A hub does, wherever there's internet, but only from those who have its code, and not if all we know is its card.
  // And it never goes through a relay.
  #guestAt(info, invited = false) {
    const hub = info.ufrag === HUB_UFRAG;
    if (!this.#mail || info.derived || (info.fpAlg !== 'sha-256' && !info.compact) || !(hub ? !isCard(info) : this.#knocking || invited)) return null;
    const mine = () => (this.#reply?.guest === guest && !this.#link && !this.#closed ? this.#reply : null);
    const guest = new Guest({
      mail: this.#mail, secret: info.pwd, certificate: this.#certificate, servers: hub ? () => withoutRelay(this.#afar()) : this.#afar, ...(hub && { tries: 1 }),
      who: info.compact ? null : { fp: info.fp }, identify: cert => isAbout(info, cert),
      on: {
        heard: now => {
          const reply = mine();
          if (!reply?.code && !reply?.invited) return;     // it's being made anew, and then they hear from us again
          reply.heard ??= performance.now();
          reply.hopeless = now;
          this.#setPhase('connecting');
          this.#goOn(reply);
        },
        // They were there, but aren't any more.
        silent: () => {
          const reply = mine();
          if (!reply) return;
          Object.assign(reply, { heard: null, away: false, failed: !reply.invited });
          this.#setPhase('answered');
          if (!reply.invited) this.#enqueue(() => (mine() ? this.#onOffer(reply.info, reply.to, reply.since) : null));     // for them to scan
        },
        gone: () => {
          if (!mine()) return;
          this.#emit('gone');
          this.#withdrawReply();
        },
        open: socket => this.#adopt(socket, guest.who, 'answerer'),
        lost: () => this.#onLost(mine()).catch(err => console.warn('Looking for the cause failed:', err)),
      },
    });
    return guest;
  }

  // All that a link brings (invitations.js) is who sent it, and how to write to them. (A code on screen is like that, too, where the
  // browser there doesn't say where it is.)
  #visit(info, bytes) {
    const guest = this.#guestAt(info, true);
    if (!guest) return { result: 'ignored' };
    this.#stopMeeting();
    this.#drop(this.#reply);
    this.#drop(this.#offer);
    this.#offer = null;
    this.#reply = { invited: true, pc: null, code: null, to: bytes, info, since: performance.now(), fp: info.fp, guest };
    guest.hail();
    this.#setPhase('answered');
    return { result: 'answered' };
  }

  // They know that we're here. If there's a direct way, it takes a moment. If there's no sign of one, we try everything there is.
  #goOn(reply) {
    clearTimeout(reply.afarTimer);
    if (reply !== this.#reply || !reply.heard || reply.away || this.#link || this.#closed) return;
    if (!reply.invited) {
      const path = iceUp(reply.pc), sign = this.#knocker?.answered > 0;
      const since = path || sign || !reply.knocks ? reply.heard : reply.knockedAt ?? reply.heard;
      const left = since + (path ? PATH_MS : sign ? SIGN_MS : NO_SIGN_MS) - performance.now();
      if (left > 0 && (path || !reply.hopeless)) return void (reply.afarTimer = setTimeout(() => this.#goOn(reply), Math.min(left, 250)));
      console.log('No direct way so far, so we try the internet as well');
      // This one is over, so that there's only one connection that both can go on with. Closing all that knocked would take a while.
      for (const timer of ['lookTimer', 'callTimer']) clearTimeout(reply[timer]);
      reply.tried = attemptOf(reply);                                       // Firefox says nothing of a connection that is closed
      reply.pc.close();
      reply.drop();
    }
    reply.away = true;
    reply.guest.go();
  }

  async #onLost(reply) {
    if (!reply) return;
    const found = diagnose(await lookAround(reply.tried ?? (reply.pc ? attemptOf(reply) : { ours: [], theirs: [], seen: null })));
    if (reply !== this.#reply || this.#link || this.#closed) return;
    this.#emit('trouble', { ...found, kind: 'outside', inside: found.kind, hub: !!reply.hub, link: reply.invited ? reply.to : null });
    this.#withdrawReply();
  }

  // ---------- devices we know ----------

  async #meet(first, meanwhile) {
    if (this.#knocking) await this.#agreeable();
    if (this.#resting || !this.#canCall || !this.addresses.length || !this.#free()) return void meanwhile();
    const meeting = this.#meeting ??= new Meeting({
      certificate: this.#certificate, fp: this.#fp, friends: this.#friends, wanted: () => this.#free(),
      take: (socket, fp, role) => this.#adopt(socket, { fp }, role, true),
    });
    if (performance.now() - this.#calledAt < CALL_AGAIN_MS) return void meanwhile();   // it answers all the same
    this.#calledAt = performance.now();
    for (let i = 0; i < (needsDoor() ? CALLS_ONLY.times : 1); i++) {
      if (i) await sleep(CALLS_ONLY.pause);
      if (meeting !== this.#meeting) return;
      await meeting.look(this.addresses, i ? {} : { first, meanwhile });
    }
  }

  // Nobody has scanned anything yet.
  #free() {
    return !this.#closed && !this.#link && !this.#held && !this.#reply && !this.#offer?.reply;
  }

  // Someone called a socket of ours that was waiting.
  async #onCall(socket) {
    if (!this.#meeting) return socket.pc.close();
    this.#emit('called');
    const answered = this.#meeting.answer(socket);
    if (this.#knocker && !this.#knocker.usedFor) this.#knocker.open(SHORT, { hold: this.#hold }).catch(err => console.warn('Opening sockets failed:', err));     // fewer than before
    await answered;
  }

  // Use this connection to `who` ({ fp, sha1 }), which has come about without an offer or a reply of ours.
  #adopt({ pc, channel, early, listen }, who, role, met = false) {
    if (this.#closed || this.#link) {
      pc.close();
      return false;
    }
    this.#follow(pc);
    channel.addEventListener('close', () => { if (channel === this.#link?.channel) this.#ended('the other device disconnected'); });
    listen();
    this.#connected({ pc, role, met }, channel, who, early);
    return true;
  }

  #stopMeeting() {
    this.#meeting?.close();
    this.#meeting = null;
  }

  // Can we use the credentials that both sides know?
  #agreeable() {
    if (this.#rolls) return Promise.resolve(false);
    return this.#canAgree ??= canChoose().catch(() => false).then(can => this.#nameable = can);
  }

  // An offer with derived credentials comes from a device that isn't listening: its password is no secret.
  #canKnockAt(info) {
    return this.#knocking && (!wantsNames(info) || splitDoors(info.cands).doors.length > 0) && info.ufrag !== HUB_UFRAG && (info.fpAlg === 'sha-256' || !!info.compact) && !info.derived && knockTargets(info).length > 0;
  }

  // Send the reply we're showing in the ports we connect from as well.
  #knock(reply, info) {
    return this.#sendReply(reply, info).catch(err => console.warn('Knocking failed:', err));
  }

  async #sendReply(reply, info) {
    this.#prepareKnocker();
    const knocker = this.#knocker;
    knocker.usedFor = reply;
    const { sdp } = reply.pc.localDescription;
    const { ufrag, pwd } = parseSDP(sdp);
    const sha1 = this.#sha1 ??= await ownSha1(this.#certificate);
    if (reply !== this.#reply) return;
    reply.timer = setTimeout(() => knocker.close(), KNOCK_FOR_MS);
    const count = await knocker.knock(info, { ufrag, pwd, sha1, sdp, waits: reply.waits });
    if (count) {
      reply.knockedAt = performance.now();
      console.log(`Knocking from ${count} ports`);
      setTimeout(() => {
        if (reply !== this.#reply) return;
        console.log(`${knocker.answered} of the knocks were answered`);
        if (!knocker.answered && !reply.old) this.#emit('silence', { code: reply.to });
      }, NOTE_AFTER_MS);
      if (reply.call) setTimeout(() => { if (reply === this.#reply) reply.call(); }, CALL_AFTER_MS);   // they know who we are by now
    } else reply.knocks = false;
  }

  // `mailed`: nobody has scanned it, it came by mail.
  async #onReply(info, bytes, mailed = false) {
    const offer = this.#offer;
    if (!offer?.code) return { result: 'ignored' };
    if (sameBytes(bytes, offer.reply?.bytes)) return { result: 'duplicate' };
    // Left on their screen from before one of us started over. (3.4 and earlier don't say.)
    const { ids, deskIds } = offer, { replyTo } = info;
    if (replyTo !== null && !ids.has(replyTo)) {
      if (!deskIds.has(replyTo) && !ids.has(youStart(replyTo))) return { result: 'stale' };
      info.setup = 'passive';
    }
    if (offer.reply?.scanned) {
      const { ufrag, pwd, fp } = offer.reply.info;
      if (ufrag === info.ufrag && pwd === info.pwd && sameBytes(fp, info.fp)) {
        // The same device renewed its reply: all that changed is where to reach it.
        offer.reply.bytes = bytes;
        for (const c of info.cands) offer.pc.addIceCandidate({ candidate: candidateLine(c), sdpMid: '0' }).catch(() => {});
        return { result: 'duplicate' };
      }
      // A second reply to the same offer: the other device started over, or it's another device.
      // A connection takes one answer, so give it a fresh offer.
      await this.#makeOffer();
      return { result: 'restarted' };
    }
    if (offer.settled || offer.reply?.knocked) {
      // We have this reply already and are connecting. Applying it again could restart the encryption,
      // because a knocked reply names the certificate by another hash. But don't wait for ever: they
      // may have started over in the middle of it.
      const { ufrag, pwd } = offer.reply.info;
      const recent = performance.now() - (offer.settled || offer.reply.at) < SETTLED_MS;
      if (ufrag === info.ufrag && pwd === info.pwd && recent) return { result: 'ignored' };
      if (offer.settled || offer.reply.final) {
        await this.#makeOffer();
        return { result: 'restarted' };
      }
    }
    try {
      await this.#applyReply(offer, { info, bytes, scanned: true, mailed });
    } catch (error) {
      return this.#link ? { result: 'ignored' } : { result: 'error', error };
    }
    if (!this.#link) {
      this.#setPhase('connecting');
      this.#noteTraffic(offer);
      offer.giveUpTimer = setTimeout(() => { if (!offer.settled) this.#attemptFailed(offer, 'no way through'); }, GIVE_UP_MS);
    }
    return { result: 'connecting' };
  }

  // ---------- what the connections report ----------

  #onState(pc) {
    if (this.#closed) return;
    const { connectionState: state, iceConnectionState: ice } = pc;
    const failed = state === 'failed' || state === 'closed' || ice === 'failed';
    if (pc === this.#link?.pc) {
      if (failed) this.#ended(`connection ${state === 'closed' ? 'closed' : 'failed'}`);
      else if (state === 'disconnected' || ice === 'disconnected') this.#setPhase('interrupted');
      else if (iceUp(pc)) this.#setPhase('connected');
    } else if (pc === this.#offer?.pc) {
      if (iceUp(pc) && this.#offer.reply) this.#settle(this.#offer);
      // Wrong guesses make ICE fail after a while; the offer is still good for a real reply.
      else if (failed && (this.#offer.reply?.scanned || this.#offer.reply?.final)) this.#attemptFailed(this.#offer, 'connection failed');
    } else if (pc === this.#reply?.pc && failed) {
      this.#attemptFailed(this.#reply, 'connection failed');
    }
  }

  #watchChannel(connection, channel) {
    const early = [];   // what arrives before the app is listening
    const keep = e => early.push(e.data);
    channel.addEventListener('message', keep);
    channel.addEventListener('open', async () => {
      if (connection.proof) {   // first, in case we got in by knocking
        const message = await connection.proof;
        sayTwice(channel, message);
      }
      if (connection === this.#offer && connection.sha1) {     // our code says no more of our certificate, and not every browser shows it
        ownCertificate(this.#certificate).then(cert => sayTwice(channel, introduction(cert)));
      }
      const who = await this.#whoIs(connection, channel, early).catch(() => null);
      if (!who && connection.reply?.knocked) return this.#attemptFailed(connection, "the other device couldn't show that it had scanned this code");
      if (!who && connection === this.#reply) {
        this.#emit('retry', { reason: "it isn't the device whose code we have", failures: ++this.#failures, both: false });
        return this.#withdrawReply();        // and trying again wouldn't change that
      }
      // They may be about to take someone else, who has scanned their code as well. If it's one that writes letters, it says which one it takes. (A hub takes everybody.)
      if (connection.heard && !connection.hub && !await getWord({ channel, early })) return;
      if (this.#closed || this.#link || !who || (connection !== this.#offer && connection !== this.#reply)) return;
      const use = () => {
        if (this.#closed || this.#link || channel.readyState !== 'open') return;
        channel.removeEventListener('message', keep);
        if (connection === this.#offer) giveWord(channel);
        this.#connected(connection, channel, who, early);
      };
      if (this.#hasBetterRival(connection, who)) {
        this.#held = connection;
        setTimeout(() => { if (this.#held === connection) this.#held = null; use(); }, RIVAL_MS);
      } else use();
    });
    channel.addEventListener('close', () => {
      if (this.#closed) return;
      if (channel === this.#link?.channel) this.#ended('the other device disconnected');
    });
  }

  // Who is there, as { fp, sha1 }? The browser has checked that their certificate has the fingerprint that their code or their reply says. If
  // that's only the SHA-1, there is more to look at. Null if it isn't them.
  async #whoIs(connection, channel, early) {
    const { pc, reply } = connection, message = () => this.#firstMessage(channel, early);
    if (connection !== this.#offer) {
      if (!connection.info.compact) return { fp: connection.fp };
      const who = await whoIsThere(pc, message);
      return who && startsAs(who.fp, connection.info.more) ? who : null;
    }
    if (reply?.knocked) return this.#checkProof(connection, await message());
    return !reply ? null : reply.info.fpAlg === 'sha-1' ? whoIsThere(pc) : { fp: reply.info.fp };
  }

  // The proof that they have read our code, or the certificate that their code is about.
  async #firstMessage(channel, early) {
    let at;
    while ((at = early.findIndex(isProof)) < 0) {
      if (channel.readyState !== 'open') return null;
      await new Promise(resolve => {
        channel.addEventListener('message', resolve, { once: true });
        channel.addEventListener('close', resolve, { once: true });
      });
    }
    return early.splice(at, 1)[0];
  }

  // Someone got in by knocking. Resolves to who it is if they really read our code, which
  // someone repeating knocks they overheard didn't. (If nothing comes, the stall timer ends it.)
  async #checkProof({ pc, sha1 }, message) {
    if (!message) return null;
    const { fp, pwd } = parseSDP(pc.localDescription.sdp);
    const who = await whoIsThere(pc, async () => message);
    // Theirs names us as our code does. That may have been another one a moment ago.
    return who && (await proves(message, pwd, fp, who.fp) || (!!sha1 && await proves(message, pwd, sha1, who.fp))) ? who : null;
  }

  // Both devices scanned each other, so a connection may form each way. Both prefer the same one of the two offers;
  // the other is used only if that one doesn't open.
  #hasBetterRival(connection, who) {
    if (connection === this.#offer) return isThis(this.#reply?.fp, who) && !this.#leads;
    const { reply } = this.#offer ?? {};
    return this.#leads && (!!reply?.knocked || isThis(reply?.info.fp, who));
  }

  #connected(connection, channel, who, early) {
    const role = connection.role ?? (connection === this.#offer ? 'offerer' : 'answerer');
    const others = [this.#offer, this.#reply].filter(c => c !== connection), theirs = connection.reply;
    this.#stopTimers(connection);
    this.#link = { pc: connection.pc, channel, role, fp: who.fp, sha1: who.sha1 ?? null, met: !!connection.met, read: role === 'answerer' || !!(theirs?.scanned && !theirs.mailed), found: !!connection.hub && isCard(connection.info) };
    this.#offer = this.#reply = this.#held = null;
    this.#notePlace(connection.pc);
    this.#stopMeeting();
    this.#closeHosts(who);
    this.#failures = 0;
    this.#setPhase('connected');
    this.#emit('open', { channel, pc: connection.pc, early });
    // The good news first: closing the rest takes a while.
    for (const other of others) this.#stopTimers(other ?? {});
    setTimeout(() => {
      for (const other of others) this.#drop(other);
      this.#stopListening(connection);
      this.#stopKnocker();
    });
  }

  // Only Chrome tells a page that someone calls a connection nobody has answered.
  #notePlace(pc) {
    const at = this.addresses, ports = portsOf(pc);
    if (this.#canCall && at.length) this.#place = needsDoor() || !ports.length ? { at } : this.#given ? this.#given.place(at, ports, this.#link.fp) : { at, ports: portRange(ports) };
  }

  #ended(reason) {
    this.#drop(this.#link);
    this.#link = null;
    this.#setPhase('closed');
    this.#emit('closed', { reason });
  }

  #withdrawReply() {
    this.#drop(this.#reply);
    this.#reply = null;
    this.#show();
    if (this.#offer?.code) this.#setPhase(this.#offer.reply?.scanned ? 'connecting' : 'offering');
    else if (!this.#offer) this.#enqueue(() => this.#makeOffer());       // a link needed none
    this.#getReady();
  }

  // Remember what gets through, because a failed connection no longer tells.
  #noteTraffic(connection) {
    const { pc } = connection;
    const look = () => pc.getStats().then(stats => { const seen = traffic(stats); if (seen.pairs) connection.seen = seen; }).catch(() => {});
    clearInterval(connection.lookTimer);
    connection.lookTimer = setInterval(look, LOOK_MS);
  }

  // Not connected yet. A reply stays on screen, made anew, because people take longer to swap phones
  // than a browser waits. Otherwise our offer goes back on screen, a fresh one if that was what failed.
  #attemptFailed(connection, reason) {
    if (this.#closed || this.#link || connection.failed || (connection !== this.#offer && connection !== this.#reply)) return;
    const isReply = connection === this.#reply;
    if (isReply && connection.far && performance.now() - connection.since < FAR_FOR_MS) return;   // it goes on calling
    if (isReply && connection.heard) {         // there's another way
      connection.hopeless = true;
      return this.#goOn(connection);
    }
    connection.failed = true;   // ICE and the connection both report it
    if (!isReply && this.#visited) return;     // they are coming the other way. If they don't, there is a new offer anyway
    if (isReply && connection.code && performance.now() - connection.since < REPLY_FOR_MS) {
      console.log(`Reply not used yet, making it anew (${reason})`);
      this.#enqueue(async () => {
        if (connection !== this.#reply || this.#link || this.#closed) return;
        const { result, error } = await this.#onOffer(connection.info, connection.to, connection.since);
        if (result === 'error') throw error;
      }).catch(err => console.warn('Renewing the reply failed:', err));
      return;
    }
    this.#failures++;
    // Both codes were scanned and still no path? Then another scan won't help, but knowing why might.
    const both = !isReply && !!connection.reply?.scanned && !connection.reply.mailed;
    this.#emit('retry', { reason, failures: this.#failures, both });
    if (both) this.#explain(connection).catch(err => console.warn('Looking for the cause failed:', err));
    if (isReply) this.#withdrawReply();
    else this.#enqueue(async () => { if (connection === this.#offer) await this.#makeOffer(); }).then(() => this.#getReady());
  }

  async #explain(connection) {
    const trouble = diagnose(await lookAround(attemptOf(connection)));
    if (!this.#closed) this.#emit('trouble', trouble);
  }
}
