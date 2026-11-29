// Keeps recent console output so it can be read on a phone (Debug panel) and copied.

const MAX_ENTRIES = 500;
const entries = [];
const listeners = new Set();
let installed = false;

function format(arg) {
  if (typeof arg === 'string') return arg;
  if (arg instanceof Error) return arg.stack || `${arg.name}: ${arg.message}`;
  if (arg instanceof Uint8Array) return `<${arg.length} bytes>`;
  try { return JSON.stringify(arg); } catch { return String(arg); }
}

function record(level, args) {
  const entry = { time: new Date(), level, text: args.map(format).join(' ') };
  entries.push(entry);
  if (entries.length > MAX_ENTRIES) entries.shift();
  for (const fn of listeners) fn(entry);
}

export function installLogCapture() {
  if (installed) return;
  installed = true;
  for (const level of ['log', 'info', 'warn', 'error']) {
    const original = console[level].bind(console);
    console[level] = (...args) => {
      original(...args);
      record(level, args);
    };
  }
  addEventListener('error', e => record('error', [e.message || 'error', e.filename ? `(${e.filename}:${e.lineno})` : '']));
  addEventListener('unhandledrejection', e => record('error', ['Unhandled rejection:', e.reason]));
}

export const logEntries = () => entries.slice();
export function onLogEntry(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
export function clearLog() { entries.length = 0; }
export const formatEntry = e => `${e.time.toISOString().slice(11, 23)} ${e.level.padEnd(5)} ${e.text}`;
export const logAsText = () => entries.map(formatEntry).join('\n');
