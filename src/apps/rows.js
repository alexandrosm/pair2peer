// A list to choose from: devices, or apps.

import { el } from './dom.js';
import { icon } from './icons.js';

/**
 * A row with an icon, a name and a few words. `badge`: how much is new there. `end`: the icon at its end, which says what
 * a tap does.
 */
export const row = ({ image, name, about = '', badge = 0, end = 'forward', ...props }) => el('button', { type: 'button', className: 'line', ...props },
  el('span', { className: 'line-icon' }, icon(image, 26)),
  el('span', { className: 'line-text' }, el('strong', { textContent: name }), ...(about ? [el('small', { textContent: about })] : [])),
  ...(badge ? [el('span', { className: 'unread', textContent: badge > 9 ? '9+' : badge })] : []),
  icon(end, 20));

/**
 * Draw `rows` in `list`. Those that look the same stay as they are, or a tap could end on one that has just been replaced.
 * The one with the same `data-key` keeps the focus.
 */
export function fill(list, rows) {
  const focused = list.contains(document.activeElement) && document.activeElement.dataset.key;
  const old = [...list.children];
  if (old.length === rows.length) old.forEach((node, i) => { if (!node.isEqualNode(rows[i])) node.replaceWith(rows[i]); });
  else list.replaceChildren(...rows);
  if (focused) list.querySelector(`[data-key="${CSS.escape(focused)}"]`)?.focus();
}
