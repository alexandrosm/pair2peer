// A hub: a member of the group with abilities no browser page can have (see src/group/capabilities.js). It runs on a computer that stays on, and
// cli.mjs is how somebody there starts it.
//
//   reachable   one code that always works, in its network and from anywhere else: print it, or let any member show it. If it makes a Wi-Fi of its own (wifi.mjs), that one's code is the only one
//   serve       hands out the app, so that phones need no internet for it
//   store       keeps the drawing when everyone has left, and across restarts
//
// How it's put together. Connecting is one thing: phones get here with the code that is printed on the hub, or find it by themselves
// (front.mjs, nameplate.mjs, and outside.mjs for those that are elsewhere), and all that comes of it is an encrypted line to a phone with a certain key. Whether that phone is in, and as what,
// is another: that depends on the policy (src/access/policy.js) and on what is known about the phone (people.mjs). It's decided here.
//
// If the policy says that someone has to make sure first, the phone waits at the door (src/access/door.js). This computer may have no screen, so
// the hub asks the phones of those who are in.
//
// Messages, over the connection to a member: door { who, name, away }: someone is waiting, perhaps one that isn't in this network. door { who, left }: that wasn't its number, so many tries
// left. door { who, gone }: it's settled, or they have left. And back: door { who, number }, or door { who, no }. Those for its owners are in src/access/owner.js.
// And door { who, out }, to those that say `owns` in their hello: this one has been thrown out, and we don't answer for it any more.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes, X509Certificate } from 'node:crypto';
import { encodeSDP, hexToBytes } from '../src/codec/sdp-codec-v3.js';
import { codeToLink, lanBase } from '../src/codec/link.js';
import { codeToText } from '../src/codec/text.js';
import { HUB_UFRAG, decodeWhisper } from '../src/pairing/whisper.js';
import { cardPwd } from '../src/pairing/nameplate.js';
import { Group, cleanName, toHex } from '../src/group/group.js';
import { EVERYONE } from '../src/group/capabilities.js';
import { Door } from '../src/access/door.js';
import { POLICIES, decide, mayLetIn, policyOf } from '../src/access/policy.js';
import { decodeMessage, encodeMessage } from '../src/net/protocol.js';
import { openFront, sdpOf } from './front.mjs';
import { makeKeys } from './keys.mjs';
import { addressFor, findRoute, isHere, lanAddress, mayTalk } from './address.mjs';
import { hangNameplate } from './nameplate.mjs';
import { Outside } from './outside.mjs';
import { People } from './people.mjs';
import { Portal } from './portal.mjs';
import { mountStore } from './store.mjs';
import { filesIn, handOut, openWeb, watchInternet } from './web.mjs';
import { wifiText } from './wifi.mjs';

export const APP = 'https://alexandrosm.github.io/pair2peer/';
export const WEB_PORTS = Array.from({ length: 10 }, (_, i) => 8080 + i);

const MOST_WAITING = 8;
const MOST_REFUSED = 3;          // more than that within a while, and strangers don't find the hub any more. Somebody is making a nuisance of themselves
const MOST_EARLY = 100;          // messages of someone who is waiting
const MOST_TOLD = 200;           // people, to an owner. Those that have been here last
const QUIET_MS = 10000;          // for the first word
const WAIT_MS = 10 * 60000;      // how long somebody may wait, and how long a no holds
const LOOK_MS = 3000;            // how often to look whether the policy or the list has been changed
const MOVED_MS = 20000;          // and whether this computer has got another address
const SHUT_MS = 500;             // for the last words to get there
const ALLOWED_MS = 1000;         // how often to look whether somebody has allowed us to talk to phones
const FRESH_MS = 5 * 60000;      // for how long a code is on a screen. The one before it is good for as long again

export { lanAddress } from './address.mjs';

const newWord = () => randomBytes(18).toString('base64');

// ---------- identity: made once, then kept, because printed codes depend on it ----------

