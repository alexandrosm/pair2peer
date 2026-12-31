// Someone may tap the same link twice. Then the second tab asks the others whether one of them is still at it.

const channelOf = name => new BroadcastChannel(`${name}.replies`);
const WAIT_MS = 2500;

/** Is another tab dealing with `code` already, which a link has brought? `name`: of the app in this browser's storage (../storage.js). */
export function openElsewhere(name, code, ms = WAIT_MS) {
  if (!globalThis.BroadcastChannel) return Promise.resolve(false);
  // (Everybody hears the answer, also a tab that is asking the same about itself.)
  const channel = channelOf(name), question = { offer: [...code], from: Math.random() };
  return new Promise(resolve => {
    const done = yes => { clearTimeout(timer); channel.close(); resolve(yes); };
    const timer = setTimeout(done, ms, false);
    channel.onmessage = ({ data }) => { if (data?.yes === JSON.stringify(question)) done(true); };
    channel.postMessage(question);
  });
}

/** Answer the other tabs. `has(code)`: have we answered this one, or are we connected to whoever made it? Returns a function that ends it. */
export function answerTabs(name, has) {
  if (!globalThis.BroadcastChannel) return () => {};
  const channel = channelOf(name);
  channel.onmessage = ({ data }) => { if (Array.isArray(data?.offer) && has(Uint8Array.from(data.offer))) channel.postMessage({ yes: JSON.stringify(data) }); };
  return () => channel.close();
}
