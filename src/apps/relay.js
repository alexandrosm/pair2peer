// The relay on screen: where to enter one (Settings), and for a device that is connected through it, why there's no
// direct way and what to do about that. What it does is in ../net/relay.js and ../group/ways.js.

import { wayInWords } from '../net/advice.js';
import { cleanRelay, hostOf, readRelay, relayInWords, tryRelay } from '../net/relay.js';
import { askForLocalNetwork, describeDevice } from '../net/trouble.js';
import { whyNot } from '../group/ways.js';
import { listed } from '../rooms/rooms.js';
import { button, el } from './dom.js';
import { row } from './rows.js';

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
  if (common) $('common').textContent = `Without one of your own, ${common} helps out, but only over the internet: after a tap on “They're somewhere else” or “Try over the internet”.`;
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

// ---------- a device that's connected through it ----------

/** What to say about its connection next to its name, if there is something to say. */
export const wayOf = link => (link.way?.relayed ? 'through the relay' : link.way?.outside ? 'over the internet' : '');

const why = link => { const found = whyNot(link.way); return found && wayInWords(found, link.way.ours, link.way.theirs, link.name); };

/** For the top of its room: a row that opens the rest, or nothing. */
export const wayRow = (link, onclick) => (link.way?.relayed
  ? [row({ image: 'relay', name: 'Connected through the relay', about: why(link)?.text ?? 'Looking for a direct way…', 'data-key': 'way', 'data-tone': 'warn', onclick })] : []);

function saw(name, { ours, outside = [], seen, permission, kept, device, via }) {
  const words = [
    describeDevice(device), ours.length ? ours.join(', ') : 'hides its address', outside.length && `${outside.join(', ')} from outside`, via && `sends over ${via === 'wifi' ? 'Wi-Fi' : via}`,
    seen ? `called ${seen.sent} times, ${seen.answered} answered. Heard ${seen.heard}` : 'nothing to call', permission && `local network ${permission === 'prompt' ? 'not asked for yet' : permission}`,
    kept === true ? 'the system blocks the browser' : kept === false && 'the system lets it through',
  ];
  return [el('dt', { textContent: name }), el('dd', { textContent: words.filter(Boolean).join(' · ') })];
}

/** The screen about it. */
export function openWay({ link, screens, ways }) {
  const text = el('p', { className: 'way-text' }), steps = el('ul', { className: 'steps' }), expect = el('p', { className: 'hint' });
  const allow = button('Continue', async () => {
    allow.disabled = true;
    await askForLocalNetwork(link.way.ours.ours, link.way.ours.theirs ?? []);
    allow.disabled = false;
    ways.now(link);
  }, { className: 'wide' });
  const again = button('Look again', () => ways.now(link), { className: 'wide secondary' });
  const facts = el('dl', { className: 'facts' }), details = el('details', { className: 'panel' }, el('summary', { textContent: 'What each of them saw' }), facts);
  const about = el('p', { className: 'fine', textContent: 'The relay passes everything on. That works, but it takes longer and needs the internet. As soon as there is a direct way, they change to it by themselves.' });
  const node = el('div', { className: 'way' }, text, expect, allow, steps, again, about, details);

  function draw() {
    const { way } = link, reason = way?.relayed ? why(link) : null, { ours, theirs } = way ?? {};
    text.textContent = !way?.relayed ? `The ${link.name} is connected directly now.` : reason?.text ?? 'Looking for a direct way…';
    text.dataset.tone = way?.relayed ? 'warn' : 'ok';
    expect.textContent = reason?.allow || '';
    expect.hidden = allow.hidden = !reason?.allow;
    steps.replaceChildren(...(reason?.allow ? [] : reason?.steps ?? []).map(textContent => el('li', { textContent })));
    again.hidden = about.hidden = !way?.relayed;
    again.disabled = !!way?.looking;
    again.textContent = way?.looking ? 'Looking for a direct way…' : 'Look again';
    details.hidden = !ours && !theirs;
    facts.replaceChildren(...(ours ? saw('This one', ours) : []), ...(theirs ? saw(link.name, theirs) : []));
  }
  ways.addEventListener('change', draw);
  screens.open({ name: 'way', title: 'Direct connection', node, onClose() { ways.removeEventListener('change', draw); } });
  draw();
}

/** For a report: how each of these is connected, and what is known about why not directly. */
export function waysInWords(links) {
  const lines = links.flatMap(link => {
    const { way } = link;
    if (!way) return [];
    const reason = whyNot(way), seen = (name, x) => (x ? [`    ${name}: ${JSON.stringify(x)}`] : []);
    return [`  ${link.name}: ${way.relayed ? 'through the relay' : way.outside ? 'directly, over the internet' : way.relayed === false ? 'directly' : 'not known yet'}${reason ? `. No direct way: ${reason.kind}, ${reason.at}` : ''}`, ...seen('here', way.ours), ...seen('there', way.theirs)];
  });
  return lines.length ? `\n\nConnected devices\n${lines.join('\n')}` : '';
}
