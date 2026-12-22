// PairingSession: the symmetric QR handshake.
//
// Both devices show an offer and scan each other. When a device scans an offer, the fingerprint
// rule in roles.js decides whether it answers or keeps offering. Whoever scans first, both converge
// on one offerer and one answerer, and an attempt that fails before connecting starts over by itself.
//
// Two codes (the default): the answerer shows an answer code, which the offerer scans.
// One scan each (useDerivedCreds, both offers derived, no ICE servers; experimental, behind the
// app's one-scan flag): each side builds what it needs from the other's offer, the answerer is
// DTLS-passive with HKDF-derived credentials, and nobody shows a second code (protocol 1.1). If
// ICE connects but DTLS doesn't finish within dtlsWatchdogMs, it starts over with two codes.
//
// Opened from a link: start(offer) answers that offer straight away, whatever the fingerprint rule
// says, because the device showing it hasn't seen us and will take any answer.
//
// Remembered devices (knownPeers): an answer with derived credentials says nothing its fingerprint
// doesn't, so a device that remembers the fingerprint can write the answer itself. When something
// connects to our offer before we have scanned anything, we try the remembered devices one by one;
// the right one connects within one check, and DTLS proves who it is. One scan in total.
//
// Events (CustomEvent, details in brackets):
//   code   { bytes, kind }   a new code to display ('offer' or 'answer'); an offer is shown again
//                            with the new address if the device changes networks meanwhile
//   phase  { phase }         starting | offering | waiting | answered | connecting | connected | interrupted | closed
//   open   { channel, pc }   the data channel is open
//   slow   { stage }         still not connected: 'connecting' after the codes were exchanged,
//                            or 'waiting' for the other phone's scan (one scan each)
//   retry  { reason, failures }  an attempt failed before connecting; a new offer is on its way
//   closed { reason }        an established connection ended

import { encodeSDP, decode, parseSDP, toSDP, deriveCreds, withIceCreds, hexToBytes } from '../codec/sdp-codec-v3.js';
import { sameBytes, shouldAnswer } from './roles.js';

const GATHER_TIMEOUT_MS = 2500;
const hex = bytes => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
const SLOW_AFTER_MS = 12000;
const DTLS_WATCHDOG_MS = 5000;
// One-scan: how long after scanning their code to wait before suggesting what to check.
const WAITING_HINT_MS = 15000;
// One-scan offerer: how long to wait to be scanned before starting over with two codes.
const ONE_SCAN_PATIENCE_MS = 60000;
// Remembered devices: how often to look for someone connecting to our offer, how long to try each
// one, how often to go through the list, and how long to leave a newcomer who is pairing with one
// scan each the chance to be scanned first (guessing fixes our DTLS role, which that flow needs).
const KNOCK_POLL_MS = 250;
const GUESS_MS = 150;
const GUESS_ROUNDS = 3;
const NEWCOMER_GRACE_MS = 700;

const iceUp = pc => pc.iceConnectionState === 'connected' || pc.iceConnectionState === 'completed';
const sleep = ms => new Promise(r => setTimeout(r, ms));

/** One certificate per page, so every code this device shows carries the same fingerprint. */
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

export const ONE_SCAN_ANSWER_INFO = 'pair2peer v3 one-scan answer';

/**
 * ICE credentials for a one-scan answer (part of the protocol, see docs/protocol.md):
 *   okm = HKDF-SHA256(ikm = fingerprint bytes from the answerer's code, salt = empty,
 *                     info = "pair2peer v3 one-scan answer", length = 20)
 *   ufrag, pwd = deriveCreds(okm)        4 + 23 base64 characters, as for derived offers
 * They differ from the credentials the answerer's code itself carries, so its previous connection
 * can't answer checks meant for the new one.
 */
export async function oneScanAnswerCreds(fp) {
  const key = await crypto.subtle.importKey('raw', fp, 'HKDF', false, ['deriveBits']);
  const okm = await crypto.subtle.deriveBits(
    { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: new TextEncoder().encode(ONE_SCAN_ANSWER_INFO) },
    key,
    160,
  );
  return deriveCreds(new Uint8Array(okm));
}

