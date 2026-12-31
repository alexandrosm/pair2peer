// Everything on the screen that it takes to connect, in one element: the code, the camera, hubs in the network, who is connected, who waits at the door, and
// what to do when it doesn't work. For apps that don't want to make that themselves. There's nothing here that another screen couldn't do as well: it's made of
// pair2peer.js, words.js and qr/.
//
//   mountPanel(p, document.querySelector('#connect'));

import { DIGITS } from './access/number.js';
import { Scanner, drawCode } from './qr/index.js';
import { wordsFor } from './words.js';

const TURN_MS = 2000;            // somebody has scanned the code. Mostly that's enough, but it can take a moment
const NEWS_MS = 8000;

// Fonts and colours are the app's own. It can set --p2p-accent and --p2p-on-accent as well.
const STYLE = `
:host { display: block; }
[hidden] { display: none !important; }
section { display: grid; gap: 14px; justify-items: center; text-align: center; max-width: 420px; margin: 0 auto; }
canvas, video { width: min(100%, 360px); border-radius: 12px; }
canvas { aspect-ratio: 1; background: #fff; transition: opacity .15s; }
canvas.old { opacity: .15; }
video { aspect-ratio: 4 / 3; object-fit: cover; background: #000; }
p, h3, ul { margin: 0; }
h3 { font-size: 1.1em; }
.status { min-height: 2.6em; line-height: 1.3; text-wrap: balance; }
.status[data-tone=turn] { font-weight: 600; }
.status[data-tone=warn], .status[data-tone=error], .wrong { color: #c2540a; color: light-dark(#a33b00, #ffb185); }
.box { width: 100%; box-sizing: border-box; display: grid; gap: 10px; justify-items: center; padding: 16px; border: 1px solid #8887; border-radius: 12px; }
.row { display: flex; flex-wrap: wrap; gap: 10px; justify-content: center; }
.who { width: 100%; display: grid; gap: 8px; }
.who div { display: flex; align-items: center; justify-content: space-between; gap: 12px; text-align: left; }
.number { font-size: 2.6em; font-weight: 700; letter-spacing: .15em; margin-right: -.15em; font-variant-numeric: tabular-nums; }
ul { text-align: left; padding-left: 1.2em; display: grid; gap: 6px; }
button, input { font: inherit; min-height: 44px; border-radius: 10px; padding: 0 16px; box-sizing: border-box; border: 1px solid #888c; background: transparent; color: inherit; }
button { cursor: pointer; }
button.main { background: var(--p2p-accent, #1558d6); color: var(--p2p-on-accent, #fff); border-color: transparent; }
button:focus-visible, input:focus-visible { outline: 3px solid var(--p2p-accent, #1558d6); outline-offset: 2px; }
input { width: 7em; text-align: center; font-size: 1.4em; letter-spacing: .2em; }`;

const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter(Boolean));
  return node;
};
const button = (textContent, onclick, className = '') => el('button', { type: 'button', textContent, onclick, className });
const list = items => (items.length ? el('ul', {}, ...items.map(textContent => el('li', { textContent }))) : null);

