// The screen between the list of devices and an app: what there is to do with this one, or with these.

import { listed } from '../rooms/rooms.js';
import { APPS } from './index.js';
import { button, el } from './dom.js';
import { openWay, wayOf, wayRow } from './relay.js';
import { fill, row } from './rows.js';

/**
 * Opens `room`. `screens`: see screens.js. `tools`: what apps get besides the room. `onDisconnect(links)`: someone has had
 * enough of these. Returns { start(app, at) }: open an app, and maybe something in it.
 */
export function openRoom({ room, screens, tools, onDisconnect, onClose = () => {} }) {
  const check = el('strong', { id: 'check-code', className: 'check-code' });
  const checkLine = el('p', { id: 'check-line', className: 'fine' }, 'Both screens should show ', check);
  const members = el('ul', { id: 'members', className: 'peers', 'aria-label': 'Who is here' });
  const way = el('div', { id: 'room-way', className: 'lines' }), list = el('div', { id: 'room-apps', className: 'lines' }), note = el('p', { id: 'room-note', className: 'fine' });
  const leave = button('Disconnect', () => onDisconnect(room.links), { id: 'disconnect', className: 'secondary wide' });
  const node = el('div', { className: 'room' }, checkLine, members, way, list, note, leave);

  function draw() {
    const { links } = room, one = room.kind === 'one';
    checkLine.hidden = !one || !links.length;
    check.textContent = links[0]?.check ?? (globalThis.crypto?.subtle ? '…' : 'needs https');
    members.hidden = one;
    members.replaceChildren(...links.map(l => el('li', {}, el('span', { textContent: [l.name, wayOf(l)].filter(Boolean).join(', ') }), el('span', { className: 'check-code', textContent: l.check ?? '' }))));
    fill(way, one && links.length ? wayRow(links[0], () => openWay({ link: links[0], ...tools })) : []);
    way.hidden = !way.childElementCount;
    const behind = new Set();
    fill(list, Object.entries(APPS).map(([name, app]) => {
      const able = links.filter(l => l.apps?.includes(name));
      for (const l of links) if (l.apps && !l.hub && !able.includes(l)) behind.add(l);
      return row({ image: name, name: app.label, about: typeof app.about === 'function' ? app.about(room) : app.about, badge: room.unread[name], disabled: !able.length, 'data-key': name, 'data-app': name, onclick: () => start(name) });
    }));
    note.textContent = behind.size ? `Some of these need a newer pair2peer on ${listed([...behind].map(l => `the ${l.name}`))}. It updates by itself once you disconnect.` : '';
    leave.hidden = room.kind === 'some' || !links.length;
    leave.textContent = one ? 'Disconnect' : 'Disconnect everyone';
    screen.title(room.title);
  }

  function start(name, at = null) {
    const app = APPS[name].open(room, tools);
    room.showing = name;
    room.seen(name);
    screens.open({ name, title: APPS[name].label, node: app.node, dark: !!APPS[name].dark, onClose() { room.showing = null; app.close(); } });
    if (at) app.go?.(at);
  }

  const screen = screens.open({ name: 'room', title: room.title, node, onClose() {
    for (const type of ['change', 'news']) room.removeEventListener(type, draw);
    onClose();
  } });
  for (const type of ['change', 'news']) room.addEventListener(type, draw);
  draw();
  return { start };
}