function identity(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const [key, cert, secret] = ['key.pem', 'cert.pem', 'code.json'].map(f => path.join(dir, f));
  if (!fs.existsSync(cert)) {
    const made = makeKeys();
    fs.writeFileSync(key, made.key, { mode: 0o600 });
    fs.writeFileSync(cert, made.cert);
  }
  if (!fs.existsSync(secret)) fs.writeFileSync(secret, JSON.stringify({ pwd: newWord() }), { mode: 0o600 });
  const fp = hexToBytes(new X509Certificate(fs.readFileSync(cert)).fingerprint256);
  return { key, cert, fp, ufrag: HUB_UFRAG, pwd: JSON.parse(fs.readFileSync(secret, 'utf8')).pwd };
}

// ---------- the hub ----------

/**
 * `address`: what the code says. Otherwise that's this computer's address by then. `plate`: can phones find it without a code, as far as the policy lets them?
 * `app`: where the app is on the web, or null if that's nowhere. `files`: the folder with the app that the hub hands out itself, on one of `webPorts`, or null.
 * `id`: what that app goes by, for phones that have it from elsewhere (`app` in docs/package.md), or null if they needn't know.
 * `internet`: can phones get there from here? Otherwise it finds out. `outside`: can phones that aren't in this network reach it? If so, that's an object with what to use for that, or {}
 * (outside.mjs). `wifi`: the Wi-Fi that it has made, if it has, from wifiOf() (wifi.mjs), and with that `ports` from openPorts() (portal.mjs). `changed()`: its link is another one now, or somebody has
 * come or gone.
 */
