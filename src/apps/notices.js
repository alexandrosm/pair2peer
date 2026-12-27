// What has just arrived for a screen that isn't up: a line at the top for a few seconds. A tap opens it. (Not on the
// first screen, where it would be in the way of the list, which says it as well.)

import { row } from './rows.js';

const SHOWN_MS = 6000;
const MOST = 3;                  // at a time

/** `bar`: the element for them. */
export function mountNotices(bar) {
  const remove = node => { clearTimeout(node.timer); node.remove(); };
  return {
    /** `key`: a later one with the same takes its place. `onOpen()`: somebody wants to see it. */
    show({ key, image, name, text, onOpen }) {
      for (const node of [...bar.children]) if (node.dataset.key === key) remove(node);
      while (bar.childElementCount >= MOST) remove(bar.firstElementChild);
      const node = row({ image, name, about: text, 'data-key': key, onclick() { remove(node); onOpen(); } });
      node.timer = setTimeout(remove, SHOWN_MS, node);
      bar.append(node);
    },
    /** Nobody needs to be told about these any more. */
    clear(test = () => true) { for (const node of [...bar.children]) if (test(node.dataset.key)) remove(node); },
  };
}
