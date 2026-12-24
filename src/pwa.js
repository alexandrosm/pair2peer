// Service worker registration and update policy.
//
// sw.js precaches the whole app, so after one visit it starts with no network at all. A new
// version installs in the background and takes over at the next quiet moment, never while two
// devices are pairing or connected: an update must not drop a live connection.

const CHECK_MS = 15 * 60000;   // for an app that stays on screen; coming back to it checks as well
const QUIET_MS = 2000;         // how often to see whether an update that had to wait can go ahead

export function registerServiceWorker({ isBusy, onUpdateWaiting = () => {}, checkMs = CHECK_MS }) {
  const sw = navigator.serviceWorker;
  if (!sw) return { applyUpdate() {} };

  let registration = null;
  let controlled = !!sw.controller;
  let replaced = false;    // the new version is in charge, and this page is still the old one
  let reloading = false;
  let timer = null;

  // Whatever is ready goes ahead now, or as soon as nothing is going on.
  const applyUpdate = () => {
    clearTimeout(timer);
    const waiting = controlled && registration?.waiting;
    if (reloading || !(waiting || replaced)) return;
    if (isBusy()) onUpdateWaiting();
    else if (replaced) {
      reloading = true;
      return location.reload();
    } else waiting.postMessage({ type: 'SKIP_WAITING' });
    timer = setTimeout(applyUpdate, QUIET_MS);
  };

  sw.addEventListener('controllerchange', () => {
    if (!controlled) { controlled = true; return; }   // first install claiming this page: nothing to reload
    replaced = true;
    applyUpdate();
  });

  sw.register('./sw.js', { updateViaCache: 'none' }).then(reg => {
    registration = reg;
    const follow = worker => worker?.addEventListener('statechange', () => { if (worker.state === 'installed') applyUpdate(); });
    follow(reg.installing);
    reg.addEventListener('updatefound', () => follow(reg.installing));
    const check = () => { if (document.visibilityState === 'visible') reg.update().catch(() => {}); };   // offline: next time
    document.addEventListener('visibilitychange', check);
    addEventListener('online', check);
    setInterval(check, checkMs);
    applyUpdate();
  }).catch(err => console.warn('Service worker registration failed:', err));

  return { applyUpdate };
}
