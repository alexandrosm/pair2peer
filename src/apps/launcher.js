// The screen while devices are connected: the other phone with the apps that use its parts, and below it what both
// do together. An app opens inside that picture of the phone; Back leads out of it, the button and the phone's own.

import { VERSION, isOlder } from '../build-info.js';
import { PARTS, wordFor } from '../parts/catalogue.js';
import { el } from './dom.js';
import { icon } from './icons.js';
import { openPart } from './remote.js';

/**
 * `view`: the element with everything (index.html). `together`: { name: panel } for the apps that both use at the
 * same time. `uses`: see parts/uses.js. `us`: what this device calls itself.
 */
export function mountLauncher({ view, uses, together, us }) {
  const $ = name => view.querySelector(`#${name}`);
  const [home, phone, owners, tiles, note, app, title, body] = ['home', 'their-phone', 'owners', 'parts', 'parts-note', 'open-app', 'app-title', 'app-body'].map($);
  let links = [], chosen = null, open = null, drawn = null;
  const unread = {};

  const owner = () => links.find(l => l.id === chosen) ?? links[0] ?? null;

  function tile(name, label, onClick) {
    return el('button', { type: 'button', className: 'tile', onclick: onClick, 'data-app': name }, el('span', { className: 'tile-icon' }, icon(name, 28)), el('span', { className: 'tile-name', textContent: label }));
  }

  function drawHome() {
    const link = owner(), now = JSON.stringify([link?.id, links.map(l => [l.id, l.name, l.version, l.has])]);
    if (now === drawn) return;         // or a tap could end on a tile that has just been replaced
    drawn = now;
    phone.hidden = !link;
    if (!link) return;
    phone.dataset.kind = wordFor(link.name);
    owners.hidden = links.length < 2;
    owners.replaceChildren(...links.map(l => el('button', {
      type: 'button', textContent: l.name, 'aria-pressed': String(l === link), onclick() { chosen = l.id; drawHome(); },
    })));
    const parts = (link.has ?? []).filter(part => !PARTS[part].get), behind = isOlder(link.version, VERSION) ? `the ${link.name}` : isOlder(VERSION, link.version) ? `this ${wordFor(us)}` : null;
    tiles.replaceChildren(...parts.map(part => tile(part, PARTS[part].label, () => start(part))));
    note.textContent = !link.version ? ''
      : !parts.length ? 'To use its camera and the rest from here, that one needs a newer pair2peer. It updates by itself once you disconnect.'
        : `Tap one to use it from here. Someone has to allow it on the ${link.name}.${behind ? ` Some things may not work, because ${behind} has an older pair2peer. It updates by itself once you disconnect.` : ''}`;
  }

  // An app counts as a page of its own, so that the phone's Back button closes it.
  function start(name) {
    if (open) return;
    history.pushState({ app: name }, '');
    home.hidden = true;
    app.hidden = false;
    app.classList.toggle('their-phone', !together[name]);
    unread[name] = 0;
    drawUnread();
    if (together[name]) {
      title.textContent = name[0].toUpperCase() + name.slice(1);
      together[name].hidden = false;
      open = { name, close() { together[name].hidden = true; } };
    } else {
      const link = owner();
      title.textContent = PARTS[name].label;
      body.hidden = false;
      const part = openPart({ root: body, uses, link: () => links.find(l => l.id === link.id) ?? link, part: name });
      open = { name, close() { part.close(); body.hidden = true; } };
    }
    title.focus();
  }

  function close() {
    if (!open) return;
    const { name } = open;
    open.close();
    open = null;
    app.hidden = true;
    home.hidden = false;
    drawHome();
    (tiles.querySelector(`[data-app="${name}"]`) ?? $(`open-${name}`))?.focus();
  }

  function drawUnread() {
    for (const name of Object.keys(together)) {
      const badge = $(`${name}-unread`);
      if (!badge) continue;
      badge.hidden = !unread[name];
      badge.textContent = unread[name] > 9 ? '9+' : unread[name];
    }
    $('app-back').toggleAttribute('data-unread', Object.values(unread).some(Boolean));
  }

  addEventListener('popstate', close);
  $('app-back').prepend(icon('back'));
  $('app-back').addEventListener('click', () => history.back());
  for (const name of Object.keys(together)) {
    const opener = $(`open-${name}`);
    opener.prepend(icon(name, 22));
    opener.addEventListener('click', () => start(name));
  }

  return {
    /** These are connected now. Not hubs: they have nothing to lend yet. */
    show(now) {
      links = now.filter(l => !l.hub);
      if (!open) drawHome();
    },
    /** Back to the start, because everyone is gone. */
    reset() {
      links = [];
      for (const name of Object.keys(unread)) unread[name] = 0;
      drawUnread();
      if (!open) return;
      close();
      history.back();
    },
    /** Something new in one of the apps that both use. */
    news(name) {
      if (open?.name === name) return;
      unread[name] = (unread[name] ?? 0) + 1;
      drawUnread();
    },
    get open() { return open?.name ?? null; },
  };
}
