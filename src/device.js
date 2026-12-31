// A device that we're connected to, as the app sees it. The group (group/group.js) makes its links from these, so whatever it finds out about a link
// is here, too. What the app is meant to use is in the documentation (docs/package.md) and has a comment here or in the types; everything else may change.

import { AtDoor } from './access/at-door.js';
import { Emitter } from './emitter.js';

/** Events: message, with what it has sent. change: what it's called, or which way it goes. left: see Pair2Peer. */
export class Device extends Emitter {
  #p;
  #door = null;

  constructor(p, facts) {
    super();
    this.#p = p;
    Object.assign(this, facts);
  }

  /** May the app use it? If not, it waits at a door, here or there, or there's only a relay in between. */
  get open() { return this.gate?.open ?? false; }
  /** Does it go straight from here to there? If not, it's through a relay on the internet. Null: we can't tell yet. */
  get direct() { return this.way?.relayed === undefined || this.way.relayed === null ? null : !this.way.relayed; }
  /** 'member' or 'guest': what the policy here has made of it. Null: that's still open. */
  get as() { return this.gate?.as ?? null; }
  /** If it waits at a door, here or there: who has to do what about that (access/at-door.js). Otherwise null. */
  get door() { return this.atDoor.over ? null : this.atDoor; }
  /** The same, whether it's settled or not. */
  get atDoor() { return this.#door ??= new AtDoor(this); }
  /** If there's only a relay in between: do we want to use it all the same, and do they? It takes both. */
  get agreed() { return { here: this.gate?.ours ?? false, there: this.gate?.theirs ?? false }; }

  /** Send it anything that JSON can say, or bytes. It arrives as it is, and in order. Returns false if it can't be used now. */
  send(data) { return this.#p.send(data, this) > 0; }
  /** Say goodbye to it. If it was here before, it doesn't come back by itself until reconnect(). */
  disconnect() { this.#p.disconnect(this); }

  /** Somebody here wants to use it although there's only a relay in between. Or not any more. */
  useRelay(yes = true) { this.#p.gate?.use(this, yes); }
  /** Look for a direct way now, instead of in a while. */
  lookAgain() { this.#p.ways?.now(this); }
}
