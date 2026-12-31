// Rolling names: one scan to Firefox from a Chrome that no longer lets pages choose ICE credentials. Both turn it on by
// themselves once there is such a Chrome (../pair2peer.js). See docs/protocol.md and lab/names.
//
// Firefox tells a page only of callers who go by the name (the ICE ufrag) that the page expects, one for
// each socket. Chrome's will be 24 random bits. But a page may ask for as many as it likes:
//
//   Firefox, while it shows its code, keeps hundreds of doors open and expects at each the name that
//   spells its port. They last five seconds, so it keeps opening new ones. Three more connections, the
//   desk, have their ports in the code. They don't expect anyone yet.
//
//   Chrome, while the person aims, rolls names and keeps those that spell a port, one in 512. The first
//   gets 188 sockets, the set. After the scan the set knocks the reply at the desk (as in knock.js), and
//   its sockets that have nothing to say there try the ports of the other names. Firefox answers anyone who
//   has the code, expected or not, so Chrome learns which doors are open. At one of them, under the name
//   that is expected there, it knocks the name of the set.
//
//   Now Firefox expects that name at the desk. The browser has kept the calls from before, so the page
//   hears the reply at once.
//
// All these connections first answer an offer from nobody, and only then make one of their own:
//
//   Chrome, because in ICE one side leads, and whoever makes the first offer does. Here Firefox has to,
//   since it needs to know its ports before it says whom it expects. If Chrome leads as well, Firefox turns
//   its calls away every other time, and hears them two seconds later.
//   Firefox, because an audio section takes two sockets until someone has agreed that one is enough. Both
//   answer, but the name can only spell the port of one, so Chrome would go to the wrong door every other time.

import { bytesToFp, parseSDP, withIceCreds } from '../codec/sdp-codec-v3.js';
import { AT_HOME } from '../net/trouble.js';
import { sameBytes } from './bytes.js';
import { chooseCalls } from './calls.js';
import { DOORS, KNOCKER, KnockReader, addressToward, addressesOf, agreedCreds, callersOf, deskOf, encodeKnock, fpLine, iceOf, inParts, isUp, portToward, theirAnswer, vector, withCheck, xorInto } from './knock.js';
import { closeAll, counted, roomFor } from './room.js';

const sleep = ms => new Promise(r => setTimeout(r, ms));

// It has audio sections that neither send nor receive, and says nothing of sharing a connection.
const nobodysOffer = sections => ({ type: 'offer', sdp: ['v=0', 'o=- 1 2 IN IP4 127.0.0.1', 's=-', 't=0 0', ...Array.from({ length: sections }, (_, mid) => [
  'm=audio 9 UDP/TLS/RTP/SAVPF 0', 'c=IN IP4 0.0.0.0', 'a=ice-ufrag:nobody', 'a=ice-pwd:nobodynobodynobodynobody',
  `a=fingerprint:sha-256 ${bytesToFp(new Uint8Array(32))}`, 'a=setup:actpass', `a=mid:${mid}`, 'a=inactive', 'a=rtcp-mux', 'a=rtpmap:0 PCMU/8000',
]).flat(), ''].join('\r\n') });

// With a single codec descriptions are short, and quick to make.
function silence(transceivers) {
  const codecs = RTCRtpReceiver.getCapabilities('audio').codecs.filter(c => /pcmu/i.test(c.mimeType)).slice(0, 1);
  for (const t of transceivers) {
    t.direction = 'inactive';
    t.setCodecPreferences?.(codecs);
  }
}

const OPEN_MS = 5000;         // sockets take a fraction of that

// ---------- names that spell ports ----------

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const FIRST = 32768;          // systems hand out ports from here on, or from higher up

/** The name that spells `port`: how far it is above 32768, in the letters of Chrome's names. */
export const nameOf = port => [18, 12, 6, 0].map(bits => B64[(port - FIRST) >> bits & 63]).join('');

/** The port that `name` spells, or null: one name in 512 does. */
export function portOf(name) {
  if (!/^A[A-H][A-Za-z0-9+/]{2}$/.test(name)) return null;
  return [...name].reduce((n, c) => n * 64 + B64.indexOf(c), 0) + FIRST;
}

// What is said at a door: the port that the name of the set spells, and a check.
const WORD = 4;
export const wordFor = port => withCheck(Uint8Array.of(port >> 8, port & 255));
const wordVector = async port => (await vector(port)).slice(0, WORD);

