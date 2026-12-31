// A super-hub: a member of the group with abilities no browser page can have (see
// src/group/capabilities.js). It runs on a computer that stays on.
//
//   reachable   one code that always works: print it, or let any member show it
//   store       keeps the drawing when everyone has left, and across restarts
//
//   cd lab/super-hub && npm install
//   node hub.mjs [--policy home] [--name Spark] [--address 192.168.1.20] [--port 4434] [--state ./state] [--app https://…/pair2peer/]
//   node hub.mjs --throw-out "Pixel 8"          (without a name: who has been in)
//
// How it's put together. Connecting is one thing: phones get here with the code that is printed on the hub, or find it by themselves
// (front.mjs, nameplate.mjs), and all that comes of it is an encrypted line to a phone with a certain key. Whether that phone is in, and as what,
// is another: that depends on the policy (src/access/policy.js) and on what is known about the phone (people.mjs). It's decided here.
//
// If the policy says that someone has to make sure first, the phone waits at the door (src/access/door.js). This computer may have no screen, so
// the hub asks the phones of those who are in.
//
// Messages, over the connection to a member: door { who, name }: someone is waiting. door { who, left }: that wasn't its number, so many tries
// left. door { who, gone }: it's settled, or they have left. And back: door { who, number }, or door { who, no }

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { randomBytes, X509Certificate } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { generate } from 'lean-qr';
import { encodeSDP, hexToBytes } from '../../src/codec/sdp-codec-v3.js';
import { codeToLink } from '../../src/codec/link.js';
import { codeToText } from '../../src/codec/text.js';
import { HUB_UFRAG, decodeWhisper } from '../../src/pairing/whisper.js';
import { cardPwd } from '../../src/pairing/nameplate.js';
import { Group, cleanName, toHex } from '../../src/group/group.js';
import { EVERYONE } from '../../src/group/capabilities.js';
import { Door } from '../../src/access/door.js';
import { POLICIES, decide, mayLetIn, policyOf } from '../../src/access/policy.js';
import { decodeMessage, encodeMessage } from '../../src/net/protocol.js';
import { openFront, sdpOf } from './front.mjs';
import { addressFor, hangNameplate } from './nameplate.mjs';
import { People } from './people.mjs';
import { mountStore } from './store.mjs';

const MOST_WAITING = 8;
const MOST_REFUSED = 3;          // more than that within a while, and strangers don't find the hub any more. Somebody is making a nuisance of themselves
const MOST_EARLY = 100;          // messages of someone who is waiting
const QUIET_MS = 10000;          // for the first word
const WAIT_MS = 10 * 60000;      // how long somebody may wait, and how long a no holds
const LOOK_MS = 3000;            // how often to look whether the policy or the list has been changed
const SHUT_MS = 500;             // for the last words to get there

export const lanAddress = () => addressFor('0.0.0.0');

// ---------- identity: made once, then kept, because printed codes depend on it ----------

function identity(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const [key, cert, secret] = ['key.pem', 'cert.pem', 'code.json'].map(f => path.join(dir, f));
  if (!fs.existsSync(cert)) {
    execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '7300', '-subj', '/CN=pair2peer hub', '-keyout', key, '-out', cert], { stdio: 'pipe' });
    fs.chmodSync(key, 0o600);
  }
  if (!fs.existsSync(secret)) fs.writeFileSync(secret, JSON.stringify({ pwd: randomBytes(18).toString('base64') }), { mode: 0o600 });
  const fp = hexToBytes(new X509Certificate(fs.readFileSync(cert)).fingerprint256);
  return { key, cert, fp, ufrag: HUB_UFRAG, pwd: JSON.parse(fs.readFileSync(secret, 'utf8')).pwd };
}

// ---------- the hub ----------

