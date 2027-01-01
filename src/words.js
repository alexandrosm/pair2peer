// What to tell people, in plain English: how it stands with the next device, what has just happened, and why something doesn't work and what they can do about
// it. Apart from pair2peer.js, since an app may have words of its own, or another language.
//
//   const say = wordsFor({ app: 'Chess' });
//   p.on('change', () => { status.textContent = say.state(p).text; });
//   p.on('news', news => toast(say.news(news).text));
//   p.on('trouble', trouble => { if (trouble) dialog(say.trouble(trouble)); });
//   p.on('door', door => dialog(say.door(door)));

import { pageFrom } from './codec/link.js';
import { NO_NETWORK, RELAY, TROUBLE, wayInWords } from './net/advice.js';
import { whyNot } from './group/ways.js';

// `tone`: 'info', 'warn' or 'error'. Or 'turn': whoever holds this device has to do something now. `ms`: for how long it's worth showing.
const words = (text, tone = 'info', ms = 0) => ({ text, tone, ...(ms && { ms }) });

const age = minutes => {
  const [n, unit] = minutes < 60 ? [minutes, 'minute'] : minutes < 48 * 60 ? [Math.floor(minutes / 60), 'hour'] : [Math.floor(minutes / 1440), 'day'];
  return n > 1 ? `${n} ${unit}s` : unit === 'hour' ? 'an hour' : `a ${unit}`;
};
const NEWER = app => `That code comes from a newer version of ${app}. Reload this page to update.`;

// On an iPhone all browsers are Safari inside, so it's no use to try another one.
const isApple = ({ userAgent = '', maxTouchPoints = 0 } = globalThis.navigator ?? {}) => /iPhone|iPad/.test(userAgent) || (/Macintosh/.test(userAgent) && maxTouchPoints > 1);
// The window in which it shows a page by itself, after joining a Wi-Fi such as a hub's own, isn't Safari.
const isSheet = () => isApple() && !/Safari\//.test(globalThis.navigator.userAgent);

// By p.state. `us`: the name of the app.
const STATE = {
  starting: () => 'Preparing your code…',
  ready: ({ connected, camera, wifi }) => (wifi ? `To add another phone, point its camera at this code. It joins the Wi-Fi “${wifi}”, and ends up here` : connected ? 'To add another device, scan this code with it'
    : camera ? 'Scan this code with the other phone' : 'Let the other phone scan this code'),
  answered: ({ camera, facing }) => (!camera ? 'Almost there. Let the other phone scan this code'
    : facing ? 'Got it. Stay face to face: their camera has to see this code too' : 'Got it. Now let their camera see this code'),
  scanned: () => 'Your turn: point this phone at their screen',
  hub: ({ away }) => (away ? 'The hub doesn\'t answer. Is it on, and online? If not, this device has to be on the same Wi-Fi.'
    : 'The hub doesn\'t answer. Is this device on the same Wi-Fi as the hub? Join it, then scan again.'),
  connecting: () => 'Connecting…',
  waiting: ({ us }) => `Waiting for the other device. It connects as soon as ${us} is open there`,
  alone: () => 'This device isn\'t online. The link works as soon as it is',
  full: ({ max, single, devices }) => (single ? 'This browser can only connect to one device at a time.' : max > 2 ? `That's everyone there's room for: ${max} devices.`
    : devices.length ? `Connected to the ${devices[0].name}` : ''),
  unable: () => (pageFrom() && isSheet() ? `This window can't connect to other devices. Close it, but stay in the Wi-Fi, and open ${globalThis.location.host} in Safari.`
    : isApple() ? 'This browser can\'t connect to other devices, probably because of Lockdown Mode. Safari can turn that off for this page alone (page menu → Website Settings), which takes away some protection.'
    : 'This browser can\'t connect to other devices. Open this page in Chrome, Firefox or Safari.'),
};
const TURN = ['scanned', 'answered', 'hub'];

// By `kind`. `there`: what to call the place where somebody has switched off the internet.
const NEWS = {
  here: ({ link }) => (link ? words('That one is connected already.', 'info', 4000) : words('That one is connected already. Scan the next one.', 'info', 3000)),
  gone: ({ link }) => words(link ? 'Someone else has used that link. Ask them for a new one.' : 'That code has just been used. Scan the new one on their screen.', 'warn', 8000),
  old: ({ minutes, sure }) => (sure ? words(`That code is more than ${age(minutes)} old, so nobody answers there. Ask them for a new one.`, 'warn', 12000)
    : words(`That code is more than ${age(minutes)} old. If it's only a picture, ask them for a new one.`, 'warn', 8000)),
  owner: ({ name }) => words(`You were the first one at ${name}, so you can say who gets in there. Tap it.`, 'ok', 12000),
  slow: ({ anywhere, hub }) => (anywhere ? words(hub ? 'Still connecting… It\'s quicker on the Wi-Fi that the hub is on.' : 'Still connecting…', 'info', 10000)
    : words('Still connecting… Both devices need to be on the same network; guest Wi-Fi often keeps devices apart.', 'warn', 10000)),
  retry: ({ both, failures, anywhere }) => words(both ? 'It didn\'t connect. Looking for the reason…'
    : `That attempt didn't connect, so here is a fresh code.${failures >= 2 && !anywhere ? ' Are both devices on the same Wi-Fi?' : ''}`, 'warn', 6000),
  failed: ({ error }) => words(`Couldn't prepare a pairing code (${error?.message || error}).`, 'error'),
  invalid: ({ wifi }, us) => (wifi ? words(`That's the code of the Wi-Fi “${wifi}”. Only this phone's own camera app can use it. If it's a hub's, ${us} comes up by itself there.`, 'warn', 8000) : words(`That QR code isn't a ${us} code.`, 'warn', 2500)),
  unsupported: (_, us) => words(NEWER(us), 'error', 8000),
  stale: () => words('That code answers an older one. Point their phone at this screen instead', 'turn', 5000),
  error: ({ error }) => words(`Couldn't use that code: ${error?.message || 'unknown error'}.`, 'warn', 4000),
  // The code of a link that has brought us here.
  unused: ({ result, link }, us, there) => words(result === 'own-code' ? link ? 'That is your own link. Open it on the other device.' : 'That was this device\'s own code. Scan it with the other one.'
    : result === 'offline' ? `That link needs the internet, and that is switched off ${there}.`
    : result === 'unsupported' ? NEWER(us)
    : 'That link\'s code couldn\'t be used. Scan the other screen instead.', 'warn', 6000),
  refused: ({ ours, why, name }) => words(!ours ? why === 'number' ? 'That was the wrong number too often. Try again.' : why === 'closed' ? `The ${name} lets nobody new in.` : 'They didn\'t let this device in.'
    : why === 'number' ? 'That wasn\'t the number on its screen, so it didn\'t get in.' : why === 'closed' ? 'A device wanted to connect, but nobody new gets in.' : `The ${name} didn't get in.`, 'warn', 8000),
  'other-app': ({ app, name }, us) => words(`The ${name} has ${app} open, and this device ${us}. It takes the same on both.`, 'warn', 8000),
};

