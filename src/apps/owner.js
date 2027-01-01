// What the owner of a hub finds in its room: who gets in, who has been in, and what it's called (../access/owner.js). On every other phone there's nothing of it.

import { wordFor } from '../parts/catalogue.js';
import { button, el } from './dom.js';
import { fill, row } from './rows.js';

// From open to shut. The hub has words for them as well, and if it has more of them than we know here, those do.
const POLICIES = {
  party: { image: 'group', title: 'Anyone here', text: 'As a guest, for as long as they stay.' },
  exhibit: { image: 'phone', title: 'Anyone here, on their own', text: 'As a guest. They don\'t see each other.' },
  home: { image: 'scanner', title: 'Whoever has the code', text: 'Others can ask, and somebody who is in lets them in.' },
  careful: { image: 'report', title: 'Whoever has been checked', text: 'For each new one, somebody who is in types in its number.' },
  closed: { image: 'lock', title: 'Nobody new', text: 'Only those that have been in before.' },
};
const ORDER = Object.keys(POLICIES), rank = ({ name }) => (ORDER.indexOf(name) + 1 || ORDER.length + 1);
const wordsFor = ({ name, about }) => (Object.hasOwn(POLICIES, name) ? POLICIES[name] : { image: 'open', title: name, text: about });

const day = at => at?.toLocaleDateString([], { day: 'numeric', month: 'long', ...(at.getFullYear() !== new Date().getFullYear() && { year: 'numeric' }) }) ?? 'some day';
const isToday = at => at?.toDateString() === new Date().toDateString();
const when = at => (isToday(at) ? `today at ${at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : `on ${day(at)}`);
const aboutOf = one => (one.out ? 'Thrown out' : [one.here ? 'Here now' : `Last here ${when(one.seen)}`, one.own && 'owner', one.guest && 'guest'].filter(Boolean).join(', '));

/** `screens`: see screens.js. Returns { rows(hub), draw() }: the rows for its room, and something about it may be different now. */
export function mountOwner(screens) {
  const shown = new Set();       // { hub, draw(manage), screen, closing }: what is on the screen about it, the lowest one first

  /** A screen about `hub`, for as long as we own it. `draw(manage)`: false if there's nothing to show any more. */
  function show(hub, { name, title, node, draw }) {
    const it = { hub, draw };
    draw(hub.manage);
    it.screen = screens.open({ name, title, node, onClose() { shown.delete(it); } });
    shown.add(it);
  }

  function openPolicy(hub) {
    const own = el('p', { id: 'own-policy' }), list = el('div', { id: 'policies', className: 'lines', role: 'radiogroup', 'aria-label': 'Who gets in' });
    show(hub, {
      name: 'policy', title: 'Who gets in', node: el('div', { className: 'room' }, own, list, el('p', { className: 'fine', textContent: 'It goes for everyone who comes from now on. Whoever is in stays in.' })),
      draw({ policy, about, policies, setPolicy }) {
        own.textContent = about;
        own.hidden = policy !== null;
        fill(list, [...policies].sort((a, b) => rank(a) - rank(b)).map(one => {
          const { image, title, text } = wordsFor(one), is = one.name === policy;
          return row({ image, name: title, about: text, end: is ? 'picked' : 'unpicked', role: 'radio', 'aria-checked': String(is), 'data-key': one.name, onclick: () => setPolicy(one.name) });
        }));
      },
    });
  }

  function openPeople(hub) {
    const list = el('div', { id: 'people', className: 'lines' });
    show(hub, {
      name: 'people', title: 'People', node: list,
      draw: ({ people }) => fill(list, [...people].sort((a, b) => a.out - b.out).map(one => row({ image: wordFor(one.name), name: one.us ? `${one.name} (this one)` : one.name, about: aboutOf(one), 'data-key': one.id, onclick: () => openOne(hub, one) }))),
    });
  }

  function openOne(hub, { id, name }) {
    const about = el('p', { id: 'person-about' }), part = () => [button('', null, { className: 'secondary wide' }), el('p', { className: 'fine' })];
    const [share, shareNote] = part(), [out, outNote] = part();
    share.id = 'share';
    out.id = 'throw-out';
    show(hub, {
      name: 'person', title: name, node: el('div', { className: 'person' }, about, share, shareNote, out, outNote),
      draw({ people, throwOut, takeBack, share: setOwner }) {
        const one = people.find(p => p.id === id);
        if (!one) return false;
        about.textContent = one.out ? 'It has been thrown out.' : one.guest ? 'Here now, as a guest.' : `${aboutOf(one)}. It has been in since ${day(one.since)}${one.by ? `, when ${one.by} let it in` : ''}.`;
        share.textContent = one.own ? 'Not an owner any more' : 'Make it an owner, too';
        share.onclick = () => setOwner(id, !one.own);
        shareNote.textContent = `Then it can change who gets in at ${hub.name}, and throw others out, as this one can.`;
        share.hidden = one.out || one.guest || (one.own && people.filter(p => p.own).length === 1);
        shareNote.hidden = share.hidden || one.own;
        out.textContent = one.out ? 'Let it in again' : 'Throw it out';
        out.onclick = () => (one.out ? takeBack(id) : throwOut(id));
        outNote.textContent = one.out ? 'Then it gets in like anybody else.' : 'Then it\'s gone at once, and doesn\'t get in again, whatever code it has. You can take that back here.';
        out.hidden = outNote.hidden = one.us;
        return true;
      },
    });
  }

  function openName(hub) {
    const before = hub.name, input = el('input', { id: 'hub-name', type: 'text', maxLength: 30, autocomplete: 'off', enterKeyHint: 'done', value: before, 'aria-label': 'What it\'s called' });
    const form = el('form', { className: 'person' }, input, el('button', { type: 'submit', className: 'wide', textContent: 'Save' }), el('p', { className: 'fine', textContent: 'Phones that look for a hub see this. Its code stays the same.' }));
    form.addEventListener('submit', e => {
      e.preventDefault();
      if (!input.value.trim() || input.value.trim() === before) return history.back();
      hub.manage?.rename(input.value);
    });
    show(hub, { name: 'hub-name', title: 'What it\'s called', node: form, draw: () => hub.name === before });      // once it goes by the new one, this is done
    input.select();
  }

  return {
    rows(hub) {
      const { manage } = hub;
      if (!manage) return [];
      const people = manage.people.filter(p => !p.out), here = people.filter(p => p.here).length;
      return [
        row({ image: manage.policy === 'closed' ? 'lock' : 'open', name: 'Who gets in', about: manage.policy ? wordsFor({ name: manage.policy, about: manage.about }).title : manage.about, 'data-key': 'policy', onclick: () => openPolicy(hub) }),
        row({ image: 'group', name: 'People', about: people.length === here ? `${here}, and all of them are here` : `${people.length}, and ${here} of them ${here === 1 ? 'is' : 'are'} here`, 'data-key': 'people', onclick: () => openPeople(hub) }),
        row({ image: 'hub', name: 'What it\'s called', about: hub.name, 'data-key': 'name', onclick: () => openName(hub) }),
      ];
    },
    draw() {
      for (const it of shown) {
        if (it.closing) return;
        const { manage, open } = it.hub;
        if (manage && open && it.draw(manage) !== false) continue;
        it.closing = true;
        return void it.screen.close();         // and with it those on top of it
      }
    },
  };
}
