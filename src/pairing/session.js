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
// Events (CustomEvent, details in brackets):
//   code   { bytes, kind }   a new code to display ('offer' or 'answer'); an offer is shown again
//                            with the new address if the device changes networks meanwhile
//   phase  { phase }         starting | offering | answered | connecting | connected | interrupted | closed
//   knock  {}                someone we don't know has scanned our offer: scan their reply
//   open   { channel, pc, early }   the data channel is open; early: messages that already arrived
//   slow   {}                a reply was applied a while ago and there is still no connection
//   retry  { reason, failures }  an attempt failed before connecting; our offer is on screen again
//   closed { reason }        an established connection ended

import { encodeSDP, decode, parseSDP, toSDP, deriveCreds, withIceCreds, hexToBytes, offerId } from '../codec/sdp-codec-v3.js';
import { compareBytes, sameBytes } from './bytes.js';

const GATHER_TIMEOUT_MS = 2500;
const SLOW_AFTER_MS = 12000;
const STALL_MS = 10000;          // the network path works but the encrypted channel doesn't open
const KNOCK_POLL_MS = 250;       // how often to look for someone connecting to our offer
const GUESS_MS = 150;            // how long to try each remembered device, and how many times over
const GUESS_ROUNDS = 3;
const RIVAL_MS = 350;            // two connections formed: how long to wait for the preferred one

const sleep = ms => new Promise(r => setTimeout(r, ms));
const iceUp = pc => pc.iceConnectionState === 'connected' || pc.iceConnectionState === 'completed';

/** One certificate for every connection, so every code this device shows has the same fingerprint. */
export async function makeCertificate({ expires } = {}) {
  try {
    return await RTCPeerConnection.generateCertificate({ name: 'ECDSA', namedCurve: 'P-256', ...(expires && { expires }) });
  } catch {
    return null;   // each connection then gets its own certificate; pairing still works
  }
}

export function waitForGathering(pc, ms = GATHER_TIMEOUT_MS) {
  if (pc.iceGatheringState === 'complete' || pc.signalingState === 'closed') return Promise.resolve();
  return new Promise(resolve => {
    const done = () => {
      clearTimeout(timer);
      pc.removeEventListener('icegatheringstatechange', check);
      pc.removeEventListener('signalingstatechange', check);
      resolve();
    };
    const check = () => {
      if (pc.iceGatheringState === 'complete' || pc.signalingState === 'closed') done();
    };
    const timer = setTimeout(done, ms);
    pc.addEventListener('icegatheringstatechange', check);
    pc.addEventListener('signalingstatechange', check);
  });
}

/**
 * Applies `desc` as the local description with ICE credentials derived from the fingerprint, which
 * then needn't be sent: 21 bytes less, and a reply that a device knowing the fingerprint can write
 * itself. Falls back to the browser's own credentials if it refuses. Resolves to whether it worked.
 */
export async function setLocalDerived(pc, desc) {
  try {
    const expected = deriveCreds(parseSDP(desc.sdp).fp);
    await pc.setLocalDescription({ type: desc.type, sdp: withIceCreds(desc.sdp, expected) });
    const actual = parseSDP(pc.localDescription.sdp);
    return actual.ufrag === expected.ufrag && actual.pwd === expected.pwd;
  } catch {
    await pc.setLocalDescription(desc);
    return false;
  }
}

/** The reply a remembered device sends, written from its fingerprint alone. */
export const expectedReply = fp => ({ type: 'answer', ...deriveCreds(fp), fpAlg: 'sha-256', fp, cands: [] });

export class PairingSession extends EventTarget {
  #iceServers;
  #certificate;
  #canDerive;
  #knownPeers;
  #offer = null;       // { pc, code, derived, reply: { info, bytes, scanned } | null, knocks: Set }
  #reply = null;       // { pc, code, to: <offer bytes>, fp }
  #link = null;        // the connection in use: { pc, channel, role, fp }
  #held = null;        // an open connection waiting to see whether the preferred one opens too
  #phase = 'starting';
  #shown = null;
  #fp = null;
  #myFps = [];
  #failures = 0;
  #slowTimer = null;
  #queue = Promise.resolve();
  #closed = false;