/** What the callers from these ports say: the port, or null if it isn't all there. */
export async function wordOf(ports) {
  const sum = new Uint8Array(WORD);
  for (const v of await Promise.all(ports.map(wordVector))) xorInto(sum, v);
  const port = sum[0] << 8 | sum[1];
  return port >= FIRST && sameBytes(await wordFor(port), sum) ? port : null;
}

// ---------- Firefox, which shows the code ----------

const LAST_MS = 4800;         // Firefox gives up on a connection without addresses after 5 s
const TOGETHER = 25;          // doors in one connection: that costs a third of 25 connections
const SOCKETS = 600;          // for all of them: Firefox has a thousand for everything
const PER_DOOR = 2;           // on each network, because those from answering nobody stay open for a while
const WAIT_MS = 1500;         // someone is at a door: how long to wait for the word before opening more
const LISTEN_MS = 5;          // and how often to look
const REST_AFTER_MS = 600000; // nobody has come: save the battery
const PUZZLED_MS = 2000;      // note it when the knocks at the desk make no sense for so long

export class Reception {
  #creds;
  #config;
  #reader;
  #onReply;
  #desk = [];
  #doors = new Set();         // connections
  #expecting = false;         // the set, at the desk
  #heardAt = -Infinity;
  #closed = false;

