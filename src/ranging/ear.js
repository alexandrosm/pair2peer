// What the microphone hears, sample by sample, on the same clock as what the speaker is told to play.

import { openMicrophone, wakeSound } from '../parts/sound.js';
import { makeChirp } from './chirp.js';

const KEEP_S = 8;
const BLOCK = 1024;
const LOUD = 0.8;

// On a thread of its own, so that none get lost while the page is busy.
const COLLECT = `registerProcessor('ear', class extends AudioWorkletProcessor {
  block = new Float32Array(${BLOCK});
  have = 0;
  at = 0;
  process([[input]]) {
    if (!input) { this.have = 0; return true; }
    if (!this.have) this.at = currentFrame;
    this.block.set(input, this.have);
    this.have += input.length;
    if (this.have >= ${BLOCK}) { this.port.postMessage({ at: this.at, samples: this.block }); this.have = 0; }
    return true;
  }
});`;

/** The last seconds of a recording. Samples are told apart by their number, counted from when the clock started. */
export class Tape {
  #samples;
  #from = 0;                     // without a gap since this one
  #end = 0;
  #waiting = [];

  constructor(size) { this.#samples = new Float32Array(size); }

  add(at, samples) {
    const size = this.#samples.length;
    if (at !== this.#end) this.#from = at;
    for (let i = 0; i < samples.length; i++) this.#samples[(at + i) % size] = samples[i];
    this.#end = at + samples.length;
    this.#from = Math.max(this.#from, this.#end - size);
    this.#waiting = this.#waiting.filter(wait => !wait());
  }

  /** Resolves to `count` samples from number `from` on, once they are there, or to null if there's a gap in them. */
  read(from, count) {
    return new Promise(resolve => {
      const look = () => {
        if (this.#end < from + count) return false;
        const size = this.#samples.length;
        resolve(from < this.#from ? null : Float32Array.from({ length: count }, (_, i) => this.#samples[(from + i) % size]));
        return true;
      };
      if (!look()) this.#waiting.push(look);
    });
  }

  /** Nothing more will come. */
  end() { this.#end = Infinity; this.#from = Infinity; this.#waiting = this.#waiting.filter(wait => !wait()); }
}

/** Opens the microphone, and leaves what it hears as it is. Call it in a tap. */
export async function openEar() {
  const ctx = wakeSound(), rate = ctx.sampleRate, tape = new Tape(Math.ceil(KEEP_S * rate / BLOCK) * BLOCK);
  const stream = await openMicrophone({ echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 });
  const source = ctx.createMediaStreamSource(stream);
  let node;
  if (ctx.audioWorklet) {
    const url = URL.createObjectURL(new Blob([COLLECT], { type: 'text/javascript' }));
    await ctx.audioWorklet.addModule(url).finally(() => URL.revokeObjectURL(url));
    node = new AudioWorkletNode(ctx, 'ear', { numberOfOutputs: 0, channelCount: 1, channelCountMode: 'explicit' });
    node.port.onmessage = ({ data: { at, samples } }) => tape.add(at, samples);
    source.connect(node);
  } else {                       // Safari up to 14.0
    node = ctx.createScriptProcessor(BLOCK, 1, 1);
    let at = null;
    node.onaudioprocess = ({ inputBuffer, playbackTime }) => {
      const now = Math.round(playbackTime * rate);
      if (at === null || Math.abs(now - at) > BLOCK * 4) at = now;
      tape.add(at, inputBuffer.getChannelData(0).slice());
      at += BLOCK;
    };
    source.connect(node).connect(ctx.destination);
  }
  const chirps = [false, true].map(falling => {
    const samples = makeChirp(rate, falling), buffer = ctx.createBuffer(1, samples.length, rate);
    buffer.getChannelData(0).set(samples);
    return buffer;
  });
  const out = ctx.createGain();
  out.gain.value = LOUD;
  out.connect(ctx.destination);

  return {
    rate,
    get now() { return ctx.currentTime; },
    /** Is anything coming in? Not if the browser has put the sound to sleep. */
    get awake() { return ctx.state === 'running' && stream.active; },
    wait: seconds => new Promise(r => setTimeout(r, seconds * 1000)),
    /** Play a chirp at this time. It takes a while longer until anyone hears it. */
    play(falling, at) {
      const sound = ctx.createBufferSource();
      sound.buffer = chirps[Number(falling)];
      sound.connect(out);
      sound.start(at);
    },
    /** Resolves to what there was to hear from time `from` on, for so many seconds, with `at`, the exact time of the first sample. */
    async hear(from, seconds) {
      const first = Math.round(from * rate), samples = await tape.read(first, Math.round(seconds * rate));
      return samples && { at: first / rate, samples };
    },
    stop() {
      source.disconnect();
      node.disconnect();
      out.disconnect();
      for (const track of stream.getTracks()) track.stop();
      tape.end();
    },
  };
}
