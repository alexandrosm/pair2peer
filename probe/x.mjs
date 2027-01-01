// Chrome on the phone, in the hub's Wi-Fi: does it open the hub's address, and the app from the web?
export default async ({ on, screen, shot, hub, say, join, wifiState, onTop, own, sleep, pages, online, inspect }) => {
  const texts = () => screen().map(n => n.text).join(' | ').slice(0, 900), tap = what => { const it = screen().find(n => what.test(n.text)); if (it) on(`input tap ${it.x} ${it.y}`); return !!it; };
  say('permissions of Chrome:', on('dumpsys package com.android.chrome | grep -i -E "NEARBY|LOCAL_NETWORK" | sort | uniq -c').replace(/\s+/g, ' '));
  on('echo "chrome --disable-fre --no-default-browser-check --no-first-run" > /data/local/tmp/chrome-command-line; am set-debug-app --persistent com.android.chrome');
  const open = async (name, url) => {
    on(`am start -n com.android.chrome/com.google.android.apps.chrome.Main -a android.intent.action.VIEW -d '${url}'`);
    await sleep(9000);
    for (const what of [/^no thanks$/i, /^accept/i, /^got it$/i, /^no thanks$/i]) if (tap(what)) await sleep(2500);
    await sleep(6000);
    say(`${name}:`, onTop(), texts().slice(0, 600), '| here:', hub.group.links.map(l => `${l.name} (${l.as})`).join()); shot(name);
  };
  await open('hub-address', `http://${own.address}/`);
  say('in Chrome:', JSON.stringify(await inspect('chrome_devtools_remote', () => ({ url: location.href, secure: isSecureContext, members: window.pair2peer?.members?.map(m => m.name), status: document.querySelector('#status')?.textContent, text: document.body.innerText.slice(0, 300) })).catch(err => err.message)));
  if (!online) return;
  await open('web-app', 'https://alexandrosm.github.io/pair2peer/');
  await sleep(6000);
  say('web app:', texts().slice(0, 700)); shot('web-app-2');
  if (tap(/Kitchen/)) { await sleep(6000); say('after a tap on the hub:', texts().slice(0, 500), '| here:', hub.group.links.map(l => `${l.name} (${l.as})`).join()); shot('web-app-3'); }
};
