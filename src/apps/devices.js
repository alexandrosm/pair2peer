// The first screen, once somebody is connected: the devices, and all of them together. Tapping one opens what there is
// to do with it (room-view.js). With three or more, some can be picked to open together.

import { listed } from '../rooms/rooms.js';
import { wordFor } from '../parts/catalogue.js';
import { button, el } from './dom.js';
import { gateOf, wayOf } from './gate.js';
import { fill, row } from './rows.js';

const looks = link => (link.hub ? 'hub' : wordFor(link.name));

/**
 * `list`: the element for it. `rooms`: see ../rooms/rooms.js. `open(room)`: someone wants that one. `shut()`: devices that can't be used yet,
 * because someone has to let them in (door.js) or for want of a private connection (gate.js), and `look(link)`: someone wants to know why.
 */
export function mountDevices({ list, rooms, open, shut = () => [], look = () => {} }) {
  let picking = null;            // ids of the devices picked so far, while someone does

  // Like a list of conversations: what's new is what it says.
  const line = room => {
    const props = { name: room.title, badge: room.anyUnread, 'data-key': room.id, 'data-kind': room.kind, onclick: () => open(room) };
    if (room.kind !== 'one') return row({ ...props, image: 'group', about: room.latest || (room.kind === 'all' ? `${room.links.map(l => l.name).join(', ')} and you` : 'Just these and you') });
    const [link] = room.links;
    return row({ ...props, image: looks(link), about: link.session?.phase === 'interrupted' ? 'Reconnecting…' : room.latest || [link.check, wayOf(link), link.hub ? 'hub, always reachable' : link.via && `added by ${link.via.name}`].filter(Boolean).join(' · ') });
  };

  const closed = link => row({ name: link.name, image: looks(link), about: gateOf(link), 'data-key': link.id, 'data-kind': 'shut', 'data-tone': 'warn', onclick: () => look(link) });

  const choice = ({ links: [link] }) => {
    const picked = picking.has(link.id);
    return row({ image: looks(link), name: link.name, about: link.check ?? '', end: picked ? 'picked' : 'unpicked', role: 'checkbox', 'aria-checked': String(picked), 'data-key': link.id, onclick() {
      if (!picking.delete(link.id)) picking.add(link.id);
      draw();
    } });
  };

  function openPicked() {
    const room = rooms.some(rooms.list.filter(r => r.kind === 'one').flatMap(r => r.links).filter(l => picking.has(l.id)));
    picking = null;
    draw();
    open(room);
  }

  function draw() {
    const all = rooms.list, singles = all.filter(r => r.kind === 'one'), links = singles.map(r => r.links[0]), others = shut();
    if (links.length < 3) picking = null;
    for (const id of picking ?? []) if (!links.some(l => l.id === id)) picking.delete(id);
    list.hidden = !links.length && !others.length;
    if (!picking) return fill(list, [...all.map(line), ...others.map(closed), ...(links.length < 3 ? [] : [button('Pick some to open together', () => { picking = new Set(); draw(); }, { id: 'pick', className: 'secondary', 'data-key': 'pick' })])]);
    const chosen = links.filter(l => picking.has(l.id));
    fill(list, [...singles.map(choice), el('div', { className: 'row' },
      button(chosen.length > 1 ? `Open ${listed(chosen.map(l => l.name))}` : 'Pick two or more', openPicked, { id: 'open-picked', disabled: chosen.length < 2, 'data-key': 'open' }),
      button('Cancel', () => { picking = null; draw(); }, { className: 'secondary', 'data-key': 'pick' }))]);
  }

  for (const type of ['change', 'news']) rooms.addEventListener(type, draw);
  return { draw };
}
