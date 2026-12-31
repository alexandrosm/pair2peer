// Meeting again: two devices that have paired before connect by themselves, without a scan.
//
// A device that knows another lacks only one thing a scan would tell it: where the other one is. At home its address rarely changes, but its ports are new
// every time the app is opened. While it's open, a hundred of them stay as they are (sockets.js). So each tells the other one a few of those, and if it's still there,
// one call to one of those ports is all it takes.
//
// If not, both have been opened anew, and nobody knows any port. Trying all 28,000 takes too long. But it's enough to hit any of the hundred that are open. As with
// birthdays in a room, that happens soon: one call in 280 does, so 1,500 miss all of them once in 270 times, and 3,000 once in 70,000. Hole punchers get through the worst routers
// the same way.
//
//   Waiting: a connection with an offer that nobody has answered. When someone calls who has its
//            password, Chrome answers, and tells the page. So does no other browser.
//   Calling: a connection that answers an offer we wrote ourselves, listing ports to try at the last
//            address. (Not the other way round. Then both sides would think they lead, and Firefox
//            goes quiet when it loses that argument.)
//
// Both have many ports (ports.js), and one of them becomes the connection.
//
// The passwords follow from the fingerprints, so only devices that know each other can call or answer.
// Who it is, though, only DTLS decides, as always: both ends check the other's certificate.

import { hmac } from '../codec/hash.js';
import { parseSDP } from '../codec/sdp-codec-v3.js';
import { compareBytes, sameBytes } from './bytes.js';
import { SOCKET_UFRAG, callFrom, calledAt, goOnWith, newSocket } from './ports.js';
import { roomFor } from './room.js';

const TOLD = 3;               // ports of theirs that we call first, because they've told us,
const DIRECT_MS = 80;         // and how long to wait for an answer from one of them before we do anything else
// Every port of ours tries one of theirs about every 60 ms. So it takes 0.75 s for `each`, and after that it tries the same ones again: the other one may just be opening its app, too. A round is so many `connections`
// with so many `ports`, and calls where no other has. As many go on `atOnce`. Then the oldest makes room for another one, after so many `ms` at least.
const QUICK = { connections: 4, ports: 8, each: 12, rounds: 8, ms: 1600, atOnce: 4 };
// Firefox sends at most 170 checks a second, and soon most of them to ports it has tried before. So there a new round takes the place of the last one, over and over (measured in lab/meet). And it
// can't call from many ports of one connection.
const SLOW = { connections: 32, ports: 1, each: 64, rounds: 4, ms: 3000, atOnce: 1 };
const LAST_MS = 5000;         // and how long the last ones go on. A slow phone takes seconds until all of its ports are open. If it comes later than that, it calls us
const OPEN_MS = 10000;        // found: how long the encrypted channel may take
const DOUBT_MS = 1200;        // and how long to put off everything else for it. That's at most once in
const DOUBTS_MS = 5000;
const LOOK_MS = 20;
const GUESS_MS = [150, 400];  // when someone calls: how long to try each device we know, the first time and after that,
const GUESSING_MS = 3000;     // over and over for this long, or once if they are many
const WORD_MS = 6000;         // how long to wait for the word that a connection is the one
const AGAIN_MS = 400;         // Chrome sometimes loses the first message on a new channel
const BATCH = 4;              // ports to open before letting the page do something else

const pause = ms => new Promise(r => setTimeout(r, ms));
const isSlow = () => /Firefox\//.test(navigator.userAgent);
const b64 = bytes => btoa(String.fromCharCode(...bytes));
/** Let everything that has happened meanwhile come first, such as the news that somebody has answered. (After scheduler.yield() we'd be the first again.) */
export const breathe = () => globalThis.scheduler?.postTask?.(() => {}) ?? new Promise(r => setTimeout(r));

