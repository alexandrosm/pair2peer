#!/usr/bin/env node
// What somebody types to start a hub on this computer, and to change things about it. Everything else is in hub.mjs.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { POLICIES, policyOf } from '../src/access/policy.js';
import { APP, WEB_PORTS, startHub } from './hub.mjs';
import { People } from './people.mjs';
import { openPorts } from './portal.mjs';
import { qrText } from './print.mjs';
import { PORTS, isName, pickRadio, wifiOf } from './wifi.mjs';

const PROGRAM = `${APP}hub.tgz`;
const VERSION = typeof __P2P_VERSION__ === 'undefined' ? null : __P2P_VERSION__;
// How it was started, for when we say what else there is to type.
const byNpx = process.env.npm_command === 'exec', ME = !VERSION ? 'npm run hub --' : byNpx ? `npx ${PROGRAM}` : 'pair2peer-hub';
const isNewer = (a, b) => { const [x, y] = [a, b].map(v => /^(\d+)\.(\d+)\.(\d+)$/.exec(v ?? '')?.slice(1).map(Number)), at = x?.findIndex((n, i) => n !== y?.[i]) ?? -1; return !!y && at >= 0 && x[at] > y[at]; };
const OPTIONS = { name: 'string', wifi: 'string', state: 'string', app: 'string', link: 'string', address: 'string', port: 'string', web: 'string', here: 'boolean', offline: 'boolean', help: 'boolean' };
const policies = () => Object.entries(POLICIES).map(([name, { about }]) => `    ${name.padEnd(8)} ${about}`).join('\n');
const HELP = `A hub: a computer that is always there for your phones. They connect to it with one scan, find it again by themselves, and meet there.

  ${ME}                      starts it, and shows the code
  ${ME} policy party         who gets in from now on, also if it's running already:
${policies()}
  ${ME} people               who has been in
  ${ME} throw-out "Pixel 8"  this one doesn't get in any more, whatever code it has

For starting it:
  --name "Kitchen"     what it's called. It remembers that
  --wifi "Kitchen"     with a Wi-Fi of its own that goes by this name (on Linux, such as a Raspberry Pi). Then there's only that one's code. Whoever scans it is in the Wi-Fi, and the app comes up there by itself
  --here               only for phones in this network. Otherwise the same code is good from anywhere, and the hub asks the router to let them through
  --offline            without the internet altogether. Phones get the app from this computer
  --app <folder>       hand out a web page of your own instead of the demo
  --link <address>     and where that page is on the web, if it is
  --state <folder>     where it keeps its key, and who has been in. Otherwise that's ~/.pair2peer-hub
  --address, --port, --web   other than this computer's own address, UDP port 4434, and the first free TCP port from 8080 on

If phones don't get here, a firewall on this computer may be in the way. It has to let in UDP on the ports 4434, 4435 and 5353, and TCP on 8080. For its own Wi-Fi also UDP on 5301, and TCP on 8480.`;

function options() {
  try {
    const { values, positionals } = parseArgs({ allowPositionals: true, options: Object.fromEntries(Object.entries(OPTIONS).map(([name, type]) => [name, { type, ...(name === 'help' ? { short: 'h' } : {}) }])) });
    return { ...values, todo: positionals };
  } catch (err) {
    return stop(`${err.message.split('.')[0]}.\n\n${HELP}`);
  }
}
function stop(text, code = 1) {
  console.log(text);
  process.exit(code);
}