  constructor({ iceServers = [], certificate = null, useDerivedCreds = true, knownPeers = () => [] } = {}) {
    super();
    this.#iceServers = iceServers;
    this.#certificate = certificate;
    this.#canDerive = useDerivedCreds;
    this.#knownPeers = knownPeers;
  }

  get phase() { return this.#phase; }
  get role() { return this.#link?.role ?? (this.#offer?.reply ? 'offerer' : this.#reply ? 'answerer' : null); }
  get code() { return this.#shown; }
  get fingerprint() { return this.#fp; }
  get peerFingerprint() { return this.#link?.fp ?? null; }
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
      await this.#makeOffer();
      return outcome;
    });
  }

  /**
   * Feed every scanned (or pasted) code here. Resolves to { result }: answered, connecting,
   * restarted, duplicate, own-code, ignored, invalid, unsupported, error or closed.
   */
  accept(bytes) {
    return this.#enqueue(() => this.#accept(bytes));
  }

  close() {
    this.#closed = true;
    clearTimeout(this.#slowTimer);
    for (const c of [this.#offer, this.#reply, this.#link]) this.#drop(c);
    this.#offer = this.#reply = this.#link = null;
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

  // What the screen shows: our reply if we have scanned someone, otherwise our offer.
  #show() {
    const [source, kind] = this.#reply?.code ? [this.#reply, 'answer'] : [this.#offer, 'offer'];
    if (!source?.code || sameBytes(source.code, this.#shown)) return;
    this.#shown = source.code;
    this.#emit('code', { bytes: source.code, kind });
  }

  // A connection of ours, plus `fields`. Operations on a closed RTCPeerConnection never finish, and
  // we close connections whenever another one wins, so every wait on one goes through until().
  #open(fields) {
    const pc = this.#newPc();
    let drop;
    const dropped = new Promise((_, reject) => { drop = () => reject(new Error('replaced by another connection')); });
    dropped.catch(() => {});
    return { pc, drop, until: promise => Promise.race([promise, dropped]), ...fields };
  }

  #newPc() {
    const config = { iceServers: this.#iceServers };
    if (this.#certificate) config.certificates = [this.#certificate];
    const pc = new RTCPeerConnection(config);
    const onState = () => this.#onState(pc);
    pc.addEventListener('connectionstatechange', onState);
    pc.addEventListener('iceconnectionstatechange', onState);   // some browsers report trouble here first
    return pc;
  }

  #drop(connection) {
    if (!connection) return;
    clearTimeout(connection.timer);
    clearTimeout(connection.stallTimer);
    connection.pc.close();
    connection.drop?.();
    // close() fires no events (by spec), so wake waitForGathering() on this connection ourselves.
    connection.pc.dispatchEvent(new Event('signalingstatechange'));
  }

  #noteFingerprint(pc) {
    this.#fp = parseSDP(pc.localDescription.sdp).fp;
    if (!this.#myFps.some(fp => sameBytes(fp, this.#fp))) this.#myFps.push(this.#fp);
  }

  // After a failure use the browser's own random credentials, so that nothing left over from the
  // last attempt can get mixed up with the next.
  async #setLocal(pc, desc) {
    let derived = false;
    if (this.#canDerive && this.#failures === 0) derived = this.#canDerive = await setLocalDerived(pc, desc);
    else await pc.setLocalDescription(desc);
    this.#noteFingerprint(pc);   // before anything can connect
    return derived;
  }

  // ---------- our offer ----------

  async #makeOffer() {
    if (this.#closed || this.#link) return;
    this.#drop(this.#offer);
    const offer = this.#offer = this.#open({ code: null, derived: false, ids: new Set(), reply: null, knocks: new Set() });
    const { pc, until } = offer;
    this.#watchChannel(offer, pc.createDataChannel('pair2peer'));
    try {
      offer.derived = await until(this.#setLocal(pc, await until(pc.createOffer())));
      await until(waitForGathering(pc));
    } catch (err) {
      if (offer === this.#offer) throw err;   // otherwise we connected or closed meanwhile
    }
    if (this.#closed || offer !== this.#offer) return;
    const publish = () => {
      if (offer !== this.#offer || this.#link) return;
      offer.code = encodeSDP(pc.localDescription.sdp, 'offer', { derived: offer.derived });
      offer.ids.add(offerId(decode(offer.code)));
      this.#show();
    };
    // An address found later: the phone changed networks (Chrome gathers again when it does), or
    // gathering was slow. Same connection and credentials, so the earlier code still works too.
    pc.addEventListener('icecandidate', e => { if (e.candidate) publish(); });
    publish();
    if (!this.#reply) this.#setPhase('offering');
    this.#watchForKnocks(offer);
  }

  // Put a reply on our offer connection. A guess stays provisional, so it can be replaced.
  async #applyReply(offer, reply) {
    const { pc, until } = offer;
    const before = offer.reply;
    offer.reply = reply;   // first: the channel can open while we wait
    try {
      await until(pc.setRemoteDescription({ type: reply.scanned ? 'answer' : 'pranswer', sdp: toSDP(reply.info) }));
      if (iceUp(pc)) this.#settle(offer);
    } catch (err) {
      offer.reply = before;
      throw err;
    }
  }

  // The path works with the reply we applied: make it final, and expect the channel soon.
  #settle(offer) {
    if (offer.settled) return;
    offer.settled = true;
    this.#setPhase('connecting');
    offer.stallTimer = setTimeout(() => this.#attemptFailed(offer, 'the encrypted channel did not open'), STALL_MS);
    const { pc, reply } = offer;
    if (pc.signalingState === 'have-remote-pranswer') {
      pc.setRemoteDescription({ type: 'answer', sdp: toSDP(reply.info) }).catch(err => this.#attemptFailed(offer, err.message));
    }
  }

  // Whoever has our code checks our offer connection as soon as they answer, and the browser lists
  // them as a remote candidate even though we haven't scanned their reply. (In a browser that
  // doesn't, scanning works as always; there are just no hints and no shortcut.)
  #watchForKnocks(offer) {
    const waiting = () => offer === this.#offer && !this.#link && !offer.settled && !offer.reply?.scanned;
    const look = async () => {
      if (!waiting()) return;
      let someoneNew = false;
      try {
        for (const s of (await offer.pc.getStats()).values()) {
          if (s.type !== 'remote-candidate' || offer.knocks.has(s.id)) continue;
          offer.knocks.add(s.id);
          someoneNew = true;
        }
        if (someoneNew && waiting()) {
          const known = await this.#recognise(offer, waiting).catch(err => { console.warn('Recognising failed:', err); return false; });
          if (!known && waiting()) this.#emit('knock');
        }
      } catch (err) {
        console.warn('Watching for connections stopped:', err);
        return;
      }
      offer.timer = setTimeout(look, KNOCK_POLL_MS);
    };
    offer.timer = setTimeout(look, KNOCK_POLL_MS);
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
    if (this.#myFps.some(fp => sameBytes(fp, info.fp)) || (mine && sameBytes(hexToBytes(mine), info.fp))) return { result: 'own-code' };
    if (this.#link || this.#held) return { result: 'ignored' };
    return info.type === 'offer' ? this.#onOffer(info, bytes) : this.#onReply(info, bytes);
  }

  async #onOffer(info, bytes) {
    if (sameBytes(bytes, this.#reply?.to)) return { result: 'duplicate' };
    this.#drop(this.#reply);
    const reply = this.#reply = this.#open({ code: null, to: bytes, fp: info.fp });
    const { pc, until } = reply;
    pc.addEventListener('datachannel', e => this.#watchChannel(reply, e.channel));
    try {
      await until(pc.setRemoteDescription({ type: 'offer', sdp: toSDP(info) }));
      const derived = await until(this.#setLocal(pc, await until(pc.createAnswer())));
      await until(waitForGathering(pc));
      if (this.#link) return { result: 'answered' };   // a device that knows us was that quick
      if (this.#closed || reply !== this.#reply) return { result: 'ignored' };
      reply.code = encodeSDP(pc.localDescription.sdp, 'answer', { derived, replyTo: offerId(info) });
    } catch (error) {
      if (this.#link) return { result: 'answered' };
      if (reply === this.#reply) this.#withdrawReply();
      return { result: 'error', error };
    }
    this.#show();
    this.#setPhase('answered');
    return { result: 'answered' };
  }

  async #onReply(info, bytes) {
    const offer = this.#offer;
    if (!offer?.code) return { result: 'ignored' };
    if (sameBytes(bytes, offer.reply?.bytes)) return { result: 'duplicate' };
    // Left on their screen from before one of us started over. (3.4 and earlier don't say.)
    if (info.replyTo !== null && !offer.ids.has(info.replyTo)) return { result: 'ignored' };
    if (offer.reply?.scanned) {
      // A second reply to the same offer: the other device started over, or it's another device.
      // A connection takes one answer, so give it a fresh offer.
      await this.#makeOffer();
      return { result: 'restarted' };
    }
    if (offer.settled) return { result: 'ignored' };   // already recognised and connecting
    try {
      await this.#applyReply(offer, { info, bytes, scanned: true });
    } catch (error) {
      return this.#link ? { result: 'ignored' } : { result: 'error', error };
    }
    if (!this.#link) this.#setPhase('connecting');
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
      else if (failed && this.#offer.reply?.scanned) this.#attemptFailed(this.#offer, 'connection failed');
    } else if (pc === this.#reply?.pc && failed) {
      this.#attemptFailed(this.#reply, 'connection failed');
    }
  }

  #watchChannel(connection, channel) {
    const early = [];   // what arrives before the app is listening
    const keep = e => early.push(e.data);
    channel.addEventListener('message', keep);
    channel.addEventListener('open', () => {
      const fp = connection === this.#offer ? connection.reply?.info.fp : connection.fp;
      if (this.#closed || this.#link || !fp || (connection !== this.#offer && connection !== this.#reply)) return;
      const use = () => {
        if (this.#closed || this.#link || channel.readyState !== 'open') return;
        channel.removeEventListener('message', keep);
        this.#connected(connection, channel, fp, early);
      };
      if (this.#hasBetterRival(connection, fp)) {
        this.#held = connection;
        setTimeout(() => { if (this.#held === connection) this.#held = null; use(); }, RIVAL_MS);
      } else use();
    });
    channel.addEventListener('close', () => {
      if (this.#closed) return;
      if (channel === this.#link?.channel) this.#ended('the other device disconnected');
    });
  }

  // Both devices scanned each other, so a connection may form each way. Both prefer the one offered
  // by the larger fingerprint; the other is used only if that one doesn't open.
  #hasBetterRival(connection, fp) {
    const oursIsPreferred = compareBytes(this.#fp, fp) > 0;
    if (connection === this.#offer) return !oursIsPreferred && sameBytes(this.#reply?.fp, fp);
    return oursIsPreferred && sameBytes(this.#offer?.reply?.info.fp, fp);
  }

  #connected(connection, channel, fp, early) {
    const role = connection === this.#offer ? 'offerer' : 'answerer';
    const other = role === 'offerer' ? this.#reply : this.#offer;
    clearTimeout(connection.timer);
    clearTimeout(connection.stallTimer);
    this.#link = { pc: connection.pc, channel, role, fp };
    this.#offer = this.#reply = this.#held = null;
    this.#drop(other);
    this.#failures = 0;
    this.#setPhase('connected');
    this.#emit('open', { channel, pc: connection.pc, early });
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
  }

  // Not connected yet: our offer goes (back) on screen, a fresh one if it was the offer that failed.
  #attemptFailed(connection, reason) {
    if (this.#closed || this.#link || connection.failed || (connection !== this.#offer && connection !== this.#reply)) return;
    connection.failed = true;   // ICE and the connection both report it
    this.#failures++;
    this.#emit('retry', { reason, failures: this.#failures });
    if (connection === this.#reply) this.#withdrawReply();
    else this.#enqueue(() => (connection === this.#offer ? this.#makeOffer() : null));
  }
}