async function creds(fp, what) {
  const mac = await hmac(fp, new TextEncoder().encode(`pair2peer ${what}`));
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

/** `count` different ports of a range, in random order, and none of those in `not`. */
export function somePorts([lo, hi], count, not = new Set()) {
  const ports = new Set(), wanted = Math.min(count, hi - lo + 1 - not.size);
  while (ports.size < wanted) {
    const port = lo + Math.floor(Math.random() * (hi - lo + 1));
    if (!not.has(port)) ports.add(port);
  }
  return [...ports];
}
const isPort = p => Number.isInteger(p) && p >= 1024 && p <= 65535;

// ---------- places ----------

const isV4 = a => typeof a === 'string' && /^\d{1,3}(\.\d{1,3}){3}$/.test(a);
const network = a => a.split('.').slice(0, 3).join('.');

/**
 * Where we met a device, from what it says about itself and our own addresses: { from, at, ports, open }; just
 * { from } if it can call but can't be called; null if neither. Only an address next to ours will do,
 * whatever it says: nobody should be able to make us call someone else's. `open`: ports that stay open there for as long as its app does.
 */
export function placeOf(theirs, ours) {
  if (!Array.isArray(theirs?.at)) return null;
  for (const from of ours.filter(isV4)) {
    const nth = theirs.at.slice(0, 8).findIndex(a => isV4(a) && network(a) === network(from)), open = theirs.open?.[nth];
    if (nth >= 0) return isRange(theirs.ports) ? { from, at: theirs.at[nth], ports: [...theirs.ports], open: Array.isArray(open) ? open.filter(isPort).slice(0, TOLD) : [] } : { from };
  }
  return null;
}

/**
 * The place where we met a device, if we are there now. We take it for the same one only if we have the
 * same address as then: many homes and cafés use the same few networks, and calling a stranger's device
 * 2,000 times isn't polite.
 */
export const placeFrom = (places, ours) => places?.find(p => ours.includes(p.from)) ?? null;

// ---------- connections that wait or call ----------

/** The ports it has open, whatever their addresses. */
export const portsOf = pc => parseSDP(pc.localDescription.sdp).cands.filter(c => c.kind === 'host').map(c => c.port);

const opened = (channel, ms) => new Promise(resolve => {
  if (channel.readyState === 'open') return resolve(true);
  const timer = setTimeout(() => resolve(false), ms);
  channel.addEventListener('open', () => { clearTimeout(timer); resolve(true); }, { once: true });
  channel.addEventListener('close', () => { clearTimeout(timer); resolve(false); }, { once: true });
});

// Where several connections may form at the same time, one of the two has the say which one it is, and gives its word on that one.
const MEET = '{"type":"meet"}';
const isMeet = message => message === MEET;
export function giveWord(channel) {
  const tell = () => { if (channel.readyState === 'open') channel.send(MEET); };
  tell();
  setTimeout(tell, AGAIN_MS);
}
/** Resolves to whether the other one gives its word on this one. */
export function getWord({ channel, early }) {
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

const REACT_MS = 600;            // no packet for so long, although there should be one
/**
 * Does the other end of a connection still react? When it's gone without a goodbye, browsers take five seconds or more to notice. So say something that means nothing any more, and see whether anything comes back: the
 * other browser confirms it by itself, even if its page is asleep.
 */
export async function reacts({ pc, channel }) {
  if (!pc || channel?.readyState !== 'open') return false;
  const heard = async () => {
    let n = 0;
    for (const s of (await pc.getStats()).values()) for (const key of ['packetsReceived', 'responsesReceived', 'requestsReceived']) if (['transport', 'candidate-pair'].includes(s.type)) n += s[key] ?? 0;
    return n;
  };
  const before = await heard(), until = performance.now() + REACT_MS;
  giveWord(channel);
  while (performance.now() < until) {
    await pause(LOOK_MS);
    if (await heard() !== before) return true;
  }
  return false;
}

/**
 * Someone called `socket`, a waiting connection of ours. Which of `friends()` ({ fp }) is it? The browser
 * doesn't say, so try them in turn, and first the one that has been told about the port (`socket.who`). There may be more of them in a moment, when it turns out that somebody has left
 * without a goodbye. Resolves to that friend once the channel is open, or null.
 */
export async function answerCall(socket, friends) {
  const { pc, channel, who = null } = socket, likely = f => !!who && sameBytes(f.fp, who);
  try {
    for (let time = 0, until = performance.now() + GUESSING_MS; performance.now() < until && pc.signalingState !== 'closed'; time++) {
      const list = friends();
      for (const friend of [...list.filter(likely), ...list.filter(f => !likely(f))]) {
        const names = await callingCreds(friend.fp);
        for (const mid of calledAt(pc)) if (await goOnWith(socket, mid, { names, fp: friend.fp }, GUESS_MS[Math.min(time, 1)])) return await opened(channel, OPEN_MS) ? friend : null;
      }
      if (!list.length) await pause(LOOK_MS);
    }
  } catch (err) {
    if (pc.signalingState !== 'closed') console.warn('Answering a call failed:', err);
  }
  return null;
}

/** Connections that call `friend` at the address `at`. `onSign()`: somebody has answered. `onOpen(socket)`: one of them has got through, and is somebody else's from now on. There may be more. */
class Call {
  friend;
  since = 0;                     // when the last of them began
  #at;
  #config;
  #names;
  #on;
  #sockets = new Set();
  #over = false;
  #end;
  #ended = new Promise(resolve => { this.#end = resolve; });     // what we do with a connection never ends if it's closed meanwhile. This does

  constructor({ certificate, fp, friend, at, onSign, onOpen }) {
    this.friend = friend;
    this.#at = at;
    this.#config = { certificates: [certificate] };
    this.#names = Promise.all([callingCreds(fp), waitingCreds(friend.fp)]);
    this.#on = { onSign, onOpen };
  }

  /** Try all these ports, from `count` of ours in each of so many `connections`. Resolves once they are at it. `hold()`: resolves when there's nothing more important. */
  async dial(ports, connections = 1, count = 1, hold = breathe) {
    const each = Math.ceil(ports.length / connections / count), lists = Array.from({ length: connections * count }, (_, i) => ports.slice(i * each, (i + 1) * each));
    while (lists.length && !this.#over) {
      const some = Array.from({ length: Math.ceil(BATCH / count) }, () => lists.splice(0, count)).filter(l => l.length);
      await Promise.race([Promise.all(some.map(l => this.#dial(l))), this.#ended]);
      await hold();
    }
    this.since = performance.now();
  }

  async #dial(lists) {
    const [ours, theirs] = await this.#names;
    if (this.#over) return;
    const socket = newSocket(this.#config), { pc, channel } = socket;
    this.#sockets.add(socket);
    channel.addEventListener('open', () => { if (this.#sockets.delete(socket)) this.#on.onOpen(socket); }, { once: true });
    // Below our own addresses in rank, or a phone tries all of them from its mobile network first.
    const sections = lists.map(ports => ports.map((port, k) => ({ kind: 'host', addr: this.#at, port, prio: 100 * 2 ** 24 + ((65535 - k) << 8) + 255 })));
    try {
      await callFrom(socket, sections, { fp: this.friend.fp, theirs, ours }, this.#on.onSign);
    } catch (err) { if (pc.signalingState !== 'closed') console.warn('Calling failed:', err); }
  }

  close() {
    this.#over = true;
    this.#end();
    const sockets = [...this.#sockets];
    this.#sockets.clear();
    // Closing them takes a while, so other things come first.
    (async () => { for (const { pc } of sockets) { await breathe(); pc.close(); } })();
  }
}

/**
 * Connects to devices we know: calls those that may be here, and answers those that call. With both at
 * it several connections may form, so one of the two has the say, the one with the larger fingerprint.
 * It takes the first that opens, and says so on it. The other one waits for that, on all that have opened.
 */
export class Meeting {
  #certificate;
  #fp;
  #friends;
  #wanted;
  #take;
  #calls = new Set();
  #sockets = new Set();          // those that aren't anyone's yet
  #sign = -Infinity;             // when somebody has answered or called
  #looking = false;
  #closed = false;
  #end;
  #ended = new Promise(resolve => { this.#end = resolve; });

  /**
   * @param {object} o
   * @param {Uint8Array} o.fp     our fingerprint; `certificate` is what it belongs to
   * @param {() => { fp, places, quiet }[]} o.friends   whom to call and to answer. `quiet`: only to answer
   * @param {() => boolean} o.wanted   may anybody still be connected?
   * @param {(socket, fp, role) => void} o.take   uses this connection from now on
   */
  constructor({ certificate, fp, friends, wanted, take }) {
    this.#certificate = certificate;
    this.#fp = fp;
    this.#friends = friends;
    this.#wanted = wanted;
    this.#take = take;
  }

  /** Someone has called one of our waiting connections. */
  async answer(socket) {
    this.#sockets.add(socket);
    this.#signed();
    const friend = await answerCall(socket, this.#friends);
    if (friend) await this.#agree(socket, friend, 'offerer');
    else this.#drop(socket);
  }

  /**
   * Resolves when there's nothing more important, that is, unless somebody has just answered or called, who may be connected in a moment. If that takes longer, it may come to nothing: browsers answer by themselves,
   * also for someone who has left us and doesn't want to be called.
   */
  hold = async () => {
    await breathe();
    while (!this.#closed && performance.now() - this.#sign < DOUBT_MS) await Promise.race([pause(LOOK_MS), this.#ended]);
  };
  #signed = () => { if (performance.now() - this.#sign > DOUBTS_MS) this.#sign = performance.now(); };

  /**
   * Calls everyone who may be here. `ours`: our addresses. `first`: a promise. Until then only at ports that they have told us, which is quickly done. `meanwhile()` is what else there is to do, above all to open the ports
   * that others may call. It begins after the first round: mostly the other one has been open for a while. But if both open the app at once, it takes calls and ports to call, so from then on they take turns.
   */
  async look(ours, { first = null, meanwhile = () => {} } = {}) {
    if (this.#looking || this.#closed) return void meanwhile();
    this.#looking = true;
    const t0 = performance.now(), how = isSlow() ? SLOW : QUICK, calls = [];
    // `tried`: no port may be called from two of ours, for the same reason as below.
    const absent = this.#friends().filter(friend => !friend.quiet).map(friend => ({ friend, place: placeFrom(friend.places, ours) })).filter(({ place }) => place?.at).map(who => ({ ...who, tried: new Set(who.place.open) }));
    const rounds = absent.length > 2 ? how.rounds / 2 : how.rounds;
    let begun = false;
    const now = () => { if (!begun) { begun = true; meanwhile(); } };
    try {
      // One after the other, and from connections of their own: if two of theirs answer the same port of ours, neither gets through. And once connected, it would go on calling the others.
      const told = async i => {
        const some = absent.filter(({ place }) => place.open?.[i]);
        if (!some.length || this.#closed) return;
        await Promise.all(some.map(({ friend, place }) => this.#call(friend, place, t0).dial([place.open[i]])));
        await this.#wait(DIRECT_MS);
        return i > 0 ? told(i + 1) : null;
      };
      await told(0);
      told(1).catch(err => console.warn('Calling failed:', err));
      await Promise.race([first, this.#ended]);
      for (let round = 0; round < rounds; round++) for (const { friend, place, tried } of absent) {
        if (calls.length === how.atOnce) {
          await this.#wait(calls[0].since + how.ms - performance.now());
          this.#hangUp(calls.shift());
        }
        if (this.#closed || !await roomFor(how.connections)) return;
        const ports = somePorts(place.ports, how.connections * how.ports * how.each, tried), call = this.#call(friend, place, t0);
        for (const port of ports) tried.add(port);
        calls.push(call);
        await call.dial(ports, how.connections, how.ports, this.hold);
        now();
      }
      if (calls.length) await this.#wait(isSlow() ? how.ms : LAST_MS);
    } catch (err) {
      if (!this.#closed) console.warn('Calling failed:', err);
    } finally {
      if (absent.length && !this.#closed) console.log(`Nobody we know is here: called ${absent.length} for ${Math.round(performance.now() - t0)} ms`);
      for (const call of this.#calls) this.#hangUp(call);
      this.#looking = false;
      now();
    }
  }

  #call(friend, { at }, since) {
    const call = new Call({ certificate: this.#certificate, fp: this.#fp, friend, at, onSign: this.#signed, onOpen: socket => {
      console.log(`${friend.name ?? 'A device we know'} is here, after ${Math.round(performance.now() - since)} ms`);
      this.#sockets.add(socket);
      this.#agree(socket, friend, 'answerer').catch(err => console.warn('Agreeing failed:', err));
    } });
    this.#calls.add(call);
    return call;
  }
  #hangUp(call) {
    this.#calls.delete(call);
    call.close();
  }

  /** Stop calling and answering. Connections that were taken stay. */
  close() {
    this.#closed = true;
    this.#end();
    for (const call of this.#calls) this.#hangUp(call);
    for (const socket of this.#sockets) this.#drop(socket);
  }

  async #wait(ms) {
    if (ms > 0) await Promise.race([pause(ms), this.#ended]);
    await this.hold();
  }

  #drop(socket) {
    this.#sockets.delete(socket);
    socket.pc.close();
  }

  async #agree(socket, friend, role) {
    const { channel } = socket;
    const ours = compareBytes(this.#fp, friend.fp) > 0;
    if (!(ours || await getWord(socket)) || this.#closed || channel.readyState !== 'open' || !this.#wanted()) return this.#drop(socket);
    if (ours) giveWord(channel);
    this.#sockets.delete(socket);           // or closing the rest closes this one too
    this.#take(socket, friend.fp, role);
  }
}
