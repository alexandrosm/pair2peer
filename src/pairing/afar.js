// How two devices connect when whoever has scanned a code can't call the one that showed it, or has got only a link. They
// write to each other (../net/mail.js), since both know the password in the code: where each can be reached, also as seen
// from the internet, and through a relay if nothing else works. Then both browsers try all of that at once and take the
// best way there is. On the same Wi-Fi that's a direct one after all.
//
// Whoever made the code is the host, those who have it are guests. They write { type, from, to, … }:
//
//   guest   hi { code }             I've read your code. `code`: our reply to it, if there is one. That spares the second scan
//   host    ok { now, cert }        I'm here, and I have that. `now`: there's no direct way with that code any more, so go on. `cert`: my
//                                   certificate, since the code may say no more than its SHA-1
//           here                    I'm here (again), if anybody has been waiting
//   guest   sdp { no, sdp },        let's connect: the description and the addresses of a connection. `no`: which try it is
//           ice { no, ice }
//   host    the same two            likewise
//           wait                    someone else was quicker, and it's your turn in a moment: then I'm `here` again
//           gone                    someone else has used this code, or it isn't good any more
//
// The guest knows the host by its fingerprint, which is in the code. The host knows only that the guest has read the code. It may have several
// guests, and it's the host who decides which connection it is: it gives its word on that one (meet.js).

import { decode, parseSDP } from '../codec/sdp-codec-v3.js';
import { textToCode } from '../codec/text.js';
import { isThis, sameBytes } from './bytes.js';
import { getWord, giveWord } from './meet.js';
import { newSocket } from './ports.js';

const HI_MS = [1500, 3000, 6000, 12000, 25000, 50000];   // when to say hi again while nobody answers. The last one again and again
const NOT_SO_FAST_MS = 300;      // don't answer the same one more often than that
const TOGETHER_MS = 80;          // addresses found within that time go into one letter
const NO_ANSWER_MS = 4000;       // when to send our description again, and after as long once more to give up on them
const TRY_MS = 20000;            // how long a try may take
const TRIES = 2;                 // until we say that it doesn't work
const MOST = 3;                  // guests to connect to at the same time: only one of them can stay
const NO_ROOM_MS = 1000;         // when to try again if the browser has no connection left for it (room.js)

const TURNED_AWAY = 'they took someone else';

const sleep = ms => new Promise(r => setTimeout(r, ms));

/** One try. `say(letter)` gets to the other one, and take() has what comes from there. */
class Try {
  #say; #trusts; #onOver; #told = false; #found = []; #sending = null; #waiting = []; #timers = []; #over = false;
  answered = false;              // have they said anything?

