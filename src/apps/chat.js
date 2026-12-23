// Text chat over the data channel. Messages are rendered with textContent, never as HTML.

const MAX_TEXT = 4000;
const MAX_MESSAGES = 500;

export function mountChat({ list, form, input, send }) {
  function add(kind, text) {
    const item = document.createElement('li');
    item.className = `msg ${kind}`;
    item.textContent = text;
    list.append(item);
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
