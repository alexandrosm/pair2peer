// Knocking: sending a reply without a second scan. See docs/protocol.md.
//
// A phone that shows a code also opens three doors: connections whose ports are in the code and that
// do nothing but note who calls. A page sees the port of each caller, though not what it says. So
// the phone that scanned opens many sockets, gives each port a fixed pseudo-random bit vector, and
// calls from sockets whose vectors XOR to its reply, as few as it can (calls.js). One scan is then enough.
//
// Each socket calls one of the doors, or none: four choices, so two bits. Half the message is in who
// calls the first door or the third, the other half in who calls the second or the third. (Calling
// more than one doesn't work: once a door answers, browsers mostly leave the others alone.) A
// message of n bits takes n/2 sockets, so it is as short as it can be:
//
//   short, 22 bytes: SHA-1 of the certificate (20), check (2)
//   long,  43 bytes: ICE ufrag (3), ICE password (18), SHA-1 of the certificate (20), check (2)
//
// Short works where a page may choose its own ICE credentials: they then follow from the secret in
// the code, which both sides know. Chrome is going to stop allowing that. Long only reads the
// credentials the browser made up, so it keeps working. (SHA-1 is the shortest hash browsers take.)
//
// With a single door, or in Chrome none, where callers show up at the offer itself, a socket says one
// bit: it calls or it doesn't. Codes from 3.11 are like that, and Chrome's once it stops pages
// choosing credentials, because a door needs the offer's.
//
// Anyone on the network could copy checks they overhear and send them from ports of their choice.
// So the phone that knocked must also prove that it read the code: see proof().

import { startsAs } from '../codec/compact.js';
import { hmac, sha, verifies } from '../codec/hash.js';
import { bytesToFp, parseSDP, withIceCreds } from '../codec/sdp-codec-v3.js';
import { AT_HOME } from '../net/trouble.js';
import { sameBytes } from './bytes.js';
import { chooseCalls } from './calls.js';
import { KNOCKER, fpLine, iceOf, isUp, nobodysOffer, sectionsOf, theirAnswer } from './ports.js';
import { closeAll, counted } from './room.js';

const half = (length, parts) => Math.ceil(length / parts);
const FP = 20;
const CREDS = 21;
const CHECK = 2;
export const SHORT = FP + CHECK;
export const LONG = CREDS + FP + CHECK;
export const DOORS = 3;
const PARTS = 2;                // bits a socket can say with that many
const SPARE = 12;               // more sockets than bits of a part: no solution once in 4000 times
/** How many it takes at least to say a message of this length at three doors. */
export const enough = length => half(length, PARTS) * 8 + 4;
const TRIES = 4;                // Then as many more help. Likewise if some have no port yet, as on a busy phone
/**
 * Must sockets wait until there is something to say? In Safari's engine up to 26, connections stop
 * receiving once a dozen or two are opened after them (seen on Linux). So a phone that is only showing
 * its code opens none there, and one that scans opens them before the connection it replies with.
 */
export const opensLate = (nav = navigator) => needsDoor(nav) && !/Firefox/.test(nav.userAgent || '');

/**
 * Is it one of those that go quiet, or can't we tell? Then it gets one door, and doesn't knock where the
 * other phone sees its reply anyway.
 */
export const goesQuiet = (nav = navigator) => opensLate(nav) && !(Number(/ Version\/(\d+)/.exec(nav.userAgent)?.[1]) >= 27);
/** Does this browser tell of callers only if we expect them, by name? */
export const expectsNames = (nav = navigator) => needsDoor(nav) && !opensLate(nav);
const QUIET_MS = 1500;          // a pause this long separates one device's knocks from the next's

const utf8 = text => new TextEncoder().encode(text);
const fromB64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
const toB64 = bytes => btoa(String.fromCharCode(...bytes));

/** Does this browser need a door to hear knocks? Others can list who calls an unanswered offer. */
export const needsDoor = (nav = navigator) => !/Chrom(e|ium)\/\d/.test(nav.userAgent || '');

/** What a port stands for. A short message uses only the first SHORT bytes. */
export async function vector(port) {
  const half = n => sha(Uint8Array.of(port >> 8, port & 255, n));
  return Uint8Array.of(...await half(0), ...await half(1)).slice(0, LONG);
}

