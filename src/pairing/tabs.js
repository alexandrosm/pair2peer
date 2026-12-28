// Someone may tap the same link twice. Then the second tab asks the others whether one of them is still at it.

const CHANNEL = 'pair2peer.replies';
const WAIT_MS = 2500;

/** Is another tab dealing with `code` already, which a link has brought? */
export function openElsewhere(code, ms = WAIT_MS) {
  if (!globalThis.BroadcastChannel) return Promise.resolve(false);
  const channel = new BroadcastChannel(CHANNEL), question = { offer: [...code] };
  return new Promise(resolve => {
    const done = yes => { clearTimeout(timer); channel.close(); resolve(yes); };
    const timer = setTimeout(done, ms, false);
    channel.onmessage = ({ data }) => { if (data?.yes === JSON.stringify(question)) done(true); };
    channel.postMessage(question);
  });
}

/** Answer the other tabs. `has(code)`: have we answered this one, or are we connected to whoever made it? */
export function answerTabs(has) {
  if (!globalThis.BroadcastChannel) return;
  const channel = new BroadcastChannel(CHANNEL);
  channel.onmessage = ({ data }) => { if (Array.isArray(data?.offer) && has(Uint8Array.from(data.offer))) channel.postMessage({ yes: JSON.stringify(data) }); };
}
