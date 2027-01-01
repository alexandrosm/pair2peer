#!/usr/bin/env node
// What somebody types to start a hub on this computer, and to change things about it. Everything else is in hub.mjs.

import dgram from 'node:dgram';
import fs from 'node:fs';
import net from 'node:net';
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
import { SOCKET, STAYS, stay } from './stay.mjs';
import { PORTS, isName, pickRadio, wifiOf } from './wifi.mjs';

// Node 20, which is what Debian 13 and Raspberry Pi OS have, knows WebSockets only if it's told to, and the letters from elsewhere need them (outside.mjs). So start once more like that.
if (typeof WebSocket === 'undefined' && !process.execArgv.includes('--experimental-websocket')) {
  const again = spawn(process.execPath, ['--experimental-websocket', '--no-warnings', ...process.execArgv, ...process.argv.slice(1)], { stdio: 'inherit' });
  for (const signal of ['SIGTERM', 'SIGHUP']) process.on(signal, () => again.kill(signal));
  process.on('SIGINT', () => {});                // (Ctrl+C reaches both)
  await new Promise(resolve => again.once('exit', code => resolve(process.exit(code ?? 1))));
}

const PROGRAM = `${APP}hub.tgz`;
const VERSION = typeof __P2P_VERSION__ === 'undefined' ? null : __P2P_VERSION__;
// How it was started, for when we say what else there is to type.
const byNpx = process.env.npm_command === 'exec', ME = !VERSION ? 'npm run hub --' : byNpx ? `npx ${PROGRAM}` : 'pair2peer-hub';
const isNewer = (a, b) => { const [x, y] = [a, b].map(v => /^(\d+)\.(\d+)\.(\d+)$/.exec(v ?? '')?.slice(1).map(Number)), at = x?.findIndex((n, i) => n !== y?.[i]) ?? -1; return !!y && at >= 0 && x[at] > y[at]; };
const OPTIONS = { name: 'string', wifi: 'string', state: 'string', app: 'string', link: 'string', address: 'string', port: 'string', web: 'string', here: 'boolean', offline: 'boolean', help: 'boolean', stays: 'boolean' };
const policies = () => Object.entries(POLICIES).map(([name, { about }]) => `    ${name.padEnd(8)} ${about}`).join('\n');
const HELP = `A hub: a computer that is always there for your phones. They connect to it with one scan, find it again by themselves, and meet there.

  ${ME}                      starts it, and shows the code
  ${ME} install              it starts with this computer from now on, with the options that you add here
  ${ME} uninstall            and now it doesn't any more
  ${ME} code                 shows the code once more
  ${ME} policy party         who gets in from now on, also if it's running already:
${policies()}
  ${ME} people               who has been in
  ${ME} throw-out "Pixel 8"  this one doesn't get in any more, whatever code it has
  ${ME} take-back "Pixel 8"  and now it does again, like anybody else
  ${ME} owner "Pixel 8"      this one can change all of that, too, from its phone. The first one that gets in can do so anyway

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

const typed = options(), [todo = typed.help ? 'help' : 'start', ...rest] = typed.todo;
const state = path.resolve(typed.state ?? path.join(os.homedir(), '.pair2peer-hub')), people = new People(state);
// Has it been started by the computer, and not by somebody who is looking? Then it goes by what it has been installed with.
const stays = !!typed.stays || !!process.env[STAYS], keep = (name, what) => { fs.mkdirSync(state, { recursive: true, mode: 0o700 }); fs.writeFileSync(path.join(state, name), `${JSON.stringify(what, null, 2)}\n`, { mode: 0o600 }); };
const kept = name => { try { return JSON.parse(fs.readFileSync(path.join(state, name), 'utf8')); } catch { return null; } };
const given = { ...stays && kept('options.json'), ...typed };
const aboutPolicy = () => `Who gets in${Object.hasOwn(POLICIES, String(people.policy)) ? ` (${people.policy})` : ''}: ${policyOf(people.policy).about}`;
const when = at => new Date(at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
const row = p => `  ${p.id.slice(0, 8)}  ${p.name.padEnd(24)} in since ${when(p.since)}, last seen ${when(p.seen)}${people.owners.some(o => o.id === p.id) ? ', owner' : ''}`;
/** The one that somebody means with the words after the command. Otherwise it stops here, and says who there is. `out`: it has been thrown out. */
function one(out = false) {
  const which = rest.join(' '), them = which ? people.find(which, out) : [];
  if (them.length === 1) return them[0];
  const others = them.length ? them : people.list.filter(p => !!p.out === out);
  return stop(others.length ? `${them.length ? 'More than one goes by that' : which ? 'Nobody goes by that' : 'Who'}? Say one of these, or what its line starts with:\n${others.map(row).join('\n')}` : out ? 'Nobody has been thrown out.' : 'Nobody has been in yet.');
}

/** Says what the code is, and what comes of it. `shown`: what the hub has kept about it, as in show() below. */
function tell({ name, label, wifi, hands }, first = true) {
  console.log(`\n${first ? `${name} is on.` : 'The code is another one now.'} Point a phone's camera at this:\n\n${process.stdout.isTTY ? `${qrText(label)}\n\n` : ''}${label}\n`);
  if (wifi) console.log(`It gets the phone into the Wi-Fi “${wifi.name}”, and there the app comes up by itself. Android says “Sign in to Wi-Fi network” first: tap that.\nIf nothing comes up, open http://${wifi.address} there. Without a camera: the password is ${wifi.password}\n`);
  else if (hands) console.log("There's no internet here, so phones get the app from this computer.\n");
}

