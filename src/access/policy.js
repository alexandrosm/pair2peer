// Who gets in, and as what. That's one question, and how two devices connect is another.
//
// Connecting (../pairing, ../net) finds the other device by whatever way there is, sets up an encrypted line to it, and makes sure which key
// it has. Whether that device is welcome is none of its business. It only passes on what it has noticed. The answer comes from here,
// and from nowhere else: from those facts and from the policy of the device that somebody comes to. So the same connection does for a
// family, for a party and for an exhibit, and a new way to connect needs no new rules.
//
// Everyone decides about those who come to them, and nobody else does. What follows from it is done in door.js and gate.js.
//
// The facts, as far as they're true:
//   known   'member': it has been in before. 'checked': and someone has made sure that it's the one they mean. 'no': someone has thrown it out
//   number  someone here has just read the number on its screen (number.js)
//   read    we went to it: we've read its code, or someone here has picked it
//   via     someone who is in brings it along
//   code    it has read our code, whether from a screen or from a sticker, or it has a link from here
//   away    it isn't in our network, and we can't tell whether it has read that code just now or on some old picture. Only a hub can be reached like that
// And if none of them is, it has only found us in the network.

/**
 * What each policy says about someone with our code (`code`), someone with our code who is `away` (if it isn't said, somebody has to make sure of those that would be members, and for
 * others it's the same), someone who has only `found` us, and someone whom a member brings along (`via`, a member if it isn't said): 'member', 'guest', 'ask' (somebody here has to make
 * sure first) or 'no'.
 */
export const POLICIES = Object.freeze({
  home: { code: 'member', found: 'ask', about: 'Whoever has the code is in. Anyone else on this network can ask, and somebody who is in lets them in.' },
  party: { code: 'member', away: 'guest', found: 'guest', about: 'Anyone on this network can join as a guest, for as long as they stay.' },
  // `apart`: guests are here for this device, not for each other.
  exhibit: { code: 'guest', found: 'guest', apart: true, about: 'Anyone on this network can use this device, everyone on their own.' },
  // `checks`: having been here before isn't enough either, unless somebody has made sure back then.
  careful: { code: 'ask', found: 'ask', checks: true, about: 'Somebody who is in checks every new device, also those that have the code.' },
  closed: { code: 'no', found: 'no', via: 'no', about: 'Nobody new gets in, only those that have been in before.' },
});

const ANSWERS = ['member', 'guest', 'ask', 'no'];
const awayBy = code => (code === 'member' ? 'ask' : code);
/** The policy by this name, or one of somebody's own: { code, found, … } as above. If that makes no sense, nobody new gets in. */
export function policyOf(it) {
  if (typeof it === 'string') return Object.hasOwn(POLICIES, it) ? POLICIES[it] : POLICIES.closed;
  const { code, away = awayBy(code), found, via = 'member', apart = false, checks = false } = it ?? {};
  if (![code, away, found, via].every(answer => ANSWERS.includes(answer))) return POLICIES.closed;
  return { code, away, found, via, apart: apart === true, checks: checks === true, about: `Your own: with the code ${code}, without it ${found}${apart === true ? ', everyone on their own' : ''}.` };
}

/** What this policy says about someone of whom these things are true. */
export function decide(policy, { known = null, number = false, read = false, via = false, code = false, away = false } = {}) {
  if (known === 'no') return 'no';
  if (number || read || known === 'checked') return 'member';
  if (known && !policy.checks) return 'member';
  if (via) return policy.via ?? 'member';        // whoever brings it along answers for it
  if (!code && !known) return policy.found;
  return away ? policy.away ?? awayBy(policy.code) : policy.code;
}

/** A guest uses what there is. It lets nobody else in, gets no code to pass on, and nobody remembers it. */
export const mayLetIn = as => as === 'member';