const LEFT = ['', ' One try left.', ' Two tries left.'];

/** All of that for an app that is called `app`. `settings`: can people switch off the internet in it, and enter a relay? */
export function wordsFor({ app: us = 'this app', settings = false } = {}) {
  // Those about the network are the demo's own.
  const named = x => (typeof x === 'string' ? x.replaceAll('pair2peer', us) : Array.isArray(x) ? x.map(named)
    : x && typeof x === 'object' ? Object.fromEntries(Object.entries(x).map(([key, value]) => [key, named(value)])) : x);
  return {
    /** How it stands, as { text, tone }. `p`: the Pair2Peer. `camera`: can somebody scan with this device? `facing`: do both cameras see the other screen? */
    state(p, { camera = true, facing = false } = {}) {
      const { state, connected, max, single, devices } = p, waits = p.doors.find(d => d.asks && d.device);
      if (waits) return words(`${waits.name} is waiting. What number does it show?`, 'turn');
      if (state === 'no-network') return words(p.phase === 'offering' ? NO_NETWORK.title : `${NO_NETWORK.title}. ${NO_NETWORK.text}`, 'warn');
      return words(STATE[state]?.({ connected, camera, facing, max, single, devices, us, away: p.online && p.internet, wifi: p.code?.wifi }) ?? '', TURN.includes(state) ? 'turn' : state === 'unable' ? 'warn' : 'info');
    },

    /** What has just happened, as { text, tone, ms }. */
    news: news => NEWS[news.kind]?.(news, us, settings ? 'in Settings' : 'here') ?? words(''),

    /** Why it didn't connect, as { title, text, steps, allow }. `allow`: what the button for that says, if there's something to ask for. Or null. */
    trouble(trouble) {
      const { title, text, steps, allow } = TROUBLE[trouble.kind](trouble);
      // Once refused, only the browser's own settings can change it. Before that, it can ask.
      const ask = allow ?? (trouble.kind === 'blocked' && trouble.permission === 'prompt' ? 'Allow the local network' : null);
      return named({ title, text, steps: steps.filter(step => settings || step !== RELAY), allow: ask });
    },

    /** Who waits at a door, as { title, text, no }. `no`: what a button says that turns it away. Null if it's us who wait. */
    door(door) {
      const { name, hub, device } = door;
      if (door.asks && hub) return { title: `${name} wants to join ${hub.name}`, text: `${door.away ? 'It isn\'t in this network. ' : ''}It shows a number. Type that in to let it in.`, no: 'Don\'t let it in' };
      if (door.asks) return {
        title: `${name} wants to connect`, no: 'Don\'t connect',
        text: door.canShow ? `It ${door.hasCode ? 'has your code' : 'has been here before'}, and shows a number now. Type that in to connect it.`
          : `It runs ${us} ${device.version}, which can't show a number yet. It updates itself when it's opened there with internet.`,
      };
      // Only a hub asks others, since there's nobody holding it.
      const named = device?.hello || name !== 'Device', alone = door.asked === 0, there = named ? name : 'other device';
      return {
        no: null,
        title: alone ? `Nobody is there who could let you in${named ? ` to ${name}` : ''}` : door.thinks ? 'Waiting to be let in' : 'Show them this number',
        text: alone ? `It goes on as soon as somebody is.${device.session?.shown.found ? ' If there\'s a code on it, you can also scan that.' : ''}`
          : door.thinks ? `That's up to the ${there}.`
          : door.asked !== null ? `Someone who's connected to ${named ? name : 'it'} types it in, and you're in, too.` : `Somebody types it in on the ${there}, and you're connected.`,
      };
    },
    /** What somebody has typed in wasn't the number. */
    wrong: door => `That's not the number.${LEFT[door.tries] ?? ''}`,

    /** Why there's only a relay between us and `device`, as { text, steps, allow }. Null as long as nobody knows, or if there's none. */
    way(device) {
      const found = device.way?.relayed ? whyNot(device.way) : null;
      return found && named(wayInWords(found, device.way.ours, device.way.theirs, device.name, device.asks));
    },
  };
}
