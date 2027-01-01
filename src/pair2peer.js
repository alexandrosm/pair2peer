// pair2peer for any app. It finds another device by whatever way there is, makes an encrypted line to it, and asks the policy whether that one gets
// in. What goes over the line, and what all of this looks like on the screen, is up to the app: this file knows nothing about either. The demo (main.js)
// is one such app, example/ is a small one, and docs/package.md says how to make another. This is the package's own file: lib/pair2peer.js is made from it.
//
// How it's put together:
//
//   pairing/session.js     two devices connect, whoever scans whom
//   pairing/hubs.js        hubs, which need no scan
//   pairing/way-back.js    two that change to another network find each other again
//   group/                 more than two, and which way it goes between them
//   access/                who gets in
//   words.js               what to tell people about all that, in English. Only for those who want it
//
// Here is what holds them together: when there is a code, who is called and by what, what happens once somebody is connected, and what a page has to do when
// it's hidden, closed or opened again.

import { decode } from './codec/sdp-codec-v3.js';
import { codeToLink, invitationToLink, lanBase, linkToCode, scanToCode, wifiIn } from './codec/link.js';
import { codeToText, textToCode } from './codec/text.js';
import { decide, policyOf } from './access/policy.js';
import { AtDoor } from './access/at-door.js';
import { ownerOf } from './access/owner.js';
import { Gate } from './access/gate.js';
import { Device } from './device.js';
import { Emitter } from './emitter.js';
import { nameFor, storageFor } from './storage.js';
import { EVERYONE, believe } from './group/capabilities.js';
import { Group, LET_GO, MAX_MEMBERS, cleanName, codeOf, toHex } from './group/group.js';
import { Ways } from './group/ways.js';
import { Mail, canMail } from './net/mail.js';
import { MAX_MESSAGE_BYTES, dataOf, messageOf, sizeOf } from './net/protocol.js';
import { abroad, cleanRelay, iceServersFor, once, reachable } from './net/relay.js';
import { aboutDevice, askForLocalNetwork, keptOff, localNetworkPermission, needsNearbyDevices } from './net/trouble.js';
import { isThis } from './pairing/bytes.js';
import { checkCode } from './pairing/check-code.js';
import { Hubs } from './pairing/hubs.js';
import { Identity, canDerive, deviceName, nameOfModel } from './pairing/identity.js';
import { Invitations, isInvitation } from './pairing/invitations.js';
import { expectsNames, needsDoor, opensLate, ownCertificate, whoIsThere } from './pairing/knock.js';
import { placeOf, reacts, waitingCreds } from './pairing/meet.js';
import { roomToPair, tidyUp } from './pairing/room.js';
import { PairingSession, canChoose, gatherQuickly } from './pairing/session.js';
import { Sockets } from './pairing/sockets.js';
import { answerTabs, openElsewhere } from './pairing/tabs.js';
import { WayBack, isInterrupted } from './pairing/way-back.js';
import { HUB_UFRAG } from './pairing/whisper.js';
import { roomsFor } from './qr/room.js';

export { POLICIES } from './access/policy.js';
export { MAX_MESSAGE_BYTES } from './net/protocol.js';

// Someone has just connected: how long until the code for the next one. Their camera may still be on this screen, and
// would take it for the one they are after.
const SETTLE_MS = 2500;
const TRIES = 5;                 // if it doesn't even start
const OFFLINE_MS = 6000;         // no word from any server for so long: we aren't online
const CUT_OFF_MS = 3000;         // no address for so long: the browser sees no network. Safari may take a while to say
const MAIL_MS = 4000;            // how long to wait for a line to one of the servers, to tell whether there's another way
const STILL_OPEN = 2;            // ports that others know of. If there are fewer left, we tell them others
const HEARD_MS = 1000;           // how long to wait for a name before an app decides about its owner
const DECIDE_MS = 2 * 60000;     // and how long that may take
const MOST_WIFI = 300;           // letters in the code of a Wi-Fi

const sleep = ms => new Promise(r => setTimeout(r, ms));
const isHubs = code => { try { return decode(code).ufrag === HUB_UFRAG; } catch { return false; } };
const isLink = code => { try { return isInvitation(decode(code)); } catch { return false; } };
const homeOf = code => (code ? decode(code).cands.filter(c => c.kind === 'host').map(c => c.addr) : []);
/** Where a hub says that it hands out this app, as a base for links, or null if that's another one or the address isn't one at home. */
const atHome = (serves, app) => { try { return serves.app === app ? lanBase(new URL(serves.at).host) : null; } catch { return null; } };
const wifiOf = text => (typeof text === 'string' && text.length < MOST_WIFI && wifiIn(text) ? text : null);
const asList = x => (Array.isArray(x) ? x : [x]);
const now = it => (typeof it === 'function' ? it() : it);

/**
 * Events, each with what it is about:
 *
 *   change               anything below may be different now: draw it again
 *   preparing { link }   there will be a new code in a moment. link: the code that somebody has opened this page with, if it's about that one
 *   code                 the code to show, see `code`
 *   scanned              somebody has scanned our code, and that wasn't enough: now their code has to be scanned here
 *   news { kind, … }     something that whoever holds this device should hear about, see words.js
 *   trouble              why it didn't connect, see `trouble`. Null: that's over
 *   door                 someone wants to get in, here or elsewhere, or we do. Also when something about that has changed: access/at-door.js
 *   device               this device can be used from now on
 *   left                 and this one can't any more: { device, … }, see #out
 *
 * And a few that most apps don't need: connected, hello, gone, direct, way, remembered, and elsewhere.
 */
export class Pair2Peer extends Emitter {
  #o;
  #name;
  #policy;
  #internet;
  #relay;
  #remember;
  #names;
  #base = null;
  #kept;                         // what this browser keeps for this app (storage.js)
  #identity = null;              // a promise of who we are
  #known = null;                 // the same, once we know
  #ends = [];                    // what to undo when it's over
  #paused = true;                // before start(), too
  #unable = false;               // this browser has no WebRTC

  #pairing = false;              // there is a code, or will be in a moment
  #session = null;               // its pairing. Once it connects, it belongs to the group
  #generation = 0;               // a newer #begin() takes the place of an older one that isn't through
  #linkCode = null;              // a code that has come with a link
  #shown = null;                 // the code of our session, { bytes, kind }
  #told = null;                  // the last one that the app has got, as text
  #scanned = false;              // somebody has read it, but we haven't heard more
  #cutOff = null;                // { since }: we don't know where we are
  #trouble = null;
  #rolls = false;                // are we a Chrome that can't choose the names of its connections any more? See pairing/names.js

  #group = null;                 // our lines to other devices (group/group.js)
  #ways = null;                  // whether they go directly (group/ways.js)
  #gate = null;                  // whether the app may use them (access/gate.js)
  #asIs = new Set();             // ids of the devices that someone here wants to use through a relay
  #sure = new Set();             // and of those that somebody has just checked. They aren't asked again if they come back
  #visitors = new Map();         // those that wait at a hub that we're in: key -> AtDoor
  #weLeft = new Map();           // id -> name. We said goodbye to them, so we leave them alone until somebody wants them back
  #leftUs = new Set();           // ids of those who did the same to us
  #letters = canMail() ? new Mail() : null;      // to and from those who can't reach us, or whom we can't reach (net/mail.js)
  #invitations = null;           // links that we've sent (pairing/invitations.js)
  #hubs;
  #wayBack;
  #doorbell = null;              // for those whose line is interrupted, while there's no code
  #sockets = null;               // they wait for us to scan somebody, and for devices that we know. They're there for longer than a code (pairing/sockets.js)
  #lines = new WeakMap();        // a device -> what we note about the line to it (#line). Not on the device itself, because the app may have notes of its own there
  #scanning = true;
  #onScreen = true;
  #lookedInto = false;
  #wantedCamera = false;
  #lookNow = () => {};
  #aloneTimer = null;

