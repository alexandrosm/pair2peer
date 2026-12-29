// The relay in Settings: where to enter one of your own, and to pass it on to another device. What it does is in
// ../net/relay.js, and what a device looks like that is connected through one, in gate.js.

import { cleanRelay, hostOf, readRelay, relayInWords, tryRelay } from '../net/relay.js';
import { listed } from '../rooms/rooms.js';

// ---------- settings ----------

/**
 * `root`: the element in index.html. `common`: the name of the one for everyone, if there is one. `get()` and `set(relay)`: what is
 * saved, or null. `others()`: connected devices that could have it too. `give(links)`: let them have it.
 */
export function mountRelay({ root, common = null, get, set, others, give }) {
  const $ = name => root.querySelector(`#relay-${name}`);
  const [server, name, password] = ['server', 'user', 'password'].map($), fields = [server, name, password];
  let editing = false, run = 0;

  const say = (text, tone = 'info') => {
    $('status').hidden = !text;
    $('status').textContent = text;
    $('status').dataset.tone = tone;
  };

  function draw() {
    const relay = get(), form = editing || !relay, able = relay ? others() : [];
    $('name').textContent = relay ? hostOf(relay) : common ? 'none of your own' : 'none';
    $('common').hidden = !!relay || !common;
    $('form').hidden = !form;
    $('about').hidden = !form;
    $('acts').hidden = form;
    $('cancel').hidden = !relay;
    $('give').hidden = !able.length;
    $('give').textContent = `Also set it up on ${listed(able.map(l => `the ${l.name}`))}`;
  }

  async function test(relay) {
    const mine = ++run;
    say(`Trying ${hostOf(relay)}…`);
    const result = await tryRelay(relay).catch(err => { console.warn('Trying the relay failed:', err); return { ok: false }; });
    console.log('Relay:', JSON.stringify(result));
    if (mine === run) say(relayInWords(result, relay), result.ok ? 'ok' : 'warn');
  }

  // Everything that a provider shows, pasted into one of them.
  function spread(text) {
    const { urls, username, credential } = readRelay(text);
    if (!urls.length || !(username || credential)) return false;
    fields.forEach((field, i) => { field.value = [urls.join(' '), username, credential][i]; });
    return true;
  }
  for (const field of fields) field.addEventListener('paste', e => { if (spread(e.clipboardData?.getData('text') ?? '')) e.preventDefault(); });

  $('form').addEventListener('submit', e => {
    e.preventDefault();
    const relay = cleanRelay({ urls: readRelay(server.value).urls, username: name.value.trim(), credential: password.value.trim() });
    if (!relay) return say(readRelay(server.value).urls.length ? 'It takes a name and a password as well.' : 'That\'s not the address of a TURN server. It looks like turn:relay.example.com:3478.', 'warn');
    editing = false;
    for (const field of fields) field.value = '';
    set(relay);
    draw();
    test(relay);
  });
  $('test').addEventListener('click', () => test(get()));
  $('change').addEventListener('click', () => { editing = true; server.value = get().urls.join(' '); name.value = get().username; say(''); draw(); });
  $('cancel').addEventListener('click', () => { editing = false; say(''); draw(); });
  $('remove').addEventListener('click', () => { run++; set(null); say(''); draw(); });
  $('give').addEventListener('click', () => {
    const to = others();
    give(to);
    say(`Asked on ${listed(to.map(l => `the ${l.name}`))}.`);
  });
  if (common) $('common').textContent = `Without one of your own, ${common} helps out, which is free. One of your own may be quicker.`;
  draw();
  return { draw };
}

/** Another device offers its relay. Resolves to whether whoever holds this one wants it. `sheet`: see index.html. */
export function askForRelay({ sheet, link, relay }) {
  const $ = name => sheet.querySelector(`#gift-${name}`);
  if (sheet.open) return Promise.resolve(false);
  $('title').textContent = `Use the ${link.name}'s relay too?`;
  $('text').textContent = `Then this device can also connect through ${hostOf(relay)} when there's no direct way. Whoever runs it sees this device's address and how much it sends, but can't read any of it. You can remove it in Settings.`;
  return new Promise(resolve => {
    let wanted = false;
    $('yes').onclick = () => { wanted = true; sheet.close(); };
    $('no').onclick = () => sheet.close();
    sheet.onclose = () => resolve(wanted);
    sheet.showModal();
  });
}