// (A Mac, see mayTalk() in address.mjs.)
const BLOCKED = '\nYour Mac lets the hub talk to phones only once you\'ve allowed that. When it asks whether “node” may find devices on local networks, choose Allow.\n(If you haven\'t typed this in Terminal, but in another program, it asks about that one.) No question there? Then switch it on in System Settings → Privacy & Security → Local Network.';

const inTerminal = process.stdin.isTTY && process.stdout.isTTY;
/** Could it make a Wi-Fi of its own? Otherwise it stops here. If this computer would have to leave another one for that, somebody has to agree. */
async function checkWifi(name) {
  if (process.platform !== 'linux') stop('The hub can make a Wi-Fi of its own only on Linux, such as on a Raspberry Pi.');
  if (!isName(name)) stop('--wifi takes the name of the Wi-Fi: up to 32 letters.');
  const radio = await pickRadio({ wait: 0 }).catch(err => stop(err.message));
  if (radio.alone && inTerminal) {
    console.log(`This computer is in the Wi-Fi “${radio.connection}”, and has no other connection. For a Wi-Fi of its own it has to leave that one.${process.env.SSH_CONNECTION ? ' If that\'s how you have come in, you\'ll lose it, and the hub ends with it.' : ''}\nPress Enter to go on, or Ctrl+C to leave it as it is.`);
    const ask = readline.createInterface({ input: process.stdin });
    await new Promise(resolve => ask.once('line', resolve));
    ask.close();
  }
}
/**
 * Has the part that takes root make a Wi-Fi, and waits until it's there. Resolves to what startHub() wants to know about it, and close(). `lost()`: it's gone, and won't come back.
 */
async function makeWifi(name, lost) {
  await checkWifi(name);
  const own = wifiOf(state, name), isRoot = process.getuid() === 0, program = ['pair2peer-wifi.mjs', 'wifi-root.mjs'].map(f => fileURLToPath(new URL(f, import.meta.url))).find(f => fs.existsSync(f));
  // If the hub has been installed, that part is ready and waits for a call. Otherwise somebody has to allow it.
  const line = stays && fs.existsSync(SOCKET) ? net.connect(SOCKET) : null;
  if (!line && !isRoot && inTerminal) console.log('Only an administrator may make a Wi-Fi, so this may ask for your password.');
  const part = line ?? spawn(isRoot ? process.execPath : 'sudo', [...isRoot ? [] : [process.execPath], program], { stdio: ['pipe', 'pipe', 'inherit'] }), ended = new Promise(resolve => part.once(line ? 'close' : 'exit', resolve));
  const to = line ?? part.stdin, from = line ?? part.stdout;
  to.on('error', () => {});
  to.write(`${JSON.stringify({ name, password: own.password, address: own.address, internet: !given.offline })}\n`);
  let up = null, closing = false;
  await new Promise(resolve => {
    const isDown = why => { if (!up) stop(`The hub couldn't make a Wi-Fi: ${why}`); else if (!closing) lost(why); };
    part.once('error', err => isDown(err.code === 'ENOENT' ? 'that takes an administrator, and there\'s no sudo here. Start it as root.' : err.message));
    ended.then(() => isDown('it takes an administrator.'));
    readline.createInterface({ input: from }).on('line', line => {
      let msg; try { msg = JSON.parse(line); } catch { return; }
      if (msg.up) { up = msg.up; resolve(); } else if (msg.down) isDown(msg.down);
    });
  });
  const close = () => { closing = true; to.end(); return ended; };
  const ports = await openPorts(own.address, PORTS).catch(async err => { await close(); stop(`The hub couldn't make a Wi-Fi: ${err.message}`); });
  return { ...own, ports, close, again: mac => to.write(`${JSON.stringify({ again: mac })}\n`) };
}

