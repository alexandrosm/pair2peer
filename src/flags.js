// Experiment flags: features that are on master but off by default, so they can be tried on the
// live site instead of living on a branch. A device turns one on in Debug → Experiments, or by
// opening a link with ?flags=<name>[,<name>…] (that list replaces the current one; ?flags=none
// turns them all off). The choice is kept per device. A home-screen app has its own storage, so
// set flags inside it.

export const EXPERIMENTS = {
  'one-scan': {
    label: 'One scan each',
    about: 'Each phone scans the other once and neither shows a second code (protocol 1.1). Pairs with phones that have it off using two codes.',
  },
};

const KEY = 'pair2peer.flags';
const known = names => [...new Set(names)].filter(n => Object.hasOwn(EXPERIMENTS, n));

export function loadFlags({ search = globalThis.location?.search ?? '', storage = globalThis.localStorage } = {}) {
  let names = [];
  try { names = JSON.parse(storage?.getItem(KEY) || '[]'); } catch { names = []; }
  if (!Array.isArray(names)) names = [];
  const param = new URLSearchParams(search).get('flags');
  if (param !== null) {
    names = param === 'none' ? [] : param.split(',').map(s => s.trim()).filter(Boolean);
    saveFlags(new Set(known(names)), storage);
  }
  return new Set(known(names));
}

export function saveFlags(flags, storage = globalThis.localStorage) {
  try { storage?.setItem(KEY, JSON.stringify(known([...flags]))); } catch { /* private mode: flags last for this visit */ }
}

export const describeFlags = flags => [...flags].map(n => EXPERIMENTS[n].label).join(', ');
