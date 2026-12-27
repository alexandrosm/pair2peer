// Measures how far apart devices are, over and over, for as long as at least two of them take part. All that do can hear
// each other, so in every round each chirps once, in turns, and all hear all: that gives the distances between any two.
//
//   range        { on, lag }      we take part from now on, or not any more. `lag`: how long after telling our speaker to
//                                 play something our microphone hears it
//   range-go     { no, who, lead } a round starts now: these devices chirp in this order, the first one in `lead` seconds
//   range-heard  { no, gaps }     what we heard: seconds from our chirp to that of each other device, by id
//
// The one with the smallest id says when a round starts. Nothing depends on how long that takes to arrive: it only has to
// be good enough for everyone to know whose chirp is whose.

import { CHIRP_S, distanceFrom, findChirp } from './chirp.js';

const SLOT_S = 0.24;             // for each chirp, with what is left of the last one's echo
const EARLY_S = 0.08;            // it should come this long after the start of its slot
const LATE_S = 0.8;              // when to stop waiting for what the others heard
const PAUSE_S = 0.05;
const FIRST_S = 0.7;             // how long to listen for ourselves the first time
const KEEP = 5;                  // measurements to go by
const AGREE = 0.3;               // metres. Those that agree do so within a few centimetres, but someone may be walking
const OLD_S = 6;
const MOST = 40;                 // metres. Nobody hears it that far
const DEAF = 3;                  // rounds in a row without hearing ourselves
const PLACES = 1000;

const pair = (a, b) => [a, b].sort().join(' ');
const median = list => [...list].sort((a, b) => a - b)[list.length >> 1];

/**
 * What these measurements, the newest one last, say, or null if it takes another one to tell. When a phone has too much to
 * do, some sound is lost, and then one is off by anything up to many metres. So at least two have to agree, unless
 * someone is walking so fast that no two can.
 */
export function agreed(values) {
  let best = [];
  for (const v of [...values].reverse()) {
    const near = values.filter(x => Math.abs(x - v) < AGREE);
    if (near.length > best.length) best = near;
  }
  return best.length > 1 ? median(best) : values.length > 2 ? median(values.slice(-3)) : null;
}

/** Events: change: there are new distances, others take part, or `deaf` has changed. chirp { id, seconds }: one is about to. */
export class Ranger extends EventTarget {
  /** Ids of the others who take part. */
  peers = new Set();
  /** 'starting' until we have heard ourselves once, then 'on', and 'off' in the end. */
  state = 'starting';
  /** We don't hear our own chirps. */
  deaf = false;
  #me;
  #ear;
  #send;
  #lag = null;
  #lags = new Map();
  #known = new Map();            // pair -> { values, at, zero }
  #rounds = new Map();           // no -> { who, heard: Map id -> gaps, done }
  #no = 0;
  #missed = 0;
  #leading = false;

  /** `ear`: see ear.js. `send(msg, id)`: to all others, or to one. */
  constructor({ me, ear, send }) {
    super();
    this.#me = me;
    this.#ear = ear;
    this.#send = send;
  }

  /** Find out how long we take, then join in. */
  async start() {
    const { rate } = this.#ear;
    for (let tries = 1; this.state === 'starting'; tries++) {
      // Two chirps, as far apart as nobody else would play them: it may be someone else that we hear.
      const at = this.#ear.now + 0.1, gap = 0.1 + Math.random() * 0.2;
      this.#ear.play(false, at);
      this.#ear.play(true, at + gap);
      const record = await this.#ear.hear(at, FIRST_S + gap), [found, second] = [false, true].map(falling => record && findChirp(record.samples, rate, falling));
      if (this.state !== 'starting') return;
      const heard = found && second && Math.abs((second.at - found.at) / rate - gap) < 0.002;
      this.deaf = !heard && tries > 2;   // sound may take a moment to start
      if (heard) {
        this.#lag = record.at + found.at / rate - at;
        this.state = 'on';
        this.#announce();
      }
      this.#change();
    }
    this.#lead();
  }

  stop() {
    if (this.state === 'off') return;
    this.state = 'off';
    this.#send({ type: 'range', on: false });
    this.#ear.stop();
  }

  /** The distance in metres, or null if there is none that isn't too old. */
  between(a, b) {
    const known = this.#known.get(pair(a, b)), far = known && this.#ear.now - known.at < OLD_S ? agreed(known.values) : null;
    return far === null ? null : Math.max(0, far - known.zero);
  }

