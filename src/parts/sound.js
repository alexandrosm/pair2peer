// Sound through Web Audio. Phones make a page wait with that until someone taps it, so whoever handles a tap
// that will lead to sound calls wakeSound() right there.

let context = null;

export function wakeSound() {
  if (!context) {
    context = new (globalThis.AudioContext ?? globalThis.webkitAudioContext)();
    // A call, or another app, silences it on iPhones until someone asks for it again.
    document.addEventListener('visibilitychange', () => { if (!document.hidden) wakeSound(); });
  }
  if (context.state !== 'running') context.resume().catch(() => {});
  return context;
}

let microphone = null;

/** Turns the microphone on, and with it the camera if `video` says which. Resolves to a MediaStream. */
export async function openMicrophone(how, video = false) {
  if (navigator.audioSession) navigator.audioSession.type = 'auto';   // see beHeard()
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { autoGainControl: true, ...how }, ...(video && { video }) });
  [microphone] = stream.getAudioTracks();
  return stream;
}

/** On iPhones: play sound even if the phone is set to silent. While that is asked for, the microphone stays mute. */
export function beHeard(yes = true) {
  if (navigator.audioSession && microphone?.readyState !== 'live') navigator.audioSession.type = yes ? 'playback' : 'auto';
}

/** How loud these samples are, from 0 to 1, in steps that sound alike: 60 dB between the two. */
export function loudness(samples) {
  let sum = 0;
  for (const s of samples) sum += s * s;
  const db = 10 * Math.log10(sum / samples.length + 1e-12);
  return Math.min(1, Math.max(0, 1 + db / 60));
}

const LOOK_MS = 60;
const HOWL_MS = 600;             // no voice holds a note that long without moving
const HOWL_LEVEL = 0.72;         // 17 dB below the most there is

/**
 * Notices the howl of a microphone that hears its own sound from a speaker nearby: loud, and of a single pitch that
 * stays where it is. In simulations it takes 0.9 s after it gets loud, and voices and music don't set it off. Returns
 * a function that wants what getFloatFrequencyData() and loudness() say, every LOOK_MS, and returns whether it howls.
 */
export function howlDetector() {
  let pitch = 0, since = 0;
  return (spectrum, level) => {
    let peak = 1, tone = 0, rest = 0;
    for (let i = 2; i < spectrum.length; i++) if (spectrum[i] > spectrum[peak]) peak = i;
    for (let i = 1; i < spectrum.length; i++) {
      const power = 10 ** (spectrum[i] / 10);
      if (Math.abs(i - peak) <= 3) tone += power; else rest += power;
    }
    if (level < HOWL_LEVEL || tone <= rest) since = 0;
    else if (since && Math.abs(peak - pitch) <= 1) since += LOOK_MS;
    else { since = LOOK_MS; pitch = peak; }
    if (since < HOWL_MS) return false;
    since = 0;
    return true;
  };
}

/**
 * Listens to a MediaStream from another device, without playing it. Chrome passes its sound on to Web Audio only while an
 * element plays it as well, if only a muted one. `onLevel` gets how loud it is now and then, `onHowl` is told when it howls.
 * Returns { source, stop() }.
 */
export function listenTo(stream, { onLevel = () => {}, onHowl = () => {} }) {
  const ctx = wakeSound(), source = ctx.createMediaStreamSource(stream), meter = ctx.createAnalyser();
  meter.smoothingTimeConstant = 0.3;
  source.connect(meter);
  const samples = new Float32Array(meter.fftSize), spectrum = new Float32Array(meter.frequencyBinCount);
  const howls = howlDetector();
  const timer = setInterval(() => {
    meter.getFloatTimeDomainData(samples);
    meter.getFloatFrequencyData(spectrum);
    const level = loudness(samples);
    onLevel(level);
    if (howls(spectrum, level)) onHowl();
  }, LOOK_MS);
  return { source, stop() { clearInterval(timer); source.disconnect(); } };
}

/** Hear a MediaStream that comes from another device. See listenTo(). Returns { volume, stop() }: volume 0 to 1. */
export function playStream(stream, { volume = 1, onLevel, onHowl = () => {} } = {}) {
  const pull = Object.assign(new Audio(), { muted: true, srcObject: stream });
  pull.play().catch(() => {});
  const ctx = wakeSound(), gain = ctx.createGain(), ear = listenTo(stream, { onLevel, onHowl: () => { if (gain.gain.value) onHowl(); } });
  gain.gain.value = volume;
  ear.source.connect(gain).connect(ctx.destination);
  return {
    get volume() { return gain.gain.value; },
    set volume(v) { gain.gain.value = v; },
    stop() {
      ear.stop();
      gain.disconnect();
      pull.srcObject = null;
    },
  };
}

/** Rings like an old phone until stopped, or for 20 seconds. Returns the function that stops it. `onEnd` is told in both cases. */
export function ring(onEnd = () => {}) {
  const ctx = wakeSound(), t0 = ctx.currentTime;
  const bell = ctx.createOscillator(), clapper = ctx.createOscillator(), swing = ctx.createGain(), out = ctx.createGain();
  bell.type = 'triangle';
  bell.frequency.value = 1150;
  clapper.type = 'square';
  clapper.frequency.value = 20;
  swing.gain.value = 170;
  clapper.connect(swing).connect(bell.frequency);
  out.gain.value = 0;
  for (let t = 0; t < 20; t += 2.6) {   // ring ring, pause
    for (const at of [0, 0.6]) {
      out.gain.setValueAtTime(0.6, t0 + t + at);
      out.gain.setValueAtTime(0.6, t0 + t + at + 0.4);
      out.gain.linearRampToValueAtTime(0, t0 + t + at + 0.5);
    }
  }
  bell.connect(out).connect(ctx.destination);
  bell.onended = onEnd;
  for (const node of [bell, clapper]) { node.start(t0); node.stop(t0 + 20); }
  return () => { for (const node of [bell, clapper]) node.stop(); };
}