  /** `onReply` gets the reply, once it's been heard. */
  constructor(onReply) { this.#onReply = onReply; }

  /** For `offer`, a connection with a local description. Resolves when the desk is open. */
  async open(offer, gathered) {
    this.#creds = parseSDP(offer.localDescription.sdp);
    this.#reader = new KnockReader(this.#creds.pwd, DOORS);
    this.#config = { bundlePolicy: 'max-compat', certificates: [await RTCPeerConnection.generateCertificate({ name: 'ECDSA', namedCurve: 'P-256' })] };
    this.#desk = await Promise.all(Array.from({ length: DOORS }, async () => {
      const pc = counted(new RTCPeerConnection(this.#config));
      pc.createDataChannel('desk');
      await this.#offer(pc);
      await gathered(pc);
      return pc;
    }));
    const { cands } = this.#creds;
    if (this.#desk.every(pc => addressesOf(pc, cands).length)) this.#keepOpening(gathered).catch(err => console.warn('Opening doors stopped:', err));
    return this;
  }

  /** The desk, to go into the code after the doors for everyone else (knock.js). */
  get desk() { return this.#desk.map(pc => ({ addresses: cands => addressesOf(pc, cands) })); }
  get size() { return this.#doors.size * TOGETHER; }
  /** Has someone been at a door? They must have our code. */
  get visited() { return this.#heardAt > 0; }
  /** Are they likely still telling us something? */
  get busy() { return performance.now() - this.#heardAt < WAIT_MS; }

  // With the credentials in the code, so nobody else gets an answer.
  async #offer(pc, options) {
    const { sdp } = await pc.createOffer(options);
    await pc.setLocalDescription({ type: 'offer', sdp: withIceCreds(sdp, this.#creds) });
  }

  // Tell the browser whom to expect at each socket of `pc`. They don't tell us their password, so nothing
  // more can come of it than a call.
  #expect(pc, names) {
    return pc.setRemoteDescription({ type: 'answer', sdp: theirAnswer(pc.localDescription.sdp, { ufrag: names, pwd: KNOCKER.pwd, fp: fpLine(this.#creds) }, new Map()) });
  }

  // Resolves to the number of sockets they take.
  async #openDoors(gathered, lasting) {
    const pc = counted(new RTCPeerConnection(this.#config));
    await pc.setRemoteDescription(nobodysOffer(TOGETHER));
    silence(pc.getTransceivers());
    await pc.setLocalDescription(await pc.createAnswer());
    await gathered(pc);
    const open = new Promise((resolve, reject) => {   // (it's done gathering already, for the answer)
      pc.addEventListener('icegatheringstatechange', () => { if (pc.iceGatheringState === 'complete') resolve(); });
      setTimeout(() => reject(new Error('no doors')), OPEN_MS);
    });
    await this.#offer(pc, { iceRestart: true });
    await open;
    const { sdp } = pc.localDescription;
    // With several addresses, one at home, as far as we can tell.
    const names = sdp.split(/^m=/m).slice(1).map(section => {
      const at = [...section.matchAll(/^a=candidate:\S+ 1 udp \d+ ([\d.]+) (\d+) typ host/gim)].map(([, address, port]) => ({ address, port: Number(port) })).filter(c => c.port >= FIRST);
      const home = at.filter(c => AT_HOME.test(c.address)), any = home.length ? home : at;
      return any.length ? nameOf(any[Math.random() * any.length | 0].port) : 'none';
    });
    if (this.#closed || this.#expecting) return pc.close();
    this.#doors.add(pc);
    pc.addEventListener('iceconnectionstatechange', () => { if (pc.iceConnectionState === 'checking') this.#listen(pc).catch(err => console.warn('Nothing heard at the door:', err)); });
    setTimeout(() => this.#shut(pc), lasting);
    await this.#expect(pc, names);
    return PER_DOOR * (sdp.match(/^a=candidate:\S+ 1 udp /gim)?.length ?? 0);
  }

  #shut(pc) {
    if (this.busy && !this.#closed) return void setTimeout(() => this.#shut(pc), WAIT_MS);
    this.#doors.delete(pc);
    pc.close();
  }

  // At first as quickly as possible. Those last less long, so that later on they don't all close at once.
  async #keepOpening(gathered) {
    let since = performance.now(), wanted = 1;
    for (let n = 0; !this.#closed && !this.#expecting;) {
      const now = performance.now();
      const resting = now - since > REST_AFTER_MS;
      if (globalThis.document?.hidden) since = now;
      else if (!this.busy && !resting) {
        n++;
        const sockets = await this.#openDoors(gathered, n < wanted ? LAST_MS * n / wanted : LAST_MS);
        if (sockets) wanted = Math.max(1, Math.floor(SOCKETS / sockets));
      }
      const took = performance.now() - now;   // a slow device has fewer doors, rather than no time for anything else
      await sleep(Math.max(n < wanted ? 0 : LAST_MS / wanted - took, took));
    }
  }

  // Someone we expected has called at one of these doors.
  async #listen(pc) {
    this.#heardAt = performance.now();
    while (!this.#closed && !this.#expecting && this.#doors.has(pc)) {
      // Door -> ports, of all and of those with the same priority: a phone with mobile data on calls twice (KnockReader).
      const callers = new Map();
      for (const { transportId, port, priority } of await callersOf(pc)) {
        for (const who of [transportId, `${transportId} ${priority}`]) callers.set(who, [...callers.get(who) ?? [], port]);
      }
      for (const ports of callers.values()) {
        const port = await wordOf(ports);
        if (port) return this.#hear(nameOf(port));
      }
      await sleep(LISTEN_MS);
    }
  }

  // The one with that name has the reply.
  async #hear(name) {
    if (this.#expecting) return;
    this.#expecting = true;
    this.#heardAt = performance.now();
    await Promise.all(this.#desk.map(pc => this.#expect(pc, [name])));
    let told = false;
    while (!this.#closed) {
      const callers = await Promise.all(this.#desk.map(callersOf));
      const reply = await this.#reader.hear(callers);
      if (reply) return this.#onReply(reply);
      if (!told && performance.now() - this.#heardAt > PUZZLED_MS) {
        told = true;
        console.log(`Someone called ${name} is at the desk, but there's no reply in the ${callers.map(c => c.length).join(' + ')} knocks`);
      }
      await sleep(LISTEN_MS);
    }
  }

  // The doors close by themselves: closing hundreds at once takes a while, and there's something better to do.
  close() {
    this.#closed = true;
    for (const pc of this.#desk) pc.close();
  }
}

// ---------- Chrome, which scans it ----------

const ROLLED = 8;             // names in one roll: sections that don't share a connection each get their own
const ROLLING = 3;            // rolls at a time
const KEEP = 300;             // names to have before the scan. They take no sockets yet
const MOST = 450;             // connections to have in the end. There is nothing else here that needs many
const SAY = WORD * 8 + 8;     // sockets to say the word with: with 8 more than bits, it can't be said once in 256 times
const SETTLE_MS = 5;          // on several networks a socket has several addresses, one right after the other
const PAUSE_MS = 150;         // the word is out: give it a moment before rolling on

const candidate = (addr, port) => `candidate:1 1 udp 2130706431 ${addr} ${port} typ host`;

const network = addr => addr.split('.').slice(0, 3).join('.');

export class Roller {
  #config;
  #set = null;                // a name with 188 sockets
  #kept = new Map();          // the others, by the port they spell
  #free = [];                 // sockets of the set with nothing to say
  #call = null;               // after the scan: { to, addresses, taken }
  #open = [];                 // names whose doors are open
  #saying = false;            // at one of them: that comes first
  #waiting = [];
  #closed = false;
  rolled = 0;

  constructor({ certificate = null } = {}) {
    this.#config = { bundlePolicy: 'max-compat', ...(certificate && { certificates: [certificate] }) };
  }

  /** Opens `count` sockets under a name that spells a port, then collects more names. Resolves to their connection, if any. */
  async open(count) {
    const set = await this.#roll();
    if (!set) return null;
    await this.#widen(set, count);
    if (this.#closed) return void set.pc.close();
    this.#set = set;
    for (let i = 0; i < ROLLING; i++) this.#collect().catch(err => { if (!this.#closed) console.warn('Rolling names stopped:', err); });
    return set.pc;
  }

  // Rolls until a name spells a port. 512 of them take less than a tenth of a second.
  async #roll() {
    if (!await roomFor(1, MOST)) throw new Error('too many connections');
    const pc = counted(new RTCPeerConnection(this.#config));
    await pc.setRemoteDescription(nobodysOffer(ROLLED));
    silence(pc.getTransceivers());
    while (!this.#closed) {
      const answer = await pc.createAnswer();
      this.rolled += ROLLED;
      if (!/^a=ice-ufrag:A[A-H]/m.test(answer.sdp)) continue;
      const ports = [...answer.sdp.matchAll(/^a=ice-ufrag:(\S+)/gm)].map(([, name]) => portOf(name));
      const section = ports.findIndex(Boolean);
      return { pc, answer, section, port: ports[section], at: new Map() };
    }
    pc.close();
    return null;
  }

  // Give a name `count` sockets. The other sections go, and then everything new goes by this name, because
  // an offer proposes that all share the first connection in it.
  async #widen({ pc, answer, section, at }, count) {
    const open = new Promise(resolve => {
      const timer = setTimeout(resolve, OPEN_MS);
      let settled;
      pc.addEventListener('icecandidate', ({ candidate: c }) => {   // (the browser itself says 150 ms later that it's done)
        const i = c?.sdpMLineIndex;
        if (c?.protocol !== 'udp' || (i !== section && i < ROLLED)) return;
        at.set(i, `${at.get(i) ?? ''}a=${c.candidate}\r\n`);
        if (at.size < count) return;
        clearTimeout(settled);
        settled = setTimeout(() => { clearTimeout(timer); resolve(); }, SETTLE_MS);
      });
    });
    await pc.setLocalDescription(answer);
    pc.getTransceivers().forEach((t, i) => { if (i !== section) t.stop(); });
    silence(Array.from({ length: count - 1 }, () => pc.addTransceiver('audio')));
    await pc.setLocalDescription(await pc.createOffer());
    await open;
  }

  async #collect() {
    while (!this.#closed) {
      while (!this.#closed && (this.#saying || (!this.#call && this.#kept.size >= KEEP))) await this.#news();
      const name = await this.#roll();
      if (this.#closed) return name?.pc.close();
      // One for each port is enough. Among 300 there are mostly two that spell the same.
      if (this.#kept.has(name.port)) { name.pc.close(); continue; }
      this.#kept.set(name.port, name);
      if (this.#call) this.#try(name);
    }
  }

  #news() { return new Promise(resolve => this.#waiting.push(resolve)); }
  #tell() { for (const resolve of this.#waiting.splice(0)) resolve(); }

  // Each socket of a name with a clear port toward the other phone, and what it stands for.
  #sockets({ at }) {
    const { addresses } = this.#call, from = addressToward([...at.values()], addresses);
    return Promise.all([...at].map(([section, sdp]) => ({ section, port: portToward(sdp, from ? [from] : addresses) })).filter(s => s.port)
      .map(async s => ({ ...s, vector: await vector(s.port) })));
  }

  // Have the sockets in `calls` call: section -> [{ addr, port }].
  #answer({ pc }, calls) {
    const lines = new Map([...calls].map(([section, to]) => [section, to.map(c => `a=${candidate(c.addr, c.port)}\r\n`).join('')]));
    return pc.setRemoteDescription({ type: 'answer', sdp: theirAnswer(pc.localDescription.sdp, this.#call.to, lines) });
  }

  // (A name may also spell a port of the desk. But whoever calls there is taken to be saying something.)
  #doorAt(port) { return this.#call.taken.has(port) ? [] : this.#call.addresses.map(addr => ({ addr, port })); }

  /**
   * Send `reply` ({ ufrag, pwd, sha1 }) to the offer `info`. Once all of it is said, resolves to a list of
   * the sockets that called, as { pc, section }. It's empty if it can't be done.
   */
  async knock(info, reply) {
    const desk = deskOf(info);
    if (!desk.length || !this.#set || this.#closed) return [];
    const since = performance.now(), { pc } = this.#set;
    const ours = new Set([...this.#set.at.values()].flatMap(sdp => [...sdp.matchAll(/ udp \d+ (\d[\d.]+) /gi)]).map(m => network(m[1])));
    // Trying hundreds of ports is only polite at home, whatever address the code says.
    const addresses = [...new Set(desk.flat().map(c => c.addr))].filter(a => AT_HOME.test(a) || ours.has(network(a)));
    if (!addresses.length) return [];
    this.#call = { to: { ufrag: info.ufrag, pwd: info.pwd, fp: fpLine(info) }, addresses, taken: new Set(info.cands.map(c => c.port)) };
    const [message, sockets] = await Promise.all([encodeKnock(reply, await agreedCreds(info.pwd)), this.#sockets(this.#set)]);
    const says = message && chooseCalls(sockets.map(s => s.vector), inParts(message, 2));
    if (!says) return [];
    const calls = new Map(sockets.map((s, i) => [s.section, says[i] ? desk[says[i] - 1].filter(c => addresses.includes(c.addr)) : []]));
    this.#free = sockets.filter((s, i) => !says[i]).map(s => s.section);
    const before = [...this.#kept.keys()];
    before.forEach((port, i) => { const s = this.#free[i % this.#free.length]; calls.set(s, [...calls.get(s), ...this.#doorAt(port)]); });
    await this.#answer(this.#set, calls);
    for (const section of this.#free) this.#listen(iceOf(pc, section));
    this.#tell();   // go on rolling: the more names, the better
    await new Promise(resolve => this.#sayIt(resolve));
    if (this.#closed) return [];
    console.log(`Said it after ${Math.round(performance.now() - since)} ms, with ${before.length} names from before the scan and ${this.#kept.size - before.length} since, of ${this.rolled}`);
    return sockets.filter((s, i) => says[i]).map(({ section }) => ({ pc, section }));
  }

  // A name from after the scan.
  #try({ port }) {
    const section = this.#free.shift();
    this.#free.push(section);
    for (const { addr } of this.#doorAt(port)) this.#set.pc.addIceCandidate({ candidate: candidate(addr, port), sdpMLineIndex: section }).catch(() => {});
  }

  // When someone answers, there is a door.
  #listen(ice) {
    const look = () => {
      const name = isUp(ice?.state) && this.#kept.get(ice.getSelectedCandidatePair?.()?.remote?.port);
      if (!name || name.found) return;
      name.found = this.#saying = true;
      this.#open.push(name);
      this.#tell();
    };
    ice?.addEventListener('statechange', look);
    look();
  }

  // Say the name of the set at one open door after another, until we're connected. A door may close just as
  // we get there.
  async #sayIt(onSaid) {
    while (!this.#closed) {
      const name = this.#open.shift();
      if (name) {
        await this.#say(name).catch(err => { if (!this.#closed) console.warn('Not said:', err); });
        onSaid();
      } else if (this.#saying) {
        await sleep(PAUSE_MS);
        this.#saying = this.#open.length > 0;
        this.#tell();
      } else await this.#news();
    }
    onSaid();
  }

  async #say(name) {
    await this.#widen(name, SAY);
    const sockets = await this.#sockets(name);
    const says = chooseCalls(sockets.map(s => s.vector.slice(0, WORD)), [await wordFor(this.#set.port)]);
    if (says) await this.#answer(name, new Map(sockets.filter((s, i) => says[i]).map(s => [s.section, this.#doorAt(name.port)])));
  }

  close() {
    this.#closed = true;
    this.#tell();
    closeAll([this.#set, ...this.#kept.values()].map(name => name?.pc));
    this.#kept.clear();
  }
}
