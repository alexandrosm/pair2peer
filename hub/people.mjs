// Who has been in: a list in a file, so that they get in again, and so that someone can be thrown out. The hub looks at it for everyone who
// comes, so it may be changed while the hub is running. So may the policy. And what the hub is called.

import fs from 'node:fs';
import path from 'node:path';
import { POLICIES } from '../src/access/policy.js';

const MOST = 500;

/** What the file says; `none` if there isn't any, and `broken` if it can't be read. */
function read(file, none, broken) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (err) { return err.code === 'ENOENT' ? none : broken; }
}
function write(file, what) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(`${file}.new`, `${JSON.stringify(what, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(`${file}.new`, file);            // whoever reads it meanwhile gets the old one, and not half of the new one
}

export class People {
  #file; #policy; #name;
  #list = [];                    // as it was when it could last be read
  constructor(state) {
    this.#file = path.join(state, 'people.json');
    this.#policy = path.join(state, 'policy.json');
    this.#name = path.join(state, 'name.json');
  }

  /** What somebody has called the hub, or null. */
  get hub() { return read(this.#name, null, null)?.name ?? null; }
  set hub(name) { write(this.#name, { name }); }

  /** The policy: the name of one in src/access/policy.js, or one of somebody's own. policyOf() there says what it means. */
  get policy() { return read(this.#policy, { policy: 'home' }, null)?.policy ?? null; }
  set policy(name) {
    if (!Object.hasOwn(POLICIES, name)) throw new Error(`There is no policy “${name}”. There are ${Object.keys(POLICIES).join(', ')}.`);
    write(this.#policy, { policy: name });
  }

  /** [{ id, name, since, seen, by, own, out }], id: the fingerprint as hex; by: the name of who let it in by its number, or 'code'; own: it's an owner; out: it has been thrown out. */
  get list() {
    const list = read(this.#file, [], null);
    return this.#list = Array.isArray(list) ? list : this.#list;
  }

  /** What the policy wants to know about this one, `known` there, or null if nobody knows it. */
  known(id) {
    const one = this.list.find(p => p.id === id);
    return !one ? null : one.out ? 'no' : one.by && one.by !== 'code' ? 'checked' : 'member';
  }

  /** It's in. `by`: see `list`. Once somebody has made sure of it, that stays so. */
  remember(id, { name, by = null }) {
    const list = this.list, before = list.find(p => p.id === id), now = new Date().toISOString(), owners = this.owners.map(p => p.id);
    const one = { since: now, ...before, id, name, by: by && by !== 'code' ? by : before?.by ?? by, seen: now };
    write(this.#file, [one, ...list.filter(p => p !== before)].filter((p, i) => i < MOST || owners.includes(p.id)));
  }

  /** Those that may change things about the hub from their phones: whoever has been told so, or if that's nobody, whoever has been in the longest. That's who has set it up. */
  get owners() {
    const all = this.list.filter(p => !p.out), own = all.filter(p => p.own);
    return own.length ? own : all.sort((a, b) => (a.since < b.since ? -1 : 1)).slice(0, 1);
  }
  /** From now on this one is an owner as well, or isn't any more. But there's always one. */
  setOwner(id, yes = true) {
    const own = new Set(this.owners.map(p => p.id));
    if (yes) own.add(id); else own.delete(id);
    if (own.size) write(this.#file, this.list.map(({ own: _, ...p }) => (own.has(p.id) ? { ...p, own: true } : p)));
  }

  /** Those that go by this name, or whose fingerprint starts like this. `out`: among those that have been thrown out. */
  find(which, out = false) { return this.list.filter(p => !!p.out === out && (p.name?.toLowerCase() === which.toLowerCase() || (which.length >= 4 && p.id.startsWith(which.toLowerCase())))); }

  /** This one doesn't get in any more. `name`: what it's called, if it's only a guest and so isn't in the list yet. */
  throwOut(id, name = 'Device') {
    const list = this.list, now = new Date().toISOString();
    write(this.#file, list.some(p => p.id === id) ? list.map(p => (p.id === id ? { ...p, own: undefined, out: true } : p)) : [{ since: now, id, name, by: null, seen: now, out: true }, ...list]);
  }
  /** That was a mistake. Now it gets in like anybody else. */
  takeBack(id) { write(this.#file, this.list.filter(p => p.id !== id || !p.out)); }
}