const given = options(), [todo = given.help ? 'help' : 'start', ...rest] = given.todo;
const state = path.resolve(given.state ?? path.join(os.homedir(), '.pair2peer-hub')), people = new People(state);
const aboutPolicy = () => `Who gets in${Object.hasOwn(POLICIES, String(people.policy)) ? ` (${people.policy})` : ''}: ${policyOf(people.policy).about}`;
const when = at => new Date(at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
const row = p => `  ${p.id.slice(0, 8)}  ${p.name.padEnd(24)} in since ${when(p.since)}, last seen ${when(p.seen)}`;

/**
 * Has the part that takes root make a Wi-Fi, and waits until it's there. Resolves to what startHub() wants to know about it, and close(). `lost()`: it's gone, and won't come back.
 */
async function makeWifi(name, lost) {
  if (process.platform !== 'linux') stop('The hub can make a Wi-Fi of its own only on Linux, such as on a Raspberry Pi.');
  if (!isName(name)) stop('--wifi takes the name of the Wi-Fi: up to 32 letters.');
  const radio = await pickRadio({ wait: 0 }).catch(err => stop(err.message)), typed = process.stdin.isTTY && process.stdout.isTTY;
  if (radio.alone && typed) {
    console.log(`This computer is in the Wi-Fi “${radio.connection}”, and has no other connection. For a Wi-Fi of its own it has to leave that one.${process.env.SSH_CONNECTION ? ' If that\'s how you have come in, you\'ll lose it, and the hub ends with it.' : ''}\nPress Enter to go on, or Ctrl+C to leave it as it is.`);
    const ask = readline.createInterface({ input: process.stdin });
    await new Promise(resolve => ask.once('line', resolve));
    ask.close();
  }
  const own = wifiOf(state, name), isRoot = process.getuid() === 0, program = ['pair2peer-wifi.mjs', 'wifi-root.mjs'].map(f => fileURLToPath(new URL(f, import.meta.url))).find(f => fs.existsSync(f));
  if (!isRoot && typed) console.log('Only an administrator may make a Wi-Fi, so this may ask for your password.');
  const child = spawn(isRoot ? process.execPath : 'sudo', [...isRoot ? [] : [process.execPath], program], { stdio: ['pipe', 'pipe', 'inherit'] }), ended = new Promise(resolve => child.once('exit', resolve));
  child.stdin.on('error', () => {});
  child.stdin.write(`${JSON.stringify({ name, password: own.password, address: own.address, internet: !given.offline })}\n`);
  let up = null, closing = false;
  await new Promise(resolve => {
    const isDown = why => { if (!up) stop(`The hub couldn't make a Wi-Fi: ${why}`); else if (!closing) lost(why); };
    child.once('error', err => isDown(err.code === 'ENOENT' ? 'that takes an administrator, and there\'s no sudo here. Start it as root.' : err.message));
    child.once('exit', () => isDown('it takes an administrator.'));
    readline.createInterface({ input: child.stdout }).on('line', line => {
      let msg; try { msg = JSON.parse(line); } catch { return; }
      if (msg.up) { up = msg.up; resolve(); } else if (msg.down) isDown(msg.down);
    });
  });
  const close = () => { closing = true; child.stdin.end(); return ended; };
  const ports = await openPorts(own.address, PORTS).catch(async err => { await close(); stop(`The hub couldn't make a Wi-Fi: ${err.message}`); });
  return { ...own, ports, close, again: mac => child.stdin.write(`${JSON.stringify({ again: mac })}\n`) };
}

const commands = {
  help: () => stop(HELP, 0),

  policy() {
    const [which] = rest;
    if (!Object.hasOwn(POLICIES, which ?? '')) stop(`${which ? `There's no policy "${which}".` : aboutPolicy()}\n\nThere are\n${policies()}`, which ? 1 : 0);
    people.policy = which;
    stop(aboutPolicy(), 0);
  },

  people() {
    const all = people.list.filter(p => !p.out);
    stop(all.length ? all.map(row).join('\n') : 'Nobody has been in yet.', 0);
  },

  'throw-out'() {
    const which = rest.join(' '), them = which ? people.find(which) : [];
    if (them.length === 1) {
      people.throwOut(them[0].id);
      stop(`${them[0].name} is out, and doesn't get in again, whatever code it has.`, 0);
    }
    const others = them.length ? them : people.list.filter(p => !p.out);
    stop(others.length ? `${them.length ? 'More than one goes by that' : which ? 'Nobody goes by that' : 'Who'}? Say one of these, or what its line starts with:\n${others.map(row).join('\n')}` : 'Nobody has been in yet.');
  },

  async start() {
    if (given.name) people.hub = given.name;
    const own = ['app', '../dist'].map(dir => fileURLToPath(new URL(dir, import.meta.url))).find(dir => fs.existsSync(path.join(dir, 'index.html')));
    const files = given.app ? path.resolve(given.app) : own ?? null;
    if (given.app && !fs.existsSync(path.join(files, 'index.html'))) stop(`There's no index.html in ${files}.`);
    const number = (name, usual) => { const n = given[name] === undefined ? usual : Number(given[name]); return Number.isInteger(n) && n > 0 && n < 65536 ? n : stop(`--${name} takes a port: a number below 65536.`); };
    const port = number('port', 4434);
    let shown = null, said = null, hub = null, wifi = null;
    const end = async code => { await Promise.race([hub?.close(), new Promise(resolve => setTimeout(resolve, 3000))]); await wifi?.close(); process.exit(code); };
    if (given.wifi !== undefined) wifi = await makeWifi(given.wifi, why => { console.log(`\nThe Wi-Fi is gone. ${why}`); end(1); });
    const name = people.hub ?? given.wifi ?? `Hub ${os.hostname().split('.')[0]}`;
    // The code is another one if this computer gets another address, or if the internet comes or goes.
    const show = () => {
      if (!hub) return;
      if (!given.app && hub.newest !== said && isNewer(hub.newest, VERSION)) {       // (npx goes on using what it has fetched once from an address)
        said = hub.newest;
        console.log(`\nThere's a newer version, ${said}. To get it, stop this one (Ctrl+C) and type\n  ${byNpx ? `npx ${PROGRAM}?${said}` : `npm install -g ${PROGRAM}`}`);
      }
      if (hub.label === shown) return;
      const first = shown === null;
      shown = hub.label;
      console.log(`\n${first ? `${name} is on.` : 'The code is another one now.'} Point a phone's camera at this:\n\n${process.stdout.isTTY ? `${qrText(shown)}\n\n` : ''}${shown}\n`);
      if (wifi) console.log(`It gets the phone into the Wi-Fi “${wifi.name}”, and there the app comes up by itself. Android says “Sign in to Wi-Fi network” first: tap that.\nIf nothing comes up, open http://${wifi.address} there. Without a camera: the password is ${wifi.password}\n`);
      else if (hub.hands && !given.offline && !given.app) console.log("There's no internet here, so phones get the app from this computer.\n");
    };
    try {
      hub = await startHub({
        name, port, state, files, address: given.address ?? null, app: given.app ? given.link ?? null : given.link ?? APP, id: given.app ? null : 'pair2peer',
        webPorts: given.web ? [number('web')] : WEB_PORTS, internet: given.offline ? false : null, outside: given.here || given.offline ? null : {}, wifi, changed: show,
      });
    } catch (err) {
      await wifi?.close();
      if (err.code !== 'EADDRINUSE') throw err;
      stop(`A hub is running on this computer already, or something else uses port ${port}. In that case choose another one, such as --port ${port + 6}.`);
    }
    show();
    const canType = process.stdin.isTTY && process.stdout.isTTY && !wifi;
    if (hub.outside && !wifi) console.log(`Phones that aren't in this network can use it, too. Somebody who is in has to let those in.${canType ? ' Or press Enter for a code that does, for the next 5 minutes.' : ''}\n`);
    console.log(`${aboutPolicy()}\nTo change that or anything else, see\n  ${ME} help\n`);
    // The code above is for good, so there may be pictures of it somewhere. This one somebody has to read right now.
    if (hub.outside && canType) process.stdin.on('data', () => console.log(`\nFor the next 5 minutes, from anywhere:\n\n${qrText(hub.shows)}\n`)).unref?.();
    // Say goodbye, and have the router close the way in. Twice: at once.
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(signal, () => end(0));
  },
};

if (!Object.hasOwn(commands, todo)) stop(`There's no "${todo}".\n\n${HELP}`);
await commands[todo]();
