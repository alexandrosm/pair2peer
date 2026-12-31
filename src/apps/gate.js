// A device that we're connected to, but only through a relay: what's in the way of a private connection, what to do about that on
// which of the two, and a way to use it all the same. As long as somebody does, there's a red margin and a bar at the top.
// What is behind it: ../group/ways.js finds out, and ../access/gate.js keeps the app from using it before.

import { wayInWords } from '../net/advice.js';
import { askForLocalNetwork, describeDevice } from '../net/trouble.js';
import { Gate } from '../access/gate.js';
import { whyNot } from '../group/ways.js';
import { listed } from '../rooms/rooms.js';
import { button, el } from './dom.js';
import { doorOf } from './door.js';

const TOO_SOON_MS = 1000;        // the button for it may come up right under a finger that was after something else
const LOOKING_MS = 15000;        // no try takes longer
const LATE_MS = 12000;           // by then both of them have had their say, or else one of them doesn't
const PRIVATE_MS = 5000;         // how long to say that it's private now

/** What to say about its connection next to its name, if there is something to say. */
export const wayOf = link => (link.way?.relayed ? 'not private, through a relay' : link.way?.outside ? 'directly, over the internet' : '');

const the = link => (link.hello ? `the ${link.name}` : 'the other device');
const why = link => { const found = whyNot(link.way); return found && wayInWords(found, link.way.ours, link.way.theirs, link.name, link.asks); };

const lost = link => link.session?.phase === 'interrupted';
const late = ({ way }) => Math.max(0, way.began + LATE_MS - performance.now());

/** The same for one that the app can't use yet. */
export const gateOf = link => (lost(link) ? 'Reconnecting…' : Gate.atDoor(link) ? doorOf(link) : Gate.waits(link) ? 'Waiting for someone to agree there' : link.gate?.theirs ? 'Someone there wants to go on without a private connection'
  : why(link)?.text ?? (link.way?.ours && !link.way.ours.early ? 'No private connection yet' : 'Looking for a private connection…'));

// Both of them, the direct way with what's in the way, and the way around by a relay.
const PICTURE = `<svg viewBox="0 -4 240 96" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round">
  <rect x="14" y="34" width="28" height="50" rx="5.5"/><path d="M25 77h6"/><rect x="198" y="34" width="28" height="50" rx="5.5"/><path d="M209 77h6"/>
  <path class="gate-direct" d="M56 60h128"/><path class="gate-cross" d="m112 52 16 16M128 52l-16 16"/>
  <path class="gate-around" d="M30 26C46 12 70 10 98 13M142 13c28-3 52-1 68 13"/><path class="gate-cloud" d="M110 21a7.5 7.5 0 0 1 .6-15 10.5 10.5 0 0 1 19.8 1.4A6.8 6.8 0 0 1 130 21z"/></svg>`;

function saw(name, { ours, outside = [], seen, permission, kept, device, via }) {
  const words = [
    describeDevice(device), ours.length ? ours.join(', ') : 'hides its address', outside.length && `${outside.join(', ')} from outside`, via && `sends over ${via === 'wifi' ? 'Wi-Fi' : via}`,
    seen ? `called ${seen.sent} times, ${seen.answered} answered. Heard ${seen.heard}` : 'hasn\'t tried yet', permission && `local network ${permission === 'prompt' ? 'not asked for yet' : permission}`,
    kept === true ? 'the system blocks the browser' : kept === false && 'the system lets it through',
  ];
  return [el('dt', { textContent: name }), el('dd', { textContent: words.filter(Boolean).join(' · ') })];
}

/**
 * All about the connection to one device. `ways`: see ../group. `gate`: see ../access. `onReport()`: somebody wants to know everything. `onDisconnect()`:
 * they've had enough of it. Returns { node, draw() }. Draw it whenever something about `link` has changed.
 */
