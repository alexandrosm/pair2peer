// Meeting again: two devices that have paired before connect by themselves, without a scan.
//
// A device that knows another lacks only one thing a scan would tell it: where the other one is. At home
// its address rarely changes, but its ports are new every time. Trying all 28,000 takes too long. But a
// waiting device has a hundred ports open anyway, the ones it knocks with (knock.js), and it's enough to
// hit any of them. As with birthdays in a room, that happens soon: one call in 280 does, so 2,000 miss all
// of them once in a thousand times. Hole punchers get through the worst routers the same way.
//
//   Waiting: a connection with an offer that nobody has answered. When someone calls who has its
//            password, Chrome answers, and tells the page. So does no other browser.
//   Calling: connections that answer an offer we wrote ourselves, listing ports to try at the last
//            address. (Not the other way round. Then both sides would think they lead, and Firefox
//            goes quiet when it loses that argument.)
//
// The passwords follow from the fingerprints, so only devices that know each other can call or answer.
// Who it is, though, only DTLS decides, as always: both ends check the other's certificate.

import { parseSDP, toSDP, withIceCreds } from '../codec/sdp-codec-v3.js';
import { compareBytes } from './bytes.js';

/** Every socket that may have to knock goes by this name, because Firefox hears no others (knock.js). */
export const SOCKET_UFRAG = 'knck';

const CALLERS = 32;           // connections that call. Each tries a port about every 60 ms,
const PORTS_EACH = 64;        // so all of these take 4 s
const WAVES = 2;              // if none has been answered after a while, as many again help
const WAVE_MS = 500;
// Firefox sends at most 170 checks a second, and soon most of them to ports it has tried before. So there
// a new wave takes the place of the last one, over and over (measured in lab/meet).
const RENEW_MS = 3000;
const OPEN_MS = 10000;        // found: how long the encrypted channel may take
const DOUBT_MS = 1000;        // and when to stop putting off everything else for it
const GUESS_MS = 400;         // when someone calls: how long to try each device we know,
const GUESSING_MS = 3000;     // over and over for this long, or once if they are many
const WORD_MS = 6000;         // how long to wait for the word that a connection is the one
const AGAIN_MS = 400;         // Chrome sometimes loses the first message on a new channel
const BATCH = 4;              // connections to set up before letting the page do something else

const b64 = bytes => btoa(String.fromCharCode(...bytes));
const iceUp = pc => pc.iceConnectionState === 'connected' || pc.iceConnectionState === 'completed';
export const breathe = () => globalThis.scheduler?.yield?.() ?? new Promise(r => setTimeout(r));

async function creds(fp, what) {
  const key = await crypto.subtle.importKey('raw', fp, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`pair2peer ${what}`)));
  return { ufrag: b64(mac.slice(0, 3)), pwd: b64(mac.slice(3, 21)) };
}

/** The ICE credentials of the device with this fingerprint while it waits, and when it calls. */
export const waitingCreds = async fp => ({ ufrag: SOCKET_UFRAG, pwd: (await creds(fp, 'waits')).pwd });
export const callingCreds = fp => creds(fp, 'calls');

// ---------- ports ----------

const LINUX = [32768, 60999];   // and Android
const OTHERS = [49152, 65535];  // Apple, Windows

/**
 * The range a system takes ports from, judging by those we got. Not just from the lowest to the highest:
 * some systems hand them out in order, and then next time they'll be somewhere else.
 */
export function portRange(ports) {
  const lo = Math.min(...ports), hi = Math.max(...ports);
  const usual = hi > LINUX[1] ? OTHERS : LINUX;
  return [Math.min(lo, usual[0]), Math.max(hi, usual[1])];
}

export const isRange = r => Array.isArray(r) && r.length === 2 && r.every(Number.isInteger) && r[0] >= 1024 && r[1] <= 65535 && r[0] < r[1];

/** `count` different ports of a range, in random order. */
export function somePorts([lo, hi], count) {
  const ports = new Set();
  const wanted = Math.min(count, hi - lo + 1);
  while (ports.size < wanted) ports.add(lo + Math.floor(Math.random() * (hi - lo + 1)));
  return [...ports];
}

// ---------- places ----------

