// Text chat over the data channel. Messages are shown as text, never as HTML; only web addresses can be tapped.

import { el } from './dom.js';

/** The text in parts, with its web addresses as links. */
function linked(text) {
  return text.split(/(https?:\/\/[^\s<>"]+)/i).flatMap((part, i) => {
    if (i % 2 === 0) return part;
    // What follows it isn't part of it: a full stop, or a bracket that wasn't opened in it.
    const [end] = /[.,;:!?'\]]*$/.exec(part.includes('(') ? part : part.replace(/\)+(?=[.,;:!?'\]]*$)/, m => '.'.repeat(m.length)));
    const href = part.slice(0, part.length - end.length);
    return [el('a', { href, target: '_blank', rel: 'noopener noreferrer', textContent: href }), part.slice(href.length)];
  });
}
const MAX_TEXT = 4000;
const MAX_MESSAGES = 500;

export function mountChat({ list, form, input, send }) {
  function add(kind, text) {
    list.append(el('li', { className: `msg ${kind}` }, ...linked(text)));
    while (list.childElementCount > MAX_MESSAGES) list.firstElementChild.remove();
    list.scrollTop = list.scrollHeight;
  }

  form.addEventListener('submit', event => {
    event.preventDefault();
    const text = input.value.trim().slice(0, MAX_TEXT);
    if (text && send({ type: 'chat', text })) {
      add('mine', text);
      input.value = '';
    }
  });

  return {
    /** `from`: whose message it is, when that isn't obvious. */
    receive(msg, from = null) {
      if (msg.type !== 'chat' || typeof msg.text !== 'string') return false;
      add('theirs', (from ? `${from}: ` : '') + msg.text.slice(0, MAX_TEXT));
      return true;
    },
    note: text => add('note', text),
  };
}