export function gateView({ link, ways, gate, onReport, onDisconnect }) {
  const picture = el('div', { className: 'gate-picture', 'aria-hidden': 'true', innerHTML: PICTURE });
  const title = el('h2', { id: 'gate-title' }), about = el('p', { id: 'gate-about' }), cause = el('p', { id: 'gate-cause', className: 'way-text' });
  const expect = el('p', { className: 'hint' }), steps = el('ul', { id: 'gate-steps', className: 'steps' }), trying = el('p', { id: 'gate-trying', className: 'gate-trying' });
  let asked = null;              // what we're waiting for after a tap on it
  const allow = button('', async () => {
    const { allow: { what } } = why(link);
    allow.disabled = true;
    asked = null;
    try {
      if (what === 'camera') await showAddress();
      else await askForLocalNetwork(link.way.ours.ours, link.way.ours.theirs ?? []);
    } catch (err) {
      console.warn('Not allowed:', err?.name, err?.message);
      asked = 'It wasn\'t allowed. You can change that in the browser\'s settings for this page.';
    }
    allow.disabled = false;
    ways.now(link);
    draw();
  }, { id: 'gate-allow', className: 'wide' });
  // Some browsers tell where this device is only while the camera is on.
  async function showAddress() {
    const camera = await navigator.mediaDevices.getUserMedia({ video: true });
    setTimeout(() => { for (const track of camera.getTracks()) track.stop(); }, LOOKING_MS);
  }

  const wish = el('p', { id: 'gate-wish', className: 'notice' });
  const use = button('Use non-private connection', () => gate.use(link), { id: 'use-anyway', className: 'wide risky', disabled: true });
  setTimeout(() => { use.disabled = false; }, TOO_SOON_MS);
  const means = el('p', { className: 'fine', textContent: 'Everything then goes through the relay. It can\'t read any of it, but it sees both devices\' addresses and how much they send.' });
  const back = button('', () => gate.use(link, false), { id: 'gate-back', className: 'wide secondary' });
  const report = button('Test both', onReport, { className: 'secondary' }), leave = button('Disconnect', onDisconnect, { id: 'gate-disconnect', className: 'secondary' });
  const facts = el('dl', { className: 'facts' }), details = el('details', { className: 'panel' }, el('summary', { textContent: 'What each of them saw' }), facts);
  const node = el('div', { className: 'gate' }, picture, el('div', { className: 'gate-news', 'aria-live': 'polite' }, title, about, cause), expect, allow, steps, trying,
    el('div', { className: 'gate-foot' }, wish, use, means, back, el('div', { className: 'row' }, report, leave), details));

  const say = (node, text) => { if (node.textContent !== (text || '')) node.textContent = text || ''; node.hidden = !text; };
  function draw() {
    const { way, gate: state } = link, away = lost(link), direct = way?.relayed === false, waits = Gate.waits(link), { ours, theirs } = way ?? {};
    const reason = way?.relayed && !away ? why(link) : null;
    node.dataset.state = direct ? 'direct' : state?.open ? 'used' : reason ? 'blocked' : 'looking';
    say(title, away ? `Trying to reach ${the(link)} again…` : direct ? 'Connected directly now' : state?.open ? 'Not a private connection' : reason ? 'No private connection yet' : 'Looking for a private connection…');
    say(about, away ? 'The connection was interrupted. After changing to another Wi-Fi that\'s normal: they find each other again by themselves.'
      : direct ? `There's nothing in between this device and ${the(link)} any more.`
      : state?.open ? `What you send ${the(link)} goes through a relay on the internet. It can't read any of it, but it sees both devices' addresses and how much they send.`
        : `So far, ${the(link)} can only be reached through a relay on the internet. It's used to find out why, and for nothing else.`);
    say(cause, reason?.text);
    say(expect, asked ?? (reason?.allow ? reason.allow.expect : ''));
    allow.hidden = !reason?.allow;
    allow.textContent = reason?.allow ? reason.allow.label : '';
    const todo = reason?.steps ?? [];
    if ([...steps.children].map(li => li.textContent).join('\n') !== todo.join('\n')) steps.replaceChildren(...todo.map(textContent => el('li', { textContent })));
    say(trying, direct || away ? '' : state?.open ? 'Still trying to connect directly. Once that works, the red margin goes away.'
      : reason ? 'Trying again all the time. Once it works, the app opens by itself.'
        : late(link) ? 'This takes a few seconds.' : `Nothing from ${the(link)} so far. Is this page open there, with the screen on?`);
    const [asks, waiting, uses] = [!direct && !state?.open && !state?.ours, !direct && waits, !direct && !!state?.open];
    say(wish, asks && state?.theirs ? `Someone at ${the(link)} wants to go on without a private connection.` : waiting ? `Now tap “Use non-private connection” on ${the(link)} as well.` : '');
    use.hidden = means.hidden = !asks;
    back.hidden = !waiting && !uses;
    back.textContent = uses ? 'Stop using it' : 'Cancel';
    details.hidden = direct || (!ours && !theirs);
    facts.replaceChildren(...(ours ? saw('This one', ours) : []), ...(theirs ? saw(link.name, theirs) : []));
  }
  draw();
  if (link.way) setTimeout(draw, late(link) + 100);
  return { link, node, draw, kind: 'gate' };
}

/**
 * The red margin, and the bar that says what it means. `bar`: the element in index.html. `onOpen(link)`: somebody wants to know more, or to
 * do something about it.
 */
export function mountExposed({ bar, onOpen }) {
  const text = el('p', { id: 'exposed-text', role: 'status' }), more = button('Fix', () => onOpen(links[0]), { id: 'exposed-fix' });
  const theme = document.querySelector('meta[name="theme-color"]'), color = theme.content;
  let links = [], timer = null;
  bar.append(text, more);
  const say = words => { if (text.textContent !== words) text.textContent = words; };

  return {
    /** `now`: the devices that this screen, or something that goes on behind it, reaches only through a relay. `all`: does that go for everyone here? */
    show(now, all) {
      links = now;
      const is = links.length > 0;
      document.body.toggleAttribute('data-exposed', is);
      theme.content = is ? getComputedStyle(bar).getPropertyValue('--exposed').trim() : color;
      if (is) {
        clearTimeout(timer);
        timer = null;
        say(all ? 'Not private: goes through a relay' : `Not private with ${listed(links.map(the))}: goes through a relay`);
      }
      bar.dataset.tone = is ? 'exposed' : 'ok';
      more.hidden = !is;
      bar.hidden = !is && timer === null;
    },
    /** `link` isn't one of them any more, because it's connected directly now. */
    relief(link) {
      clearTimeout(timer);
      say(`Private now: directly connected to ${the(link)}`);
      timer = setTimeout(() => { timer = null; bar.hidden = !links.length; }, PRIVATE_MS);
    },
  };
}

/** For a report: how each of these is connected, and what is known about why not directly. */
export function waysInWords(links) {
  const lines = links.flatMap(link => {
    const { way } = link;
    if (!way) return [];
    const reason = whyNot(way), seen = (name, x) => (x ? [`    ${name}: ${JSON.stringify(x)}`] : []);
    const how = way.relayed ? `through the relay, ${link.gate?.open ? 'and used all the same' : 'only to find out why'}` : way.outside ? 'directly, over the internet' : way.relayed === false ? 'directly' : 'not known yet';
    return [`  ${link.name}: ${how}${reason ? `. No direct way: ${reason.kind}, ${reason.at}` : ''}`, ...seen('here', way.ours), ...seen('there', way.theirs)];
  });
  return lines.length ? `\n\nConnected devices\n${lines.join('\n')}` : '';
}
