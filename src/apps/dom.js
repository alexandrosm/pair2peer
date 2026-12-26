// Small helpers for building screens.

/** An element with these properties and children; `data-…`, `aria-…` and `role` become attributes. */
export function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (/^(data-|aria-|role$)/.test(key)) node.setAttribute(key, value); else node[key] = value;
  }
  node.append(...children);
  return node;
}

export const button = (text, onClick, props = {}) => el('button', { type: 'button', textContent: text, onclick: onClick, ...props });

/** A button that does something for as long as it's held down, with a finger or a key. */
export function holdButton(text, { start, stop, ...props }) {
  let held = false;
  const down = () => { if (!held) { held = true; node.dataset.held = ''; start(); } };
  const up = () => { if (held) { held = false; delete node.dataset.held; stop(); } };
  const node = button(text, null, { className: 'hold', ...props });
  node.addEventListener('pointerdown', e => { down(); node.setPointerCapture(e.pointerId); });
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture', 'blur']) node.addEventListener(type, up);
  node.addEventListener('keydown', e => { if ([' ', 'Enter'].includes(e.key)) { e.preventDefault(); if (!e.repeat) down(); } });
  node.addEventListener('keyup', up);
  node.addEventListener('contextmenu', e => e.preventDefault());   // what holding does on Android
  return node;
}

/** Copies `text` and says so on the button for a moment. */
export async function copyFrom(node, text) {
  const before = node.dataset.label ??= node.textContent;
  try { await navigator.clipboard.writeText(text); node.textContent = 'Copied'; } catch { node.textContent = 'Not possible'; }
  setTimeout(() => { node.textContent = before; }, 1500);
}
