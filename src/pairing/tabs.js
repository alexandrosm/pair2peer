// Someone may tap the same link twice. Then the second tab asks the others whether one of them is still at it.

// Null: this browser has none, or doesn't allow it, as when somebody blocks all cookies.
const channelOf = name => { try { return new BroadcastChannel(`${name}.replies`); } catch { return null; } };
const WAIT_MS = 2500;

/** Is another tab dealing with `code` already, which a link has brought? `name`: of the app in this browser's storage (../storage.js). */
export function openElsewhere(name, code, ms = WAIT_MS) {
  // (Everybody hears the answer, also a tab that is asking the same about itself.)
  const channel = channelOf(name), question = { offer: [...code], from: Math.random() };
  if (!channel) return Promise.resolve(false);
  return new Promise(resolve => {
    const done = yes => { clearTimeout(timer); channel.close(); resolve(yes); };
    const timer = setTimeout(done, ms, false);
    channel.onmessage = ({ data }) => { if (data?.yes === JSON.stringify(question)) done(true); };
    channel.postMessage(question);
  });
}

/** Answer the other tabs. `has(code)`: have we answered this one, or are we connected to whoever made it? Returns a function that ends it. */
export function answerTabs(name, has) {
  const channel = channelOf(name);
  if (!channel) return () => {};
  channel.onmessage = ({ data }) => { if (Array.isArray(data?.offer) && has(Uint8Array.from(data.offer))) channel.postMessage({ yes: JSON.stringify(data) }); };
  return () => channel.close();
}
