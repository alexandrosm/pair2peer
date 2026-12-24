// Keeps recent console output so it can be read on a phone (Debug panel) and copied. It is stored on
// this device, so that what went wrong is still there after a reload or an update.

const MAX_ENTRIES = 500;
const MAX_TEXT = 2000;         // of one entry
const KEEP_MS = 7 * 864e5;
const KEY = 'pair2peer.log';
const SAVE_MS = 500;
const entries = [];
const listeners = new Set();
let installed = false;

function format(arg) {
  if (typeof arg === 'string') return arg;
  if (arg instanceof Error) return arg.stack || `${arg.name}: ${arg.message}`;
  if (arg instanceof Uint8Array) return `<${arg.length} bytes>`;
  try { return JSON.stringify(arg); } catch { return String(arg); }
}

let saving = null;
function save() {
  clearTimeout(saving);
  saving = null;
  try { localStorage.setItem(KEY, JSON.stringify(entries.map(e => [e.time.getTime(), e.level, e.text]))); } catch { /* full, or not available */ }
}

function restore() {
  try {
    const old = JSON.parse(localStorage.getItem(KEY) ?? '[]').filter(([time]) => Date.now() - time < KEEP_MS)
      .map(([time, level, text]) => ({ time: new Date(time), level: String(level), text: String(text) }));
    entries.push(...old.slice(-MAX_ENTRIES + 1));
    if (old.length) entries.push({ time: new Date(), level: 'info', text: '---------- app opened again ----------' });
  } catch { /* nothing to restore */ }
}

function record(level, args) {
  const entry = { time: new Date(), level, text: args.map(format).join(' ').slice(0, MAX_TEXT) };
  entries.push(entry);
  if (entries.length > MAX_ENTRIES) entries.shift();
  for (const fn of listeners) fn(entry);
  saving ??= setTimeout(save, SAVE_MS);
}

export function installLogCapture() {
  if (installed) return;
  installed = true;
  restore();
  addEventListener('pagehide', save);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') save(); });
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
export function clearLog() { entries.length = 0; save(); }
export const formatEntry = e => `${e.time.toISOString().slice(5, 23).replace('T', ' ')} ${e.level.padEnd(5)} ${e.text}`;
export const logAsText = () => entries.map(formatEntry).join('\n');
