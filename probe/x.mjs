// What to do to get back to the window, once it has been closed?
export default async ({ on, screen, shot, hub, say, join, wifiState, onTop, own, sleep, pages, online }) => {
  const texts = () => screen().map(n => n.text).join(' | ').slice(0, 900);
  const notifications = () => { on('cmd statusbar expand-notifications'); const t = texts(); on('cmd statusbar collapse'); return t; };
  const has = t => (/sign in to/i.test(t) ? 'YES: ' : 'no: ') + t.slice(0, 260);
  const gone = async () => { const t = Date.now(); on('input keyevent KEYCODE_BACK'); while (hub.group.size && Date.now() - t < 60000) await sleep(300); say(`closed; the hub knows after ${Date.now() - t} ms`); };
  const asked = since => pages.filter(p => p.at > since && /204/.test(p.url)).length;
  const flags = () => (wifiState().match(/CAPTIVE_PORTAL|[^_]VALIDATED|IS_VALIDATED|EVER_VALIDATED|explicitlySelected|WIFI CONNECTED/g) ?? []).join();
  say('UA and storage:', on('dumpsys package com.google.android.captiveportallogin | grep -m1 versionName'));
  say('window before:', onTop(), flags());
  await gone();
  say('A. right after:', has(notifications()), flags());
  let t = Date.now();
  join();
  await sleep(12000);
  say('B. joined again, as with a second scan: questions', asked(t), flags(), '|', has(notifications()), '| on top', onTop());
  shot('B');
  // The list of networks
  on('am start -a android.settings.panel.action.INTERNET_CONNECTIVITY'); await sleep(5000);
  say('C. Internet panel:', texts()); shot('C');
  on('input keyevent KEYCODE_BACK'); await sleep(1000);
  on('am start -a android.settings.WIFI_SETTINGS'); await sleep(6000);
  say('D. Wi-Fi settings:', texts()); shot('D');
  const it = screen().find(n => /AndroidWifi/.test(n.text));
  if (it) { on(`input tap ${it.x} ${it.y}`); await sleep(9000); say('E. after tapping it:', onTop(), hub.group.size, texts().slice(0, 500)); shot('E'); }
  if (hub.group.size) await gone();
  on('input keyevent KEYCODE_HOME');
  // As if the hub had thrown it out of the Wi-Fi
  t = Date.now();
  on('svc wifi disable'); await sleep(3000); on('svc wifi enable');
  for (let i = 0; i < 40 && !asked(t); i++) await sleep(1000);
  await sleep(4000);
  say(`F. joined by itself after ${Date.now() - t} ms:`, flags(), has(notifications()));
  shot('F');
  if (!online) return;
  on('echo "chrome --disable-fre --no-default-browser-check --no-first-run" > /data/local/tmp/chrome-command-line; am set-debug-app --persistent com.android.chrome');
  on(`am start -n com.android.chrome/com.google.android.apps.chrome.Main -a android.intent.action.VIEW -d http://${own.address}/`);
  await sleep(15000);
  say('G. Chrome:', onTop(), texts().slice(0, 700), '| here:', hub.group.links.map(l => l.name).join()); shot('G');
};
