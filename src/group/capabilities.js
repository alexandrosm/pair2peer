// What the members of a group can do for each other. See docs/design.md, "Phones as hubs".
//
// Every member runs the same protocol, and any of them can act as the group's hub for a while. A real
// hub (a computer that stays on) is a member too, with abilities no browser page can have.

/** What any member does, a phone included, while its page is open. */
export const EVERYONE = Object.freeze({
  invite: 'shows a code that lets others in',
  introduce: 'connects members to each other',
  state: 'gives newcomers the current drawing',
});

/** What only a hub can do. */
export const HUB_ONLY = Object.freeze({
  reachable: 'has a code that always works, so it can be printed or shown by any member',
  store: 'keeps things when everyone has left',
  serve: 'hands out the app without internet',
  run: 'runs programs and models for the group',
});

/**
 * The abilities to believe from a list a device sent. `isHub`: we got its fingerprint from the
 * hub's own code. Anyone can claim to be a hub, so claims from elsewhere don't count.
 */
export function believe(claimed, isHub) {
  const names = Array.isArray(claimed) ? claimed : [];
  return [...new Set(names)].filter(n => Object.hasOwn(EVERYONE, n) || (isHub && Object.hasOwn(HUB_ONLY, n)));
}
