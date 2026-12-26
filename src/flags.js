// Experiment flags: features that are on master but off by default, so they can be tried on the
// live site instead of living on a branch. A device turns one on in Experiments, or by opening a
// link with ?flags=<name>[,<name>…] (that list replaces the current one; ?flags=none turns them
// all off). The choice is kept per device. A home-screen app has its own storage, so set flags
// inside it.
//
// An experiment is an entry here: 'name': { label, about }. The Experiments panel is hidden when
// there are none.

export const EXPERIMENTS = {
  group: {
    label: 'Groups',
    about: 'Connect more than two devices. Turn it on on every device. Once connected, “Add a device” keeps showing a code, and whoever scans it is linked to everyone in the group.',
  },
  names: {
    label: 'Chrome\'s coming change',
    about: 'Chrome will stop allowing something that lets it connect to Firefox with one scan. This tries another way. Turn it on on both devices and scan Firefox\'s code with Chrome. While it\'s on, Chrome connects to nobody by itself, and Firefox uses more battery.',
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
