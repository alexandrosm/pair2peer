// For phones that aren't in the hub's network. They need no other code: the same one works from there, in one of two ways.
//
// If the router passes calls on to us (router.mjs), the code on a screen says where, and a phone calls as it would at home. Otherwise, or if a code is an old one, the
// phone writes a letter (../src/net/mail.js), since both know the password in the code. Then each tells the other where it is as seen from the internet, and both call at the
// same time (../src/pairing/afar.js): routers let in whatever answers somebody inside. Nothing ever goes through a relay. Who doesn't get here either way has to come into our network.
//
// Who gets in is none of our business here either. All that the hub hears is that somebody with a code of ours is connected, and from where (hub.mjs).

import { decode } from '../src/codec/sdp-codec-v3.js';
import { Mail } from '../src/net/mail.js';
import { PUBLIC_STUN } from '../src/net/relay.js';
import { Host } from '../src/pairing/afar.js';
import { global6 } from './address.mjs';
import { WayIn, isPublic } from './router.mjs';

const MOST_6 = 3;                // a computer may have several addresses in IPv6
const HEAR_MS = 300;             // for how long to wait whether somebody who writes calls us, too
const KNOWN_MS = 20000;          // for how long a router keeps open what we've used, if it's in a hurry. After that, ask again where we are

const serversIn = list => list.flatMap(s => s.urls).map(url => /^stun:([^:]+):(\d+)$/.exec(url)).filter(Boolean).map(([, host, port]) => ({ host, port: Number(port) }));

export class Outside {
  #front; #port; #ours; #log; #onOpen; #mail; #stun; #way; #hosts = new Map(); #seen = { at: -Infinity, place: null };

  /**
   * `front`: see front.mjs. `port`: its port. `ours()`: our address in the network at home. `onOpen(caller)`: someone is connected, see openFront(). `changed()`: `at` is another one now.
   * `mail`, `stun` and `way`: what to use instead of what's there for everybody, for tests.
   */
  constructor({ front, port, ours, onOpen, changed = () => {}, log = () => {}, mail = {}, stun = PUBLIC_STUN, way = {} }) {
    this.#front = front;
    this.#port = port;
    this.#ours = ours;
    this.#onOpen = onOpen;
    this.#log = log;
    this.#stun = serversIn(stun);
    this.#mail = new Mail({ log: () => {}, ...mail });
    this.#way = new WayIn({ port, ours, changed, log, ...way });
  }

  /** Where anybody can call us, as { address, port }, or null if the router doesn't pass calls on. */
  get at() { return this.#way.at; }
  /** Do letters get through? */
  get hasMail() { return this.#mail.up; }
  /** Something may be different: we've got another address, or the internet is back. Resolves once we know where we can be called. */
  look() {
    this.#seen.at = -Infinity;
    this.#mail.wake();
    return this.#way.look();
  }

  /** Letters from those who know one of these passwords are welcome, and no others. */
  listen(pwds) {
    for (const [pwd, host] of this.#hosts) if (!pwds.includes(pwd)) { this.#hosts.delete(pwd); host.close(); }
    for (const pwd of pwds) if (!this.#hosts.has(pwd)) this.#hosts.set(pwd, this.#host(pwd));
  }
  #host(pwd) {
    return new Host({
      mail: this.#mail, secret: pwd, servers: () => [], open: () => this.#front.open(() => this.#places()),
      on: {
        // If it calls us as well, it can reach us directly, and there's no need for this.
        hi: async code => {
          try {
            const { fp } = decode(code);
            for (const until = Date.now() + HEAR_MS; Date.now() < until; await new Promise(resolve => setTimeout(resolve, 20))) if (this.#front.knows(fp)) return true;
          } catch { /* it doesn't say who it is */ }
          return false;
        },
        trying() {},
        open: (socket, fp) => {
          const over = this.#onOpen({ reply: { fp }, pwd, get from() { return socket.from; }, channel: socket.channel, close: reason => socket.close(reason) });
          socket.ended = reason => over?.(reason);
          socket.listen();
          return true;
        },
        over: why => this.#log(`Someone who isn't in this network didn't get here: ${why}`),
      },
    });
  }

  // Where somebody from elsewhere can call us. What our router makes of our own calls may be good for those that we call, too.
  async #places() {
    const home = [this.#ours(), ...global6().slice(0, MOST_6)].filter(Boolean).map(address => ({ address, port: this.#port })), { at } = this, now = performance.now();
    if (!at && now - this.#seen.at > KNOWN_MS) {
      const place = (await Promise.all(this.#stun.map(server => this.#front.where(server)))).find(p => p && isPublic(p.address)) ?? null;
      this.#seen = { at: place ? now : -Infinity, place };
    }
    const out = at ?? this.#seen.place;
    return out ? [...home, { ...out, outside: true }] : home;
  }

  async close() {
    await Promise.all([...this.#hosts.values()].map(host => host.close()));
    this.#mail.close();
    await this.#way.close();
  }
}
