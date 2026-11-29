// Service worker registration and update policy.
//
// sw.js precaches the whole app, so after one visit it starts with no network at all. A new
// version installs in the background and takes over at the next quiet moment, never while two
// devices are pairing or connected: an update must not drop a live connection.

export function registerServiceWorker({ isBusy, onUpdateWaiting = () => {} }) {
  const sw = navigator.serviceWorker;
  if (!sw) return { applyUpdate() {} };

  let registration = null;
  let controlled = !!sw.controller;
  let reloading = false;

  const applyUpdate = () => {
    if (registration?.waiting && controlled && !isBusy()) registration.waiting.postMessage({ type: 'SKIP_WAITING' });
  };

  sw.addEventListener('controllerchange', () => {
    if (!controlled) { controlled = true; return; }   // first install claiming this page: nothing to reload
    if (reloading || isBusy()) return;
    reloading = true;
    location.reload();
  });

  sw.register('./sw.js', { updateViaCache: 'none' }).then(reg => {
    registration = reg;
    reg.addEventListener('updatefound', () => {
      const worker = reg.installing;
      worker?.addEventListener('statechange', () => {
        if (worker.state !== 'installed' || !controlled) return;
        if (isBusy()) onUpdateWaiting();
        else applyUpdate();
      });
    });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') reg.update().catch(() => {});
    });
    if (reg.waiting) isBusy() ? onUpdateWaiting() : applyUpdate();
  }).catch(err => console.warn('Service worker registration failed:', err));

  return { applyUpdate };
}
