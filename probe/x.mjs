// What does macOS let this program do on the local network, depending on who has started it?
import dgram from 'node:dgram';
import net from 'node:net';
import os from 'node:os';
import { execSync } from 'node:child_process';
const drop = process.argv[4];                 // 'first' or 'later': root goes on as the first user
const toUser = () => { process.initgroups?.('runner', 20); process.setgid(20); process.setuid(501); };
if (drop === 'first') toUser();
const sleep = ms => new Promise(r => setTimeout(r, ms)), G = '239.255.42.99', P = 4435;
const me = Object.values(os.networkInterfaces()).flat().find(i => i.family === 'IPv4' && !i.internal).address, gw = me.replace(/\d+$/, '1');
const r = { who: process.argv[2], uid: process.getuid(), me, gw };
const s = dgram.createSocket({ type: 'udp4', reuseAddr: true }), heard = [];
s.on('message', m => heard.push(String(m)));
await new Promise(ok => s.bind(P, ok));
try { s.addMembership(G, me); } catch (e) { r.join = e.code; }
const c = dgram.createSocket('udp4');
await new Promise(ok => c.bind(0, ok));
if (drop === 'later') toUser();
r.uid = process.getuid();
r.multicast = await new Promise(ok => c.send('hello', P, G, e => ok(e?.code ?? 'sent')));
r.unicast = await new Promise(ok => c.send('hello', 9, gw, e => ok(e?.code ?? 'sent')));
r.unicastOther = await new Promise(ok => c.send('hello', 9, me.replace(/\d+$/, '77'), e => ok(e?.code ?? 'sent')));
const d = dgram.createSocket('udp4');
r.connect = await new Promise(ok => { d.once('error', e => ok(e.code)); d.connect(9, gw, e => ok(e?.code ?? 'connected')); });
const d2 = dgram.createSocket('udp4');
r.connectMulticast = await new Promise(ok => { d2.once('error', e => ok(e.code)); d2.connect(P, G, e => ok(e?.code ?? 'connected')); });
r.tcp = await new Promise(ok => { const t = net.connect({ host: gw, port: 53, timeout: 3000 }); t.once('connect', () => ok('connected')); t.once('timeout', () => ok('timeout')); t.once('error', e => ok(e.code)); });
await sleep(500);
r.heard = heard;
console.log(JSON.stringify(r));
// Does it change while somebody answers?
for (const end = Date.now() + Number(process.argv[3] ?? 0); Date.now() < end;) {
  await sleep(1000);
  const now = await new Promise(ok => c.send('again', P, G, e => ok(e?.code ?? 'sent')));
  if (now !== r.multicast) { console.log(new Date().toISOString(), 'multicast is now', now); r.multicast = now; }
}
process.exit();
