// What the owner of a hub does from a phone: see who has been in, throw somebody out, and decide who gets in from now on. The first one that has got in with the hub's code is its owner, since that's who has
// set it up, and can make others owners, too (hub/people.mjs). So that takes no second code either. The hub says whether it's us, and does what its owners want. Nobody else hears of it.
//
// Messages, over the connection to those that say `owns` in their hello: door { owner: { name, policy, about, policies, people } }, whenever something about that is new. door { owner: null }: it isn't us any more.
// Everybody hears who has been thrown out: door { who, out: true }. Those who have it only from the hub drop it, too.
// And back: door { owner: … } with { policy }, { name }, { out: id }, { back: id } or { own: id, yes }

import { cleanName } from '../group/group.js';

const MOST = 500;                // people, and letters

const textOf = it => (typeof it === 'string' ? it.slice(0, MOST) : '');
const dateOf = it => { const at = new Date(typeof it === 'string' ? it : NaN); return Number.isNaN(at.getTime()) ? null : at; };

/** What we can do there, or null if we don't own it. `state`: what the hub has said. `us`: our id. `say(wish)`: tells the hub. It's `manage` of a device in docs/package.md. */
export function ownerOf(state, us, say) {
  if (!state || typeof state !== 'object') return null;
  const policies = Object.entries(state.policies ?? {}).slice(0, MOST).map(([name, about]) => Object.freeze({ name: textOf(name), about: textOf(about) }));
  const people = (Array.isArray(state.people) ? state.people : []).slice(0, MOST).filter(one => typeof one?.id === 'string').map(({ id, name, since, seen, by, own, here, guest, out }) => Object.freeze({
    id, name: cleanName(name), since: dateOf(since), seen: dateOf(seen), by: by && by !== 'code' ? cleanName(by) : null, own: own === true, here: here === true, guest: guest === true, out: out === true, us: id === us,
  }));
  return Object.freeze({
    policy: policies.some(p => p.name === state.policy) ? state.policy : null, about: textOf(state.about), policies, people,
    setPolicy: name => say({ policy: name }),
    rename: name => say({ name: cleanName(name) }),
    throwOut: id => say({ out: id }),
    takeBack: id => say({ back: id }),
    share: (id, yes = true) => say({ own: id, yes }),
  });
}