  /**
   * All of these can be left out.
   *
   * @param {object} o
   * @param {string} [o.app]       what your app is called. A device connects only to others with the same app, or to a hub
   * @param {string} [o.version]   of your app. Others get to know it
   * @param {string} [o.name]      what others call this device. Otherwise that's what the browser says it is, such as "Pixel 9"
   * @param {string | object | Function} [o.policy]  who gets in: one of POLICIES, one of your own like those, or a function that says so
   * @param {boolean} [o.internet] false: nothing but the devices takes part
   * @param {object} [o.relay]     a TURN server of yours, as { urls, username, credential }
   * @param {boolean} [o.indirect] use a line that goes through a relay without asking anyone
   * @param {boolean} [o.remember] false: be somebody else every time, and remember nobody
   * @param {number} [o.max]       how many devices there may be, with this one
   * @param {string} [o.base]      where the link in a code leads: the address of your app. Otherwise it's this page
   * @param {boolean} [o.opened]   false: leave it alone if there's a code in this page's address
   * @param {number | Function} [o.width]  how wide you draw the code, in CSS pixels. If it's large, more goes in, and it takes less time to connect
   * @param {object | Function} [o.about]  what else others should know about this device, as fields of an object
   * @param {Function} [o.prepare] called before there's a new code, which waits for the promise that it returns. A camera can start then
   * @param {Function} [o.faceToFace]  do both cameras see the other screen, probably?
   * @param {Function} [o.early]   (device, data) => whether that may come in although there's only a relay. For finding out why
   */
  constructor({
    app = 'pair2peer', version = '', name = '', policy = 'home', internet = true, relay = null, indirect = false, remember = true, max = MAX_MEMBERS, base = null, opened = true,
    width = 0, about = {}, prepare = null, faceToFace = () => false, early = () => false, quick = true, names = false,
  } = {}) {
    super();
    this.#o = { app, version, indirect, max: Math.min(max, MAX_MEMBERS), width, about, prepare, faceToFace, early, quick, opened };
    this.#name = name || deviceName();
    if (!name) aboutDevice().then(({ model }) => { if (this.#name === deviceName()) this.#name = nameOfModel(model) ?? this.#name; }, () => {});
    this.#policy = policy;
    this.#internet = internet;
    this.#relay = cleanRelay(relay);
    this.#remember = remember;
    this.#names = names;
    this.#base = base;
    this.#kept = { name: nameFor(app), ...storageFor(nameFor(app)) };
    const left = this.#kept.tab.read('left');
    if (Array.isArray(left)) for (const [id, name] of left) this.#weLeft.set(id, cleanName(name));
    if (opened) this.#linkCode = this.#takeLink() ?? this.#savedVisit;
    this.#hubs = new Hubs({
      session: () => this.#newSession({ scanning: false }),
      take: (s, detail) => {
        if (this.#session?.phase !== 'offering') return s.close();       // something else came first
        this.#session.close();
        this.#onOpen(s, detail);
      },
      mayLook: () => !this.#paused && !globalThis.document?.hidden && this.#onScreen && !this.#linkCode && !this.#inHub && this.phase === 'offering',
      known: () => (this.connected ? [] : this.#friends.filter(p => p.code && !this.#leftUs.has(p.id))),
      present: id => this.#present(id),
      mayWrite: () => !!this.#mail && !this.#alone,
      changed: () => this.#tell(),
      join: hub => this.join(hub),
    });
    this.#wayBack = new WayBack({
      tab: this.#kept.tab, mail: () => !!this.#mail, rest: () => this.#paused, links: () => this.links, me: () => this.#group.id, send: (msg, link) => this.#group.send(msg, [link]),
      expect: link => {
        const code = this.#invitations?.expect(link.fp, this.#known.fp);
        if (code) this.#session?.invite(decode(code).pwd);
        return code ?? null;
      },
      unexpect: link => this.#invitations?.unexpect(link.fp),
      session: () => this.#newSession({ knock: false, scanning: false, mail: this.#mail, afar: () => iceServersFor(this.#settings, true) }),
      take: (s, detail) => {
        if (this.connected) return void this.#group.addSession(s, detail);
        this.#session?.close();
        this.#onOpen(s, detail);
      },
    });
    this.#letters?.addEventListener('change', () => this.#changed());
  }

  // ---------- what there is ----------

  /**
   * The code to show, or null: { kind, text, link, bytes, qr, wifi }. `qr`: what goes into the picture. A link if it's an 'offer', bytes if it's an 'answer'. Or the code for joining a Wi-Fi, whose name is
   * `wifi`: that's of a hub that has one of its own, and then it's enough to join that.
   */
  get code() {
    if (!this.#shown || !this.#session) return null;
    // With a hub among us, it's that one's: it always works, whatever browser this is.
    const { kind } = this.#shown, { hub } = this.#group ?? {}, bytes = (kind === 'offer' && (hub?.shows ?? hub?.code)) || this.#shown.bytes, link = kind === 'offer' ? codeToLink(bytes, this.base) : null;
    const wifi = (kind === 'offer' && hub?.wifi) || null;
    return { kind, bytes, text: codeToText(bytes), link, qr: wifi ?? link ?? bytes, wifi: wifi && wifiIn(wifi) };
  }
  /**
   * How it stands with the next device. `starting`: there's a code in a moment. `ready`: scan it. `scanned`: somebody has, and now it's our turn to scan. `answered`: we
   * have scanned somebody's. If it takes long, they have to scan ours. `hub`: likewise, but that needs nothing except to be in reach. `connecting`. `waiting`: we've come with a
   * link, and whoever sent it isn't there yet. `alone`: likewise, and we aren't online. `no-network`: the browser sees none. `full`: there's no room for one more. `off`: before
   * start(), or somebody has paused it. `unable`: this browser has no WebRTC, so there will never be a code.
   */
  get state() {
    if (this.#unable) return 'unable';
    if (this.#paused) return 'off';
    if (!this.#pairing) return 'full';
    if (!this.#session) return 'starting';
    if (this.#session.waiting) return this.#alone ? 'alone' : 'waiting';
    const { phase } = this;
    if (this.#isCutOff && !this.connected) return 'no-network';
    if (phase === 'offering') return this.#scanned ? 'scanned' : 'ready';
    return phase === 'answered' ? this.#session.toHub ? 'hub' : 'answered' : phase === 'connecting' ? 'connecting' : 'starting';
  }

  /** The devices that the app can use. */
  get devices() { return this.#gate?.open ?? []; }
  /** Those that it can't use yet: they wait at a door, here or there, or there's only a relay in between. */
  get pending() { return this.#gate?.shut ?? []; }
  /** Everybody whom there's a line to. */
  get links() { return this.#group?.links ?? []; }
  get connected() { return !!this.#group?.size; }
  /** Everyone who waits to get in, here or at a hub that we're in, or where we wait ourselves. */
  get doors() { return [...this.links.map(link => link.atDoor).filter(d => d.asks || d.waits), ...this.#visitors.values()]; }
  /** Hubs that we could join, as { id, name, found }. `found`: 'guest', or 'ask' if somebody there has to let us in. 'away': we've been in that one before, and it isn't in this network. */
  get nearby() { return this.#inHub ? [] : this.#hubs.list; }
  /** The devices that we remember, as { id, name, lastSeen }, the last one first. */
  get known() { return (this.#known?.peers ?? []).map(({ fp, name, lastSeen }) => ({ id: toHex(fp), fp, name, lastSeen })); }
  /** Those of them that connect by themselves as soon as they are here, too. */
  get expected() { return this.#session && this.#known ? this.#friends.filter(p => !this.#leftUs.has(p.id) && this.#session.canFind(p)).map(({ id, name, code }) => ({ id, name, hub: !!code })) : []; }
  /** The names of those we've said goodbye to. They come back after reconnect(). */
  get parted() { return [...this.#weLeft.values()]; }
  /**
   * Why it didn't connect, or null: { kind, early, … } as in words.js. As long as there is one, nothing can be scanned. again(): that's been read, so start again. allow():
   * ask for a permission, right when somebody taps. Resolves to whether we have it now. `early`: nobody has tried in vain yet, but it's plain that it won't work.
   */
  get trouble() { return this.#trouble; }

  /** Is one scan or one link enough wherever they are, since they can write to each other? */
  get anywhere() { return (this.#o.quick || !!this.#session?.visits) && !this.#alone; }
  /** Has somebody opened this page with a code, which hasn't been used yet? */
  get opened() { return !!this.#linkCode; }
  /** Has a link that somebody has sent brought us here? */
  get visiting() { return (!!this.#linkCode && isLink(this.#linkCode)) || (this.#session?.visits ?? false); }
  /** Can somebody who is elsewhere reach us? Not if we aren't online, or may not use the internet. */
  get online() { return !this.#alone; }
  /** Would it interrupt anything if this page was loaded again now? */
  get busy() { return this.connected || !!this.#wayBack.to || !!this.#linkCode || this.#scanned || ['answered', 'connecting'].includes(this.phase); }

  /** How many devices there may be, with this one. */
  get max() { return this.#o.max; }
  /** Is this a browser that can only be connected to one other device at a time? */
  get single() { return !!this.#group && !this.#group.enabled; }
  /** Who we are: a long number that others know us by. Null until we've looked it up. */
  get id() { return this.#known?.fp ? toHex(this.#known.fp) : null; }

  // What tests and tools want to see.
  get phase() { return this.#session?.phase ?? null; }
  get session() { return this.#session; }
  get group() { return this.#group; }
  get ways() { return this.#ways; }
  get gate() { return this.#gate; }
  /** The servers that letters go through. */
  get letters() { return this.#letters?.through ?? []; }

  // ---------- what can be changed at any time ----------

  /** What the app is called. */
  get app() { return this.#o.app; }
  /** What others call this device. */
  get name() { return this.#name; }
  set name(name) { this.#name = cleanName(name); }
  /** Who gets in from now on. Nobody is thrown out by this. */
  get policy() { return this.#policy; }
  set policy(policy) { this.#policy = policy; }
  /** Where the link in a code leads. */
  get base() { return this.#group?.hub?.serves ?? this.#webBase; }
  set base(base) {
    this.#base = base;
    this.#tellCode();
  }
  get #webBase() { return this.#base ?? (globalThis.location ? location.origin + location.pathname : ''); }
  // The code says something about these, so there's a new one.
  get internet() { return this.#internet; }
  set internet(on) {
    this.#internet = on;
    if (!on) this.#letters?.close();
    this.renew();
  }
  get relay() { return this.#relay; }
  set relay(relay) {
    this.#relay = cleanRelay(relay);
    this.renew();
  }
  get names() { return this.#names; }
  set names(on) {
    this.#names = on;
    this.renew();
  }
  /** Is the camera on, or will be? Whoever scans connects sooner if we expect it. */
  get scanning() { return this.#scanning; }
  set scanning(on) {
    this.#scanning = on;
    if (on && this.#session) this.#session.scanning = true;
  }
  /** Can somebody see the code? If not, that saves some effort. */
  get onScreen() { return this.#onScreen; }
  set onScreen(is) {
    this.#onScreen = is;
    if (this.#session) this.#session.onScreen = is;
  }

  // ---------- what to do ----------

  /** Find out who we are. start() does that, too, so this only makes it quicker. */
  load() {
    if (!this.#identity) {
      this.#identity = Identity.load({ keep: this.#remember, name: this.#kept.name });
      this.#identity.then(id => {
        ownCertificate(id.certificate);          // looking at our certificate takes a moment, and our code needs that
        this.#known ??= id;
        this.#tell();
      });
    }
    return this.#identity.then(() => {});
  }

  /**
   * From now on there's a code to show, for as long as there's room for one more. Devices that know each other connect by themselves, and if a link has
   * brought us here, we connect to whoever it's from. Resolves once there is a code.
   */
  async start() {
    this.#unable = !globalThis.RTCPeerConnection;
    if (this.#unable) return this.#tell();
    this.load();
    if (!this.#ends.length) this.#listen();
    this.#paused = false;
    const code = this.#linkCode, to = !code && this.#mail && this.#wayBack.saved;
    if (code) this.#askTabs(code);
    const ready = this.#begin({ back: to ? to.name : null });
    if (to) this.#identity.then(id => { this.#known = id; this.#wayBack.goOn(); });
    await ready;
  }
  /** Say goodbye to everybody, and be gone. start() begins anew. */
  stop() {
    this.pause();
    if (this.connected) this.#endGroup();
    this.#wayBack.stop();
    this.#hubs.end();
    this.#letters?.close();
    for (const end of this.#ends.splice(0)) end();
    this.#tell();
  }
  /** No code for a while, and nobody new. Whoever is here stays. */
  pause() {
    this.#paused = true;
    this.#linkCode = this.#trouble?.link ?? this.#linkCode;
    this.#noTrouble();
    if (this.#pairing) this.#endPairing();
    this.#answerDoor();
    this.#sockets?.rest();
    this.#tell();
  }
  resume() {
    if (!this.#paused || this.#unable) return;
    this.#paused = false;
    this.#tend();
    this.#wayBack.goOn();
    this.#tell();
  }
  /** Another code instead of the one that there is. */
  renew() { return this.#pairing && !this.#paused ? this.#begin() : Promise.resolve(); }

  /**
   * What the camera has read, or somebody has pasted: bytes or text. Resolves to what comes of it. `answered`: it's connecting, but they may have to scan our code, too. `connecting`:
   * that was all it took. `duplicate`: we've had that one. `connected`: we're connected to that one. `own-code`. `stale`: that's an answer to an older code of ours. `invalid`: it isn't from
   * here. `unsupported`: it's from a newer version. `error`. `ignored`: nobody wants to know now. There's news about those that somebody should hear about.
   */
  scan(input) {
    let bytes;
    // Anybody may take the code of a hub's own Wi-Fi for one that is meant for us.
    const wifi = wifiIn(input);
    if (wifi) {
      if (!this.#session || this.#trouble) return Promise.resolve('ignored');
      this.emit('news', { kind: 'invalid', wifi });
      return Promise.resolve('invalid');
    }
    try { bytes = typeof input === 'string' ? linkToCode(input) ?? textToCode(input) : scanToCode(input); } catch { bytes = new Uint8Array(0); }
    return this.#accept(bytes);
  }
  async #accept(bytes) {
    const s = this.#session;
    if (!s || this.#trouble) return 'ignored';
    if (this.#hereAlready(bytes)) {
      this.emit('news', { kind: 'here' });
      return 'connected';
    }
    const { result, error } = await s.accept(bytes);
    if (s !== this.#session) return result;
    if (result !== 'duplicate') console.log('Scanned code:', result, error?.message || '');
    if (['invalid', 'unsupported', 'stale', 'error'].includes(result)) this.emit('news', { kind: result, error });
    return result;
  }
  /** Join one of those that are `nearby`. */
  async join(hub) {
    this.#hubs.rest();
    const result = await this.#accept(hub.code);
    if (!['answered', 'duplicate'].includes(result)) this.#hubs.look();
    return result;
  }
  /**
   * A link for somebody who is somewhere else. It lets in one device, from wherever it is, for a week. Null if that isn't possible: it takes the internet. `cancel()`:
   * nobody has got it after all.
   */
  invite({ base = this.#webBase } = {}) {
    if (this.#alone || !this.#invitations) return null;
    const code = this.#invitations.make(this.#known.fp);
    this.#session?.invite(decode(code).pwd);
    return { link: invitationToLink(code, base), cancel: () => this.#invitations?.drop(code) };
  }

  /** Look for direct ways to those that we reach only through a relay, now instead of in a while: something may have changed. */
  lookAgain() { this.#ways?.nowAll(); }

  /** Send this to all devices, or to one, or to some: anything that JSON can say, or bytes. Returns how many it went out to. */
  send(data, to = this.devices) { return this.sendEarly(data, asList(to).filter(link => link.open)); }
  /** The same, whether they can be used or not. For finding out what's in the way: nothing private, since it may go through a relay. */
  sendEarly(data, to) {
    const msg = messageOf(data), size = sizeOf(msg);
    if (size > MAX_MESSAGE_BYTES) throw new RangeError(`That's too much for one message: ${size} bytes, and the most is ${MAX_MESSAGE_BYTES}`);
    return this.#group?.send(msg, asList(to)) ?? 0;
  }

  /** Say goodbye to all, or to one, or to some. */
  disconnect(who = this.links) {
    const links = asList(who).filter(link => this.links.includes(link)), all = links.length === this.links.length;
    if (!links.length) return;
    if (all) this.#wayBack.forget();
    else if (links.some(l => l.id === this.#wayBack.to)) this.#wayBack.stop();
    for (const link of links) {
      this.#wayBack.end(link);           // this is on purpose
      this.#asIs.delete(link.id);
      if (this.#known.find(link.fp)) this.#weLeft.set(link.id, link.name);
    }
    this.#keepLeft();
    if (!all) return links.forEach(link => this.#group.drop(link));
    this.#endGroup();
    if (!this.#paused) this.#begin();
  }
  /** Those that we've said goodbye to may come back. */
  reconnect() {
    this.#weLeft.clear();
    this.#keepLeft();
    this.#session?.meet();
    this.#callHub();
    this.#tell();
  }

  /** Forget this one that we remember. */
  async forget(id) {
    const peer = this.#known?.peers.find(p => toHex(p.fp) === id);
    if (peer) await this.#known.forget(peer.fp);
    this.#tell();
  }
  /** Forget everyone, and be somebody else from now on: those who remember us don't know us any more. `remember`: from now on. */
  async forgetAll({ remember = this.#remember } = {}) {
    this.#remember = remember;
    this.#invitations?.clear();
    this.#invitations = null;            // the links say who we were
    await (this.#known ?? await this.#identity)?.reset();
    this.#identity = null;
    this.load();
    this.#known = await this.#identity;
    this.#tell();
    if (!this.connected && !this.#paused) await this.#begin();
  }

  // ---------- a code, and somebody who uses it ----------

  get #settings() { return { internet: this.#internet, relay: this.#relay }; }
  /** Nobody out there hears of us if that's off. */
  get #mail() { return this.#internet ? this.#letters : null; }
  /** Nobody out there hears us, as far as we can tell. */
  get #alone() { return !this.#mail || navigator.onLine === false || this.#mail.gaveUp || this.#mail.silentFor > OFFLINE_MS; }
  /**
   * How long a scan may take to connect by itself before somebody should do more. By mail it always does, but the page has to get to a server first, and has
   * just been opened, perhaps.
   */
  get patience() { return this.anywhere ? 6000 : 2500; }

  // A code in the address: a phone's ordinary camera opened this page from the other screen. Take it out of the address bar right away, so it doesn't linger in
  // history or get shared by accident.
  #takeLink() {
    const code = globalThis.location ? linkToCode(location.hash) : null;
    if (code) history.replaceState(null, '', location.pathname + location.search);
    return code;
  }
  // Someone who waits for the sender of a link may look at something else meanwhile, and phones throw away pages that nobody looks at. When they come back, the
  // page is loaded again, and goes on waiting.
  get #savedVisit() { try { return textToCode(this.#kept.tab.read('visit') ?? ''); } catch { return null; } }
  #keepVisit(code) { this.#kept.tab.write('visit', code && isLink(code) ? codeToText(code) : null); }
  #keepLeft() { this.#kept.tab.write('left', this.#weLeft.size ? [...this.#weLeft] : null); }

  /** `tries`: how often in a row it hasn't even started. `back`: whom we're on our way to, by name. */
  async #begin({ tries = 0, back = null } = {}) {
    const gen = ++this.#generation, offer = this.#linkCode;
    this.#pairing = true;
    this.#session?.close();
    this.#session = this.#shown = this.#told = null;
    this.#noTrouble();
    this.emit('preparing', { link: offer, tries, back });
    try { await this.#o.prepare?.({ link: offer }); } catch (err) { console.error('Getting ready for a new code failed:', err); }
    this.#known = await this.#identity;
    this.#invitations ??= new Invitations(this.#known.kept ? this.#kept.good : null, this.#known.kept ? this.#kept.tab : null);
    if (this.connected && !offer) await sleep(SETTLE_MS);
    this.#rolls = !needsDoor() && await canChoose().then(can => !can, () => false);
    await roomToPair();
    if (gen !== this.#generation) return;
    this.#scanned = false;
    this.#keepVisit(offer);
    // While others are connected, or have just gone, those we know may call at any time.
    const s = this.#session = this.#newSession({
      knownPeers: () => this.#known.peers.map(p => p.fp), friends: () => this.#friends, sockets: this.#waiting, knock: this.#o.quick, scanning: this.#scanning || this.connected || !this.#onScreen, faceToFace: this.#o.faceToFace,
      names: this.#rolls || this.#names || !!this.#kept.good.read('meets-rolls'), mail: this.#mail, afar: () => iceServersFor(this.#settings, true), invitations: this.#invitations,
      more: () => !!this.#known.certificate && (this.#group?.size ?? 0) < this.#o.max - 2, ...(this.#mail && this.#o.quick && { iceServers: [] }),        // by mail the code needs no address from outside
    });
    s.onScreen = this.#onScreen;
    if (globalThis.document?.hidden) s.rest();
    this.#answerDoor();                  // this one does, so nobody else has to
    this.#follow(s, offer);
    try {
      // Such a link says nothing but how to write to whoever sent it.
      const mute = !!offer && isLink(offer) && !this.#mail, started = await s.start(mute ? null : offer), outcome = mute ? { result: 'offline' } : started;
      if (outcome) console.log('Code from the link:', outcome.result, outcome.error?.message || '');
      if (outcome && outcome.result !== 'answered' && gen === this.#generation) this.emit('news', { kind: 'unused', result: outcome.result, link: isLink(offer) });
    } catch (err) {
      console.error('Failed to start pairing:', err);
      if (gen !== this.#generation) return;
      this.emit('news', { kind: 'failed', error: err });
      // Chrome may still be counting connections that are long gone.
      if (tidyUp() && tries < TRIES) setTimeout(() => { if (gen === this.#generation) { this.#linkCode ??= offer; this.#begin({ tries: tries + 1, back }); } }, 500 * (tries + 1));
      return;
    } finally {
      if (offer === this.#linkCode) this.#linkCode = null;
    }
    if (gen !== this.#generation) return;
    if (!this.connected) this.#callHub();
    this.#hubs.look();
  }

  #follow(s, offer) {
    const on = (type, fn) => s.addEventListener(type, e => { if (s === this.#session) fn(e.detail); });
    on('code', code => {
      this.#shown = code;
      this.#tellCode();
      this.#lookAtNetwork(s);
      if (!this.connected) this.#askToReach(s, offer).catch(err => console.warn('Could not tell whether we may reach others:', err));
    });
    on('phase', ({ phase }) => {
      console.log('Phase:', phase);
      if (phase !== 'offering') this.#hubs.rest();
      this.emit('phase', { phase, hub: s.toHub, quick: s.sending, name: s.theirName });
      this.#tell();
    });
    on('open', detail => this.#onOpen(s, detail));
    on('knock', () => {
      console.log('Someone scanned our code');
      // Their reply may come by mail. If not, we have to scan it.
      setTimeout(() => {
        if (s !== this.#session || s.phase !== 'offering') return;
        this.#scanned = true;
        this.emit('scanned');
        this.#tell();
      }, this.anywhere ? this.patience : 0);
    });
    on('gone', () => {
      this.#keepVisit(null);
      this.emit('news', { kind: 'gone', link: !!offer && isLink(offer) });
    });
    on('silence', ({ code }) => this.#onSilence(s, code).catch(err => console.warn('Could not tell whether we may reach others:', err)));
    on('old', ({ minutes, sure }) => {
      console.log(`That code is at least ${minutes} minutes old`);
      this.emit('news', { kind: 'old', minutes, sure });
    });
    on('slow', () => this.emit('news', { kind: 'slow', anywhere: this.anywhere, hub: s.toHub }));
    on('retry', ({ reason, failures, both }) => {
      console.warn('Pairing attempt failed:', reason);
      this.#scanned = false;
      this.emit('news', { kind: 'retry', reason, failures, both, anywhere: this.anywhere });      // if `both`, there's trouble in a moment
    });
    on('trouble', found => this.#setTrouble(found));
    on('sockets', () => this.#tellPlaces());
    on('called', () => this.#lookForSilence());
  }

  #endPairing() {
    this.#pairing = false;
    this.#hubs.rest();
    this.#generation++;                  // in case it was still starting
    this.#session?.close();
    this.#session = this.#shown = this.#told = null;
    this.emit('resting');
  }

  /** There is a code for as long as there's room for one more. */
  #tend() {
    const wanted = !this.#paused && (!this.connected || (this.#group.enabled && !this.#group.full));
    if (wanted && !this.#pairing) return void this.#begin();
    if (!wanted && this.#pairing) this.#endPairing();
    this.#answerDoor();
  }

  #tellCode() {
    const { code } = this, told = code && `${code.text} ${code.link} ${code.wifi}`;
    if (!code || told === this.#told) return;
    this.#told = told;
    this.emit('code', code);
  }

  /** Something is different now. */
  #tell() {
    // It may turn out that we aren't online, and nobody says so then.
    clearTimeout(this.#aloneTimer);
    if (this.#session && !this.#alone && !this.#mail.up) this.#aloneTimer = setTimeout(() => this.#tell(), OFFLINE_MS - this.#mail.silentFor + 50);
    this.emit('change');
  }
  /** The same, and it's about who is here, or what we know of them. */
  #changed() {
    if (this.connected) {
      this.#tellCode();
      this.#tend();
    }
    this.#tell();
  }

  // Our code is there, but it doesn't say where we are, since the browser doesn't know.
  get #isCutOff() { return ['offering', 'answered'].includes(this.phase) && this.#cutOff !== null && performance.now() - this.#cutOff >= CUT_OFF_MS; }
  #lookAtNetwork(s) {
    const was = this.#isCutOff;
    if (s.onNetwork !== false) this.#cutOff = null;
    else if (this.#cutOff === null) {
      this.#cutOff = performance.now();
      setTimeout(() => { if (this.#isCutOff) this.#tell(); }, CUT_OFF_MS + 50);
    }
    if (was && !this.#isCutOff) this.#tell();
  }

  // ---------- connections ----------

  // Those from the settings. And if someone here can't be reached directly, those that got us connected all the same.
  // And for someone who is somewhere else, or may be (`far`), what it takes to find each other over the internet.
  #serversFor(links, far = false) {
    return once([
      ...iceServersFor(this.#settings, far || links.some(l => l.way?.outside)),
      ...links.filter(l => l.way?.relayed && l.pc).flatMap(l => l.pc.getConfiguration().iceServers ?? []),
    ]);
  }
  /** What a connection for sound or pictures to this device needs. The same way as the rest: through no relay, if that doesn't. */
  serversFor(device) {
    const servers = this.#serversFor([device]);
    return device.way?.relayed ? servers : servers.filter(s => ![s.urls].flat().some(url => /^turns?:/i.test(url)));
  }

  #newSession(options) {
    return new PairingSession({
      iceServers: this.#serversFor(this.links), useDerivedCreds: canDerive(),
      certificate: this.connected ? this.#group.certificate : this.#known.certificate,       // the group knows us by this one
      rooms: () => roomsFor(now(this.#o.width), this.base), name: () => this.#name,
      ...options,
    });
  }

  // Not in Safari, which opens them only when it scans, nor if nobody could know us by them.
  get #waiting() {
    const { certificate, fp } = this.connected ? this.#group : this.#known;
    if (!certificate || !fp || opensLate()) return null;
    if (this.#sockets?.certificate === certificate) return this.#sockets;
    this.#sockets?.rest();
    return this.#sockets = new Sockets({ certificate, names: this.#rolls ? null : waitingCreds(fp), gathered: gatherQuickly });
  }
  // Whoever knows a few of our ports finds us at once next time, if we're still there. When somebody has scanned, some of them are gone.
  #tellPlaces() {
    const { addresses } = this.#session;
    if (!this.#sockets?.size || !addresses.length || needsDoor()) return;
    for (const link of this.links) {
      const line = this.#line(link);
      if (link.hub || link.hello?.keeps !== true || link.way?.relayed || (line.told && this.#sockets.left(line.told) >= STILL_OPEN)) continue;
      line.told = this.#sockets.place(addresses, [], link.fp);
      this.#group.send({ type: 'way', place: line.told }, [link]);
    }
  }
  // `told`: where it can call us next time. `silent`: it doesn't react. `asked`: we're finding out whether it does.
  #line(link) {
    if (!this.#lines.has(link)) this.#lines.set(link, { told: null, silent: false, asked: null });
    return this.#lines.get(link);
  }

  // Whom to connect to without a scan, and where to look for them. Not those who are here, unless their line is interrupted: they may have started over.
  // `quiet`: that one has said goodbye, so it's the one to call if it wants to come back. (A browser that can't be called has to go on calling itself.)
  #present(id) { return this.links.some(l => l.id === id && !isInterrupted(l) && !this.#line(l).silent); }
  // Somebody calls. If that's one of those who are here, it has started over, after a crash, say, or because the system has thrown its page away, and its line is dead. We'd hear of that only seconds later. So see
  // whether they all react. (Somebody may also have the app open twice. Then the one that is here does.)
  #lookForSilence() {
    for (const link of this.links) {
      const line = this.#line(link);
      line.asked ??= reacts(link).catch(() => true).then(is => { line.silent = !is; }).finally(() => { line.asked = null; });
    }
  }
  get #friends() {
    return this.#known.peers.map(p => ({ ...p, id: toHex(p.fp) })).filter(p => !this.#weLeft.has(p.id) && !this.#present(p.id)).map(p => ({ ...p, quiet: !needsDoor() && this.#leftUs.has(p.id) }));
  }
  get #inHub() { return this.links.some(l => l.hub); }
  #callHub() {
    const hub = this.expected.find(p => p.hub);
    if (hub) this.#hubs.call(this.#friends.find(p => p.id === hub.id));
  }

  // Without a code there's still someone to wait for, if their line is interrupted.
  #answerDoor() {
    const wanted = this.connected && !this.#pairing && !this.#paused && this.#known.kept && this.links.some(isInterrupted);
    if (wanted === !!this.#doorbell) return;
    this.#doorbell?.close();
    this.#doorbell = null;
    if (!wanted) return;
    const here = this.#group;
    const s = this.#doorbell = this.#newSession({ friends: () => this.#friends.filter(p => here.links.some(l => l.id === p.id)), sockets: this.#waiting });
    if (globalThis.document?.hidden) s.rest();
    s.addEventListener('called', () => { if (s === this.#doorbell) this.#lookForSilence(); });
    s.addEventListener('open', e => {
      if (s !== this.#doorbell) return;
      this.#doorbell = null;
      here.addSession(s, e.detail);
    });
    s.start().catch(err => console.warn('Nobody can call now:', err));
  }

  // Someone has tapped a link again, to get back here, say. No need to wait for the answer: it takes a moment if there is one,
  // and until then nothing is lost. (A hub's code is scanned time and again, and always works.)
  #isOurs(code) { return !!this.#session?.answers(code) || this.#hereAlready(code); }
  #hereAlready(bytes) {
    try { const { fp } = decode(bytes); return this.links.some(l => isThis(fp, l) && !isInterrupted(l)); } catch { return false; }
  }
  async #askTabs(code) {
    if (isHubs(code) || !await openElsewhere(this.#kept.name, code) || this.connected) return;
    this.#linkCode = null;
    this.pause();
    this.emit('elsewhere');
  }
  // The app was already open in this tab when a link brought another code.
  #onAddress() {
    const code = this.#paused ? null : this.#takeLink();
    if (!code) return;
    if (this.#isOurs(code)) return void (this.#hereAlready(code) && this.emit('news', { kind: 'here', link: true }));
    if (this.connected && (!this.#group.enabled || this.#group.full)) return;
    this.#linkCode = code;
    this.emit('opened', { link: code });
    this.#begin();
  }

  // ---------- when it doesn't work ----------

  #setTrouble(found) {
    const before = this.#trouble, trouble = this.#trouble = { ...found, again: () => this.#again(trouble), allow: () => this.#allow(trouble) };
    console.warn(found.early ? 'Not allowed yet:' : 'Why it failed:', found);
    this.emit('trouble', trouble);
    if (!before && this.#trouble && found.kind === 'android' && found.kept) this.#waitUntilAllowed(found);
  }
  #noTrouble() {
    if (!this.#trouble) return;
    this.#trouble = null;
    this.emit('trouble', null);
  }
  #again(trouble) {
    if (trouble !== this.#trouble) return;
    this.#linkCode = trouble.link ?? this.#linkCode;       // it was in vain so far, but it's still good
    this.#begin();
  }
  async #allow(trouble) {
    if (trouble !== this.#trouble) return true;
    this.#lookNow();
    const { kind, ours, theirs } = trouble, permission = await askForLocalNetwork(ours, theirs);
    console.log('Local network permission:', permission);
    const still = kind === 'android' ? await keptOff(ours, theirs) : permission !== 'granted';
    if (trouble !== this.#trouble) return true;
    const { again, allow, ...found } = trouble;
    if (still) this.#setTrouble({ ...found, permission, asked: true });
    else this.#again(trouble);
    return !still;
  }

  // Android 17 keeps browsers off the Wi-Fi until someone allows it, and until then all scanning is in vain.
  // So look into that as soon as we have a code to show, once. `link`: the code that a link brought. Before anyone has
  // allowed the camera there's no telling. But if `silent`, the other phone doesn't react to us, that's the likely reason.
  //
  // But if they can write to each other, they connect in any case, and then find out about that (group/ways.js). So nobody has to do
  // anything first.
  async #canWrite() {
    for (const until = performance.now() + MAIL_MS; this.anywhere && !this.#mail.up && this.#mail.silentFor < MAIL_MS && performance.now() < until;) await sleep(100);
    return this.anywhere && this.#mail.up;
  }
  async #askToReach(s, link, silent = false) {
    const device = await aboutDevice();
    if (this.#lookedInto || !needsNearbyDevices(device)) return;
    const [ours, theirs] = [s.code, link].map(homeOf);
    const [kept, writes] = await Promise.all([keptOff(ours, theirs), this.#canWrite()]);
    console.log(`Android ${kept ? 'keeps us off' : kept === false ? 'lets us onto' : 'may or may not let us onto'} the Wi-Fi`);
    if ((kept === null && !silent) || writes || (this.anywhere && this.#mail.up) || s !== this.#session || this.#trouble) return;
    this.#lookedInto = true;
    if (kept !== false) this.#setTrouble({ kind: 'android', early: true, kept, ours, theirs, link, device, permission: await localNetworkPermission() });
  }
  // We've answered the code that a link brought, and the other phone doesn't react. Safari hides a phone's address from the
  // page until it may use the camera, so the other phone can't call it either. And as long as it does, what the page sends
  // may not get out onto the Wi-Fi.
  async #onSilence(s, code) {
    if (s.far || await this.#canWrite()) return;     // there's another way, whatever keeps them apart here
    const hidden = !homeOf(s.code).some(address => /^[\d.]+$/.test(address));
    if (!hidden || this.#scanning || this.#wantedCamera || !opensLate() || !navigator.mediaDevices?.getUserMedia) return this.#askToReach(s, code, true);
    if (this.#trouble) return;
    this.#wantedCamera = true;
    this.#setTrouble({ kind: 'camera', early: true, link: code });
  }
  // They may also allow it in Android's settings, and come back. Look less and less often, but at once when they do.
  async #waitUntilAllowed({ ours, theirs }) {
    for (let wait = 1000; this.#trouble; wait = Math.min(wait * 1.3, 15000)) {
      await new Promise(resolve => {
        setTimeout(resolve, wait);
        this.#lookNow = () => { wait = 1000; resolve(); };
      });
      if (!document.hidden && this.#trouble && await keptOff(ours, theirs) === false && this.#trouble) this.#again(this.#trouble);
    }
  }

  // ---------- somebody is connected ----------

  #onOpen(s, detail) {
    this.#hubs.rest();
    this.#noTrouble();
    this.#session = this.#shown = this.#told = null;
    this.#pairing = false;
    this.#linkCode = null;               // it has done its work, even if start() isn't back yet. It's not for the next one
    this.#keepVisit(null);
    if (!this.connected) this.#newGroup();
    this.#group.addSession(s, detail);
    this.#tend();
    this.#tell();
  }

  #newGroup() {
    const g = this.#group = new Group({
      fp: this.#known.fp ?? new Uint8Array(32),
      enabled: !!this.#known.certificate,
      without: this.#weLeft.keys(),
      max: this.#o.max,
      make: facts => new Device(this, facts),
      // Someone a member introduces, or a hub: no camera involved, so no guessing or getting ready.
      connect: ({ knock, direct, far }) => this.#newSession({ knock: knock && this.#o.quick, scanning: false, patient: true, iceServers: direct ? [] : this.#serversFor(this.links, far) }),
    });
    Object.assign(g, { certificate: this.#known.certificate, fp: this.#known.fp });       // who we are for them, whatever happens to that
    const on = (what, type, fn) => what.addEventListener(type, e => { if (g === this.#group) fn(e.detail); });
    const ways = this.#ways = new Ways({ group: g, urgent: link => !link.open });      // it comes first, so that link.way is up to date for the others
    on(g, 'join', ({ link, again, old }) => this.#onJoin(link, again, old));
    on(g, 'leave', ({ link, reason, bye }) => this.#onLeave(link, reason, bye));
    on(g, 'message', ({ link, msg }) => this.#onMessage(link, msg));
    on(g, 'state', ({ link }) => { this.#wayBack.look(link); link.emit('change'); this.#changed(); });
    on(g, 'moved', ({ link }) => {
      if (!link.used || link.usedOver === link.channel) return;      // it hasn't been used before
      link.usedOver = link.channel;
      this.emit('direct', link);
    });
    on(ways, 'change', ({ link }) => {
      const { relayed } = link.way ?? {};
      if (relayed === false && !link.via && link.placed === false) this.#rememberIt(link);
      if (relayed) this.#wayBack.arrange(link);
      else if (relayed === false && (link.arranged || link.back)) this.#wayBack.end(link);
      if (relayed && this.#o.indirect && link.gate && !link.gate.ours) this.#gate.use(link);
      this.emit('way', link);
      link.emit('change');
      this.#changed();
    });
    const gate = this.#gate = new Gate({ group: g, ways, yes: this.#asIs, ours: this.#known.fp });
    on(gate, 'open', ({ link }) => this.#in(link));
    on(gate, 'shut', ({ link }) => { this.#out(link, { reason: 'there is only a relay in between now', still: true }); this.#changed(); });
    on(gate, 'change', () => this.#changed());
    on(gate, 'door', ({ link }) => this.#onDoor(link));
  }

  #endGroup() {
    const g = this.#group, { links } = this;
    for (const link of links) this.#gone(link, { reason: 'this device disconnected', ours: true });
    g?.leave();
    this.#ways?.close();
    this.#group = this.#ways = this.#gate = null;
    for (const key of [...this.#visitors.keys()]) this.#endVisit(key);
    this.#answerDoor();
    this.#tell();
  }

  /** The app can use it from now on. */
  #in(link) {
    const waited = this.#gate.release(link);
    Object.assign(link, { used: true, usedOver: link.channel });
    this.emit('device', link);
    this.#changed();
    for (const msg of waited) this.#onMessage(link, msg);
  }
  /**
   * And now it can't any more. `reason`: in words, for a log. `bye`: they've said goodbye. `ours`: we have. `back`: it's likely to come back by itself. `still`: there's a line to it, but
   * only through a relay. `again`: it has just connected anew, and there's another `device` for it in a moment.
   */
  #out(link, why) {
    if (!link.used) return;
    link.used = false;
    const about = { device: link, reason: '', bye: false, ours: false, back: false, still: false, again: false, ...why };
    link.emit('left', about);
    this.emit('left', about);
  }
  #gone(link, why) {
    this.#out(link, why);
    this.emit('gone', { device: link, bye: false, ours: false, back: false, again: false, ...why });
  }

  #onJoin(link, again, old) {
    const { session: s } = link, near = this.#hubs.nameOf(link.id);
    link.sha1 = s.peerSha1;        // its next code may say no more than that of its certificate
    if (s.place?.open) this.#line(link).told = s.place;
    if (!link.sha1 && link.pc) whoIsThere(link.pc).then(who => { link.sha1 = who?.sha1 ?? null; }, () => {});
    if (old) this.#gone(old, { reason: 'it has connected again', again: true });
    if (near) link.name = near;                          // that's what it said when we found it
    Object.assign(link, { again, wasKnown: !!this.#known.find(link.fp) });
    this.#wayBack.joined(link);
    this.#judge(link);
    if (link.way?.relayed === false) this.#wayBack.end(link);
    this.#group.send({
      ...now(this.#o.about), type: 'hello', app: this.#o.app, version: this.#o.version, device: this.#name, keeps: this.#known.kept, relay: !!this.#relay, asks: true, door: true, owns: true, ...(this.#rolls && { rolls: true }),
      ...(this.#known.kept && s.place && { place: s.place }),
      ...(link.as === 'guest' && { as: 'guest' }),
      ...(this.#group.enabled && { kind: 'browser', can: Object.keys(EVERYONE) }),
    }, [link]);
    for (const left of [this.#leftUs, this.#weLeft]) left.delete(link.id);
    this.#keepLeft();
    console.log(`Connected as ${s.role}${s.met ? ', without a scan' : ''}${link.via ? `, introduced by ${link.via.name}` : ''}`);
    if (s.fingerprint) checkCode(s.fingerprint, link.fp).then(code => { link.check = code; this.#changed(); });
    this.emit('connected', link);
    this.#changed();
  }

  #onLeave(link, reason, bye) {
    let back = false;
    if (bye) {
      this.#leftUs.add(link.id);
      this.#asIs.delete(link.id);
      this.#wayBack.end(link);
    } else back = this.#wayBack.lost(link);
    back ||= !bye && !!this.#known.find(link.fp)?.places?.length;
    for (const [key, visitor] of [...this.#visitors]) if (visitor.hub === link) this.#endVisit(key);
    this.#gone(link, { reason, bye, back, ours: reason === LET_GO });
    if (this.connected) return this.#changed();
    this.#endGroup();
    if (!this.#paused) this.#begin();
  }

  #onMessage(link, msg) {
    this.#line(link).silent = false;
    if (msg instanceof Uint8Array) return this.#deliver(link, msg);
    if (msg.type === 'hello') return this.#onHello(link, msg);
    if (['knock-proof', 'meet'].includes(msg.type)) return;   // about how to connect, and we have
    if (msg.type === 'way') {
      if (typeof msg.back === 'string') this.#wayBack.receive(link, msg.back);
      if (link.hub) {
        if (msg.serves !== undefined) link.serves = atHome(msg.serves, this.#o.app);
        if (msg.shows !== undefined) link.shows = codeOf(msg.shows, link.id);
        if (msg.wifi !== undefined) link.wifi = wifiOf(msg.wifi);
        if (typeof msg.name === 'string') {
          link.name = cleanName(msg.name);
          this.#rememberIt(link);
        }
        this.#tellCode();
        this.#changed();
      }
      if (msg.place && link.hello) {
        link.hello.place = msg.place;
        this.#rememberIt(link);
      }
      this.#gate.receive(link, msg);
      return void this.#ways.receive(link, msg);
    }
    if (msg.type === 'door' && msg.owner !== undefined) return this.#onOwner(link, msg.owner);
    if (msg.type === 'door' && msg.out === true) return this.#onOut(link, msg.who);
    if (msg.type === 'door') return msg.who === undefined ? this.#gate.receiveDoor(link, msg) : this.#onVisitor(link, msg);
    this.#deliver(link, msg);
  }
  #deliver(link, msg) {
    const data = msg instanceof Uint8Array ? msg : dataOf(msg);
    if (!this.#o.early(link, data) && this.#gate.holds(link, msg)) return;
    link.emit('message', data);
    this.emit('message', { device: link, data });
  }

  #onHello(link, hello) {
    const { type, app = 'pair2peer', version, device, keeps, kind, can, code, relay, asks, door, owns, rolls, place, as, serves, shows, wifi, ...about } = hello;
    // Only a device whose own code we used can be a hub: anyone can say they are one.
    const hub = kind === 'hub' && link.byCode;
    if (!hub && app !== this.#o.app) return this.#part(link, link.via ? null : { kind: 'other-app', app: cleanName(app), name: cleanName(device) });     // at a hub that's nobody's fault
    if (typeof device === 'string') link.name = cleanName(device);
    Object.assign(link, {
      version: String(version || 'unknown').slice(0, 40), hub, can: believe(can, hub), code: hub ? codeOf(code, link.id) : null,
      serves: hub ? atHome(serves, this.#o.app) : null,                    // without internet a hub hands out the app itself, and then the codes lead there
      shows: hub ? codeOf(shows, link.id) : null,                          // a code to show that is good for some minutes only. Whoever has that is here, and not elsewhere with an old picture
      wifi: hub ? wifiOf(wifi) : null,                                     // the code of its own Wi-Fi, if it has one and we're there. That's the one to show then
      joins: !!kind,                                          // or it can't be introduced to anyone
      relay: typeof relay === 'boolean' ? relay : null,       // does it have one? Null: it doesn't know of such things
      asks: asks === true,                                    // does it ask someone before it uses one for the app?
      guest: as === 'guest',                                  // are we only a guest there?
      manage: null,                                           // what we can do there if we own it. It says so next (access/owner.js)
      about, hello,
    });
    this.emit('hello', link);
    this.#group.describe(link, {});
    if (Gate.atDoor(link)) this.#onDoor(link);
    else if (!link.via) this.#rememberIt(link);
    if (rolls === true && expectsNames() && !this.#kept.good.read('meets-rolls')) {
      console.log(`${link.name} can't choose names any more. From now on we listen for that`);
      this.#kept.good.write('meets-rolls', true);
    }
    if (link.way?.relayed) this.#wayBack.arrange(link);
  }

  // Both sides are proven by now: DTLS matched the fingerprints from the codes. Remember the other
  // device only if it keeps its identity too; otherwise it would be a stranger next time anyway. And
  // not if a member introduced it: we haven't met it ourselves. Nor if one of the two is only a guest.
  async #rememberIt(link) {
    const { fp, name, hello, pc, session: s } = link, known = this.#known;
    if (hello?.keeps !== true || !known.kept || Gate.atDoor(link) || link.guest || link.as === 'guest') return;
    // Over the internet it may be anywhere, even if its address looks like one from here.
    const far = await (async () => abroad(await pc.getStats(), !!s?.code && reachable(decode(s.code).cands)))().catch(() => null);
    const ours = s?.addresses ?? [], isNew = !known.find(fp)?.places?.length;
    const place = far ? null : link.hub ? { from: ours[0] } : placeOf(hello.place, ours);
    link.placed = !!place;
    await known.remember(fp, name, place, link.hub ? link.code : null, this.#sure.has(link.id) || (s?.shown.read && !s.shown.found && !link.via), link.hub && hello.away === true);
    this.emit('remembered', { device: link, first: !!place && isNew });
    this.#tell();
  }

  // ---------- who gets in ----------

  // How somebody has got connected to us is the session's business (pairing/session.js). Whether they're welcome is decided here, by our policy
  // (access/policy.js) and what we know about them.
  #factsOf(link) {
    const before = this.#known.find(link.fp), { read, code } = link.session.shown;
    const known = before?.checked || this.#sure.has(link.id) ? 'checked' : before ? 'member' : null;
    return { known, ...(link.via ? { via: link.via.as === 'member' } : { read, code }) };
  }

  #judge(link) {
    const facts = this.#factsOf(link);
    if (typeof this.#policy === 'function') {
      this.#gate.admit(link, 'wait');
      return void this.#consult(link, facts);
    }
    const policy = policyOf(this.#policy), as = decide(policy, facts);
    this.#gate.admit(link, as === 'no' ? 'wait' : as, policy);
    if (as === 'no') queueMicrotask(() => link.gate.asks.turnAway('closed'));
  }
  // The app decides. It gets to know what it's called, and may ask somebody.
  async #consult(link, { known, read = false, code = false, via = false }) {
    const { asks } = link.gate, policy = this.#policy, gone = () => !this.links.includes(link);
    for (const until = performance.now() + HEARD_MS; !link.hello && performance.now() < until && !gone();) await sleep(20);
    if (gone()) return;
    let as = 'no', timer;
    try {
      const facts = { known: !!known, checked: known === 'checked', code, read, via, name: link.name, device: link };
      as = await Promise.race([policy(facts), new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('it took too long')), DECIDE_MS); })]);
    } catch (err) {
      console.error('The policy says nothing, so it doesn\'t get in:', err);
    }
    clearTimeout(timer);
    if (asks.outcome !== null || gone()) return;
    if (as === 'ask') asks.ask();
    else if (as === true || as === 'member' || as === 'guest') asks.letIn(as === true ? 'member' : as);
    else asks.turnAway('no');
  }

  /** Something about a device at a door is new, here or there. */
  #onDoor(link) {
    const { asks, shows } = link.gate;
    if (shows?.outcome === 'guest') link.guest = true;
    if (asks?.checked && asks.outcome) this.#sure.add(link.id);
    if (shows || (asks?.asking && link.known)) this.emit('door', link.atDoor);
    if (shows?.outcome === false) {
      this.#leftUs.add(link.id);         // we don't try again by ourselves
      return this.#part(link, { kind: 'refused', ours: false, why: shows.why, name: link.name });
    }
    if (asks?.outcome === false) return this.#part(link, { kind: 'refused', ours: true, why: asks.why, name: link.name });
    if ((asks || shows)?.outcome) this.#rememberIt(link);
    this.#changed();
  }

  /** Someone is waiting to be let in at a hub that we're in, and it asks everybody who is. */
  #onVisitor(hub, { who, name, away, left, gone }) {
    if (!hub.hub || typeof who !== 'string') return;
    const key = `${hub.id} ${who}`;
    let visitor = this.#visitors.get(key);
    if (gone) return void (visitor && this.#endVisit(key));
    if (Number.isInteger(left)) {
      if (!visitor) return;
      visitor.tries = left;
    } else if (!visitor) {
      const say = msg => this.#group?.send({ type: 'door', who, ...msg }, [hub]);
      visitor = AtDoor.at(hub, { key, name: cleanName(name), away: away === true, enter: number => say({ number }), refuse: () => { say({ no: true }); this.#endVisit(key); } });
      this.#visitors.set(key, visitor);
    }
    this.emit('door', visitor);
    this.#tell();
  }
  #endVisit(key) {
    const visitor = this.#visitors.get(key);
    if (!visitor) return;
    this.#visitors.delete(key);
    visitor.over = true;
    this.emit('door', visitor);
    this.#tell();
  }

  /** A hub says what its owners get to know, and so that we're one of them. */
  #onOwner(hub, state) {
    if (!hub.hub) return;
    const isNew = !hub.manage && !hub.wasKnown;
    hub.manage = ownerOf(state, this.#group.id, wish => this.#group?.send({ type: 'door', owner: wish }, [hub]));
    if (hub.manage && isNew) this.emit('news', { kind: 'owner', name: hub.name });
    this.#changed();
  }

  /** A hub has thrown this one out. If we have it only from there, nobody answers for it any more. */
  #onOut(hub, who) {
    const link = hub.hub && this.links.find(l => l.id === who && l.via?.id === hub.id);
    if (!link) return;
    this.#wayBack.end(link);
    this.#group.drop(link, `${hub.name} doesn't want it any more`);
  }

  /** One of the two doesn't want this. `news`: what to say about it. */
  #part(link, news) {
    if (!this.links.includes(link)) return;
    if (news) this.emit('news', news);
    if (this.links.length > 1) return this.#group.drop(link);
    this.#endGroup();
    if (!this.#paused) this.#begin();
  }

  // ---------- the page ----------

  #listen() {
    const on = (what, type, fn) => { what?.addEventListener?.(type, fn); this.#ends.push(() => what?.removeEventListener?.(type, fn)); };
    if (this.#o.opened) {
      this.#ends.push(answerTabs(this.#kept.name, code => this.#isOurs(code)));
      on(globalThis, 'hashchange', () => this.#onAddress());
    }
    on(globalThis, 'focus', () => { this.#lookNow(); this.lookAgain(); });
    // On another network there may be a direct way.
    on(globalThis, 'online', () => this.lookAgain());
    on(navigator.connection, 'change', () => this.lookAgain());
    // Closing the page: say goodbye, or others wait half a minute to be sure we're gone. Browsers may keep
    // it frozen, connections included, in case someone comes back to it. Nobody can use it meanwhile, so
    // that's a goodbye too, and coming back is like opening the app.
    on(globalThis, 'pagehide', () => {
      this.#wayBack.keep();
      this.#group?.send({ type: 'bye', closing: true });
    });
    on(globalThis, 'pageshow', e => {
      if (!e.persisted || this.#paused) return;
      if (this.connected) this.#endGroup();
      this.start();
    });
    on(globalThis.document, 'visibilitychange', () => {
      if (document.hidden) {
        this.#wayBack.keep();
        for (const s of [this.#doorbell, this.#session]) s?.rest();
        this.#sockets?.rest();
        return;
      }
      this.#lookNow();
      this.lookAgain();                  // they may have allowed something in the settings
      for (const s of [this.#doorbell, this.#session]) s?.goOn();
      if (this.#pairing) this.#hubs.look();
    });
  }
}
