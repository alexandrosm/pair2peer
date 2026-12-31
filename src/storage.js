// What a page keeps, if the browser allows it: for good, or for as long as the tab is there. All of it under the name of the app, since several apps may
// share one web address, and what one of them knows is nothing to the others.

/** The name for `app` in this browser's storage. */
export const nameFor = app => (app === 'pair2peer' ? app : `pair2peer:${app}`);

const shelf = (name, get) => ({
  /** What is kept as `key`, or null. */
  read(key) { try { return JSON.parse(get().getItem(`${name}.${key}`)); } catch { return null; } },
  /** Null: nothing any more. */
  write(key, value) { try { if (value === null) get().removeItem(`${name}.${key}`); else get().setItem(`${name}.${key}`, JSON.stringify(value)); } catch { /* this page only */ } },
});

export const storageFor = name => ({ good: shelf(name, () => localStorage), tab: shelf(name, () => sessionStorage) });
