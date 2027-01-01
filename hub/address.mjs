// The addresses of this computer, and which of them phones should call.

import dgram from 'node:dgram';
import os from 'node:os';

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
/** Ours on the network that this one is on. */
export const addressFor = (them, all = nets()) => all.find(({ address, netmask }) => (toNumber(address) & toNumber(netmask)) === (toNumber(them) & toNumber(netmask)))?.address ?? all[0]?.address ?? null;

/** Finds out which of our addresses this computer uses to get out of here. That's the one on the network at home, unless a VPN is in between. Nothing is sent. */
export const findRoute = () => new Promise(resolve => {
  const socket = dgram.createSocket('udp4'), end = address => { route = address; try { socket.close(); } catch { /* it never opened */ } resolve(address); };
  socket.once('error', () => end(null));
  socket.connect(53, '192.0.2.1', () => end(socket.address().address));
});

/** The address that phones at home should call, or null if this computer is on no network. */
export const lanAddress = (all = nets()) => (all.find(n => n.address === route && !VIRTUAL.test(n.name)) ?? all[0])?.address ?? null;
