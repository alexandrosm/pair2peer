// Someone waits to be let in (../access/at-door.js): the question on the device that they've come to, and on theirs the number that answers it.

import { DIGITS } from '../access/number.js';
import { button, el } from './dom.js';
import { say } from './say.js';

/** What to say about it next to its name. */
export const doorOf = ({ door, hub }) => (door.asks ? 'Waiting here. What number does it show?' : hub ? 'Waiting to be let in' : 'Waiting for someone there to let us in');

/**
 * Asks whoever holds this device for the number on another one. `sheet`: the dialog in index.html. One question at a time: others wait until that one
 * is settled.
 */
export function mountDoor(sheet) {
  const $ = name => sheet.querySelector(`#door-${name}`), form = $('form'), input = $('number'), queue = [];
  let now = null;
  const show = () => {
    now = queue[0] ?? null;
    if (!now) return void sheet.close();
    $('title').textContent = now.title;
    $('text').textContent = now.text;
    $('no').textContent = now.no;
    form.hidden = !now.onNumber;
    input.value = '';
    $('wrong').hidden = true;
    if (!sheet.open) {
      sheet.showModal();
      if (navigator.userActivation?.hasBeenActive) navigator.vibrate?.(60);
    }
  };
  const check = () => {
    const text = input.value.replace(/\D/g, '');
    if (text !== input.value) input.value = text;
    if (text.length === DIGITS) now?.onNumber(text);
  };
  input.addEventListener('input', check);
  form.addEventListener('submit', e => { e.preventDefault(); check(); });
  $('no').addEventListener('click', () => now?.onNo());
  // Esc, or Back: that's no answer. They go on waiting, and the list says so.
  sheet.addEventListener('close', () => { queue.length = 0; now = null; });

  return {
    /** `onNumber(text)`: somebody has typed that in; null if there's no number to ask for. `onNo()`: they don't want that one here. */
    ask(question) {
      const at = queue.findIndex(q => q.key === question.key);
      if (at < 0) queue.push(question); else queue[at] = question;
      if (!now || at === 0) show();
    },
    /** That wasn't it. `text`: what to say about that. */
    wrong(key, text) {
      if (now?.key !== key) return;
      input.value = '';
      input.focus();
      $('wrong').textContent = text;
      $('wrong').hidden = false;
    },
    /** It's settled. */
    done(key) {
      const at = queue.findIndex(q => q.key === key);
      if (at < 0) return;
      queue.splice(at, 1);
      if (at === 0) show();
    },
  };
}

/** For the one that has come: its number, and who to show it to. Draw it whenever something about `link` has changed. */
export function doorView({ link, onDisconnect }) {
  const title = el('h2', { id: 'gate-title' }), number = el('p', { id: 'door-shown', className: 'number' }), about = el('p', { id: 'gate-about' });
  const node = el('div', { className: 'gate door' }, el('div', { className: 'gate-news', 'aria-live': 'polite' }, title, number, about),
    el('div', { className: 'gate-foot' }, button('Cancel', onDisconnect, { id: 'gate-disconnect', className: 'wide secondary' })));
  function draw() {
    const door = link.atDoor, words = say.door(door), shown = door.number ?? '';
    title.textContent = words.title;
    number.textContent = shown;
    number.setAttribute('aria-label', `The number is ${[...shown].join(' ')}`);
    number.hidden = !shown || door.asked === 0;
    about.textContent = words.text;
  }
  draw();
  return { link, node, draw, kind: 'door' };
}

/** Is it us who have to wait? */
export const weWait = ({ door }) => !!door && !door.asks;