export const xorInto = (sum, bytes) => { for (let i = 0; i < sum.length; i++) sum[i] ^= bytes[i]; };
const xor = (a, b) => a.map((x, i) => x ^ b[i]);

// ---------- the message ----------

const toCreds = bytes => ({ ufrag: toB64(bytes.slice(0, 3)), pwd: toB64(bytes.slice(3, CREDS)) });

/** The ICE credentials of a reply to the offer whose password is `secret`, if the page can choose. */
export async function agreedCreds(secret) {
  return toCreds(await hmac(utf8(secret), utf8('pair2peer reply')));
}

/** Some that nobody else has, for a browser whose own don't fit in a message. */
export const freshCreds = () => toCreds(crypto.getRandomValues(new Uint8Array(CREDS)));

/** Do these credentials fit in a message? Those Firefox makes up don't. */
export const fits = ({ ufrag, pwd }) => /^[A-Za-z0-9+/]{4}$/.test(ufrag) && /^[A-Za-z0-9+/]{24}$/.test(pwd);

/**
 * Does whoever made this code (decoded) hear only callers who go by a name that they expect, and nobody at the offer itself? That's Firefox. Newer
 * codes say so. In the others its credentials have a form of their own.
 */
export const wantsNames = info => !!info.quiet || !fits(info);

export const withCheck = async body => Uint8Array.of(...body, ...(await sha(body)).slice(0, CHECK));
// The same message with every bit of the check the other way round, which says: you start the encryption.
const youStart = message => message.map((x, i) => (i < message.length - CHECK ? x : x ^ 255));

/**
 * Resolves to the message; without credentials if they are the `agreed` ones. Null if it can't be one. `waits`: whoever replies
 * leaves it to the other side to start the encryption.
 */
export async function encodeKnock({ ufrag, pwd, sha1, waits = false }, agreed) {
  if (sha1?.length !== FP) return null;
  const usual = ufrag === agreed.ufrag && pwd === agreed.pwd;
  if (!usual && !fits({ ufrag, pwd })) return null;
  const message = await withCheck(usual ? sha1 : Uint8Array.of(...fromB64(ufrag), ...fromB64(pwd), ...sha1));
  return waits ? youStart(message) : message;
}

/** A message in `parts` pieces, the last of them perhaps shorter. */
export const inParts = (message, parts) => Array.from({ length: parts }, (_, i) => message.slice(i * half(message.length, parts), (i + 1) * half(message.length, parts)));

/** The reply in sums of vectors, one for each part, in the codec's terms, or null if there is none. */
export async function decodeKnock(sums, agreed) {
  for (const length of [SHORT, LONG]) {
    const message = Uint8Array.from(sums.flatMap(sum => [...sum.slice(0, half(length, sums.length))])).slice(0, length);
    const body = message.slice(0, length - CHECK), right = await withCheck(body), waits = sameBytes(youStart(right), message);
    if (!waits && !sameBytes(right, message)) continue;
    const creds = length === SHORT ? agreed : toCreds(body);
    return { type: 'answer', ufrag: creds.ufrag, pwd: creds.pwd, fpAlg: 'sha-1', fp: body.slice(-FP), cands: [], ...(waits && { setup: 'passive' }) };
  }
  return null;
}

// ---------- hearing knocks ----------

/**
 * Collects who called where, and reads the message once all of it has arrived.
 *
 * On a phone with mobile data on, every socket has two ports, one on each network, and Android may send
 * what comes from both over the Wi-Fi. Then twice as many call as should, and only those from the Wi-Fi's say
 * something. But a call says how much its network is preferred, its priority. So each kind is also
 * added up by itself.
 */
export class KnockReader {
  #seen = new Set();
  #sums;      // priority -> sums of those callers; null: all of them
  #doors;
  #last = 0;
  #agreed;

  /** `secret`: the ICE password of the offer. `doors`: 3, or 1 for a single door or the offer itself. */
  constructor(secret, doors = 1) {
    this.#agreed = agreedCreds(secret);
    this.#doors = doors;
    this.#sums = new Map([[null, this.#newSums()]]);
  }

