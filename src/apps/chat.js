// Text chat over the data channel. Messages are shown as text, never as HTML; only web addresses can be tapped.

import { el } from './dom.js';

const MAX_TEXT = 4000;
const MAX_MESSAGES = 500;
const MAX_NEWS = 140;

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

// What has been said in a room, and how to show it while the chat is open there.
const logOf = room => room.apps.chat ??= { messages: [], show: null };
function put(room, kind, text) {
  const log = logOf(room);
  log.messages.push([kind, text]);
  if (log.messages.length > MAX_MESSAGES) log.messages.shift();
  log.show?.(kind, text);
}

/** The app: see index.js for what it consists of. */
export const chat = {
  label: 'Chat',
  about: 'Write to each other',
  receive(room, link, msg) {
    if (msg.type !== 'chat' || typeof msg.text !== 'string') return false;
    put(room, 'theirs', (room.kind === 'one' ? '' : `${link.name}: `) + msg.text.slice(0, MAX_TEXT));
    room.news('chat', link, msg.text.slice(0, MAX_NEWS));
    return true;
  },
  /** Something that happened, between the messages. */
  note: (room, text) => put(room, 'note', text),
  open(room) {
    const list = el('ol', { id: 'messages', className: 'messages', 'aria-live': 'polite' });
    const input = el('input', { id: 'chat-input', autocomplete: 'off', placeholder: 'Message', 'aria-label': 'Message', maxLength: MAX_TEXT });
    const form = el('form', { id: 'chat-form', className: 'row', onsubmit(event) {
      event.preventDefault();
      const text = input.value.trim().slice(0, MAX_TEXT);
      if (!text || !room.send({ type: 'chat', text })) return;
      put(room, 'mine', text);
      input.value = '';
    } }, input, el('button', { type: 'submit', textContent: 'Send' }));
    const show = (kind, text) => {
      list.append(el('li', { className: `msg ${kind}` }, ...linked(text)));
      while (list.childElementCount > MAX_MESSAGES) list.firstElementChild.remove();
      list.scrollTop = list.scrollHeight;
    };
    const log = logOf(room);
    for (const message of log.messages) show(...message);
    log.show = show;
    queueMicrotask(() => { list.scrollTop = list.scrollHeight; });
    return { node: el('div', { className: 'chat' }, list, form), close() { log.show = null; } };
  },
};
