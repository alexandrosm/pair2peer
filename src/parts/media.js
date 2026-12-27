// Live sound and picture between two connected devices.
//
// It goes over a connection of its own, so that the one they talk over is never touched. That one passes on
// what the two need to set it up, and since it's authenticated, so is this one: the descriptions carry the
// fingerprints. Whoever has something to send makes the offer.

// A second. It's the local network, and browsers would stop at a third of that.
const MOST_BITS = { video: 8_000_000, audio: 96_000 };
const NOTE_MS = 4000;

/**
 * How to tell the other side about one of our own addresses. Browsers hide them behind made-up .local names from
 * a page that isn't using the camera, and many networks can't look those up. But from pairing we may know the
 * real ones (`addresses`), and the port is real anyway.
 */
export function plain(ice, addresses) {
  const hidden = /^(\S+ \d+ \S+ \d+) \S+\.local /;
  return hidden.test(ice.candidate) && addresses.length
    ? addresses.map(address => ({ ...ice, candidate: ice.candidate.replace(hidden, `$1 ${address} `) }))
    : [ice];
}

const START_KBITS = 4000;

/**
 * Chrome and Safari begin with a picture for the slowest of lines, 320 pixels wide, and take 16 s to work their way up
 * to what the camera gives. The other side's description can tell them to start with more, and this is where it says so.
 * If the network can't take that, they notice within a second and go down.
 */
export function startSharp(sdp) {
  const start = `x-google-start-bitrate=${START_KBITS}`;
  for (const [, type] of sdp.matchAll(/^a=rtpmap:(\d+) (?:VP8|VP9|AV1|H26[45])\/90000/gm)) {
    const about = new RegExp(`^a=fmtp:${type} .*`, 'm');
    sdp = about.test(sdp) ? sdp.replace(about, `$&;${start}`) : sdp.replace(new RegExp(`^a=rtpmap:${type} .*`, 'm'), `$&\r\na=fmtp:${type} ${start}`);
  }
  return sdp;
}

export class MediaLink {
  #pc;
  #signal;
  #early = [];                 // addresses that came before the description they belong to
  #queue = Promise.resolve();

  /**
   * `signal` sends a message to the other side, whose receive() has to get it. `onStream` gets their
   * MediaStream, `onState` what RTCPeerConnection.connectionState says. `prepare(pc)`: something to do with it first.
   */
  constructor({ signal, iceServers = [], addresses = [], prepare = () => {}, onStream = () => {}, onState = () => {} }) {
    this.#signal = signal;
    const pc = this.#pc = new RTCPeerConnection({ iceServers, bundlePolicy: 'max-bundle' });
    prepare(pc);
    pc.addEventListener('icecandidate', ({ candidate }) => {
      if (candidate?.candidate) for (const ice of plain(candidate.toJSON(), addresses)) signal({ ice });
    });
    pc.addEventListener('track', ({ track, streams }) => onStream(streams[0] ?? new MediaStream([track])));
    const since = performance.now();
    let noting = null;
    pc.addEventListener('connectionstatechange', () => {
      if (pc.connectionState === 'connected' && !noting) {
        console.log(`Sound and picture: connected after ${Math.round(performance.now() - since)} ms`);
        noting = setTimeout(() => this.#note().catch(() => {}), NOTE_MS);
      }
      onState(pc.connectionState);
    });
  }

  /** Send this MediaStream there. */
  send(stream) {
    return this.#inTurn(async pc => {
      for (const track of stream.getTracks()) pc.addTrack(track, stream);
      await pc.setLocalDescription(await pc.createOffer());
      this.#signal({ sdp: { type: 'offer', sdp: pc.localDescription.sdp } });
    });
  }

  /** Send this track instead of the one of its kind, such as that of the other camera. */
  async replace(track) {
    await this.#pc.getSenders().find(s => s.track?.kind === track.kind)?.replaceTrack(track);
  }

  receive({ sdp, ice }) {
    return this.#inTurn(async pc => {
      if (ice) {
        if (pc.remoteDescription) await pc.addIceCandidate(ice).catch(() => {});   // one that doesn't suit us
        else this.#early.push(ice);
        return;
      }
      if (!['offer', 'answer'].includes(sdp?.type) || typeof sdp.sdp !== 'string') return;
      await pc.setRemoteDescription({ type: sdp.type, sdp: sdp.type === 'answer' ? startSharp(sdp.sdp) : sdp.sdp });
      for (const early of this.#early.splice(0)) await pc.addIceCandidate(early).catch(() => {});
      if (sdp.type === 'answer') return this.#allowMore();
      await pc.setLocalDescription(await pc.createAnswer());
      this.#signal({ sdp: { type: 'answer', sdp: pc.localDescription.sdp } });
    });
  }

  close() { this.#pc.close(); }

  // For the log, once it had time to settle: what comes in or goes out, and what holds it back.
  async #note() {
    if (this.#pc.connectionState !== 'connected') return;
    for (const s of (await this.#pc.getStats()).values()) {
      if (!['inbound-rtp', 'outbound-rtp'].includes(s.type)) continue;
      const picture = s.kind === 'video' && `${s.frameWidth}x${s.frameHeight}, ${Math.round(s.framesPerSecond ?? 0)} pictures a second`;
      const lost = s.type === 'inbound-rtp' && `${s.packetsLost} of ${s.packetsLost + s.packetsReceived} packets lost`;
      const limit = s.qualityLimitationReason && `held back by ${s.qualityLimitationReason}`;
      console.log(`${s.type === 'inbound-rtp' ? 'Receiving' : 'Sending'} ${s.kind}:`, [picture, lost, limit].filter(Boolean).join(', '));
    }
  }

  // One thing after another. A connection that gets closed never finishes what it was asked, which is fine:
  // nothing comes after it.
  #inTurn(what) {
    this.#queue = this.#queue.then(() => this.#pc.signalingState !== 'closed' && what(this.#pc)).catch(err => {
      if (this.#pc.signalingState !== 'closed') console.warn('Sound and picture:', err);
    });
    return this.#queue;
  }

  async #allowMore() {
    for (const sender of this.#pc.getSenders()) {
      const wanted = sender.track && sender.getParameters();
      if (!wanted?.encodings?.length) continue;
      wanted.encodings[0].maxBitrate = MOST_BITS[sender.track.kind];
      await sender.setParameters(wanted).catch(() => {});
    }
  }
}

/** A video that starts by itself, since it's mute. Where it can't, such as on an iPhone that saves power, it gets a play button. */
export function makeVideo() {
  const video = Object.assign(document.createElement('video'), { muted: true, autoplay: true, playsInline: true });
  video.addEventListener('loadedmetadata', () => video.play().catch(err => { video.controls = err.name === 'NotAllowedError'; }));
  video.addEventListener('playing', () => { video.controls = false; });
  return video;
}

/** What a video shows right now, as a JPEG. */
export function still(video) {
  const canvas = Object.assign(document.createElement('canvas'), { width: video.videoWidth, height: video.videoHeight });
  canvas.getContext('2d').drawImage(video, 0, 0);
  return new Promise(done => canvas.toBlob(done, 'image/jpeg', 0.92));
}