  // The sum of the callers of each door, in all and since the last pause: an earlier attempt's knocks may still
  // be listed.
  #newSums() {
    return [0, 1].map(() => Array.from({ length: this.#doors }, () => new Uint8Array(LONG)));
  }

  get count() { return this.#seen.size; }
  /** Milliseconds since something new was heard. */
  quiet(now = performance.now()) { return this.count ? now - this.#last : Infinity; }

  /** `callers`: a list for each door, of { port, priority }. Resolves to the reply, or null. */
  async hear(callers, now = performance.now()) {
    const fresh = [];
    callers.forEach((list, door) => {
      for (const { port, priority = null } of list) {
        const who = `${door} ${port} ${priority}`;   // two sockets may have the same port, one on each network
        if (!port || this.#seen.has(who)) continue;
        this.#seen.add(who);
        fresh.push({ door, port, priority });
      }
    });
    if (!fresh.length) return null;
    if (now - this.#last > QUIET_MS) for (const [, burst] of this.#sums.values()) for (const sum of burst) sum.fill(0);
    this.#last = now;
    for (const { door, port, priority } of fresh) {
      const v = await vector(port);
      for (const kind of new Set([null, priority])) {
        if (!this.#sums.has(kind)) this.#sums.set(kind, this.#newSums());
        for (const sums of this.#sums.get(kind)) xorInto(sums[door], v);
      }
    }
    const agreed = await this.#agreed;
    const kinds = this.#sums.size > 2 ? [...this.#sums.values()] : [this.#sums.get(null)];   // one kind is the same as all
    for (const [a, b, c] of kinds.flat()) {
      // Phones with 3.11 call all three with the whole message, and the first one gets it.
      const reply = (b && await decodeKnock([xor(a, c), xor(b, c)], agreed)) || await decodeKnock([a], agreed);
      if (reply) return reply;
    }
    return null;
  }
}

// ---------- knocking ----------

const subnet = address => address.split('.').slice(0, 3).join('.');
const isV4 = address => /^\d+(\.\d+){3}$/.test(address);

const hostsOf = sdp => [...sdp.matchAll(/^a=candidate:\S+ 1 udp (\d+) (\S+) (\d+) typ host/gim)]
  .map(([, priority, address, port]) => ({ priority: Number(priority), address, port: Number(port) }))
  .filter(c => !c.address.includes(':'));

/**
 * Which of our addresses is on the same network as `targets`? These parts of SDPs, one for each socket, must
 * agree on it. Null if none is. With mobile data on, that network may look the same as well, and even give
 * both phones the same address, which a home network doesn't.
 */
export function addressToward(sdps, targets) {
  const votes = new Map();
  for (const sdp of sdps) for (const address of new Set(hostsOf(sdp).map(c => c.address))) votes.set(address, (votes.get(address) ?? 0) + 1);
  const rank = a => [targets.includes(a), !AT_HOME.test(a), -votes.get(a)].map(Number);
  return [...votes.keys()].filter(a => targets.some(t => subnet(t) === subnet(a)))
    .sort((a, b) => rank(a).map((r, i) => r - rank(b)[i]).find(Boolean) ?? 0)[0] ?? null;
}

/** The port that checks from this part of an SDP will come from, as `targets` see it; null if unclear. `sure`: others of ours have an address on their network. */
export function portToward(sdp, targets, sure = false) {
  const hosts = hostsOf(sdp);
  const near = hosts.filter(c => targets.some(t => subnet(t) === subnet(c.address)));
  if (near.length) return near.at(-1).port;   // the last: after a network change the old one is still listed
  // Then this one gets its address there in a moment. (A busy phone takes a while to find out about all of its networks.)
  if (sure && hosts.some(c => isV4(c.address))) return null;
  if (hosts.length === 1) return hosts[0].port;
  // Without camera permission addresses are hidden, and there may be one for IPv6, which ranks first.
  if (hosts.length === 2 && hosts.every(c => !isV4(c.address))) return hosts.sort((a, b) => a.priority - b.priority)[0].port;
  return null;
}

/**
 * Splits the addresses of an offer: those to connect to, and those of each door. An address comes back
 * once for every door, in order.
 */
export function splitDoors(cands) {
  const main = [], doors = [];
  cands.forEach((c, i) => {
    const before = c.kind === 'host' ? cands.slice(0, i).filter(o => o.kind === 'host' && o.addr === c.addr).length : 0;
    (before ? doors[before - 1] ??= [] : main).push(c);
  });
  return { main, doors };
}

/**
 * Where a Chrome that can't choose names knocks at Firefox (names.js): a list of addresses for each of
 * three more connections, whose ports are in the code after those of the doors. Empty if it has none.
 */
export function deskOf(info) {
  const desk = splitDoors(info.cands).doors.slice(DOORS, 2 * DOORS);
  return desk.length === DOORS && knockTargets(info).length ? desk : [];
}

/** The id of an offer with a desk, for a reply from someone who has been there: they leave it to us to start the encryption. */
export const deskId = info => deskOf(info)[0]?.[0].port ?? null;

/** Where to knock at an offer: a list of addresses for each door. Empty if knocking can't work there. */
export function knockTargets(info) {
  const home = info.cands.filter(c => c.kind === 'host');
  if (!home.length || home.some(c => !isV4(c.addr))) return [];
  const { main, doors } = splitDoors(home);
  // Without a door the offer itself listens. If it can be reached from outside as well, calls could arrive from ports we
  // don't know.
  if (!doors.length && home.length < info.cands.length) return [];
  return doors.length >= DOORS ? doors.slice(0, DOORS) : [doors[0] ?? main];
}

/** Knocks once, from sockets that are open by then. Opening them takes a while, so do it early. */
export class Knocker {
  #roller;          // do they need names that spell ports (names.js)? Then it has a connection with many of them,
  #set = null;      // a promise,
  #count = 0;       // and that's how many there are
  #calling = [];
  #closed = false;
  sockets = null;   // set by the owner: those that wait (sockets.js)
  usedFor;          // likewise: the connection whose reply it sends
  opened;           // likewise: a promise

  constructor({ roller = null } = {}) { this.#roller = roller; }

  /** Have enough sockets for a message of `length` bytes, to be said in `parts`. `hold`: see sockets.js. */
  async open(length, { parts = PARTS, spare = SPARE, hold } = {}) {
    // Enough for the longest message at three connections, all under one name.
    if (this.#roller && !this.#set) this.#set = this.#roller.open(this.#count = half(LONG, PARTS) * 8 + SPARE);
    await Promise.all([this.#set, this.sockets?.have(half(length, parts) * 8 + spare - this.#count, hold)]);
  }

  /** How many there are. */
  get size() { return this.#count + (this.sockets?.size ?? 0); }

  /**
   * Send `reply` ({ ufrag, pwd, sha1, sdp }: the connection that sent it knocks too) to the offer
   * `info`. Resolves to the number of knocks, or 0 if it can't be done here.
   */
  async knock(info, reply) {
    if (this.#roller && deskOf(info).length) {
      this.open(LONG).catch(() => {});
      await this.#set;
      this.#calling = await this.#roller.knock(info, reply);
      return this.#calling.length;
    }
    const targets = knockTargets(info);
    const near = targets.flat().map(c => c.addr);
    const message = await encodeKnock(reply, await agreedCreds(info.pwd));
    const atDoor = splitDoors(info.cands).doors.length > 0;
    if (!targets.length || !message) return 0;
    const parts = targets.length === DOORS ? PARTS : 1;
    let sockets, main, says = null;
    for (let i = 1, silent = 0; !says && i <= TRIES; i++) {
      await this.open(message.length, { parts, spare: i * SPARE + silent });
      const set = await this.#set, all = [...this.sockets?.list ?? [], ...set ? [{ pc: set }] : []];
      if (this.#closed || (atDoor && wantsNames(info) && !all.every(s => s.named))) return 0;
      const sections = all.flatMap(socket => socket.pc.localDescription.sdp.split(/^m=/m).slice(1).map((sdp, section) => ({ socket, pc: socket.pc, sdp, section })))
        .filter(s => !/^\w+ 0 /.test(s.sdp));   // not in use: names.js makes a few more than it needs
      const from = addressToward(sections.map(s => s.sdp), near);
      const portOf = sdp => portToward(sdp, from ? [from] : near, !!from);
      sockets = sections.map(({ socket, pc, sdp, section }) => ({ socket, pc, section, port: portOf(sdp), says: 0 })).filter(d => d.port);
      silent = sections.length - sockets.length;
      main = atDoor ? null : portOf(reply.sdp);   // that one doesn't call at a door
      if (!main && !atDoor) return 0;
      const text = Uint8Array.from(message);
      if (main) xorInto(text, await vector(main));
      says = chooseCalls(await Promise.all(sockets.map(d => vector(d.port))), inParts(text, parts));
      if (!says) console.log(`${sockets.length} of ${sections.length} sockets have a port, and those can't spell the reply`);
      // A device that knows us may have called one of them meanwhile.
      else if (sockets.some(({ socket, pc }, n) => says[n] && pc !== set && !this.sockets.has(socket))) says = null;
    }
    if (!says || this.#closed) return 0;
    const addresses = targets.map(door => door.map(c => `a=candidate:1 1 udp 2130706431 ${c.addr} ${c.port} typ host\r\n`).join(''));
    const calling = this.#calling = sockets.filter((d, i) => { d.says = says[i]; return d.says; });   // 1, 2 or 3: which door
    for (const { socket } of calling) this.sockets?.take(socket);
    const byConnection = calling.reduce((m, d) => m.set(d.pc, (m.get(d.pc) ?? new Map()).set(d.section, addresses[d.says - 1])), new Map());
    await Promise.all([...byConnection].map(([pc, calls]) => pc.setRemoteDescription({
      type: 'answer', sdp: theirAnswer(pc.localDescription.sdp, { ufrag: info.ufrag, pwd: info.pwd, fp: fpLine(info) }, calls),
    })));
    return calling.length + (main ? 1 : 0);
  }

  /** How many of the knocks have been answered. */
  get answered() {
    return this.#calling.filter(({ pc, section }) => isUp(iceOf(pc, section)?.state ?? pc.iceConnectionState)).length;
  }

  /** Close those that have been used. The others go on waiting. */
  close() {
    this.#closed = true;
    this.#roller?.close();
    closeAll(new Set(this.#calling.map(d => d.pc)));
    this.#set?.then(pc => pc?.close(), () => {});
    this.#calling = [];
  }
}

// ---------- doors ----------

const among = (cands, sdp) => parseSDP(sdp).cands.filter(c => c.kind === 'host' && isV4(c.addr) && cands.some(o => o.addr === c.addr));
/** Where `pc` can be reached, among the addresses in `cands`. */
export const addressesOf = (pc, cands) => among(cands, pc.localDescription.sdp);

const isCaller = s => s.type === 'remote-candidate' && s.protocol !== 'tcp';
/** Everyone who has called `pc` so far, as in RTCPeerConnection.getStats(). */
export const callersOf = async pc => [...(await pc.getStats()).values()].filter(isCaller);

/**
 * Hears knocks for `offer`, a connection with a local description. It uses the same credentials,
 * because the code has room for one set.
 *
 * It answers a companion, which keeps it open: without anyone Firefox gives up after 5 seconds.
 * Neither starts the encryption, so nothing else happens between them. The door has to be the one
 * answering. Whoever offers leads, as those who knock do, and Firefox goes quiet if it loses that
 * argument.
 */
export class Door {
  #door = counted(new RTCPeerConnection());
  #companion = counted(new RTCPeerConnection());
  #own = new Set();

  async open(offer, gathered) {
    const [door, companion] = [this.#door, this.#companion];
    const creds = parseSDP(offer.localDescription.sdp);
    const waiting = sdp => sdp.replace(/^a=setup:.*$/m, 'a=setup:active');   // both think the other one starts
    companion.createDataChannel('door');
    await companion.setLocalDescription({ type: 'offer', sdp: withIceCreds((await companion.createOffer()).sdp, KNOCKER) });
    await gathered(companion);
    for (const c of parseSDP(companion.localDescription.sdp).cands) this.#own.add(c.port);
    await door.setRemoteDescription({ type: 'offer', sdp: waiting(companion.localDescription.sdp).replace(/^a=candidate:\S+ \d+ tcp .*\r\n/gim, '') });
    await door.setLocalDescription({ type: 'answer', sdp: withIceCreds((await door.createAnswer()).sdp, creds) });
    if (parseSDP(door.localDescription.sdp).pwd !== creds.pwd) throw new Error('this browser chose its own credentials');
    await gathered(door);
    await companion.setRemoteDescription({ type: 'answer', sdp: waiting(door.localDescription.sdp) });
    return this;
  }

  /** Where to knock: those at an address in `cands`, so that they can be told from the offer's own. */
  addresses(cands) {
    return addressesOf(this.#door, cands);
  }

  /** Everyone who has called so far, as in RTCPeerConnection.getStats(). */
  async callers() {
    return (await callersOf(this.#door)).filter(s => !this.#own.has(s.port));
  }

  close() {
    this.#door.close();
    this.#companion.close();
  }
}

/**
 * In Chrome nobody has to keep a door open. So there they are three ports of one connection (ports.js), which has answered an offer from nobody.
 */
async function openTogether(offer, gathered) {
  const pc = counted(new RTCPeerConnection({ bundlePolicy: 'max-compat' })), creds = parseSDP(offer.localDescription.sdp);
  try {
    await pc.setRemoteDescription(nobodysOffer(DOORS));
    await pc.setLocalDescription({ type: 'answer', sdp: withIceCreds((await pc.createAnswer()).sdp, creds) });
    if (parseSDP(pc.localDescription.sdp).pwd !== creds.pwd) throw new Error('this browser chose its own credentials');
    await gathered(pc);
  } catch (err) {
    pc.close();
    throw err;
  }
  const door = i => sectionsOf(pc.localDescription.sdp)[i].sdp;
  const look = async () => {
    const all = [...(await pc.getStats()).values()], ports = Array.from({ length: DOORS }, (_, i) => parseSDP(door(i)).cands.map(c => c.port));
    const via = new Map(all.filter(s => s.type === 'local-candidate').map(s => [s.transportId, ports.findIndex(list => list.includes(s.port))]).filter(([, i]) => i >= 0));
    return ports.map((_, i) => all.filter(s => isCaller(s) && via.get(s.transportId) === i));
  };
  let looking = null;             // whoever asks asks for all three
  return Array.from({ length: DOORS }, (_, i) => ({
    addresses: cands => among(cands, door(i)),
    callers: async () => (await (looking ??= look().finally(() => { looking = null; })))[i],
    close: () => pc.close(),
  }));
}

/**
 * Opens the doors of `offer`: three, or one if not all of them open, or none. Resolves to a list of { addresses(cands), callers(), close() }, see Door.
 * There is nothing in between, so that those who knock can tell from the code what we listen for.
 */
export async function openDoors(offer, gathered) {
  if (!needsDoor()) return openTogether(offer, gathered).catch(err => { console.warn('The doors stay closed:', err); return []; });
  // Safari's engine up to 26 stopped hearing with three.
  const wanted = goesQuiet() ? 1 : DOORS;
  const doors = Array.from({ length: wanted }, () => new Door());
  const results = await Promise.allSettled(doors.map(d => d.open(offer, gathered)));
  const open = doors.filter((_, i) => results[i].status === 'fulfilled');
  const used = open.length === DOORS ? open : open.slice(0, 1);
  for (const d of doors) if (!used.includes(d)) d.close();
  if (used.length < wanted) console.warn(`${used.length} of ${wanted} doors open:`, results.find(r => r.reason)?.reason);
  return used;
}

/** The addresses for the code, door by door. Only those that every door has, or they couldn't be told apart. */
export function doorAddresses(doors, cands) {
  const lists = doors.map(d => d.addresses(cands));
  return lists.flatMap(list => list.filter(c => lists.every(l => l.some(o => o.addr === c.addr))));
}

// ---------- proof ----------

const proofText = (offerFp, replyFp) => Uint8Array.of(...utf8('pair2peer knock'), ...offerFp, ...replyFp);

/**
 * The first message of whoever knocked. The key is the ICE password in the code, random for every
 * offer and never sent; the text is both fingerprints, ours by SHA-256 and theirs as their code says it,
 * so it can't be passed on. The certificate comes along for browsers that don't show it, see whoIsThere().
 */
export async function proof(secret, offerFp, replyFp, certificate = null) {
  const mac = await hmac(utf8(secret), proofText(offerFp, replyFp));
  return JSON.stringify({ type: 'knock-proof', mac: toB64(mac), ...(certificate && { cert: toB64(new Uint8Array(certificate)) }) });
}

/**
 * The first message of whoever showed the code, if that names the certificate by its SHA-1. Then the other browser has checked no
 * more than that, and may not show it.
 */
export const introduction = certificate => JSON.stringify({ type: 'knock-proof', cert: toB64(new Uint8Array(certificate)) });

export const isProof = message => typeof message === 'string' && message.startsWith('{"type":"knock-proof"');

export async function proves(message, secret, offerFp, replyFp) {
  try {
    const { type, mac } = JSON.parse(message);
    return type === 'knock-proof' && await verifies(utf8(secret), proofText(offerFp, replyFp), fromB64(mac));
  } catch {
    return false;
  }
}

// ---------- certificates ----------

const ders = new WeakMap();

/** The bytes of a certificate of ours, which browsers don't tell: show it to ourselves and look. Null if we can't. */
export function ownCertificate(certificate) {
  if (!certificate) return Promise.resolve(null);
  if (!ders.has(certificate)) ders.set(certificate, showAndLook(certificate).catch(() => null));
  return ders.get(certificate);
}

export async function ownSha1(certificate) {
  const der = await ownCertificate(certificate);
  return der && sha(der, 'SHA-1');
}

async function showAndLook(certificate) {
  const make = () => counted(new RTCPeerConnection({ certificates: [certificate] })), a = make();
  let b = null;
  try {
    a.createDataChannel('x');
    await a.setLocalDescription(await a.createOffer());
    // Chrome and Safari list it right away.
    for (const s of (await a.getStats()).values()) if (s.type === 'certificate' && s.base64Certificate) return fromB64(s.base64Certificate);
    b = make();
    a.onicecandidate = e => e.candidate && b.addIceCandidate(e.candidate).catch(() => {});
    b.onicecandidate = e => e.candidate && a.addIceCandidate(e.candidate).catch(() => {});
    await b.setRemoteDescription(a.localDescription);
    await b.setLocalDescription(await b.createAnswer());
    await a.setRemoteDescription(b.localDescription);
    return await peerCertificate(a);
  } finally {
    a.close();
    b?.close();
  }
}

const canSeePeer = pc => !!pc.sctp?.transport?.getRemoteCertificates;

// The channel can open before it's listed.
async function peerCertificate(pc, timeoutMs = 3000) {
  if (pc.sctp && !canSeePeer(pc)) return null;
  for (const end = performance.now() + timeoutMs; performance.now() < end;) {
    const der = pc.sctp?.transport?.getRemoteCertificates?.()[0];
    if (der) return der;
    await new Promise(r => setTimeout(r, 10));
  }
  return null;
}

/** What a certificate is known by: its SHA-256, `fp`, by which we remember a device, and its SHA-1, which some codes and knocks say. */
export async function hashesOf(der) {
  const [fp, sha1] = await Promise.all([sha(der), sha(der, 'SHA-1')]);
  return { fp, sha1 };
}

/** Is that the certificate a code is about (decoded)? Resolves to what it's known by, or null. */
export async function isAbout({ fpAlg, fp, more = null }, der) {
  const who = await hashesOf(der);
  return sameBytes(fp, fpAlg === 'sha-1' ? who.sha1 : who.fp) && (!more || startsAs(who.fp, more)) ? who : null;
}

/**
 * Who is at the other end of `pc`, by their certificate? Older Firefoxes don't show it, so there it comes from the first message
 * that they send (`message()` resolves to that, or null), and counts only if it has the SHA-1 that the browser checked when it connected.
 */
export async function whoIsThere(pc, message = async () => null) {
  let der = await peerCertificate(pc);
  if (!der && !canSeePeer(pc)) {
    const { cert } = JSON.parse(await message() ?? '{}');
    const [, checked] = /^a=fingerprint:sha-1 (\S+)/im.exec(pc.remoteDescription.sdp) ?? [];
    der = cert && fromB64(cert);
    if (!der || !checked || bytesToFp(await sha(der, 'SHA-1')).toLowerCase() !== checked.toLowerCase()) return null;
  }
  return der && hashesOf(der);
}