const isFree = port => new Promise(resolve => { const socket = dgram.createSocket('udp4'), end = free => { try { socket.close(); } catch { /* it never opened */ } resolve(free); }; socket.once('error', () => end(false)); socket.bind(port, () => end(true)); });

const commands = {
  help: () => stop(HELP, 0),

  code() {
    const shown = kept('shown.json');
    if (!shown) stop('No hub has been on here yet.');
    tell(shown);
    stop('', 0);
  },

  async install() {
    if (!VERSION) stop('Only the packed hub can be installed: npm run build, and then npx ./dist/hub.tgz install');
    const able = stay.able(), { todo: _, state: __, help, stays: ___, ...added } = typed, again = stay.isThere();
    if (able !== true) stop(able);
    // Somebody who only wants the newer version of it needn't know any more what it has been installed with.
    const options = Object.keys(added).length || !again ? added : kept('options.json') ?? {};
    if (options.app) options.app = path.resolve(options.app);
    if (options.wifi !== undefined) await checkWifi(options.wifi);
    if (typed.name) people.hub = typed.name;
    if (!again && !await isFree(Number(options.port ?? 4434))) stop('A hub is running on this computer already. End that one first, with Ctrl+C where it runs.');
    keep('options.json', options);
    fs.rmSync(path.join(state, 'shown.json'), { force: true });
    if (process.platform === 'linux' && process.getuid() !== 0 && inTerminal) console.log('To start with the computer it needs an administrator, once. This may ask for your password.');
    try { stay.install({ from: path.dirname(fileURLToPath(import.meta.url)), state, wifi: options.wifi !== undefined }); } catch (err) { stop(err.message); }
    const until = async (is, ms) => { for (const end = Date.now() + ms; !is(); await new Promise(resolve => setTimeout(resolve, 200))) if (Date.now() > end) return false; return true; };
    if (!await until(() => kept('shown.json'), 40000)) stop(`It has been installed, but doesn't start.${stay.log ? ` What it says about that:\n  ${stay.log}` : ''}`);
    if (kept('shown.json').blocked) { console.log(BLOCKED); await until(() => !kept('shown.json')?.blocked, 120000); }
    tell(kept('shown.json'));
    stop(`From now on it starts with this computer${process.platform === 'linux' ? '' : ', as soon as you sign in'}. To see the code again:\n  ${ME} code\n`, 0);
  },

  uninstall() {
    if (!stay.isThere()) stop('It hasn\'t been installed here.');
    try { stay.uninstall({ state }); } catch (err) { stop(err.message); }
    stop(`It doesn't start with this computer any more. Its key and its code are still in ${state}. Printed codes depend on them.`, 0);
  },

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
    const { id, name } = one();
    people.throwOut(id);
    stop(`${name} is out, and doesn't get in again, whatever code it has.`, 0);
  },

  'take-back'() {
    const { id, name } = one(true);
    people.takeBack(id);
    stop(`${name} gets in again, like anybody else.`, 0);
  },

  owner() {
    const { id, name } = one();
    people.setOwner(id);
    stop(`${name} is an owner now: on its phone it taps the hub to say who gets in, or to throw somebody out.`, 0);
  },

  async start() {
    if (given.name && !(stays && people.hub)) people.hub = given.name;       // (somebody may have given it another one since it has been installed)
    const own = ['app', '../dist'].map(dir => fileURLToPath(new URL(dir, import.meta.url))).find(dir => fs.existsSync(path.join(dir, 'index.html')));
    const files = given.app ? path.resolve(given.app) : own ?? null;
    if (given.app && !fs.existsSync(path.join(files, 'index.html'))) stop(`There's no index.html in ${files}.`);
    const number = (name, usual) => { const n = given[name] === undefined ? usual : Number(given[name]); return Number.isInteger(n) && n > 0 && n < 65536 ? n : stop(`--${name} takes a port: a number below 65536.`); };
    const port = number('port', 4434);
    let shown = null, said = null, hub = null, wifi = null;
    const end = async code => { await Promise.race([hub?.close(), new Promise(resolve => setTimeout(resolve, 3000))]); await wifi?.close(); process.exit(code); };
    if (given.wifi !== undefined) wifi = await makeWifi(given.wifi, why => { console.log(`\nThe Wi-Fi is gone. ${why}`); end(1); });
    const name = people.hub ?? given.wifi ?? `Hub ${os.hostname().split('.')[0]}`, isFirst = !people.list.length;
    // The code is another one if this computer gets another address, or if the internet comes or goes.
    const show = () => {
      if (!hub) return;
      if (!given.app && hub.newest !== said && isNewer(hub.newest, VERSION)) {       // (npx goes on using what it has fetched once from an address)
        said = hub.newest;
        console.log(`\nThere's a newer version, ${said}. To get it, ${stays ? '' : 'stop this one (Ctrl+C) and '}type\n  ${stays ? `npx ${PROGRAM}?${said} install` : byNpx ? `npx ${PROGRAM}?${said}` : `npm install -g ${PROGRAM}`}`);
      }
      const all = { name: hub.name, label: hub.label, wifi: wifi && { name: wifi.name, address: wifi.address, password: wifi.password }, hands: hub.hands && !given.offline && !given.app, blocked: hub.blocked };
      if (JSON.stringify(all) === JSON.stringify(shown)) return;
      const first = shown === null, before = shown;
      keep('shown.json', shown = all);
      if (all.blocked !== (before?.blocked ?? false)) console.log(all.blocked ? BLOCKED : '\nNow phones get through.');
      if (all.label === before?.label) return;
      // What a service says ends up in a log, and the code is nobody's business there.
      if (stays) console.log(`${name} is on.`); else tell(all, first);
    };
    try {
      hub = await startHub({
        name, port, state, files, address: given.address ?? null, app: given.app ? given.link ?? null : given.link ?? APP, id: given.app ? null : 'pair2peer',
        webPorts: given.web ? [number('web')] : WEB_PORTS, internet: given.offline ? false : null, outside: given.here || given.offline ? null : {}, wifi, changed: show,
      });
    } catch (err) {
      await wifi?.close();
      if (err.code !== 'EADDRINUSE') throw err;
      stop(stay.isThere() && !stays ? `The hub is running already: it starts with this computer. To see its code:\n  ${ME} code` : `A hub is running on this computer already, or something else uses port ${port}. In that case choose another one, such as --port ${port + 6}.`);
    }
    show();
    const canType = inTerminal && !wifi;
    if (hub.outside && !wifi && !stays) console.log(`Phones that aren't in this network can use it, too. Somebody who is in has to let those in.${canType ? ' Or press Enter for a code that does, for the next 5 minutes.' : ''}\n`);
    console.log(`${aboutPolicy()}\n${isFirst ? 'The first phone that gets in can change that, and see who has been here: tap the hub in the app. Or see' : 'To change that or anything else, tap the hub in the app, or see'}\n  ${ME} help\n`);
    // The code above is for good, so there may be pictures of it somewhere. This one somebody has to read right now.
    if (hub.outside && canType) process.stdin.on('data', () => console.log(`\nFor the next 5 minutes, from anywhere:\n\n${qrText(hub.shows)}\n`)).unref?.();
    // Say goodbye, and have the router close the way in. Twice: at once.
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(signal, () => end(0));
  },
};

if (!Object.hasOwn(commands, todo)) stop(`There's no "${todo}".\n\n${HELP}`);
await commands[todo]();
