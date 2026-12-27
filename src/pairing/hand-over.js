// A link that brings a reply opens in a tab of its own, but the code it answers is on screen in another one. So tabs pass
// replies on to each other.

const CHANNEL = 'pair2peer.replies';
const WAIT_MS = 2500;

/** Offer `code`, a reply, to the other tabs. Resolves to whether one of them could use it. */
export function handOver(code, ms = WAIT_MS) {
  if (!globalThis.BroadcastChannel) return Promise.resolve(false);
  const channel = new BroadcastChannel(CHANNEL);
  return new Promise(resolve => {
    const done = taken => { clearTimeout(timer); channel.close(); resolve(taken); };
    const timer = setTimeout(done, ms, false);
    channel.onmessage = ({ data }) => { if (data?.taken === true) done(true); };
    channel.postMessage({ reply: [...code] });
  });
}

/** Take replies from other tabs. `use(code)` resolves to whether it was one to our code. */
export function takeReplies(use) {
  if (!globalThis.BroadcastChannel) return;
  const channel = new BroadcastChannel(CHANNEL);
  channel.onmessage = async ({ data }) => {
    if (Array.isArray(data?.reply) && await use(Uint8Array.from(data.reply))) channel.postMessage({ taken: true });
  };
}
