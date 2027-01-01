// The code of a hub on paper: for a wall, or for the hub itself, which may have no screen. It's the one that is always good, unlike those on the screens of whoever is in.

import { renderQR } from '../qr/render.js';
import { el } from './dom.js';

/** Can this page print? Android's own windows, such as the one where a hub's Wi-Fi brings it up, have nothing for that. */
export const canPrint = () => typeof globalThis.print === 'function' && !/; wv\)/.test(navigator.userAgent);

/** Prints it. `name`: what the hub is called. `text`: what goes into the picture. `wifi`: the name of its own Wi-Fi, if that's what the code is for. */
export function printLabel({ name, text, wifi = null }) {
  const canvas = el('canvas');
  renderQR(canvas, text);
  document.querySelector('#label')?.remove();                       // (an iPhone goes on reading it after print() has returned, so it stays until the next one)
  document.body.append(el('div', { id: 'label', ariaHidden: 'true' }, el('h1', { textContent: name }), canvas,
    el('p', { textContent: `Point your phone's camera at this.${wifi ? ` It joins the Wi-Fi “${wifi}”, and the page comes up there by itself.` : ''}` }),
    ...(wifi ? [el('p', { textContent: 'On Android, tap “Sign in to Wi-Fi network”.' })] : [])));
  print();
}