/**
 * Applies `desc` as the local description, optionally munging derived ICE credentials (saving 21 B,
 * dropping a typical LAN code from 58 B / QR v4 to 38 B / QR v3) and/or DTLS setup role (`passive`
 * for 1-scan answerers). Falls back transparently to the original unmunged description on rejection.
 */
export async function setLocalWithOptionalDerivedCreds(pc, desc, { useDerived = true, setup = null, creds = null } = {}) {
  if (useDerived && desc?.sdp) {
    try {
      const { fp } = parseSDP(desc.sdp);
      const expected = creds || deriveCreds(fp);
      let sdp = withIceCreds(desc.sdp, expected);
      if (setup) sdp = sdp.replace(/a=setup:\S+/g, `a=setup:${setup}`);
      await pc.setLocalDescription({ type: desc.type, sdp });
      const localSdp = pc.localDescription?.sdp || '';
      const actual = localSdp ? parseSDP(localSdp) : null;
      const setupOk = !setup || new RegExp(`a=setup:${setup}\\b`).test(localSdp);
      if (actual && actual.ufrag === expected.ufrag && actual.pwd === expected.pwd && setupOk) {
        return { derived: true, setupMatched: true };
      }
      return { derived: false, setupMatched: false };
    } catch {
      // Browser refused local SDP munging; fall back to standard unmunged description below.
    }
  }
  await pc.setLocalDescription(desc);
  return { derived: false, setupMatched: false };
}

export class PairingSession extends EventTarget {
  #iceServers;
  #certificate;
  #derivedSupported;   // show derived offers, which offer one scan each
  #canRewrite;         // use derived credentials in answers
  #knownPeers;
  #dtlsWatchdogMs;
  #oneScanPatienceMs;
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
  #dtlsTimer = null;
  #patienceTimer = null;
  #offerPc = null;    // the connection whose offer is on screen, once published
  #offerDerived = false;
  #knockTimer = null;
  #expectedFp = null; // a remembered device whose offer we scanned while keeping ours up
  #oneScan = false;   // the current attempt is a one-scan attempt (no answer code shown)
  #guessedOut = null;       // the offer connection on which every guess has failed
  #forgotUs = new Set();    // hex of remembered devices that turned out not to remember us
  #queue = Promise.resolve();
  #closed = false;

  constructor({
    iceServers = [], certificate = null, useDerivedCreds = true,
    dtlsWatchdogMs = DTLS_WATCHDOG_MS, oneScanPatienceMs = ONE_SCAN_PATIENCE_MS, knownPeers = () => [],
  } = {}) {
    super();
    this.#iceServers = iceServers;
    this.#certificate = certificate;
    // A derived offer tells the other phone we can do one scan each, and one-scan answers need
    // HKDF from crypto.subtle, which exists only in secure contexts. Served over plain http://
    // from a LAN address, show full credentials instead: two codes, but pairing works.
    this.#derivedSupported = useDerivedCreds && !!globalThis.crypto?.subtle;
    this.#canRewrite = useDerivedCreds;
    this.#knownPeers = knownPeers;
    this.#dtlsWatchdogMs = dtlsWatchdogMs;
    this.#oneScanPatienceMs = oneScanPatienceMs;
  }

