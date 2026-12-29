// What the phone shows that lends something: the question whether to, and as long as it goes on, what is in use and a
// way to stop it.

import { PARTS, wordFor } from '../parts/catalogue.js';
import { getReady } from '../parts/drivers.js';
import { button, el } from './dom.js';
import { icon } from './icons.js';

const TOO_SOON_MS = 600;         // the question may come up right under a finger that was after something else

/** `bar` and `sheet`: elements in index.html. `here`: what others call this device. */
export function mountLending({ bar, sheet, here }) {
  const $ = name => sheet.querySelector(`#${name}`);
  const word = wordFor(here);
  const mine = text => text.replaceAll('this phone', `this ${word}`);
  const thing = part => mine(`this phone's ${PARTS[part].thing}`);
  const rows = new Map();        // use, or device that may use everything -> its row, so that a picture that's running stays where it is

  const row = (what, name, text, stop) => {
    const node = el('div', { className: 'lent' }, el('p', {}, icon(name, 20), el('span', { textContent: text })), button('Stop', stop));
    rows.set(what, node);
    bar.append(node);
    return node;
  };

  return {
    /** Asks whoever holds this phone. See Uses in ../parts/uses.js. */
    confirm({ link, part, start, signal }) {
      return new Promise(resolve => {
        const yes = $('lend-yes'), no = $('lend-no'), all = $('lend-all');
        $('lend-icon').replaceChildren(icon(part, 32));
        $('lend-title').textContent = `Let the ${link.name} ${PARTS[part].get ? 'have' : 'use'} ${thing(part)}?`;
        $('lend-means').textContent = mine(PARTS[part].means);
        $('lend-exposed').hidden = !link.way?.relayed;
        all.checked = false;
        all.onchange = () => { $('lend-all-means').hidden = !all.checked; };
        all.onchange();
        yes.disabled = true;
        const timer = setTimeout(() => { yes.disabled = false; }, TOO_SOON_MS);
        const answer = allowed => {
          clearTimeout(timer);
          signal.removeEventListener('abort', refuse);   // it's also how a use ends later on
          sheet.onclose = null;
          sheet.close();
          resolve(allowed);
        };
        const refuse = () => answer(null);
        yes.onclick = () => {
          start();
          if (all.checked) getReady();
          answer(all.checked ? 'everything' : 'part');
        };
        no.onclick = refuse;
        // Esc, or Back. If the sheet is open, this is about the question before: the browser tells late.
        sheet.onclose = () => { if (!sheet.open) refuse(); };
        signal.addEventListener('abort', refuse);
        sheet.showModal();
        if (navigator.userActivation?.hasBeenActive) navigator.vibrate?.(60);
      });
    },

    /** What is in use here, and who may use everything. */
    show({ lent, trusted }, distrust) {
      const idle = trusted.filter(link => !lent.some(use => use.link.id === link.id));
      for (const [what, node] of rows) if (![...lent, ...idle].includes(what)) { node.remove(); rows.delete(what); }
      for (const use of lent) {
        if (rows.has(use)) continue;
        const node = row(use, use.part, `The ${use.link.name} ${PARTS[use.part].get ? 'gets' : 'uses'} ${thing(use.part)}`, () => use.end('stopped'));
        if (use.driver.view) node.append(use.driver.view);
      }
      for (const link of idle) if (!rows.has(link)) row(link, 'open', `The ${link.name} may use everything here`, () => distrust(link.id)).classList.add('idle');
      bar.hidden = !rows.size;
    },
  };
}