const isV4 = a => typeof a === 'string' && /^\d{1,3}(\.\d{1,3}){3}$/.test(a);
const network = a => a.split('.').slice(0, 3).join('.');

/**
 * Where we met a device, from what it says about itself and our own addresses: { from, at, ports }; just
 * { from } if it can call but can't be called; null if neither. Only an address next to ours will do,
 * whatever it says: nobody should be able to make us call someone else's.
 */
export function placeOf(theirs, ours) {
  if (!Array.isArray(theirs?.at)) return null;
  for (const from of ours.filter(isV4)) {
    const at = theirs.at.slice(0, 8).find(a => isV4(a) && network(a) === network(from));
    if (at) return isRange(theirs.ports) ? { from, at, ports: [...theirs.ports] } : { from };
  }
  return null;
}

/**
 * The place where we met a device, if we are there now. We take it for the same one only if we have the
 * same address as then: many homes and cafés use the same few networks, and calling a stranger's device
 * 2,000 times isn't polite.
 */
export const placeFrom = (places, ours) => places?.find(p => ours.includes(p.from)) ?? null;

// ---------- room for many connections ----------

// Chrome lets a page have 500, and one that is closed counts until the memory is tidied up, which can
// take minutes. So keep count. When it gets tight, drop something big: that makes it tidy up.
const MOST = 350;             // leaves plenty for everything that isn't one of dozens
const BIG = 64 * 2 ** 20;     // never written to, so it takes no memory
let remaining = 0;
const collected = new FinalizationRegistry(() => { remaining--; });

/** Count `pc`, for as long as Chrome does. */
export function counted(pc) {
  remaining++;
  collected.register(pc);
  return pc;
}

/** Closing hundreds takes a while, so other things come first. */
export async function closeAll(pcs) {
  for (const pc of pcs) {
    pc?.close();
    await new Promise(r => setTimeout(r));
  }
}

