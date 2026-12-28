// A link that brings a reply opens in a tab of its own, but the code it answers is on screen in another one. So tabs pass
// replies on to each other. And someone may tap the same link twice: then the second tab asks whether the first is still at it.

const CHANNEL = 'pair2peer.replies';
const WAIT_MS = 2500;

// Resolves to whether another tab says yes to `question`, which it repeats in its answer.
function ask(question, ms) {
  if (!globalThis.BroadcastChannel) return Promise.resolve(false);
  const channel = new BroadcastChannel(CHANNEL);
  return new Promise(resolve => {
    const done = yes => { clearTimeout(timer); channel.close(); resolve(yes); };
    const timer = setTimeout(done, ms, false);
    channel.onmessage = ({ data }) => { if (data?.yes === JSON.stringify(question)) done(true); };
    channel.postMessage(question);
  });
}

/** Offer `code`, a reply, to the other tabs. Resolves to whether one of them could use it. */
export const handOver = (code, ms = WAIT_MS) => ask({ reply: [...code] }, ms);
/** Is another tab dealing with `code` already, which a link has brought? */
export const openElsewhere = (code, ms = WAIT_MS) => ask({ offer: [...code] }, ms);

/**
 * Answer the other tabs. `use(code)` resolves to whether a reply was one to our code, `has(code)` says whether we have answered this
 * offer, or are connected to whoever made it.
 */
export function answerTabs({ use, has }) {
  if (!globalThis.BroadcastChannel) return;
  const channel = new BroadcastChannel(CHANNEL);
  channel.onmessage = async ({ data }) => {
    const { reply, offer } = data ?? {};
    const yes = Array.isArray(reply) ? await use(Uint8Array.from(reply)) : Array.isArray(offer) && has(Uint8Array.from(offer));
    if (yes) channel.postMessage({ yes: JSON.stringify(data) });
  };
}