/** Put it into `where`. `p`: the Pair2Peer. `link`: offer to send a link, for somebody who is elsewhere. Returns a function that takes it away. */
export function mountPanel(p, where, { link = true } = {}) {
  const say = wordsFor({ app: p.app }), canScan = !!navigator.mediaDevices?.getUserMedia, ends = [];
  const canvas = el('canvas', { className: 'old', role: 'img', ariaLabel: 'The code of this device' }), video = el('video', { hidden: true }), status = el('p', { className: 'status', role: 'status' });
  const acts = el('div', { className: 'row' }), boxes = el('div', { style: 'display: contents' }), who = el('div', { className: 'who', role: 'group', ariaLabel: 'Connected devices' });
  const root = where.shadowRoot ?? where.attachShadow({ mode: 'open' });
  root.replaceChildren(el('style', { textContent: STYLE }), el('section', {}, boxes, who, canvas, status, video, acts));
  const camera = canScan ? new Scanner(video, { onCode: bytes => p.scan(bytes) }) : null;

  let elsewhere = false;                     // another tab is dealing with the link that has opened this one
  let open = true;                           // with somebody here, the code is out of the way until they want it
  let news = null, timer = null;             // what has just happened, for as long as it's worth showing
  function show({ text, tone, ms = NEWS_MS }) {
    clearTimeout(timer);
    news = text ? { text, tone } : null;
    timer = setTimeout(() => { news = null; draw(); }, ms);
    draw();
  }

  async function scan(on = true) {
    if (!camera) return;
    video.hidden = !on;
    p.scanning = on;
    if (!on) camera.stop();
    else if (!camera.running) {
      try { await camera.start(); } catch (err) {
        console.warn('Camera unavailable:', err.name, err.message);
        video.hidden = true;
        show({ text: err.name === 'NotAllowedError' ? 'The camera is blocked. Allow it for this site in the browser\'s settings.' : 'The camera doesn\'t start.', tone: 'warn' });
      }
    }
    draw();
  }
  async function send() {
    const invitation = p.invite();
    if (!invitation) return show({ text: 'A link takes the internet, and this device isn\'t online.', tone: 'warn' });
    try {
      if (navigator.share) await navigator.share({ title: `Connect with me in ${p.app}`, url: invitation.link });
      else await navigator.clipboard.writeText(invitation.link);
      show({ text: `${navigator.share ? 'Link sent.' : 'Link copied. Send it to them.'} It connects as soon as they open it.` });
    } catch {
      invitation.cancel();
    }
  }

  function choices(all) {
    acts.hidden = !all.length;
    if (all.map(([text]) => text).join('\n') !== [...acts.children].map(b => b.textContent).join('\n')) acts.replaceChildren(...all.map(([text]) => button(text)));
    all.forEach(([, onclick, className = ''], i) => Object.assign(acts.children[i], { onclick, className }));
  }
  function people(all) {
    who.hidden = !all.length;
    if (all.map(d => `${d.id} ${d.name}`).join('\n') === who.dataset.now) return;
    who.dataset.now = all.map(d => `${d.id} ${d.name}`).join('\n');
    who.replaceChildren(...all.map(d => el('div', {}, el('span', { textContent: d.name }), button('Disconnect', () => p.links.find(l => l.id === d.id)?.disconnect()))));
  }

  // What these show can change under somebody's finger, so each stays the same as long as it's about the same.
  const shown = new Map();                   // what it's about -> { node, draw() }
  function box(it, make) {
    if (!shown.has(it)) shown.set(it, make(it));
    const { node, draw } = shown.get(it);
    draw();
    return node;
  }

  const doorBox = door => {
    const title = el('h3'), text = el('p'), number = el('p', { className: 'number' }), wrong = el('p', { className: 'wrong', role: 'status' });
    const input = el('input', { inputMode: 'numeric', maxLength: DIGITS, autocomplete: 'off', ariaLabel: 'The number on the other device', oninput() {
      if (!new RegExp(`^\\d{${DIGITS}}$`).test(input.value)) return;
      if (door.enter(input.value) === false && !door.over) wrong.textContent = say.wrong(door);
      input.value = '';
    } });
    const no = button('', () => (door.asks ? door.refuse() : p.disconnect(door.device)));
    return { node: el('div', { className: 'box', role: 'group' }, title, text, number, input, wrong, no), draw() {
      const words = say.door(door);
      title.textContent = words.title;
      text.textContent = words.text;
      number.textContent = door.number ?? '';
      number.hidden = !door.number;
      input.hidden = !door.asks || !door.canShow;
      if (door.hub && door.tries < 3) wrong.textContent = say.wrong(door);
      no.textContent = words.no ?? 'Cancel';
    } };
  };
  const troubleBox = trouble => {
    const { title, text, steps, allow } = say.trouble(trouble);
    const ask = allow && button(allow, () => (trouble.kind === 'camera' ? scan().then(trouble.again) : trouble.allow()), 'main');
    const node = el('div', { className: 'box', role: 'alertdialog', ariaLabel: title }, el('h3', { textContent: title }), el('p', { textContent: text }), list(steps),
      el('div', { className: 'row' }, ask, button(trouble.early ? 'Not now' : 'Try again', trouble.again, ask ? '' : 'main')));
    return { node, draw() {} };
  };
  const relayBox = device => {
    const node = el('div', { className: 'box', role: 'group' }), use = button('', () => device.useRelay(!device.agreed.here));
    let last = null;
    return { node, draw() {
      const { text, steps = [] } = say.way(device) ?? { text: 'Looking for a private connection…' }, { here, there } = device.agreed;
      use.textContent = here ? 'Cancel' : 'Use it all the same';
      const words = JSON.stringify([device.name, text, steps, here, there]);
      if (words === last) return;
      last = words;
      node.replaceChildren(...[el('h3', { textContent: `Only a relay between here and the ${device.name}` }), el('p', { textContent: text }), list(steps),
        el('p', { textContent: here ? 'Somebody there has to agree as well.' : there ? 'Somebody there wants to use it all the same.' : 'What you send would go through a server on the internet. It can\'t read any of it.' }), use].filter(Boolean));
    } };
  };

  function draw() {
    const { state, trouble, nearby, parted, connected, devices } = p;
    const all = [
      ...(trouble ? [[trouble, troubleBox]] : []),
      ...p.doors.map(door => [door, doorBox]),
      ...p.pending.filter(d => !d.door && d.direct === false).map(d => [d, relayBox]),
    ];
    for (const key of shown.keys()) if (!all.some(([it]) => it === key)) shown.delete(key);
    const nodes = all.map(([it, make]) => box(it, make));
    if (nodes.length !== boxes.childElementCount || nodes.some((node, i) => node !== boxes.children[i])) {
      boxes.replaceChildren(...nodes);
      nodes[0]?.scrollIntoView({ block: 'nearest' });
    }

    // Whatever these are about comes first.
    const free = !all.length, wanted = free && !['full', 'off', 'waiting', 'alone', 'unable'].includes(state), code = wanted && open;
    const { text, tone } = news ?? (elsewhere ? { text: 'You opened this link before, and it goes on in that tab. You can close this one.', tone: 'info' } : connected && !open ? { text: '', tone: 'info' } : say.state(p, { camera: canScan, facing: !!camera?.running && camera.front }));
    if (status.textContent !== text) status.textContent = text;
    status.dataset.tone = tone;
    status.hidden = !free || !text;
    canvas.hidden = !code;
    p.onScreen = code;
    if (!code && !video.hidden) scan(false);
    people(devices);
    choices(elsewhere ? [['Use this tab as well', () => { elsewhere = false; p.resume(); }]]
      : ['waiting', 'alone'].includes(state) ? [['Stop waiting', () => p.renew()]]
      : wanted && !open ? [['Add another device', () => { open = true; draw(); }]] : code ? [
      camera && [video.hidden ? 'Scan a code' : 'Stop the camera', () => scan(video.hidden), video.hidden ? 'main' : ''],
      link && p.online && ['Send a link', send],
      parted.length > 0 && !p.connected && [`Reconnect to ${parted.at(-1)}`, () => p.reconnect()],
      ...nearby.map(hub => [`${hub.found === 'guest' ? 'Join' : 'Ask to join'} ${hub.name}`, () => p.join(hub)]),
      connected && ['Done', () => { open = false; draw(); }],
    ].filter(Boolean) : []);
  }

  const on = (type, fn) => ends.push(p.on(type, fn));
  on('preparing', () => {
    open ||= !p.connected;
    canvas.classList.add('old');
  });
  on('code', code => {
    drawCode(canvas, code);
    canvas.classList.remove('old');
  });
  on('scanned', () => setTimeout(() => { if (p.state === 'scanned' && open) scan(); }, TURN_MS));
  on('news', it => show(say.news(it)));
  on('device', ({ name }) => {
    open = false;
    show({ text: `The ${name} is connected.` });
  });
  on('elsewhere', () => {
    elsewhere = true;
    draw();
  });
  on('change', draw);
  if (p.code) drawCode(canvas, p.code);
  canvas.classList.toggle('old', !p.code);
  p.scanning = false;
  draw();
  return () => {
    for (const end of ends) end();
    clearTimeout(timer);
    camera?.stop();
    p.onScreen = true;
    root.replaceChildren();
  };
}