/** Resolves to whether there's room for `count` more, after making some if need be. */
export async function roomFor(count, most = MOST) {
  if (remaining + count <= most || !/Chrom(e|ium)\//.test(navigator.userAgent)) return true;
  try { if (!new ArrayBuffer(BIG).byteLength) return false; } catch { /* then wait and see */ }
  for (let i = 0; i < 20 && remaining + count > most; i++) await new Promise(r => setTimeout(r, 50));
  return remaining + count <= most;
}

// ---------- connections that wait or call ----------

/** The ports it has open, whatever their addresses. */
export const portsOf = pc => parseSDP(pc.localDescription.sdp).cands.filter(c => c.kind === 'host').map(c => c.port);

// A connection-to-be: { pc, channel, early, listen }, early being what arrives before anyone listens.
function newSocket(config) {
  const pc = counted(new RTCPeerConnection(config));
  const channel = pc.createDataChannel('pair2peer', { negotiated: true, id: 0 });   // both ends know of it
  const early = [];
  const keep = e => early.push(e.data);
  channel.addEventListener('message', keep);
  return { pc, channel, early, listen: () => channel.removeEventListener('message', keep) };
}

/** One that waits, under these `names`: ICE credentials. */
export async function openSocket(config, names, gathered = null) {
  const socket = newSocket(config);
  const offer = await socket.pc.createOffer();
  await socket.pc.setLocalDescription({ type: 'offer', sdp: withIceCreds(offer.sdp, names) });
  await gathered?.(socket.pc);
  return socket;
}

const descriptionOf = (type, fp, names, cands = []) => ({ type, sdp: toSDP({ type, ...names, fpAlg: 'sha-256', fp, cands }) });

const opened = (channel, ms) => new Promise(resolve => {
  if (channel.readyState === 'open') return resolve(true);
  const timer = setTimeout(() => resolve(false), ms);
  channel.addEventListener('open', () => { clearTimeout(timer); resolve(true); }, { once: true });
  channel.addEventListener('close', () => { clearTimeout(timer); resolve(false); }, { once: true });
});

const connects = (pc, ms) => new Promise(resolve => {
  if (iceUp(pc)) return resolve(true);
  const done = ok => { clearTimeout(timer); pc.removeEventListener('iceconnectionstatechange', look); resolve(ok); };
  const look = () => { if (iceUp(pc)) done(true); else if (pc.signalingState === 'closed') done(false); };
  const timer = setTimeout(() => done(false), ms);
  pc.addEventListener('iceconnectionstatechange', look);
});

/**
 * Someone called `socket`, a waiting connection of ours. Which of `friends` ({ fp }) is it? The browser
 * doesn't say, so try them in turn. Resolves to that friend once the channel is open, or null.
 */
export async function answerCall({ pc, channel }, friends) {
  try {
    for (const until = performance.now() + GUESSING_MS; friends.length && performance.now() < until;) for (const friend of friends) {
      const { type, sdp } = descriptionOf('answer', friend.fp, await callingCreds(friend.fp));
      await pc.setRemoteDescription({ type: 'pranswer', sdp });
      if (!await connects(pc, GUESS_MS)) continue;
      await pc.setRemoteDescription({ type, sdp });
      return await opened(channel, OPEN_MS) ? friend : null;
    }
  } catch (err) {
    if (pc.signalingState !== 'closed') console.warn('Answering a call failed:', err);
  }
  return null;
}

// Closing dozens at once would hold up the page.
async function hangUp(sockets) {
  for (const [i, { pc }] of sockets.entries()) {
    pc.close();
    if (i % BATCH === BATCH - 1) await breathe();
  }
}

/** One call to a device we know. */
class Call {
  #sockets = [];
  #closed = false;
  #config;
  #stop;
  #stopped = new Promise(resolve => { this.#stop = resolve; });

  constructor(certificate) {
    this.#config = { certificates: [certificate] };
  }

  /**
   * Calls `friend` ({ fp }) at `place` for `ms`. Resolves to an open { pc, channel, early, listen }, or null.
   * `onOut` runs once the first calls are out, which is most of the work, or if there's no need for more.
   */
  async to(friend, place, ourFp, ms, onOut) {
    const [ours, theirs] = await Promise.all([callingCreds(ourFp), waitingCreds(friend.fp)]);
    let found, over = false;
    const first = new Promise(resolve => { found = socket => { over = true; resolve(socket); }; });
    const timer = setTimeout(() => found(null), ms);
    const wave = async () => {
      // First make all, then have them call: a new one has to wait for whatever the others are doing.
      if (!await roomFor(CALLERS)) return console.warn('Too many connections to call from');
      const sockets = [];
      for (let i = 0; i < CALLERS && !this.#closed && !over; i++) {
        sockets.push(newSocket(this.#config));
        if (i % BATCH === BATCH - 1) await breathe();
      }
      if (this.#closed || over) return void hangUp(sockets);
      this.#sockets.push(...sockets);
      const ports = somePorts(place.ports, CALLERS * PORTS_EACH);
      await Promise.all(sockets.map(async socket => {
        const { pc } = socket;
        pc.addEventListener('iceconnectionstatechange', () => { if (iceUp(pc)) found(socket); });
        // Below our own addresses in rank, or a phone tries all of them from its mobile network first.
        const cands = ports.splice(0, PORTS_EACH).map((port, k) => ({ kind: 'host', addr: place.at, port, prio: 100 * 2 ** 24 + ((65535 - k) << 8) + 255 }));
        await pc.setRemoteDescription(descriptionOf('offer', friend.fp, theirs, cands));
        const answer = await pc.createAnswer();
        await pc.setLocalDescription({ type: 'answer', sdp: withIceCreds(answer.sdp, ours) });
      }));
    };
    (async () => {
      const slow = /Firefox\//.test(navigator.userAgent);
      for (let i = 0; (slow || i < WAVES) && !this.#closed && !over; i++) {
        if (slow) hangUp(this.#sockets.splice(0));
        await wave();
        onOut();
        await Promise.race([first, this.#stopped, new Promise(r => setTimeout(r, slow ? RENEW_MS : WAVE_MS))]);
      }
    })().catch(err => { if (!this.#closed && !over) console.warn('Calling failed:', err); }).then(onOut);

    const hit = await Promise.race([first, this.#stopped]);
    clearTimeout(timer);
    // The first that is answered will do. The rest would only keep the other device busy.
    hangUp(this.#sockets.filter(s => s !== hit));
    this.#sockets = hit ? [hit] : [];
    if (!hit) return null;
    // Browsers answer by themselves, also for someone who has left us and doesn't want to be called.
    const doubt = setTimeout(onOut, DOUBT_MS);
    const ok = await Promise.race([opened(hit.channel, OPEN_MS), this.#stopped]);
    clearTimeout(doubt);
    if (!ok) hit.pc.close();
    this.#sockets = [];   // from here on it's up to whoever wanted it
    return ok ? hit : null;
  }

  close() {
    this.#closed = true;
    this.#stop(null);
    hangUp(this.#sockets);
    this.#sockets = [];
  }
}

/**
 * Connects to devices we know: calls those that may be here, and answers those that call. With both at
 * it several connections may form, so one of the two has the say, the one with the larger fingerprint.
 * It takes the first that opens, and says so on it. The other one waits for that.
 */
export class Meeting {
  #certificate;
  #fp;
  #friends;
  #take;
  #call = null;
  #sockets = new Set();   // those that aren't anyone's yet
  #looking = false;
  #closed = false;

  /**
   * @param {object} o
   * @param {Uint8Array} o.fp     our fingerprint; `certificate` is what it belongs to
   * @param {() => { fp, places }[]} o.friends   whom to call and to answer
   * @param {(socket, fp, role) => boolean} o.take   uses this connection from now on, or says no
   */
  constructor({ certificate, fp, friends, take }) {
    this.#certificate = certificate;
    this.#fp = fp;
    this.#friends = friends;
    this.#take = take;
  }

  /** Someone has called one of our waiting sockets. */
  async answer(socket) {
    this.#sockets.add(socket);
    const friend = await answerCall(socket, this.#friends());
    if (friend) await this.#agree(socket, friend, 'offerer');
    else this.#drop(socket);
  }

  /**
   * Calls everyone who may be here, one after another, for `ms` each. `ours`: our addresses. `onOut`
   * runs when the first is being called, or nobody is.
   */
  async look(ours, ms, onOut) {
    if (this.#looking || this.#closed) return onOut();
    this.#looking = true;
    for (const friend of this.#friends()) {
      const place = placeFrom(friend.places, ours);
      if (!place?.at || this.#closed) continue;
      const t0 = performance.now();
      this.#call = new Call(this.#certificate);
      const socket = await this.#call.to(friend, place, this.#fp, ms, onOut).catch(err => void console.warn('Calling failed:', err));
      console.log(`Called ${friend.name ?? 'a device we know'}: ${socket ? 'found' : 'not here'}, ${Math.round(performance.now() - t0)} ms`);
      if (!socket) continue;
      this.#sockets.add(socket);
      if (await this.#agree(socket, friend, 'answerer')) break;
    }
    this.#looking = false;
    onOut();
  }

  /** Stop calling and answering. Connections that were taken stay. */
  close() {
    this.#closed = true;
    this.#call?.close();
    for (const socket of this.#sockets) this.#drop(socket);
  }

  #drop(socket) {
    this.#sockets.delete(socket);
    socket.pc.close();
  }

  async #agree(socket, friend, role) {
    const { channel } = socket;
    const ours = compareBytes(this.#fp, friend.fp) > 0;
    const go = (ours || await this.#told(socket)) && !this.#closed && channel.readyState === 'open';
    if (go) this.#sockets.delete(socket);   // or closing the rest closes this one too
    if (!go || !this.#take(socket, friend.fp, role)) {
      this.#drop(socket);
      return false;
    }
    const tell = () => { if (channel.readyState === 'open') channel.send(MEET); };
    if (ours) {
      tell();
      setTimeout(tell, AGAIN_MS);
    }
    return true;
  }

  // Did the other one take this connection?
  #told({ channel, early }) {
    return new Promise(resolve => {
      const done = yes => {
        clearTimeout(timer);
        for (const [type, fn] of [['message', look], ['close', close]]) channel.removeEventListener(type, fn);
        resolve(yes);
      };
      const look = () => { if (early.some(isMeet)) done(true); };
      const close = () => done(false);
      const timer = setTimeout(close, WORD_MS);
      channel.addEventListener('message', look);
      channel.addEventListener('close', close);
      look();
    });
  }
}

const MEET = '{"type":"meet"}';
const isMeet = message => message === MEET;