  get phase() { return this.#phase; }
  get role() { return this.#role; }
  get code() { return this.#code; }
  get fingerprint() { return this.#fp; }
  get peerFingerprint() { return this.#peerFp; }
  get peerConnection() { return this.#pc; }
  get channel() { return this.#channel; }
  get iceServers() { return this.#iceServers; }

  /**
   * Create the first offer, or answer `offer` (code bytes from a link) instead. Resolves once a
   * code has been published, to the result for `offer` if there was one.
   */
  start(offer = null) {
    return this.#enqueue(async () => {
      const outcome = offer ? await this.#answerLink(offer) : null;
      if (outcome?.result !== 'answered' && this.#phase === 'starting' && !this.#code) await this.#makeOffer();
      return outcome;
    });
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
    clearTimeout(this.#dtlsTimer);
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
    clearTimeout(this.#slowTimer);   // re-armed by the caller for the new phase, if at all
    if (phase !== 'waiting') clearTimeout(this.#patienceTimer);
    if (phase === 'connected' || phase === 'closed') clearTimeout(this.#dtlsTimer);
    this.#emit('phase', { phase });
  }

  // 'slow' { stage: 'connecting' }: codes exchanged, still no connection (a network problem).
  // 'slow' { stage: 'waiting' }: one-scan, their code scanned, still not connected. Either they
  // haven't scanned ours, or the network is in the way; we can't tell which.
  #startSlowTimer(stage = 'connecting') {
    clearTimeout(this.#slowTimer);
    const ms = stage === 'waiting' ? WAITING_HINT_MS : SLOW_AFTER_MS;
    this.#slowTimer = setTimeout(() => { if (this.#phase === stage) this.#emit('slow', { stage }); }, ms);
  }

  // One-scan: we have their code but can't show them an answer, so wait for them to scan ours.
  #awaitPeer(pc) {
    // Never step back from a connection that is already open: an answerer that waited for ICE
    // gathering here used to land in 'waiting' while connected, when the offerer had scanned first.
    if (this.#phase === 'connected' || this.#phase === 'interrupted') return;
    this.#oneScan = true;
    this.#setPhase('waiting');
    this.#startSlowTimer('waiting');
    if (this.#role === 'offerer') {
      // Riding out ICE failure (#waitingToBeScanned) has to end somewhere: if the other phone's
      // checks never get through, start over with two codes rather than wait forever.
      clearTimeout(this.#patienceTimer);
      this.#patienceTimer = setTimeout(() => {
        if (pc === this.#pc && this.#waitingToBeScanned()) this.#fail(`not scanned within ${this.#oneScanPatienceMs / 1000} s`);
      }, this.#oneScanPatienceMs);
    }
    const ice = pc.iceConnectionState;
    if (ice === 'connected' || ice === 'completed') this.#onIceConnectionState(pc);
  }

  // If ICE reaches connected/completed (or we're in 'connecting') but DTLS never opens the data
  // channel, trigger a clean retry (which falls back to 2-QR with fresh random ICE credentials).
  #armDtlsWatchdog(pc) {
    clearTimeout(this.#dtlsTimer);
    if (!this.#dtlsWatchdogMs) return;
    this.#dtlsTimer = setTimeout(() => {
      if (pc === this.#pc && !this.#closed && this.#phase !== 'connected' && this.#phase !== 'interrupted') {
        this.#fail('DTLS handshake timed out');
      }
    }, this.#dtlsWatchdogMs);
  }

  #newPc() {
    const config = { iceServers: this.#iceServers };
    if (this.#certificate) config.certificates = [this.#certificate];
    const pc = new RTCPeerConnection(config);
    pc.addEventListener('connectionstatechange', () => this.#onConnectionState(pc));
    pc.addEventListener('iceconnectionstatechange', () => this.#onIceConnectionState(pc));
    pc.addEventListener('icecandidate', e => { if (e.candidate) this.#onLateCandidate(pc); });
    return pc;
  }

  #closePc() {
    clearTimeout(this.#dtlsTimer);
    clearTimeout(this.#patienceTimer);
    clearTimeout(this.#knockTimer);
    this.#oneScan = false;
    const pc = this.#pc;
    this.#pc = null;
    this.#offerPc = null;
    this.#guessedOut = null;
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

  // An address found after our offer went on screen: the phone changed networks (Chrome gathers
  // again when it does), or gathering was slow. Without it the code points at an address that no
  // longer exists, and one scan each has no second code to correct it. Same connection, same
  // credentials, so whoever already scanned or copied the earlier code can still use it.
  #onLateCandidate(pc) {
    if (this.#closed || pc !== this.#pc || pc !== this.#offerPc) return;
    if (this.#phase !== 'offering' && this.#phase !== 'waiting') return;
    const bytes = encodeSDP(pc.localDescription.sdp, 'offer', { derived: this.#offerDerived });
    if (!sameBytes(bytes, this.#code)) this.#publish(bytes, 'offer', pc);
  }

  #shouldUseDerived() {
    // On retry (#failures > 0), fall back to fresh random ICE credentials so stale packets from a
    // prior connection can never tangle with the new attempt.
    return this.#derivedSupported && this.#failures === 0;
  }

  #canSingleScan(peerInfo, localDerived = this.#shouldUseDerived()) {
    return localDerived && peerInfo.derived && !this.#isKnown(peerInfo.fp) && this.#iceServers.length === 0 && this.#failures === 0;
  }

  #isKnown(fp) {
    return !this.#forgotUs.has(hex(fp)) && this.#knownPeers().some(k => sameBytes(k, fp));
  }

  // Nobody's answer has been applied to this offer yet; at most a guess.
  #isOpen(pc) {
    return pc?.signalingState === 'have-local-offer' || pc?.signalingState === 'have-remote-pranswer';
  }

  #watchChannel(pc, dc) {
    dc.addEventListener('open', () => {
      if (pc !== this.#pc || this.#closed) return;
      clearTimeout(this.#dtlsTimer);
      this.#channel = dc;
      this.#role ??= 'offerer';   // a guess can get this far before it is confirmed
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
    else if (state === 'closed') this.#fail('connection closed');
    else if (state === 'failed' && !this.#waitingToBeScanned() && !this.#onlyGuessing(pc)) this.#fail('connection failed');
  }

  // A one-scan offerer applies the answer as soon as it scans, so its ICE checks go unanswered
  // until the other phone scans it too, and the browser declares ICE failed after about 15 s.
  // That failure isn't final: the other phone's checks, once it scans, bring ICE back. So until
  // ICE has connected, keep waiting rather than restarting (which would change our code), for
  // up to ONE_SCAN_PATIENCE_MS.
  #waitingToBeScanned() {
    return this.#oneScan && this.#role === 'offerer' && this.#phase === 'waiting';
  }

  // Wrong guesses make ICE fail after a while. Our offer is still good for a real answer.
  #onlyGuessing(pc) {
    return this.#role === null && pc.signalingState === 'have-remote-pranswer';
  }

  // Someone who has our code is checking our offer connection: the browser lists them as a remote
  // candidate before we have a remote description. (One that doesn't just means no shortcut.)
  #watchForKnock(pc) {
    clearTimeout(this.#knockTimer);
    if (!this.#knownPeers().length) return;
    const look = async () => {
      if (!this.#guessable(pc)) return;
      let knocked = false;
      try {
        for (const s of (await pc.getStats()).values()) if (s.type === 'remote-candidate') knocked = true;
      } catch { return; }
      if (!this.#guessable(pc)) return;
      if (!knocked) { this.#knockTimer = setTimeout(look, KNOCK_POLL_MS); return; }
      const grace = this.#offerDerived && !this.#expectedFp ? NEWCOMER_GRACE_MS : 0;
      this.#knockTimer = setTimeout(() => this.#guess(pc).catch(err => console.warn('Recognising a device failed:', err)), grace);
    };
    this.#knockTimer = setTimeout(look, KNOCK_POLL_MS);
  }

  #guessable(pc) {
    return !this.#closed && pc === this.#pc && this.#role === null && this.#isOpen(pc);
  }

  async #guess(pc) {
    const expected = this.#expectedFp;
    const fps = this.#knownPeers().filter(fp => this.#isKnown(fp)).sort((a, b) => sameBytes(b, expected) - sameBytes(a, expected));
    for (let round = 0; round < GUESS_ROUNDS; round++) {
      for (const fp of fps) {
        const answer = { type: 'answer', ...deriveCreds(fp), fpAlg: 'sha-256', fp, cands: [] };
        // One step at a time through the queue, so a code scanned meanwhile isn't held up.
        await this.#enqueue(async () => {
          if (!this.#guessable(pc)) return;
          this.#peerFp = fp;
          await pc.setRemoteDescription({ type: 'pranswer', sdp: toSDP(answer) });
        });
        for (const until = Date.now() + GUESS_MS; Date.now() < until && !iceUp(pc) && this.#guessable(pc);) await sleep(10);
        const settled = await this.#enqueue(async () => {
          // The channel may have opened already, which sets the role: it is still our guess.
          const ours = pc === this.#pc && pc.signalingState === 'have-remote-pranswer' && sameBytes(this.#peerFp, fp);
          if (this.#closed || !ours) return true;
          if (!iceUp(pc)) return false;
          this.#role = 'offerer';
          await pc.setRemoteDescription({ type: 'answer', sdp: toSDP(answer) });
          if (this.#phase !== 'connected' && this.#phase !== 'interrupted') {
            this.#setPhase('connecting');
            this.#startSlowTimer();
            this.#armDtlsWatchdog(pc);
          }
          return true;
        });
        if (settled) return;
      }
    }
    await this.#enqueue(async () => {
      if (!this.#guessable(pc)) return;
      this.#peerFp = null;
      this.#guessedOut = pc;
      // We scanned a device we remember, and it is connecting, but not the way it would if it
      // remembered us (one side can forget, or reload before saving). It may be waiting for one
      // scan each, so meet it as a new device. That takes a fresh offer.
      if (!this.#expectedFp) return;
      this.#forgotUs.add(hex(this.#expectedFp));
      this.#resetAttempt();
      await this.#makeOffer();
    });
  }

  // Fallback for browsers where iceConnectionState reports failure/interruption before connectionState,
  // and DTLS watchdog trigger when ICE connects while the data channel has not opened yet.
  #onIceConnectionState(pc) {
    if (pc !== this.#pc || this.#closed) return;
    const state = pc.iceConnectionState;
    if (state === 'disconnected' && this.#phase === 'connected') this.#setPhase('interrupted');
    else if ((state === 'connected' || state === 'completed') && this.#phase === 'interrupted') this.#setPhase('connected');
    else if ((state === 'connected' || state === 'completed') && this.#phase === 'waiting' && this.#oneScan && this.#role === 'offerer') {
      // One-scan offerer: our checks can only succeed against the connection the other phone made
      // when it scanned us (its old offer connection has other credentials), so ICE connecting
      // means it has scanned us too. The answerer gets no such signal: our offer connection
      // answers its checks before we have scanned it, so it stays 'waiting' until the channel
      // opens, with no watchdog (ours restarts the attempt if DTLS stalls).
      this.#setPhase('connecting');
      this.#armDtlsWatchdog(pc);
    } else if ((state === 'connected' || state === 'completed') && this.#phase === 'connecting') this.#armDtlsWatchdog(pc);
    else if (state === 'failed' && !this.#waitingToBeScanned() && !this.#onlyGuessing(pc)) this.#fail('ICE connection failed');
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
    this.#expectedFp = null;
  }

  async #makeOffer() {
    if (this.#closed) return;
    // An answer scanned before this offer existed was made for an earlier offer, even if it is
    // still on the other screen for a moment. Remember them all as stale.
    this.#staleAnswers = new Set(this.#seenAnswers);
    this.#setPhase('starting');
    const pc = this.#pc = this.#newPc();
    this.#watchChannel(pc, pc.createDataChannel('pair2peer'));
    let derived = false;
    try {
      const offer = await pc.createOffer();
      const useDerived = this.#shouldUseDerived();
      ({ derived } = await setLocalWithOptionalDerivedCreds(pc, offer, { useDerived }));
      if (useDerived && !derived) this.#derivedSupported = this.#canRewrite = false;
      await waitForGathering(pc);
    } catch (err) {
      if (this.#closed || pc !== this.#pc) return;
      throw err;
    }
    if (this.#closed || pc !== this.#pc || !pc.localDescription?.sdp) return;
    this.#offerPc = pc;
    this.#offerDerived = derived;
    this.#publish(encodeSDP(pc.localDescription.sdp, 'offer', { derived }), 'offer', pc);
    this.#setPhase('offering');
    this.#watchForKnock(pc);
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
    if (sameBytes(bytes, this.#answered) || sameBytes(bytes, this.#appliedAnswer)) return { result: 'duplicate' };
    if (!shouldAnswer(this.#fp, info.fp)) {
      // They have the smaller fingerprint, so they will answer our offer.
      if (this.#guessedOut === this.#pc && this.#isKnown(info.fp)) this.#forgotUs.add(hex(info.fp));   // see #guess
      const single = this.#canSingleScan(info);
      // A one-scan answer needs the DTLS role that an earlier guess has already taken the other way.
      if (!this.#isOpen(this.#pc) || (single && this.#pc.signalingState !== 'have-local-offer')) {
        // What we are showing is out of date: an answer to an offer they no longer show, or an
        // offer we already used. Put up a fresh offer for them to answer.
        this.#resetAttempt();
        await this.#makeOffer();
        return { result: 'waiting' };
      }
      // 1-scan-each fast path: on a LAN with derived ICE credentials, synthesize the answer with
      // a=setup:passive (so this offerer initiates DTLS only after scanning the peer).
      if (single) {
        const pc = this.#pc;
        this.#role = 'offerer';
        this.#peerFp = info.fp;
        this.#appliedAnswer = bytes;
        try {
          const creds = await oneScanAnswerCreds(info.fp);
          await pc.setRemoteDescription({ type: 'answer', sdp: toSDP({ ...info, ...creds, type: 'answer', setup: 'passive' }) });
        } catch (error) {
          this.#role = null;
          this.#peerFp = null;
          this.#appliedAnswer = null;
          return { result: 'error', error };
        }
        this.#awaitPeer(pc);
        return { result: 'waiting' };
      }
      if (this.#isKnown(info.fp)) this.#expectedFp = info.fp;
      if (this.#phase === 'offering') this.#setPhase('waiting');
      return { result: 'waiting' };
    }
    return this.#answer(info, bytes, this.#canSingleScan(info));
  }

  // A code from a link: the device showing it is waiting to scan an answer.
  async #answerLink(bytes) {
    let info;
    try { info = decode(bytes); } catch (error) {
      return { result: error.name === 'UnsupportedFormatError' ? 'unsupported' : 'invalid', error };
    }
    if (info.type !== 'offer') return { result: 'invalid' };
    const mine = this.#certificate?.getFingerprints?.().find(f => f.algorithm === 'sha-256')?.value;
    if (mine && sameBytes(hexToBytes(mine), info.fp)) return { result: 'own-code' };
    return this.#answer(info, bytes, false);
  }

  async #answer(info, bytes, trySingleScan) {
    this.#closePc();
    this.#role = 'answerer';
    this.#answered = bytes;
    this.#peerFp = info.fp;
    this.#setPhase('starting');
    const pc = this.#pc = this.#newPc();
    pc.addEventListener('datachannel', e => this.#watchChannel(pc, e.channel));
    let derived = false;
    let setupMatched = false;
    try {
      await pc.setRemoteDescription({ type: 'offer', sdp: toSDP(info) });
      const answer = await pc.createAnswer();
      const useDerived = this.#canRewrite && this.#failures === 0;
      ({ derived, setupMatched } = await setLocalWithOptionalDerivedCreds(pc, answer, {
        useDerived,
        setup: trySingleScan ? 'passive' : null,
        creds: trySingleScan ? await oneScanAnswerCreds(this.#fp) : null,
      }));
      if (useDerived && !derived) this.#derivedSupported = this.#canRewrite = false;
      // Only an answer we show needs every candidate in it. A one-scan answer is never shown, and
      // waiting here could outlast the connection itself (see #awaitPeer).
      if (!(trySingleScan && derived && setupMatched)) await waitForGathering(pc);
    } catch (error) {
      if (!this.#closed && pc === this.#pc) {
        this.#resetAttempt();
        await this.#makeOffer();
      }
      return { result: 'error', error };
    }
    if (this.#closed || pc !== this.#pc || !pc.localDescription?.sdp) return { result: 'ignored' };
    // In 1-scan-each mode, keep our initial QR on screen and show 'waiting' (not 'connecting')
    // because the other phone may not have scanned us yet.
    if (trySingleScan && derived && setupMatched) {
      this.#awaitPeer(pc);
      return { result: 'waiting' };
    }
    this.#publish(encodeSDP(pc.localDescription.sdp, 'answer', { derived }), 'answer', pc);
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
    if (!this.#isOpen(pc)) {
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
    this.#startSlowTimer();
    if (pc.iceConnectionState === 'connected' || pc.iceConnectionState === 'completed') this.#armDtlsWatchdog(pc);
    return { result: 'connecting' };
  }
}
