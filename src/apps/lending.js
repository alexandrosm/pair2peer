// What the phone shows that lends something: the question whether to, and as long as it goes on, what is in use and a
// way to stop it.

import { PARTS, wordFor } from '../parts/catalogue.js';
import { button, el } from './dom.js';
import { icon } from './icons.js';

const TOO_SOON_MS = 600;         // the question may come up right under a finger that was after something else

/** `bar` and `sheet`: elements in index.html. `here`: what others call this device. */
export function mountLending({ bar, sheet, here }) {
  const $ = name => sheet.querySelector(`#${name}`);
  const word = wordFor(here);
  const mine = text => text.replaceAll('this phone', `this ${word}`);
  const thing = part => mine(`this phone's ${PARTS[part].thing}`);
  const rows = new Map();        // use -> its row, so that a picture that's running stays where it is

  return {
    /** Asks whoever holds this phone. See Uses in ../parts/uses.js. */
    confirm({ link, part, start, signal }) {
      return new Promise(resolve => {
        const yes = $('lend-yes'), no = $('lend-no');
        $('lend-icon').replaceChildren(icon(part, 32));
        $('lend-title').textContent = `Let the ${link.name} use ${thing(part)}?`;
        $('lend-means').textContent = mine(PARTS[part].means);
        yes.disabled = true;
        const timer = setTimeout(() => { yes.disabled = false; }, TOO_SOON_MS);
        const answer = allowed => {
          clearTimeout(timer);
          signal.removeEventListener('abort', refuse);   // it's also how a use ends later on
          sheet.onclose = null;
          sheet.close();
          resolve(allowed);
        };
        const refuse = () => answer(false);
        yes.onclick = () => { start(); answer(true); };
        no.onclick = refuse;
        // Esc, or Back. If the sheet is open, this is about the question before: the browser tells late.
        sheet.onclose = () => { if (!sheet.open) refuse(); };
        signal.addEventListener('abort', refuse);
        sheet.showModal();
        if (navigator.userActivation?.hasBeenActive) navigator.vibrate?.(60);
      });
    },

    /** These are in use. */
    show(lent) {
      for (const [use, row] of rows) if (!lent.includes(use)) { row.remove(); rows.delete(use); }
      for (const use of lent) {
        if (rows.has(use)) continue;
        const row = el('div', { className: 'lent', 'data-part': use.part },
          el('p', {}, icon(use.part, 20), el('span', { textContent: `The ${use.link.name} uses ${thing(use.part)}` })),
          button('Stop', () => use.end('stopped')));
        if (use.driver.view) row.append(use.driver.view);
        rows.set(use, row);
        bar.append(row);
      }
      bar.hidden = !rows.size;
    },
  };
}