  /** All there are, as { a, b, far }. */
  get all() { return [...this.#known.keys()].flatMap(key => { const [a, b] = key.split(' '), far = this.between(a, b); return far === null ? [] : [{ a, b, far }]; }); }

  /** These two are touching now, so what we measure is 0. */
  zero(a, b) {
    const known = this.#known.get(pair(a, b)), far = agreed(known?.values ?? []);
    if (far === null) return;
    known.zero = far;
    this.#send({ type: 'range', on: true, lag: this.#lag, zero: { who: [a, b], at: known.zero } });
    this.#change();
  }

  /** A message of ours from the device `from`. */
  receive(from, msg) {
    if (this.state === 'off') return;
    if (msg.type === 'range') this.#onPeer(from, msg);
    else if (msg.type === 'range-go') this.#onGo(from, msg);
    else if (msg.type === 'range-heard') this.#onHeard(from, msg);
  }

  /** This device is gone. */
  drop(id) {
    if (!this.peers.delete(id)) return;
    this.#change();
    this.#lead();                // it may be up to us now
  }

  // ---------- internals ----------

  #announce(to) { this.#send({ type: 'range', on: true, lag: this.#lag }, to); }
  #change() { this.dispatchEvent(new CustomEvent('change')); }

  #onPeer(from, { on, lag, zero }) {
    if (on !== true) return this.drop(from);
    this.#lags.set(from, Number.isFinite(lag) ? Math.min(1, Math.max(0, lag)) : 0.2);
    if (Array.isArray(zero?.who) && zero.who.includes(from) && Number.isFinite(zero.at)) {
      const known = this.#known.get(pair(...zero.who.slice(0, 2).map(String)));
      if (known) known.zero = Math.min(1, Math.max(-1, zero.at));
    }
    const isNew = !this.peers.has(from);
    this.peers.add(from);
    if (isNew && this.state === 'on') this.#announce(from);
    if (isNew) this.#change();
    this.#lead();
  }

  // If it's up to us, start one round after the other.
  async #lead() {
    if (this.#leading) return;
    this.#leading = true;
    while (this.state === 'on' && this.peers.size && [...this.peers].every(id => id > this.#me)) {
      const who = [this.#me, ...this.peers].sort(), no = ++this.#no;
      const lead = 0.06 + Math.max(0, this.#lag, ...who.map(id => this.#lags.get(id) ?? 0)) - EARLY_S;
      this.#send({ type: 'range-go', no, who, lead });
      const round = this.#round(no, who);
      this.#listen(no, who, lead);
      await Promise.race([round.done, this.#ear.wait(lead + who.length * SLOT_S + CHIRP_S + LATE_S)]);
      await this.#ear.wait(PAUSE_S);
    }
    this.#leading = false;
  }

  #round(no, who) {
    let round = this.#rounds.get(no);
    if (!round) {
      let done;
      round = { who, heard: new Map(), done: new Promise(r => { done = r; }) };
      round.finish = done;
      this.#rounds.set(no, round);
      for (const old of this.#rounds.keys()) if (old < no - 5) this.#rounds.delete(old);
    }
    return round;
  }

  #onGo(from, { no, who, lead }) {
    if (this.state !== 'on' || !Number.isInteger(no) || !Array.isArray(who) || who.length > 8 || who[0] !== from || !who.includes(this.#me) || !(lead >= 0 && lead < 2)) return;
    this.#no = Math.max(this.#no, no);
    this.#round(no, who.map(String));
    this.#listen(no, who, lead).catch(err => console.warn('Measuring failed:', err));
  }

  // Chirp when it's our turn, and find everyone's chirps in what we hear.
  async #listen(no, who, lead) {
    const ear = this.#ear, start = ear.now + lead, mine = who.indexOf(this.#me), falling = i => i % 2 === 1;
    const told = start + mine * SLOT_S + EARLY_S - this.#lag;
    ear.play(falling(mine), Math.max(ear.now, told));
    who.forEach((id, i) => this.dispatchEvent(new CustomEvent('chirp', { detail: { id, seconds: lead + i * SLOT_S + EARLY_S } })));
    const heard = [];
    for (let i = 0; i < who.length; i++) {
      const record = await ear.hear(start + i * SLOT_S, SLOT_S + CHIRP_S);
      const found = record && findChirp(record.samples, ear.rate, falling(i));
      heard.push(found ? record.at + found.at / ear.rate : null);
    }
    if (this.state !== 'on') return;
    const ours = heard[mine];
    this.#missed = ours === null ? this.#missed + 1 : 0;
    if (this.deaf !== this.#missed >= DEAF) { this.deaf = !this.deaf; this.#change(); }
    if (ours === null) return;
    this.#lag += (Math.min(1, Math.max(0, ours - told)) - this.#lag) * 0.5;
    const gaps = Object.fromEntries(who.flatMap((id, i) => (i === mine || heard[i] === null ? [] : [[id, Math.round((heard[i] - ours) * 1e7) / 1e7]])));
    this.#send({ type: 'range-heard', no, gaps });
    this.#onHeard(this.#me, { no, gaps });
  }

  #onHeard(from, { no, gaps }) {
    const round = this.#rounds.get(no);
    if (!round || !round.who.includes(from) || round.heard.has(from) || !gaps || typeof gaps !== 'object') return;
    round.heard.set(from, gaps);
    let news = false;
    for (const [id, theirs] of round.heard) {
      const [ours, back] = [gaps[id], theirs[from]];
      if (id === from || !Number.isFinite(ours) || !Number.isFinite(back)) continue;
      const far = distanceFrom(ours, back);
      if (far < -0.5 || far > MOST) continue;      // somebody took one for another
      const key = pair(id, from), known = this.#known.get(key) ?? { values: [], at: 0, zero: 0 };
      if (this.#ear.now - known.at > OLD_S) known.values = [];
      known.values = [...known.values, far].slice(-KEEP);
      known.at = this.#ear.now;
      this.#known.set(key, known);
      news = true;
    }
    if (this.#known.size > PLACES) this.#known.clear();
    if (round.heard.size === round.who.length) round.finish();
    if (news) this.#change();
  }
}
