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

  /** [{ id, name, since, seen, by, out }], id: the fingerprint as hex; by: the name of who let it in by its number, or 'code'; out: it has been thrown out. */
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
    const list = this.list, before = list.find(p => p.id === id), now = new Date().toISOString();
    const one = { since: now, ...before, id, name, by: by && by !== 'code' ? by : before?.by ?? by, seen: now };
    write(this.#file, [one, ...list.filter(p => p !== before)].slice(0, MOST));
  }

  /** Those that go by this name, or whose fingerprint starts like this. */
  find(which) { return this.list.filter(p => !p.out && (p.name?.toLowerCase() === which.toLowerCase() || (which.length >= 4 && p.id.startsWith(which.toLowerCase())))); }

  /** This one doesn't get in any more. */
  throwOut(id) { write(this.#file, this.list.map(p => (p.id === id ? { ...p, out: true } : p))); }
}
