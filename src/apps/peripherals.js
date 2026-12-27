// The other phone with its parts as apps on its home screen. Tapping one asks to use it from here (remote.js). In a room
// with several, whose parts these are can be chosen above.

import { VERSION, isOlder } from '../build-info.js';
import { PARTS, wordFor } from '../parts/catalogue.js';
import { el } from './dom.js';
import { icon } from './icons.js';
import { openPart } from './remote.js';

/** A tile with an icon and what it's called. */
export const tile = (name, label, onClick, props = {}) => el('button', { type: 'button', className: 'tile', onclick: onClick, 'data-app': name, ...props },
  el('span', { className: 'tile-icon' }, icon(name, 28)), el('span', { className: 'tile-name', textContent: label }));

/** The app: see index.js for what it consists of. */
export const parts = {
  label: 'Peripherals',
  dark: true,
  about: room => `Use ${room.kind === 'one' ? 'its camera, microphone, light' : 'their cameras, microphones, lights'} and more from here`,
  /** `uses`: see ../parts/uses.js. `here`: what others call this device. */
  open(room, { screens, uses, here }) {
    const owners = el('div', { id: 'owners', className: 'owners', role: 'group', 'aria-label': 'Whose' });
    const tiles = el('div', { id: 'parts', className: 'tiles' }), note = el('p', { id: 'parts-note', className: 'hint' });
    const phone = el('div', { id: 'their-phone', className: 'their-phone' }, owners, tiles, note);
    let chosen = null, drawn = null;
    const lenders = () => room.links.filter(l => l.apps?.includes('parts'));

    function draw() {
      const links = lenders(), link = links.find(l => l.id === chosen) ?? links[0] ?? null, now = JSON.stringify([link?.id, links.map(l => [l.id, l.name, l.version, l.has])]);
      if (now === drawn) return;         // or a tap could end on a tile that has just been replaced
      drawn = now;
      phone.hidden = !link;
      if (!link) return;
      phone.dataset.kind = wordFor(link.name);
      owners.hidden = links.length < 2;
      owners.replaceChildren(...links.map(l => el('button', {
        type: 'button', textContent: l.name, 'aria-pressed': String(l === link), onclick() { chosen = l.id; draw(); },
      })));
      const has = (link.has ?? []).filter(part => !PARTS[part].get), behind = isOlder(link.version, VERSION) ? `the ${link.name}` : isOlder(VERSION, link.version) ? `this ${wordFor(here)}` : null;
      tiles.replaceChildren(...has.map(part => tile(part, PARTS[part].label, () => start(link, part))));
      note.textContent = !link.version ? ''
        : !has.length ? 'To use its camera and the rest from here, that one needs a newer pair2peer. It updates by itself once you disconnect.'
          : `Tap one to use it from here. Someone has to allow it on the ${link.name}.${behind ? ` Some things may not work, because ${behind} has an older pair2peer. It updates by itself once you disconnect.` : ''}`;
    }

    function start(link, part) {
      const root = el('div', { className: 'app-body' });
      const app = openPart({ root, uses, link: () => room.links.find(l => l.id === link.id) ?? link, part });
      screens.open({ name: part, title: PARTS[part].label, node: root, dark: true, onClose: () => app.close() });
    }

    draw();
    room.addEventListener('change', draw);
    return { node: phone, close: () => room.removeEventListener('change', draw) };
  },
};
