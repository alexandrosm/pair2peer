// The addresses of this computer, and which of them phones should call.

import dgram from 'node:dgram';
import os from 'node:os';
import { PLATE } from '../src/pairing/nameplate.js';

// Networks that are only inside of this computer, or that go elsewhere: containers, virtual machines and VPNs.
const VIRTUAL = /^(docker|br-|veth|virbr|vmnet|vboxnet|lxc|lxd|podman|cni|flannel|utun|tun|tap|wg|ppp|zt|tailscale|ham|awdl|llw|vEthernet|VirtualBox|VMware)/i;
// The ones that a router at home likes best come first.
const KINDS = [/^192\.168\./, /^10\./, /^172\.(1[6-9]|2\d|3[01])\./, /./];

let route = null;

/** All of them, on every network that we're on: { address, netmask, name }, the likeliest first. */
export function nets(all = interfaces()) {
  const list = Object.entries(all).flatMap(([name, its]) => its.filter(i => i.family === 'IPv4' && !i.internal).map(({ address, netmask }) => ({ address, netmask, name })))
    .sort((a, b) => VIRTUAL.test(a.name) - VIRTUAL.test(b.name) || KINDS.findIndex(k => k.test(a.address)) - KINDS.findIndex(k => k.test(b.address)));
  return list.length || !route ? list : [{ address: route, netmask: '255.255.255.0', name: '' }];
}
// On Android not every program may ask that.
function interfaces() { try { return os.networkInterfaces(); } catch { return {}; } }

const toNumber = address => address.split('.').reduce((n, x) => n * 256 + Number(x), 0);
const netOf = (them, all) => all.find(({ address, netmask }) => (toNumber(address) & toNumber(netmask)) === (toNumber(them) & toNumber(netmask)));
/** Is this one on a network that we're on? */
export const isHere = (them, all = nets()) => (them.includes(':') ? global6().some(ours => sameNet6(ours, them)) : them.startsWith('127.') || !!netOf(them, all));
/** Ours on the network that this one is on. */
export const addressFor = (them, all = nets()) => ((them.includes(':') ? null : netOf(them, all)) ?? all[0])?.address ?? null;

// ---------- IPv6 ----------

/** An address as its bytes: 4 of them, or 16. */
export function bytesOf(address) {
  if (!address.includes(':')) return address.split('.').map(Number);
  const [front, back = []] = address.split('%')[0].split('::').map(half => (half ? half.split(':') : [])), groups = [...front, ...Array(8 - front.length - back.length).fill('0'), ...back];
  return groups.flatMap(g => [parseInt(g, 16) >> 8, parseInt(g, 16) & 255]);
}
/** One that anybody may call: not a name, and not one that is only good on the computer itself or next to it. */
export const isPlain = address => /^\d+(\.\d+){3}$/.test(address) || /^[23][\da-f]{3}:[\da-f:]+$/i.test(address);
/** Those of this computer that anybody may call. They stay what they are on the way, but routers let in only what answers somebody inside. */
export const global6 = (all = interfaces()) => Object.entries(all).filter(([name]) => !VIRTUAL.test(name)).flatMap(([, its]) => its.filter(i => i.family === 'IPv6' && !i.internal && isPlain(i.address)).map(i => i.address));
const sameNet6 = (a, b) => bytesOf(a).slice(0, 8).join() === bytesOf(b).slice(0, 8).join();

/** Finds out which of our addresses this computer uses to get out of here. That's the one on the network at home, unless a VPN is in between. Nothing is sent. */
export const findRoute = () => new Promise(resolve => {
  const socket = dgram.createSocket('udp4'), end = address => { route = address; try { socket.close(); } catch { /* it never opened */ } resolve(address); };
  socket.once('error', () => end(null));
  socket.connect(53, '192.0.2.1', () => end(socket.address().address));
});

/**
 * May we talk to others on this network? On a Mac somebody has to allow that, unless the hub has been started in Apple's own Terminal (TN3179). Until then the system says that there's no way there. The first try
 * is what makes it ask, and so it has to be one that no others mind: an empty message to where hubs listen.
 */
export const mayTalk = () => new Promise(resolve => {
  if (process.platform !== 'darwin' || !nets().length) return resolve(true);
  const socket = dgram.createSocket('udp4');
  socket.send(new Uint8Array(1), PLATE.port, PLATE.group, err => { socket.close(); resolve(err?.code !== 'EHOSTUNREACH'); });
});

/** The address that phones at home should call, or null if this computer is on no network. */
export const lanAddress = (all = nets()) => (all.find(n => n.address === route && !VIRTUAL.test(n.name)) ?? all[0])?.address ?? null;
