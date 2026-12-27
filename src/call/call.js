// A call among the devices of a room. Nobody hosts it: everyone in it sends sound and picture straight to each of the
// others, over a connection of its own for each (../parts/media.js). It goes on whatever is on screen, until someone hangs up.
//
//   call        { on, audio, video, screen }   we are in the call, with our microphone and camera on or off; or not any
//                                              more. `screen`: the picture is of our screen
//   call-no     {}                             not now
//   call-media  { id, sdp | ice }              to set up sound and picture. Whoever sends them has made up the id
//
// Whoever joins tells everyone, and those who are in it tell them. Then each side sends to the other.

import { MediaLink } from '../parts/media.js';

const makeId = () => Array.from(crypto.getRandomValues(new Uint8Array(9)), b => b.toString(36).padStart(2, '0')).join('');
const isId = id => typeof id === 'string' && /^[\w-]{1,40}$/.test(id);
const AGAIN_MS = 1500;           // what doesn't get through is tried again
const MOST_TRIES = 5;

// How much to send to each, in bits a second. Phones have to make a picture for everyone themselves. And a relay counts.
const ENOUGH = [{ up: 1, video: 4_000_000 }, { up: 3, video: 1_500_000, smaller: 1.5 }, { up: Infinity, video: 700_000, smaller: 2 }];
const RELAYED = 900_000;
/** What to send to one of `count` others. `screen`: it's one, so they want to read it. */
export function enoughFor(count, { relayed = false, screen = false } = {}) {
  const { video, smaller = 1 } = ENOUGH.find(e => count <= e.up);
  return { video: relayed ? Math.min(RELAYED, video) : video, audio: 40_000, smaller: screen ? 1 : smaller };
}

// This one, and what it was to replace.
const end = out => { for (; out; out = out.old) out.media.close(); };

/** Events: change: who is in it, or what's to see and hear. */
export class Call extends EventTarget {
  /** 'idle', 'starting' while the browser asks for the camera, or 'in'. */
  state = 'idle';
  audio = true;
  video = false;
  /** Is it our screen that they see? */
  screen = false;
  /** Which camera we use: 'user' or 'environment'. */
  side = 'user';
  /** Our own sound and picture. */
  stream = null;
  /** The others in it: link id -> { id, audio, video, screen, stream }. `stream` is null until it has come. */
  members = new Map();
  /** Since when we've been in it, in performance.now() time. */
  since = 0;
  #o;
  #out = new Map();              // link id -> { id, media, old }. `old`: what this one replaces, once it's connected
  #in = new Map();               // id of theirs -> { from, media }
  #refused = new Set();          // links that said not now

  /**
   * @param {object} o
   * @param {() => object[]} o.links     the devices in the room that know what a call is
   * @param {(msg, link?) => void} o.send  to one of them, or to all
   * @param {(what: { audio: boolean, video: string|null }) => Promise<MediaStream>} o.open  the microphone, or a picture, or
   *   both. `video`: which camera, or 'screen'
   * @param {(link) => object} [o.options]  for the connection to that device, see MediaLink
   * @param {typeof MediaLink} [o.Link]
   */
  constructor({ links, send, open, options = () => ({}), Link = MediaLink }) {
    super();
    this.#o = { links, send, open, options, Link };
  }

