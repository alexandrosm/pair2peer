// When this phone tests itself, it asks the ones it's connected to for their reports as well. So one person can send all
// of them, and nobody has to get anything off the other phone by hand.

import { button, el } from './dom.js';

const MOST = 400_000;            // characters of a report. More is none

const WHY = {
  refused: 'they said “Not now” there.',
  silent: 'nobody answered there.',
  stopped: 'it was stopped there.',
  gone: 'the connection is gone.',
};

/** Another phone's report, to go below ours. */
export const reportOf = (name, text) => `\n\n\n========== ${name} ==========\n\n${text}`;

/**
 * `links()`: the devices we're connected to. `list`: an element for how far each of them is. `onChange()`: there's
 * something new in `text`, what to put below our own report, or in `waiting`, how many are still at it.
 */
export function askForReports({ uses, links, list, onChange }) {
  let over = false;
  const all = links().map(({ id, name, version, has }) => {
    const one = { name, say: '', text: null, use: null, waiting: false };
    const line = el('span'), again = button('Ask again', ask, { className: 'secondary', hidden: true });
    one.row = el('li', {}, line, again);
    const tell = (say, waiting = false) => {
      if (over) return;
      Object.assign(one, { say, waiting });
      line.textContent = `${name}: ${say}`;
      again.hidden = waiting || one.text !== null || !one.use;
      onChange();
    };
    function ask() {
      const link = links().find(l => l.id === id);
      if (!link) return tell(WHY.gone);
      const use = one.use = uses.ask(link, 'report');
      use.addEventListener('change', () => {
        if (one.text !== null || use !== one.use) return;
        if (use.state === 'ended') tell(WHY[use.why] ?? 'it didn\'t work there.');
        else if (use.state === 'live') tell('it\'s testing itself…', true);
        else tell(use.away ? 'it\'s asleep, or shows something else. Open pair2peer there.' : 'someone has to allow it there.', true);
      });
      use.addEventListener('data', async ({ detail: { report, file, done, total } }) => {
        if (use !== one.use) return;
        if (file) {
          one.text = (await file.text()).slice(0, MOST);
          use.end();
          tell('its report is in here, too.');
        } else if (report === false) use.end();
        else if (Number.isInteger(done) && Number.isInteger(total) && done < total) tell(`it's testing itself, step ${done + 1} of ${total}…`, true);
      });
      tell('asking…', true);
    }
    one.start = () => (has?.includes('report') ? ask() : tell(`it runs pair2peer ${version ?? 'in an older version'}, which can't send its report. It updates by itself once you disconnect.`));
    return one;
  });
  list.replaceChildren(...all.map(one => one.row));
  list.hidden = !all.length;
  queueMicrotask(() => all.forEach(one => one.start()));

  return {
    get count() { return all.length; },
    get waiting() { return all.filter(one => one.waiting).length; },
    get text() { return all.map(one => reportOf(one.name, one.text ?? `No report: ${one.say}`)).join(''); },
    stop() {
      over = true;
      for (const { use } of all) use?.end();
      list.replaceChildren();
      list.hidden = true;
    },
  };
}
