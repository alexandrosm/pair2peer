// Do calls to an address for everybody arrive here: from Node, and from Chrome?
import dgram from 'node:dgram';
import { nets } from '../hub/address.mjs';
import { launchBrowser, openApp, startServer, sleep } from '../test/e2e/helpers.mjs';
const G = '239.255.42.99', P = 4435, all = nets();
console.log(all);
const s = dgram.createSocket({ type: 'udp4', reuseAddr: true }), heard = {};
s.on('message', (m, from) => { const what = m.length > 20 && m[0] === 0 ? `STUN from ${from.address}` : `${m} from ${from.address}`; heard[what] = (heard[what] ?? 0) + 1; });
await new Promise(r => s.bind(P, r));
for (const { address, name } of all) try { s.addMembership(G, address); console.log('joined on', name, address); } catch (e) { console.log('cannot join on', name, address, e.message); }
try { s.addMembership(G); console.log('joined on the usual one'); } catch (e) { console.log('cannot join on the usual one:', e.message); }
for (const at of [null, ...all.map(n => n.address)]) {
  const c = dgram.createSocket('udp4');
  await new Promise(r => c.bind(0, r));
  if (at) try { c.setMulticastInterface(at); } catch (e) { console.log('no way out by', at, e.message); }
  await new Promise(r => c.send(`hello by ${at ?? 'the usual one'}`, P, G, e => { if (e) console.log('sending by', at, e.message); r(); }));
  await sleep(300); c.close();
}
console.log('from Node:', heard);
for (const k of Object.keys(heard)) delete heard[k];
const server = await startServer(), browser = await launchBrowser();
const a = await openApp(browser, server.url);
await sleep(6000);
console.log('from Chrome:', heard);
// The same by hand, with what Chrome says about it
console.log(await a.page.evaluate(async g => {
  const pc = new RTCPeerConnection(), errors = [], cands = []; pc.onicecandidate = e => e.candidate && cands.push(e.candidate.candidate); pc.onicecandidateerror = e => errors.push(`${e.errorCode} ${e.errorText} ${e.url}`);
  pc.createDataChannel('x'); await pc.setLocalDescription(await pc.createOffer());
  await pc.setRemoteDescription({ type: 'answer', sdp: pc.localDescription.sdp.replace(/a=ice-ufrag:.*/, 'a=ice-ufrag:hub0').replace(/a=setup:actpass/, 'a=setup:active') + `a=candidate:1 1 udp 2130706431 ${g} 4435 typ host\r\n` });
  await new Promise(r => setTimeout(r, 3000));
  const s = [...(await pc.getStats()).values()].filter(x => x.type === 'candidate-pair').map(x => [x.state, x.requestsSent, x.responsesReceived]);
  return { cands, errors, s, ice: pc.iceConnectionState };
}, G));
console.log('from Chrome:', heard);
await browser.close(); await server.close(); process.exit();