  get active() { return this.state === 'in'; }
  /** Those we've asked who said not now. */
  get refused() { return [...this.#refused]; }
  #change() { this.dispatchEvent(new CustomEvent('change')); }
  #tell(link) { this.#o.send({ type: 'call', on: true, audio: this.audio, video: this.video, ...(this.screen && { screen: true }) }, link); }
  #linkOf(id) { return this.#o.links().find(l => l.id === id); }

  /** Right in the tap that wants it. Rejects if the browser doesn't give us the microphone. */
  async join({ video }) {
    if (this.state !== 'idle') return;
    Object.assign(this, { state: 'starting', audio: true, video, screen: false });
    this.#change();
    try {
      const stream = await this.#o.open({ audio: true, video: video ? this.side : null });
      if (this.state !== 'starting') return stream.getTracks().forEach(t => t.stop());   // hung up meanwhile
      this.stream = stream;
    } catch (err) {
      this.state = 'idle';
      this.#change();
      throw err;
    }
    this.#look();
    this.state = 'in';
    this.since = performance.now();
    this.#refused.clear();
    this.#tell();
    for (const id of this.members.keys()) this.#sendTo(id);
    this.#change();
  }

  leave() {
    if (this.state === 'idle') return;
    this.state = 'idle';
    this.#o.send({ type: 'call', on: false });
    for (const id of [...this.#out.keys()]) this.#stop(id);
    for (const id of [...this.#in.keys()]) this.#forget(id);
    for (const track of this.stream?.getTracks() ?? []) track.stop();
    this.stream = null;
    this.#change();
  }

  /** Someone is calling, and it doesn't suit us. */
  refuse() { this.#o.send({ type: 'call-no' }); }

  mute(on = true) {
    this.audio = !on;
    for (const track of this.stream?.getAudioTracks() ?? []) track.enabled = this.audio;
    this.#tell();
    this.#change();
  }

  /** What the others see: this camera, the 'screen', or nothing (null). Then the camera's light goes out, too. */
  async show(what) {
    const { stream } = this, stop = () => { for (const track of stream.getVideoTracks()) { track.stop(); stream.removeTrack(track); } };
    if (!this.active) return;
    // Many phones run only one camera at a time. But who doesn't pick a screen after all goes on as before.
    if (what !== 'screen') stop();
    const fresh = what && await this.#o.open({ audio: false, video: what }).catch(err => { this.#showing(); throw err; });
    if (this.stream !== stream) return fresh?.getTracks().forEach(t => t.stop());
    stop();
    for (const track of fresh?.getVideoTracks() ?? []) stream.addTrack(track);
    this.screen = what === 'screen';
    if (what && !this.screen) this.side = what;
    this.#showing();
  }

  // There's another picture, or none.
  #showing() {
    const { stream } = this;
    if (!this.active) return;
    this.#look();
    for (const out of this.#out.values()) for (let one = out; one; one = one.old) one.media.replace(stream.getVideoTracks()[0] ?? null, 'video').catch(err => console.warn('Call: the picture could not be changed:', err));
    this.#share();
    this.#tell();
    this.#change();
  }

  /** A message from `link`. Returns whether it was one of ours, and 'ringing' if a call begins with it. */
  receive(link, msg) {
    const { type, id } = msg;
    if (type === 'call') return this.#onCall(link, msg);
    if (type === 'call-no') {
      if (this.active) { this.#refused.add(link.id); this.#change(); }
      return true;
    }
    if (type !== 'call-media') return false;
    if (!this.active || !isId(id)) return true;
    const ours = this.#out.get(link.id);
    if (ours?.id === id) ours.media.receive(msg);
    else this.#incoming(link, msg);
    return true;
  }

  /** This device is here, for the first time or again. */
  joined(link) { if (this.active) this.#tell(link); }

  /** There's a better way to it now, so send that way. What it has goes on until the new one is there. */
  moved(link) { if (this.active && this.members.has(link.id)) this.#sendTo(link.id); }

  /** This device is gone. */
  left(link) {
    this.#refused.delete(link.id);
    if (!this.members.delete(link.id)) return;
    this.#stop(link.id);
    for (const [id, { from }] of this.#in) if (from === link.id) this.#forget(id);
    this.#share();
    this.#change();
  }

  // ---------- internals ----------

  #onCall(link, { on, audio, video, screen }) {
    const before = this.members.get(link.id);
    if (on !== true) {
      this.left(link);
      return true;
    }
    const first = !this.members.size && this.state === 'idle';
    this.members.set(link.id, { id: link.id, stream: null, ...before, audio: audio !== false, video: video === true, screen: screen === true });
    this.#refused.delete(link.id);
    if (this.active && !before) {
      this.#tell(link);          // they don't know who else is in it
      this.#sendTo(link.id);
      this.#share();
    }
    this.#change();
    return first ? 'ringing' : true;
  }

  #sendTo(id, tries = 0) {
    const link = this.#linkOf(id), out = { id: makeId(), media: null, old: this.#out.get(id) };
    if (!link || !this.active) return;
    out.media = new this.#o.Link({
      ...this.#o.options(link), most: this.#most(link),
      signal: fields => this.#o.send({ ...fields, type: 'call-media', id: out.id }, link),
      onState: state => {
        if (state === 'connected') {
          tries = 0;
          end(out.old);
          out.old = undefined;
        }
        if (state !== 'failed' || this.#out.get(id) !== out) return;
        console.warn(`Call: nothing gets through to ${link.name}`);
        if (tries < MOST_TRIES) setTimeout(() => { if (this.#out.get(id) === out && this.members.has(id)) this.#sendTo(id, tries + 1); }, AGAIN_MS);
      },
    });
    this.#out.set(id, out);
    out.media.send(this.stream, ['audio', 'video']);
  }

  // The more there are, the less for each.
  #most(link) { return enoughFor(this.members.size, { relayed: !!link?.way?.relayed, screen: this.screen }); }
  #share() {
    for (const [id, { media }] of this.#out) media.limit(this.#most(this.#linkOf(id))).catch(() => {});
  }

  #stop(id) {
    end(this.#out.get(id));
    this.#out.delete(id);
  }

  #incoming(link, msg) {
    let theirs = this.#in.get(msg.id);
    if (!theirs) {
      if (msg.sdp?.type !== 'offer' || !this.members.has(link.id)) return;
      const show = () => {
        const member = this.members.get(link.id);
        if (!member || member.stream === theirs.stream) return;
        member.stream = theirs.stream;
        this.#change();
      };
      theirs = { from: link.id, stream: null, media: new this.#o.Link({
        ...this.#o.options(link),
        signal: fields => this.#o.send({ ...fields, type: 'call-media', id: msg.id }, link),
        onStream: stream => {
          theirs.stream = stream;
          if (!this.members.get(link.id)?.stream) show();
        },
        onState: state => {
          if (state !== 'connected') return;
          show();                // instead of what they sent before
          for (const [id, { from }] of this.#in) if (from === link.id && id !== msg.id) this.#forget(id);
        },
      }) };
      this.#in.set(msg.id, theirs);
    }
    if (theirs.from === link.id) theirs.media.receive(msg);
  }

  #forget(id) {
    this.#in.get(id)?.media.close();
    this.#in.delete(id);
  }

  // Do we have a picture? It may end by itself: another app takes the camera, or someone stops sharing the screen.
  #look() {
    const [track] = this.stream.getVideoTracks();
    this.video = !!track;
    track?.addEventListener('ended', () => { if (this.active && this.stream.getVideoTracks().includes(track)) this.show(null); });
  }
}