  /** `waits`: it's up to the other one whether this is the one. `open(config)`: makes a connection. */
  constructor({ no, config, say, trusts = () => true, waits = false, open = newSocket, onOpen, onOver }) {
    this.no = no;
    this.#say = say;
    this.#trusts = trusts;
    this.#onOver = onOver;
    this.socket = open(config);
    const { pc, channel } = this.socket;
    pc.addEventListener('icecandidate', ({ candidate }) => { if (this.#told && / udp /i.test(candidate?.candidate)) this.#tell(candidate); });
    const look = () => { if (pc.iceConnectionState === 'failed' || pc.connectionState === 'failed') this.close('nothing gets through'); };
    for (const type of ['iceconnectionstatechange', 'connectionstatechange']) pc.addEventListener(type, look);
    channel.addEventListener('open', async () => {
      if (waits && !await getWord(this.socket)) return this.close(TURNED_AWAY);
      if (this.#over) return;
      this.#end();
      onOpen(this.socket);
    });
    this.#later(() => this.close('it took too long'), TRY_MS);
  }

  /** The guest begins. */
  async call() {
    const { pc } = this.socket;
    await pc.setLocalDescription(await pc.createOffer());
    await this.#describe();
    this.#later(() => { if (!this.answered) this.#repeat(); }, NO_ANSWER_MS);
    this.#later(() => { if (!this.answered) this.close('they are gone'); }, 2 * NO_ANSWER_MS);
  }

  async take({ sdp, ice }) {
    const { pc } = this.socket;
    try {
      if (typeof sdp === 'string') {
        const offered = pc.signalingState === 'stable' && !pc.remoteDescription;
        if (!offered && pc.signalingState !== 'have-local-offer') return void (this.#told && this.#repeat());    // they haven't got our answer
        if (!this.#trusts(parseSDP(sdp))) return console.warn('Someone else has answered');
        this.answered = true;
        await pc.setRemoteDescription({ type: offered ? 'offer' : 'answer', sdp });
        if (offered) {
          await pc.setLocalDescription(await pc.createAnswer());
          this.#describe();
        }
        for (const candidate of this.#waiting.splice(0)) this.#add(candidate);
      }
      if (Array.isArray(ice)) for (const candidate of ice.slice(0, 40)) pc.remoteDescription ? this.#add(candidate) : this.#waiting.push(candidate);
    } catch (err) {
      if (!this.#over) this.close(err.message);
    }
  }

  close(why = null) {
    if (this.#over) return;
    this.#end();
    this.socket.pc.close();
    if (why) this.#onOver(why);
  }

  #end() {
    this.#over = true;
    for (const timer of [...this.#timers, this.#sending]) clearTimeout(timer);
  }
  #later(fn, ms) { this.#timers.push(setTimeout(fn, ms)); }
  #add(candidate) { this.socket.pc.addIceCandidate(candidate).catch(() => {}); }

  // What we know by now goes along, and the rest as it's found.
  async #describe() {
    await sleep(TOGETHER_MS);
    if (this.#over) return;
    this.#told = true;
    this.#repeat();
  }
  #repeat() {
    // Without TCP: these are only placeholders.
    this.#say({ type: 'sdp', no: this.no, sdp: this.socket.pc.localDescription.sdp.replace(/^a=candidate:\S+ \d+ tcp .*\r\n/gim, '') });
  }
  #tell({ candidate, sdpMid, sdpMLineIndex }) {
    this.#found.push({ candidate, sdpMid, sdpMLineIndex });
    this.#sending ??= setTimeout(() => {
      this.#sending = null;
      this.#say({ type: 'ice', no: this.no, ice: this.#found.splice(0) });
    }, TOGETHER_MS);
  }
}

const tryIt = options => {
  try { return new Try(options); } catch (err) { console.warn('No connection yet:', err.message); return null; }
};

/** Waits for guests. */
export class Host {
  #box; #config; #card; #admits; #on; #open; #closed = false;
  #guests = new Map();           // who has said hi -> { at: when that was, fp: who it is, if their code tells }
  #tries = new Map();            // guest -> the one going on

  /**
   * `secret`: the password in the code. `card`: resolves to our certificate to show, in base64, or null. `servers()`: ICE servers. `admits(fp)`: may this one come in? If null, it doesn't even get an answer.
   * `open(config)`: makes a connection, where that isn't a browser's (hub/front.mjs).
   * `on`: hi(code), the reply of whoever has scanned ours, or null, returns whether that may lead to a direct connection, or resolves to that; trying();
   * open(socket, fp), returns whether it's the one; over(why): that one didn't work.
   */
  constructor({ mail, secret, certificate, card = null, servers, admits = () => true, open, on }) {
    this.#config = () => ({ iceServers: servers(), ...(certificate && { certificates: [certificate] }) });
    this.#card = card;
    this.#admits = admits;
    this.#open = open;
    this.#on = on;
    this.#box = mail.open(secret, { greeting: () => ({ type: 'here' }), onLetter: letter => this.#read(letter) });
  }

  async #ok(to, now) {
    const cert = await this.#card;
    if (!this.#closed) this.#box.send({ type: 'ok', to, ...(now && { now }), ...(cert && { cert }) });
  }

  /** Is someone connecting this way? */
  get busy() { return this.#tries.size > 0; }

  async #read({ type, from, ...letter }) {
    if (type === 'hi') {
      const now = performance.now();
      let code = null, fp = null;
      try { code = textToCode(letter.code); ({ fp } = decode(code)); } catch { /* it has none, or not a good one */ }
      const before = this.#guests.get(from)?.at ?? -Infinity;
      this.#guests.set(from, { at: now, fp });
      const maybe = await this.#on.hi(fp && code);
      if (now - before > NOT_SO_FAST_MS && !this.#closed) this.#ok(from, !maybe);
      return;
    }
    const known = this.#tries.get(from);
    if (known && known.no === letter.no) return void known.take(letter);
    if (type !== 'sdp' || !Number.isInteger(letter.no)) return;
    let theirs;
    try { theirs = parseSDP(letter.sdp); } catch { return; }
    const may = theirs.fpAlg === 'sha-256' ? this.#admits(theirs.fp) : null;
    if (!may) return void (may === false && this.#box.send({ type: 'gone', to: from }));
    known?.close();
    this.#tries.delete(from);
    if (this.#tries.size >= MOST) return;
    const attempt = tryIt({
      no: letter.no, config: this.#config(), say: l => this.#box.send({ ...l, to: from }), open: this.#open,
      onOpen: socket => {
        this.#tries.delete(from);
        this.#guests.delete(from);
        if (this.#on.open(socket, theirs.fp)) giveWord(socket.channel); else socket.pc.close();
      },
      onOver: why => { if (this.#tries.get(from) === attempt) this.#tries.delete(from); this.#on.over(why); },
    });
    if (!attempt) return;                    // they say it again if nothing comes
    this.#tries.set(from, attempt);
    this.#on.trying();
    attempt.take(letter);
  }

  /** `type`: what to tell those who are still waiting, 'wait' or 'gone'. Not this one, `but` ({ fp, sha1 }): that one has got in. */
  async close(type = null, but = null) {
    this.#closed = true;
    for (const attempt of this.#tries.values()) attempt.close();
    this.#tries.clear();
    if (type) await Promise.all([...this.#guests].filter(([, { fp }]) => !isThis(fp, but)).map(([to]) => this.#box.send({ type, to })));
    this.#box.close();
  }
}

/** Calls on a host. */
export class Guest {
  #box; #config; #who; #identify; #tries; #on;
  #host = null; #ready = false; #hailing = false; #code = null; #again = null; #times = 0; #hailedAt = -Infinity;
  #going = false; #try = null; #no = 0; #failures = 0; #closed = false;

  /**
   * `secret`: the password in the code. `who`: the host by its certificate, as { fp, sha1 }, or null if the code doesn't say enough. Then the host
   * shows it, and `identify(certificate)` resolves to who that is, or to null if the code is about another one. `on`: heard(now): the host is there. open(socket). gone(): someone
   * else has used the code. silent(): the host was there, but isn't any more; we keep saying hi. lost(why): it doesn't work, neither directly nor
   * over the internet, in so many `tries`.
   */
  constructor({ mail, secret, who, identify = async () => null, certificate, servers, tries = TRIES, on }) {
    this.#config = () => ({ iceServers: servers(), ...(certificate && { certificates: [certificate] }) });
    this.#who = who;
    this.#identify = identify;
    this.#tries = tries;
    this.#on = on;
    this.#box = mail.open(secret, { greeting: () => (this.#hailing ? { type: 'hi', ...(this.#code && { code: this.#code }) } : null), onLetter: letter => this.#read(letter) });
  }

  /** Who the host is, as soon as we know. */
  get who() { return this.#who; }

  /** Let the host know that we're here, until it answers. `code`: our reply to its code, as text. */
  hail(code = null) {
    if (this.#closed) return;
    this.#code = code;
    this.#ready = this.#hailing = true;
    this.#host = null;
    this.#times = 0;
    this.#hail();
  }
  #hail() {
    clearTimeout(this.#again);
    if (this.#closed || !this.#hailing) return;
    this.#hailedAt = performance.now();
    this.#box.greet();
    this.#again = setTimeout(() => this.#hail(), HI_MS[Math.min(this.#times++, HI_MS.length - 1)]);
  }

  /** Connect to it now, or once it's there. */
  go() {
    this.#going = true;
    if (this.#closed || !this.#host || this.#try) return;
    const host = this.#host;
    const attempt = this.#try = tryIt({
      no: ++this.#no, config: this.#config(), say: l => this.#box.send({ ...l, to: host }),
      trusts: ({ fpAlg, fp }) => fpAlg === 'sha-256' && sameBytes(fp, this.#who.fp), waits: true,
      onOpen: socket => { this.#try = null; this.#on.open(socket); },
      onOver: why => {
        this.#try = null;
        console.log(`Not connected: ${why}`);
        if (this.#closed) return;
        if (why === TURNED_AWAY) return this.hail(this.#code);       // it will be our turn
        if (!attempt.answered) {                                     // they've closed the app, perhaps. Wait for them
          this.hail(this.#code);
          return this.#on.silent();
        }
        if (++this.#failures % this.#tries) this.go();
        else this.#on.lost(why);
      },
    });
    if (attempt) attempt.call().catch(err => attempt.close(err.message));
    else this.#again = setTimeout(() => this.go(), NO_ROOM_MS);
  }

  #read({ type, from, ...letter }) {
    if (type === 'ok') {
      if (this.#try) return;               // from another tab there, say
      if (!this.#who) return void this.#look(letter.cert).then(known => known && this.#read({ type, from, ...letter }));
      this.#host = from;
      this.#hailing = false;
      clearTimeout(this.#again);
      this.#on.heard(letter.now === true);
      if (this.#going) this.go();
    } else if (type === 'here') {
      // It wasn't there before, or has started over. (Some servers also tell us what was said before we came.)
      if (!this.#ready || from === this.#host || this.#try?.answered || performance.now() - this.#hailedAt < NOT_SO_FAST_MS) return;
      this.#try?.close();
      this.#try = null;
      this.hail(this.#code);
    } else if (type === 'wait' && from === this.#host) {
      this.#try?.close();
      this.#try = null;
      this.hail(this.#code);
    } else if (type === 'gone') {
      if (!this.#host || from === this.#host) this.#on.gone();
    } else if (from === this.#host && this.#try?.no === letter.no) this.#try.take(letter);
  }

  async #look(cert) {
    try { this.#who ??= await this.#identify(Uint8Array.from(atob(cert), c => c.charCodeAt(0))); } catch { /* it shows none */ }
    if (!this.#who) console.warn('Someone else has answered');
    return !!this.#who && !this.#closed;
  }

  close() {
    this.#closed = true;
    clearTimeout(this.#again);
    this.#try?.close();
    this.#box.close();
  }
}
