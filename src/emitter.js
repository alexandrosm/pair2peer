// EventTarget with on(): the listener gets what has happened, without an event around it.

export class Emitter extends EventTarget {
  /** Call `fn` every time that happens. Returns a function that puts an end to it. */
  on(type, fn) {
    const listener = e => fn(e.detail);
    this.addEventListener(type, listener);
    return () => this.removeEventListener(type, listener);
  }

  /** A promise of the next time. */
  once(type) { return new Promise(resolve => this.addEventListener(type, e => resolve(e.detail), { once: true })); }

  emit(type, detail = null) { this.dispatchEvent(new CustomEvent(type, { detail })); }
}