/** `address`: what the printed code says. `plate`: can phones find it without a code, as far as the policy lets them? */
export async function startHub({ address = lanAddress(), port = 4434, state = './state', app = 'https://alexandrosm.github.io/pair2peer/', name = `Hub ${os.hostname()}`, plate = true, log = console.log } = {}) {
  const refused = new Map();     // id of someone who has been told no -> until when that holds
  const me = identity(state), people = new People(state);
  const policy = () => { const it = policyOf(people.policy); return refused.size >= MOST_REFUSED && it.found === 'ask' ? { ...it, found: 'no' } : it; };
  const codeFor = (address, pwd) => encodeSDP(sdpOf('offer', { ...me, pwd, setup: 'actpass', candidate: `${address} ${port}` }), 'offer');
  const code = codeFor(address, me.pwd), cardWord = cardPwd(me.fp);
  const group = new Group({ fp: me.fp });
  const store = mountStore(path.join(state, 'drawing.json'), { links: () => group.links, me: () => group.id, send: (msg, links) => group.send(msg, links) });

  // ---------- who gets in ----------

  const visitors = new Map();    // id -> someone who is waiting: { id, name, known, door, told, by, since, look(), close(reason) }
  let arriving = null;           // what the group doesn't know about the one that it is taking in right now

  // Someone is connected. `pwd` says which code they go by: the one that is printed here, or our card. It counts from their first word on, and then it takes the
  // place of any other connection to them. A phone that has got here in two ways at once says nothing on the one that it doesn't need.
  function onOpen(caller) {
    let left = null;
    const { channel, close } = caller, quiet = setTimeout(close, QUIET_MS, 'it said nothing');
    channel.addEventListener('message', ({ data }) => { clearTimeout(quiet); left = take(caller, data); }, { once: true });
    return reason => { clearTimeout(quiet); left?.(reason); };
  }
  function take({ reply, pwd, phone, channel, close }, word) {
    const id = toHex(reply.fp), early = [], facts = () => ({ known: refused.get(id) > Date.now() ? 'no' : people.known(id), code: pwd === me.pwd });
    let link = null, visitor = null;
    const before = visitors.get(id);
    if (before) { gone(before); before.close('replaced'); }
    const letIn = (as, by) => {
      arriving = { as, by, at: addressFor(phone.address), apart: as === 'guest' && !!policy().apart };
      link = group.add({ fp: reply.fp, channel, early, close: () => close('replaced') });
    };
    // Where everybody has to be checked, somebody has to be the first: whoever has set it up, and has the code.
    const first = facts().code && policy().code === 'ask' && !people.list.length, as = first ? 'member' : decide(policy(), facts());
    if (as === 'member' || as === 'guest') { early.push(word); letIn(as, facts().code ? 'code' : null); } else {
      visitor = { id, name: 'Device', known: false, told: new Set(), close, since: Date.now() };
      const settle = (as, by = null) => {
        channel.removeEventListener('message', hear);
        gone(visitor);
        if (as) letIn(as, by); else setTimeout(close, SHUT_MS, 'it was turned away');
      };
      visitor.door = new Door({
        asks: true, ours: me.fp, theirs: reply.fp, send: msg => channel.send(encodeMessage(msg)),
        changed() { if (visitor.door.outcome === null) ask(visitor); else settle(visitor.door.outcome || null, visitor.by); },
      });
      // Somebody may have changed the policy meanwhile.
      visitor.look = () => { const now = decide(policy(), facts()); if (now === 'member' || now === 'guest') visitor.door.letIn(now); else if (Date.now() - visitor.since > WAIT_MS) visitor.door.turnAway(); };
      visitors.set(id, visitor);
      channel.addEventListener('message', hear);
      if (as === 'no') visitor.door.turnAway(facts().known === 'no' ? 'no' : 'closed');
      else if (visitors.size > MOST_WAITING) visitor.door.turnAway('no');
      else log(`Waiting to be let in: ${id.slice(0, 8)}…`);
      hear({ data: word });
    }
    function hear({ data }) {
      const msg = decodeMessage(data);
      if (msg?.type === 'door') return visitor.door.receive(msg);
      if (early.length < MOST_EARLY) early.push(data);
      if (msg?.type !== 'hello') return;
      Object.assign(visitor, { name: cleanName(msg.device), known: true });
      ask(visitor);
    }
    return reason => {
      if (link) group.remove(link, reason);
      else if (visitors.get(id) === visitor) gone(visitor);
    };
  }

  const members = () => group.links.filter(l => mayLetIn(l.as) && l.canLetIn);
  // Everybody who is in hears of it. Whoever types in the number first lets them in.
  function ask(visitor) {
    if (!visitor.known || !visitor.door.number || visitors.get(visitor.id) !== visitor) return;
    const all = members();
    for (const link of all) if (!visitor.told.has(link)) group.send({ type: 'door', who: visitor.id, name: visitor.name }, [link]);
    if (visitor.asked !== all.length) visitor.door.tell(visitor.asked = all.length);
    visitor.told = new Set(all);
  }
  function gone(visitor) {
    if (visitors.get(visitor.id) === visitor) visitors.delete(visitor.id);
    group.send({ type: 'door', who: visitor.id, gone: true }, [...visitor.told]);
  }
  function onAnswer(link, { who, number, no }) {
    const visitor = visitors.get(who), { door } = visitor ?? {};
    if (!visitor || !mayLetIn(link.as)) return;
    if (no === true) {
      refused.set(who, Date.now() + WAIT_MS);
      door.turnAway('no');
    } else if (door.enter(number)) {
      visitor.by = link.name;
      door.letIn('member');
    } else if (door.outcome === null) group.send({ type: 'door', who, left: door.tries }, [link]);
  }

  group.addEventListener('join', ({ detail: { link } }) => {
    const { at, apart, ...rest } = arriving;
    Object.assign(link, rest);
    group.setApart(link, apart);
    group.send({
      type: 'hello', app: 'pair2peer', version: 'hub', device: name, keeps: true, kind: 'hub', can: [...Object.keys(EVERYONE), 'reachable', 'store'], apps: ['draw'], as: link.as,
      code: codeToText(codeFor(at ?? address, link.as === 'member' ? me.pwd : cardWord)),       // a guest gets nothing that it could let others in with
    }, [link]);
    store.joined(link);
    log(`${link.as === 'guest' ? 'A guest' : 'A member'}: ${link.id.slice(0, 8)}…${link.by && link.by !== 'code' ? `, let in by ${link.by}` : ''} (${group.size} here)`);
  });
  group.addEventListener('leave', ({ detail: { link, reason } }) => {
    log(`Left: ${link.name}, ${reason} (${group.size} here)`);
    if (link.as === 'guest') store.forget(link.id);
    for (const visitor of visitors.values()) ask(visitor);
  });
  group.addEventListener('message', ({ detail: { link, msg } }) => {
    if (msg.type === 'door') return onAnswer(link, msg);
    if (msg.type !== 'hello') return store.receive(link, msg);
    link.canLetIn = msg.door === true;
    group.describe(link, { name: cleanName(msg.device), joins: !!msg.kind });
    if (link.as === 'member') people.remember(link.id, { name: link.name, by: link.by });
    for (const visitor of visitors.values()) ask(visitor);
  });

  const look = setInterval(() => {
    for (const visitor of [...visitors.values()]) visitor.look();
    for (const link of group.links) if (people.known(link.id) === 'no') group.drop(link);
    for (const [id, until] of refused) if (until < Date.now()) refused.delete(id);
  }, LOOK_MS);

  // ---------- how they get here ----------

  const hear = async text => {
    for (const pwd of [me.pwd, cardWord]) {
      const reply = await decodeWhisper(text, pwd, me.fp);
      if (reply) return { reply, pwd };
    }
    return null;
  };
  const front = await openFront({ port, me, pwds: [me.pwd, cardWord], hear, onOpen });
  const sign = plate && await hangNameplate({
    dir: path.join(state, 'nameplate'), fp: me.fp, log,
    read: at => ({ name, code: codeToText(codeFor(at ?? address, cardWord)), found: policy().found }),
  }).catch(err => log(`Phones need the code, because they can't find the hub by themselves: ${err.message}`));
  return {
    code, link: codeToLink(code, app), group, store, people, visitors,
    close() { clearInterval(look); sign?.close(); group.leave(); setTimeout(() => front.close(), 200); },
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const arg = n => { const i = process.argv.indexOf(`--${n}`); return i < 0 ? undefined : process.argv[i + 1]; };
  const options = { address: arg('address'), port: arg('port') && Number(arg('port')), state: arg('state') ?? fileURLToPath(new URL('./state', import.meta.url)), app: arg('app'), name: arg('name') };
  const people = new People(options.state);
  if (process.argv.includes('--throw-out')) {
    const which = arg('throw-out') ?? '', them = people.find(which), others = them.length ? them : people.list.filter(p => !p.out);
    if (them.length === 1) people.throwOut(them[0].id);
    console.log(them.length === 1 ? `Thrown out: ${them[0].name}. It doesn't get in again, whatever code it has.`
      : `${them.length ? 'More than one goes by that. Say which' : others.length ? `${which ? 'Nobody goes by that' : 'Who'}? There are` : 'Nobody has been in yet.'}${others.map(p => `\n  ${p.id.slice(0, 8)}  ${p.name}, in since ${p.since.slice(0, 16).replace('T', ' ')}, last seen ${p.seen.slice(0, 16).replace('T', ' ')}`).join('')}`);
    process.exit(them.length === 1 ? 0 : 1);
  }
  if (process.argv.includes('--policy')) {
    const which = arg('policy') ?? '';
    if (!Object.hasOwn(POLICIES, which)) {
      console.log(`${which ? `There is no policy “${which}”` : 'Which one'}? There are${Object.entries(POLICIES).map(([n, p]) => `\n  ${n.padEnd(8)} ${p.about}`).join('')}`.replace('”?', '”.'));
      process.exit(1);
    }
    people.policy = which;
  }
  const named = Object.hasOwn(POLICIES, String(people.policy)), { about } = policyOf(people.policy), policy = `Policy${named ? ` “${people.policy}”` : ''}: ${about}`;
  try {
    const hub = await startHub(Object.fromEntries(Object.entries(options).filter(([, v]) => v !== undefined)));
    const qr = generate(hub.link);
    console.log(`\n${qr.toString({ on: '  ', off: '██', padX: 4, padY: 2 })}\n\nScan this with a phone's camera, or in the app. The code always works, so it can be printed:\n${hub.link}\n
${policy}\nTo change that at any time: node hub.mjs --policy ${Object.keys(POLICIES).filter(p => p !== people.policy).join(' | ')}\n
Keep the state folder: printed codes depend on it.\n`);
  } catch (err) {
    const running = err.code === 'EADDRINUSE';
    if (running && arg('policy')) {
      console.log(`That goes for the hub that is running, too. ${policy}`);
      process.exit();
    }
    if (running) console.log(`A hub is running on this computer already, or something else uses port ${options.port ?? 4434}. In that case choose another one: --port 4440`);
    else if (err.code === 'ENOENT' && err.path === 'openssl') console.log('This needs openssl to make a key for the hub. Install it, and start the hub again.');
    else throw err;
    process.exit(1);
  }
}
