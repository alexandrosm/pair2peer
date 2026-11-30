// PairingSession: the symmetric two-QR handshake.
//
// Both devices show an offer and scan each other. When a device scans an offer, the fingerprint
// rule in roles.js decides whether it answers (it then shows its answer code) or keeps showing its
// offer and waits to scan the other side's answer. Whoever scans first, both converge on one
// offerer and one answerer. If a half-finished attempt fails, the session starts over with a fresh
// offer by itself, so two people holding their phones up to each other just see it connect.
//
// Events (CustomEvent, details in brackets):
//   code   { bytes, kind }   a new code to display ('offer' or 'answer')
//   phase  { phase }         starting | offering | waiting | answered | connecting | connected | interrupted | closed
//   open   { channel, pc }   the data channel is open
//   slow   {}                still not connected some seconds after the codes were exchanged
//   retry  { reason, failures }  an attempt failed before connecting; a new offer is on its way
//   closed { reason }        an established connection ended

import { encodeSDP, decode, parseSDP, toSDP } from '../codec/sdp-codec-v3.js';
import { sameBytes, shouldAnswer } from './roles.js';

const GATHER_TIMEOUT_MS = 2500;
const hex = bytes => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
const SLOW_AFTER_MS = 12000;

/** One certificate per page, so every code this device shows carries the same fingerprint. */
export async function makeCertificate() {
  try {
    return await RTCPeerConnection.generateCertificate({ name: 'ECDSA', namedCurve: 'P-256' });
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

export class PairingSession extends EventTarget {
  #iceServers;
  #certificate;
  #pc = null;
  #channel = null;
  #phase = 'starting';
  #role = null;
  #code = null;
  #fp = null;
  #myFps = [];
  #peerFp = null;
  #answered = null;
  #appliedAnswer = null;
  #seenAnswers = new Set();    // hex of every answer scanned this session
  #staleAnswers = new Set();   // answers seen before the current offer existed: never for it
  #failures = 0;
  #failedPc = null;
  #slowTimer = null;
  #queue = Promise.resolve();
  #closed = false;

  constructor({ iceServers = [], certificate = null } = {}) {
    super();
    this.#iceServers = iceServers;
    this.#certificate = certificate;
  }

  get phase() { return this.#phase; }
  get role() { return this.#role; }
  get code() { return this.#code; }
  get fingerprint() { return this.#fp; }
  get peerFingerprint() { return this.#peerFp; }
  get peerConnection() { return this.#pc; }
  get channel() { return this.#channel; }
  get iceServers() { return this.#iceServers; }

  /** Create the first offer. Resolves once its code has been published. */
  start() {
    return this.#enqueue(() => this.#makeOffer());
  }

  /**
   * Feed every scanned (or pasted) code here. Resolves to { result } where result is one of:
   * answered, waiting, connecting, restarted, duplicate, own-code, ignored, invalid, unsupported,
   * error, closed.
   */
  accept(bytes) {
    return this.#enqueue(() => this.#accept(bytes));
  }

  close() {
    this.#closed = true;
    clearTimeout(this.#slowTimer);
    this.#closePc();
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
    if (phase !== 'connecting') clearTimeout(this.#slowTimer);
    this.#emit('phase', { phase });
  }

  #newPc() {
    const config = { iceServers: this.#iceServers };
    if (this.#certificate) config.certificates = [this.#certificate];
    const pc = new RTCPeerConnection(config);
    pc.addEventListener('connectionstatechange', () => this.#onConnectionState(pc));
    pc.addEventListener('iceconnectionstatechange', () => this.#onIceConnectionState(pc));
    return pc;
  }

  #closePc() {
    const pc = this.#pc;
    this.#pc = null;
    this.#channel = null;
    if (!pc) return;
    pc.close();
    // close() fires no events (by spec), so wake waitForGathering() on this connection ourselves.
    pc.dispatchEvent(new Event('signalingstatechange'));
  }

  #publish(bytes, kind, pc) {
    this.#code = bytes;
    this.#fp = parseSDP(pc.localDescription.sdp).fp;
    if (!this.#myFps.some(fp => sameBytes(fp, this.#fp))) this.#myFps.push(this.#fp);
    this.#emit('code', { bytes, kind });
  }

  #watchChannel(pc, dc) {
    dc.addEventListener('open', () => {
      if (pc !== this.#pc || this.#closed) return;
      this.#channel = dc;
      this.#failures = 0;
      this.#setPhase('connected');
      this.#emit('open', { channel: dc, pc });
    });
    dc.addEventListener('close', () => {
      if (pc === this.#pc && !this.#closed) this.#fail('the other device disconnected');
    });
  }

  #onConnectionState(pc) {
    if (pc !== this.#pc || this.#closed) return;
    const state = pc.connectionState;
    if (state === 'disconnected' && this.#phase === 'connected') this.#setPhase('interrupted');
    else if (state === 'connected' && this.#phase === 'interrupted') this.#setPhase('connected');
    else if (state === 'failed' || state === 'closed') this.#fail(`connection ${state}`);
  }

  // Fallback for browsers where iceConnectionState reports failure/interruption before connectionState.
  #onIceConnectionState(pc) {
    if (pc !== this.#pc || this.#closed) return;
    const state = pc.iceConnectionState;
    if (state === 'disconnected' && this.#phase === 'connected') this.#setPhase('interrupted');
    else if ((state === 'connected' || state === 'completed') && this.#phase === 'interrupted') this.#setPhase('connected');
    else if (state === 'failed') this.#fail('ICE connection failed');
  }

  #fail(reason) {
    if (this.#phase === 'connected' || this.#phase === 'interrupted') {
      this.#closePc();
      this.#setPhase('closed');
      this.#emit('closed', { reason });
      return;
    }
    // Not connected yet: start over with a fresh offer. The other device is still scanning.
    // One failing connection can report twice (state 'failed', then the channel closing).
    const pc = this.#pc;
    if (this.#phase === 'closed' || !pc || pc === this.#failedPc) return;
    this.#failedPc = pc;
    this.#failures++;
    this.#emit('retry', { reason, failures: this.#failures });
    this.#enqueue(async () => {
      if (this.#closed || this.#pc !== pc) return;   // something newer already replaced it
      this.#resetAttempt();
      await this.#makeOffer();
    });
  }

  #resetAttempt() {
    this.#closePc();
    this.#role = null;
    this.#peerFp = null;
    this.#answered = null;
    this.#appliedAnswer = null;
  }

  async #makeOffer() {
    if (this.#closed) return;
    // An answer scanned before this offer existed was made for an earlier offer, even if it is
    // still on the other screen for a moment. Remember them all as stale.
    this.#staleAnswers = new Set(this.#seenAnswers);
    this.#setPhase('starting');
    const pc = this.#pc = this.#newPc();
    this.#watchChannel(pc, pc.createDataChannel('pair2peer'));
    try {
      await pc.setLocalDescription(await pc.createOffer());
      await waitForGathering(pc);
    } catch (err) {
      if (this.#closed || pc !== this.#pc) return;
      throw err;
    }
    if (this.#closed || pc !== this.#pc || !pc.localDescription?.sdp) return;
    this.#publish(encodeSDP(pc.localDescription.sdp, 'offer'), 'offer', pc);
    this.#setPhase('offering');
  }

  async #accept(bytes) {
    if (this.#closed) return { result: 'closed' };
    let info;
    try {
      info = decode(bytes);
    } catch (error) {
      return { result: error.name === 'UnsupportedFormatError' ? 'unsupported' : 'invalid', error };
    }
    if (this.#myFps.some(fp => sameBytes(fp, info.fp))) return { result: 'own-code' };
    if (this.#phase === 'connected' || this.#phase === 'interrupted' || !this.#fp) return { result: 'ignored' };
    return info.type === 'offer' ? this.#onOffer(info, bytes) : this.#onAnswer(info, bytes);
  }

  async #onOffer(info, bytes) {
    if (sameBytes(bytes, this.#answered)) return { result: 'duplicate' };
    if (!shouldAnswer(this.#fp, info.fp)) {
      // They have the smaller fingerprint, so they will answer our offer.
      if (this.#pc?.signalingState !== 'have-local-offer') {
        // What we are showing is out of date: an answer to an offer they no longer show, or an
        // offer we already used. Put up a fresh offer for them to answer.
        this.#resetAttempt();
        await this.#makeOffer();
      } else if (this.#phase === 'offering') {
        this.#setPhase('waiting');
      }
      return { result: 'waiting' };
    }
    this.#closePc();
    this.#role = 'answerer';
    this.#answered = bytes;
    this.#peerFp = info.fp;
    this.#setPhase('starting');
    const pc = this.#pc = this.#newPc();
    pc.addEventListener('datachannel', e => this.#watchChannel(pc, e.channel));
    try {
      await pc.setRemoteDescription({ type: 'offer', sdp: toSDP(info) });
      await pc.setLocalDescription(await pc.createAnswer());
      await waitForGathering(pc);
    } catch (error) {
      if (!this.#closed && pc === this.#pc) {
        this.#resetAttempt();
        await this.#makeOffer();
      }
      return { result: 'error', error };
    }
    if (this.#closed || pc !== this.#pc || !pc.localDescription?.sdp) return { result: 'ignored' };
    this.#publish(encodeSDP(pc.localDescription.sdp, 'answer'), 'answer', pc);
    // Stay in 'answered' until the channel opens: ICE checks start right away on this side, but
    // nothing can connect until the other device has scanned the answer.
    this.#setPhase('answered');
    return { result: 'answered' };
  }

  async #onAnswer(info, bytes) {
    const pc = this.#pc;
    const key = hex(bytes);
    this.#seenAnswers.add(key);
    if (this.#staleAnswers.has(key)) return { result: 'ignored' };
    if (this.#role === 'answerer' || !pc) return { result: 'ignored' };
    if (pc.signalingState !== 'have-local-offer') {
      // We already applied an answer. A different one means the other device has started a new
      // attempt (it reloaded, or answered a newer offer), so the answer we applied is stale.
      // A connection can't take a second answer: put up a fresh offer for them to answer.
      if (this.#role === 'offerer' && !sameBytes(bytes, this.#appliedAnswer)) {
        this.#resetAttempt();
        await this.#makeOffer();
        return { result: 'restarted' };
      }
      return { result: 'ignored' };
    }
    this.#role = 'offerer';
    this.#peerFp = info.fp;
    this.#appliedAnswer = bytes;
    try {
      await pc.setRemoteDescription({ type: 'answer', sdp: toSDP(info) });
    } catch (error) {
      this.#role = null;
      this.#peerFp = null;
      this.#appliedAnswer = null;
      return { result: 'error', error };
    }
    this.#setPhase('connecting');
    clearTimeout(this.#slowTimer);
    this.#slowTimer = setTimeout(() => { if (this.#phase === 'connecting') this.#emit('slow'); }, SLOW_AFTER_MS);
    return { result: 'connecting' };
  }
}
