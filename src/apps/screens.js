// The screens behind the first one. Each lies on top of the one it was opened from, and counts as a page of its own, so
// that the phone's Back button leads out of it as well as ours.

import { icon } from './icons.js';

const TURN_MS = 500;             // how long the browser may take to go back

/** `view`: the element for them all, with #screen-back, #screen-title and #screen-body in it. `onChange()`: another one is up. */
export function mountScreens({ view, onChange = () => {} }) {
  const [back, title, body] = ['back', 'title', 'body'].map(name => view.querySelector(`#screen-${name}`));
  const stack = [];
  let turning = null;            // called once the browser has gone back as far as we wanted

  function draw() {
    const top = stack.at(-1);
    if (top) {
      title.textContent = top.title;
      view.classList.toggle('their-phone', !!top.dark);
      view.dataset.screen = top.name;
    }
    if (body.firstChild !== (top?.node ?? null)) body.replaceChildren(...(top ? [top.node] : []));
    onChange();
  }

  /** Close those above `depth`. */
  function cut(depth) {
    let closed = null;
    while (stack.length > depth) { closed = stack.pop(); closed.onClose?.(); }
    if (!closed) return;
    draw();
    if (closed.opener?.isConnected) closed.opener.focus();
  }

  addEventListener('popstate', e => {
    if (turning) return turning();
    cut(e.state?.screens ?? 0);
  });
  // The page was loaded again with some of them open. They're gone, so their pages are of no use.
  if (history.state?.screens) history.go(-history.state.screens);
  back.prepend(icon('back'));
  back.addEventListener('click', () => history.back());

  return {
    /**
     * Opens one. `name` says which it is, for styles and tests. `node`: what's in it. `dark`: it looks like their phone.
     * Returns { title(text), close() }, which work for as long as it's there.
     */
    open({ name, title: text, node, dark = false, onClose = null }) {
      const screen = { name, title: text, node, dark, onClose, opener: document.activeElement };
      stack.push(screen);
      history.pushState({ screens: stack.length }, '');
      draw();
      title.focus({ preventScroll: true });
      scrollTo(0, 0);
      return {
        title(now) { screen.title = now; if (stack.at(-1) === screen) title.textContent = now; },
        close() { const at = stack.indexOf(screen); if (at >= 0) history.go(at - stack.length); },
      };
    },
    /** Back to the first one. Resolves when others can be opened. */
    async reset() {
      const depth = stack.length;
      if (!depth) return;
      cut(0);
      await new Promise(resolve => {
        const timer = setTimeout(resolve, TURN_MS);
        turning = () => { clearTimeout(timer); resolve(); };
        history.go(-depth);
      });
      turning = null;
    },
    /** Something is waiting on another screen. */
    waiting(is) { back.toggleAttribute('data-unread', is); },
    get depth() { return stack.length; },
    get names() { return stack.map(s => s.name); },
  };
}
