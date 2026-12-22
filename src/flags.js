// Experiment flags: features that are on master but off by default, so they can be tried on the
// live site instead of living on a branch. A device turns one on in Experiments, or by opening a
// link with ?flags=<name>[,<name>…] (that list replaces the current one; ?flags=none turns them
// all off). The choice is kept per device. A home-screen app has its own storage, so set flags
// inside it.
//
// An experiment is an entry here: 'name': { label, about }. The Experiments panel is hidden when
// there are none.

export const EXPERIMENTS = {
  knock: {
    label: 'Pair with one scan',
    about: 'Turn this on on both phones. Whoever scans also sends its reply over the Wi-Fi, so the second scan is usually not needed. If it does not connect within a few seconds, scan the other screen as usual. It opens several hundred connections for a moment, which may be too much for some phones or routers.',
  },
};

const KEY = 'pair2peer.flags';
const known = (names, experiments) => [...new Set(names)].filter(n => Object.hasOwn(experiments, n));

export function loadFlags({ search = globalThis.location?.search ?? '', storage = globalThis.localStorage, experiments = EXPERIMENTS } = {}) {
  let names = [];
  try { names = JSON.parse(storage?.getItem(KEY) || '[]'); } catch { names = []; }
  if (!Array.isArray(names)) names = [];
  const param = new URLSearchParams(search).get('flags');
  if (param !== null) {
    names = param === 'none' ? [] : param.split(',').map(s => s.trim()).filter(Boolean);
    saveFlags(new Set(names), { storage, experiments });
  }
  return new Set(known(names, experiments));
}

export function saveFlags(flags, { storage = globalThis.localStorage, experiments = EXPERIMENTS } = {}) {
  try { storage?.setItem(KEY, JSON.stringify(known([...flags], experiments))); } catch { /* private mode: flags last for this visit */ }
}

export const describeFlags = (flags, experiments = EXPERIMENTS) => [...flags].map(n => experiments[n].label).join(', ');