export async function startHub({ address = null, port = 4434, state = './state', app = APP, files = null, id = 'pair2peer', webPorts = WEB_PORTS, internet = null, outside = null, wifi = null, name = `Hub ${os.hostname()}`, plate = true, log = console.log, changed = () => {} } = {}) {
  await findRoute();
  const refused = new Map();     // id of someone who has been told no -> until when that holds
  const me = identity(state), people = new People(state);
  const policy = () => {
    const it = policyOf(people.policy);
    return refused.size < MOST_REFUSED ? it : { ...it, ...(it.found === 'ask' && { found: 'no' }), away: 'no' };
  };
  const ours = () => address ?? lanAddress() ?? '127.0.0.1';
  const netOf = at => at.slice(0, at.lastIndexOf('.')), inOurs = at => !!wifi && !!at && netOf(at) === netOf(wifi.address);
  const codeFor = (at, pwd, out = null) => encodeSDP(sdpOf({ ...me, pwd, setup: 'actpass', places: [{ address: at, port }, ...out ? [{ ...out, outside: true }] : []] }), 'offer');
  const cardWord = cardPwd(me.fp);
  // Passwords for codes on screens: the one that they show now, and the one before it. Whoever has one of these has just seen it, and not on some old picture.
  let fresh = [newWord(), newWord()];
  const words = () => [me.pwd, ...fresh, cardWord];
  const group = new Group({ fp: me.fp });
  const store = mountStore(path.join(state, 'drawing.json'), { links: () => group.links, me: () => group.id, send: (msg, links) => group.send(msg, links) });

  // ---------- who gets in ----------

  const visitors = new Map();    // id -> someone who is waiting: { id, name, known, away, door, told, by, since, look(), close(reason) }
  let arriving = null;           // what the group doesn't know about the one that it is taking in right now

  // Someone is connected. `pwd` says which code they go by: the one that is printed here, or our card. It counts from their first word on, and then it takes the
  // place of any other connection to them. A phone that has got here in two ways at once says nothing on the one that it doesn't need.
  function onOpen(caller) {
    let left = null;
    const { channel, from, close } = caller, quiet = setTimeout(close, QUIET_MS, 'it said nothing'), inside = from.find(inOurs);
    if (inside) portal.opened(inside);
    channel.addEventListener('message', ({ data }) => { clearTimeout(quiet); left = take(caller, data); }, { once: true });
    return reason => { clearTimeout(quiet); left?.(reason); if (inside) portal.closed(inside); };
  }
  function take({ reply, pwd, from, channel, close }, word) {
    // Nobody gets into our own Wi-Fi without its code, and that's the one that counts there. (If this computer has never met anybody, it's being set up, and then somebody is sitting in front of it.)
    const near = from.find(inOurs) ?? from.find(address => isHere(address)) ?? null, code = pwd !== cardWord || inOurs(near), away = !near && !fresh.includes(pwd) && people.list.length > 0;
    const id = toHex(reply.fp), early = [], facts = () => ({ known: refused.get(id) > Date.now() ? 'no' : people.known(id), code, away });
    let link = null, visitor = null;
    const before = visitors.get(id);
    if (before) { gone(before); before.close('replaced'); }
    const letIn = (as, by) => {
      arriving = { as, by, at: addressFor(near ?? ours()), near: !!near, apart: as === 'guest' && !!policy().apart };
      if (inOurs(near)) portal.arrived(near, as);
      link = group.add({ fp: reply.fp, channel, early, close: () => close('replaced') });
    };
    // Where everybody has to be checked, somebody has to be the first: whoever has set it up, and has the code.
    const first = facts().code && policy().code === 'ask' && !people.list.length, as = first ? 'member' : decide(policy(), facts());
    if (as === 'member' || as === 'guest') { early.push(word); letIn(as, facts().code ? 'code' : null); } else {
      visitor = { id, name: 'Device', known: false, away, told: new Set(), close, since: Date.now() };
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
      hear({ data: word });
    }
    function hear({ data }) {
      const msg = decodeMessage(data);
      if (msg?.type === 'door') return visitor.door.receive(msg);
      if (early.length < MOST_EARLY) early.push(data);
      if (msg?.type !== 'hello') return;
      if (!visitor.known && visitors.get(id) === visitor) log(`${cleanName(msg.device)} is waiting to be let in`);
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
    for (const link of all) if (!visitor.told.has(link)) group.send({ type: 'door', who: visitor.id, name: visitor.name, ...(visitor.away && { away: true }) }, [link]);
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

  // ---------- its owners ----------

  // What they see, and nobody else.
  const stateFor = owners => ({
    name, policy: Object.hasOwn(POLICIES, String(people.policy)) ? people.policy : null, about: policyOf(people.policy).about, policies: Object.fromEntries(Object.entries(POLICIES).map(([which, { about }]) => [which, about])),
    people: [
      ...group.links.filter(l => l.as === 'guest').map(l => ({ id: l.id, name: l.name, guest: true, here: true })),
      ...people.list.slice(0, MOST_TOLD).map(({ id, name: called, since, seen, by, out: isOut }) => ({ id, name: called, since, seen, by, ...(isOut ? { out: true } : { own: owners.has(id), here: group.links.some(l => l.id === id) }) })),
    ],
  });
  /** Tells them what is new about it. `link.owner`: what it has heard last. */
  function tellOwners() {
    const owners = new Set(people.owners.map(p => p.id));
    for (const link of group.links) {
      if (!link.owns) continue;
      const owner = link.as === 'member' && owners.has(link.id) ? stateFor(owners) : null, text = JSON.stringify(owner);
      if (text === (link.owner ?? 'null')) continue;
      link.owner = text;
      group.send({ type: 'door', owner }, [link]);
    }
  }
  function onWish(link, { policy: which, name: called, out: whom, back, own, yes }) {
    if (link.as !== 'member' || !people.owners.some(p => p.id === link.id)) return;
    if (Object.hasOwn(POLICIES, String(which))) {
      people.policy = which;
      log(`${link.name} wants it to be “${which}” from now on`);
    }
    if (typeof called === 'string' && called.trim()) {
      people.hub = name = cleanName(called);
      log(`${link.name} calls it ${name}`);
      group.send({ type: 'way', name });
      changed();
    }
    const guest = group.links.find(l => l.id === whom && l.as === 'guest');
    if (guest || (whom !== link.id && people.list.some(p => p.id === whom))) people.throwOut(whom, guest?.name);
    if (typeof back === 'string') people.takeBack(back);
    if (typeof own === 'string') people.setOwner(own, yes !== false);
    lookAround();
  }
  /** What has come of it, or of what somebody has typed on this computer meanwhile. */
  function lookAround() {
    for (const visitor of [...visitors.values()]) visitor.look();
    for (const link of group.links) {
      if (people.known(link.id) !== 'no') continue;
      group.drop(link);
      // The others have it from us.
      group.send({ type: 'door', who: link.id, out: true }, group.links.filter(l => l.owns));
    }
    for (const [id, until] of refused) if (until < Date.now()) refused.delete(id);
    tellOwners();
  }

  group.addEventListener('join', ({ detail: { link } }) => {
    const { at, apart, ...rest } = arriving;
    Object.assign(link, rest, { ours: at });
    group.setApart(link, apart);
    group.send({
      type: 'hello', app: 'pair2peer', version: 'hub', device: name, keeps: true, kind: 'hub', can: [...Object.keys(EVERYONE), 'reachable', 'store', ...web ? ['serve'] : []], apps: ['draw'], as: link.as,
      code: codeToText(link.as === 'member' ? codeFor(at ?? ours(), me.pwd, out?.at) : codeFor(at ?? ours(), cardWord)),       // a guest gets nothing that it could let others in with
      serves: serves(at), shows: shows(link), ...(wifi && link.near && { wifi: wifiText(wifi) }), away: !!out,
    }, [link]);
    store.joined(link);
  });
  group.addEventListener('leave', ({ detail: { link, reason } }) => {
    log(`${link.name} is gone: ${reason} (${group.size} here)`);
    if (link.as === 'guest') store.forget(link.id);
    for (const visitor of visitors.values()) ask(visitor);
    tellOwners();
    changed();
  });
  group.addEventListener('message', ({ detail: { link, msg } }) => {
    if (msg.type === 'door') return msg.owner ? onWish(link, msg.owner) : onAnswer(link, msg);
    if (msg.type !== 'hello') return store.receive(link, msg);
    Object.assign(link, { canLetIn: msg.door === true, owns: msg.owns === true });
    group.describe(link, { name: cleanName(msg.device), joins: !!msg.kind });
    log(`${link.name} is in${link.as === 'guest' ? ' as a guest' : ''}${link.by && link.by !== 'code' ? `, because ${link.by} said so` : ''} (${group.size} here)`);
    if (link.as === 'member') people.remember(link.id, { name: link.name, by: link.by });
    for (const visitor of visitors.values()) ask(visitor);
    tellOwners();
    changed();
  });

  const look = setInterval(lookAround, LOOK_MS);

  // ---------- the app ----------

  // Phones that come here need it. They get it from the web if they can, since only there it can use the camera and stays on the phone.
  const pages = files && filesIn(files);
  const answer = (req, res) => {
    // Somebody on this computer itself. That page would be no good to phones, and wouldn't know whose it is.
    if (/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(req.headers.host) && req.url === '/' && pageAt()) return void res.writeHead(302, { Location: pageAt() }).end();
    handOut(pages, req, res);
  };
  const web = pages && await openWeb({ ports: webPorts, answer }).catch(err => void log(`The hub can't hand out the app itself: ${err.message}`));
  const net = app && internet === null ? await watchInternet(app, tellWhere) : { can: !!app && internet !== false, close() {} };
  /** Where we hand it out, for a phone that has reached us at this address of ours. */
  const pageAt = (at = null) => (pages && inOurs(at) ? lanBase(wifi.address) : web ? [at, ours()].map(a => a && lanBase(web.port === 80 ? a : `${a}:${web.port}`)).find(Boolean) ?? null : null);
  /** What such a phone has to know: where its codes should lead, if that isn't the web. */
  const serves = at => (net.can || !id ? null : { app: id, at: pageAt(at) });
  function tellWhere() {
    for (const link of group.links) group.send({ type: 'way', serves: serves(link.ours) }, [link]);
    changed();
  }

  // ---------- how they get here ----------

  // In our own Wi-Fi the page comes up by itself, with the code in its address.
  const portal = wifi && new Portal({
    ports: wifi.ports, files: pages ?? new Map(), page: () => new URL(codeToLink(codeFor(wifi.address, me.pwd), lanBase(wifi.address))).href, ask: wifi.ask, check: wifi.check, internet: internet !== false,
    known: wifi.known, remember: all => wifi.remember?.(all), again: mac => wifi.again?.(mac), log,
  });
  await portal?.look();
  const hear = async text => {
    for (const pwd of words()) {
      const reply = await decodeWhisper(text, pwd, me.fp);
      if (reply) return { reply, pwd };
    }
    return null;
  };
  const front = await openFront({ port, me, pwds: words, hear, onOpen });
  const out = outside && new Outside({ front, port, ours, onOpen, log, changed: tellCode, ...outside });
  out?.listen([me.pwd, ...fresh]);
  out?.look();
  /** What a member shows to others: a code that is fresh, if that makes a difference. */
  function shows(link) { return out && link.as === 'member' ? codeToText(codeFor(link.ours ?? ours(), fresh[0], out.at)) : null; }
  function tellCode() { for (const link of group.links) if (link.as === 'member') group.send({ type: 'way', shows: shows(link) }, [link]); }
  const renew = out && setInterval(() => { fresh = [newWord(), fresh[0]]; out.listen([me.pwd, ...fresh]); tellCode(); }, FRESH_MS);
  const sign = plate && await hangNameplate({
    dir: path.join(state, 'nameplate'), fp: me.fp, log,
    read: at => ({ name, code: codeToText(codeFor(at ?? ours(), cardWord)), found: policy().found, serves: pageAt(at) }),
  }).catch(err => log(`Phones need the code, because they can't find the hub by themselves: ${err.message}`));
  let last = ours();
  const moving = setInterval(async () => { await findRoute(); if (ours() !== last) { last = ours(); out?.look(); changed(); } }, MOVED_MS);
  let blocked = !await mayTalk();
  const asking = blocked && setInterval(async () => { if (!blocked || !await mayTalk()) return; blocked = false; clearInterval(asking); changed(); }, ALLOWED_MS);
  return {
    group, store, people, visitors, outside: out,
    /** What it's called. Its owners may change that. */
    get name() { return name; },
    /** For phones on this network. It's good for as long as the hub has its key, wherever it is. */
    get code() { return codeFor(ours(), me.pwd); },
    /** That as a link, to the app on the web, or if phones can't get there from here, to the one that the hub hands out. */
    get link() { return codeToLink(this.code, (!net.can && pageAt()) || app || pageAt()); },
    /** What to print: that, or if it has a Wi-Fi of its own, the code of that one. There's never a second one. */
    get label() { return wifi ? wifiText(wifi) : this.link; },
    /** The link for a screen: a code that is good for some minutes only, and also says where phones from elsewhere can call us, if that's known. */
    get shows() { return codeToLink(codeFor(ours(), out ? fresh[0] : me.pwd, out?.at), (!net.can && pageAt()) || app || pageAt()); },
    /** Does it lead here? */
    get hands() { return !net.can && !!web; },
    /** Are the phones in our own Wi-Fi online? Null if there's no such Wi-Fi. */
    get online() { return portal?.online ?? null; },
    get web() { return web?.port ?? null; },
    /** Does this computer keep us from talking to phones until somebody allows it? (A Mac) */
    get blocked() { return blocked; },
    /** The version of the app on the web, if we know. */
    get newest() { return net.version ?? null; },
    async close() {
      for (const timer of [look, moving, renew, asking]) clearInterval(timer);
      net.close();
      portal?.close();
      web?.close();
      sign?.close();
      group.leave({ closing: true });       // whoever is here comes back when we do
      await Promise.all([out?.close(), new Promise(resolve => setTimeout(resolve, 200))]);
      front.close();
    },
  };
}
