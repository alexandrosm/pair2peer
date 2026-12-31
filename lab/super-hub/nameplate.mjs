// The hub's side of src/pairing/nameplate.js: it answers any phone in the network that asks who is here, with its name and its card.

import dgram from 'node:dgram';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createECDH, createHash, createPrivateKey } from 'node:crypto';
import { PLATE, decodeCall } from '../../src/pairing/nameplate.js';
import { openFront } from './front.mjs';

const READ_MS = 3000;            // how long somebody may stay to read it
const MOST = 20;                 // at a time
const AGAIN_MS = 30000;          // how often to look for a network that we've got on meanwhile
const MDNS = { port: 5353, group: '224.0.0.251' };

// The certificate of all nameplates. Its key follows from this phrase, so that nobody takes it for a secret.
const PHRASE = 'pair2peer nameplate: anybody may read this';
const CERTIFICATE = `MIIBkzCCATmgAwIBAgIUd9S/oP05dvu412juJNV84ImUbuAwCgYIKoZIzj0EAwIwHjEcMBoGA1UEAwwTcGFpcjJwZWVyIG5hbWVwbGF0ZTAgFw0yNjEyMzAyMTQwMTJaGA8yMTI2MTIw
NjIxNDAxMlowHjEcMBoGA1UEAwwTcGFpcjJwZWVyIG5hbWVwbGF0ZTBZMBMGByqGSM49AgEGCCqGSM49AwEHA0IABBfLyyii2+n8T4ZYcwtIGCE78BKkQDcEzq1ozzAwvWTTRuBG1yBq+TDmndBsw42tRxmPgPbhj4vg
U0igjfqCZcqjUzBRMB0GA1UdDgQWBBR/pa8z/mu9sR2TNTayg8xNQC9rHzAfBgNVHSMEGDAWgBR/pa8z/mu9sR2TNTayg8xNQC9rHzAPBgNVHRMBAf8EBTADAQH/MAoGCCqGSM49BAMCA0gAMEUCIQCNGPbVXUjAcGd8
lVsYY77Duqm7jOjtsRyExOP+QyEAwQIgRCOjrpxko1lDrLy28yr7bdox/bfGxMJB19oge/eixpo=`.replace(/\s/g, '');

/** Our addresses, on every network that we're on. */
export const nets = () => Object.values(os.networkInterfaces()).flat().filter(i => i.family === 'IPv4' && !i.internal);

const toNumber = address => address.split('.').reduce((n, x) => n * 256 + Number(x), 0);
/** Ours on the network that this one is on. */
export const addressFor = (them, all = nets()) => all.find(({ address, netmask }) => (toNumber(address) & toNumber(netmask)) === (toNumber(them) & toNumber(netmask)))?.address ?? all[0]?.address ?? null;

/** Both as PEM. */
export function plateKeys() {
  const ecdh = createECDH('prime256v1'), b64 = bytes => bytes.toString('base64url');
  ecdh.setPrivateKey(createHash('sha256').update(PHRASE).digest());
  const [d, all] = [ecdh.getPrivateKey(), ecdh.getPublicKey()];
  const key = createPrivateKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', d: b64(d), x: b64(all.subarray(1, 33)), y: b64(all.subarray(33)) } });
  return { key: key.export({ type: 'pkcs8', format: 'pem' }), cert: `-----BEGIN CERTIFICATE-----\n${CERTIFICATE.match(/.{1,64}/g).join('\n')}\n-----END CERTIFICATE-----\n` };
}

// ---------- the name that all hubs answer to ----------

const labels = name => Buffer.concat([...name.split('.').map(l => Buffer.concat([Buffer.from([l.length]), Buffer.from(l)])), Buffer.from([0])]);
const [NAME, TYPE_A, ANY] = [labels(PLATE.name), 1, 255];

/** Does this mDNS message ask for the address of that name? */
function asksForIt(msg) {
  if (msg.length < 12 || msg.readUInt16BE(2) & 0x8000) return false;
  for (let i = 0, at = 12; i < msg.readUInt16BE(4); i++) {
    const start = at;
    while (at < msg.length && msg[at]) at += msg[at] >= 0xc0 ? 1 : msg[at] + 1;     // (a name that has come before in this message ends in two bytes that say where)
    const long = msg[at] === 0, end = long ? at + 1 : at;
    if (end + 4 > msg.length) return false;
    if (long && msg.toString('latin1', start, end).toLowerCase() === NAME.toString('latin1') && [TYPE_A, ANY].includes(msg.readUInt16BE(end))) return true;
    at = end + 4;
  }
  return false;
}

function answerTo(address) {
  const head = Buffer.from([0, 0, 0x84, 0, 0, 0, 0, 1, 0, 0, 0, 0]), record = Buffer.alloc(10);
  record.writeUInt16BE(TYPE_A, 0);
  record.writeUInt16BE(1, 2);                    // of one of those that go by this name, not of the only one
  record.writeUInt32BE(10, 4);                   // seconds: there may be another hub by then
  record.writeUInt16BE(4, 8);
  return Buffer.concat([head, NAME, record, Buffer.from(address.split('.').map(Number))]);
}

// ---------- the nameplate ----------

/**
 * Hangs it up. `dir`: where to put the two files that the library wants. `fp`: the hub's own fingerprint. `read(address)`: what it says to someone who
 * reaches us at this address of ours, as { name, code, found }; with `found: 'no'` only those hear of us who know us already.
 */
export async function hangNameplate({ dir, fp, read, log = console.log }) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const files = Object.fromEntries(Object.entries(plateKeys()).map(([name, pem]) => { const file = path.join(dir, `${name}.pem`); fs.writeFileSync(file, pem); return [name, file]; }));
  let readers = 0;
  const front = await openFront({
    port: PLATE.port, shared: true, me: { ...files, fp: PLATE.fp, ufrag: PLATE.ufrag }, pwds: [PLATE.pwd],
    hear(text) {
      const call = decodeCall(text);
      return call && readers < MOST && call.means(fp, read(null).found === 'no') ? { reply: call.reply, pwd: PLATE.pwd } : null;
    },
    onOpen({ channel, phone, close }) {
      readers++;
      channel.send(JSON.stringify({ type: 'nameplate', ...read(addressFor(phone.address)) }));
      const timer = setTimeout(close, READ_MS, 'it has read it');
      return () => { readers--; clearTimeout(timer); };
    },
  });

  const names = dgram.createSocket({ type: 'udp4', reuseAddr: true }), on = new Set();
  const join = () => {
    for (const { address } of nets()) {
      if (on.has(address)) continue;
      on.add(address);
      try { front.socket.addMembership(PLATE.group, address); } catch (err) { if (err.code !== 'EADDRINUSE') log(`Phones can't call out to us on ${address}: ${err.message}`); }
      try { names.addMembership(MDNS.group, address); } catch { /* then they can't ask for the name there */ }
    }
    for (const address of on) if (!nets().some(n => n.address === address)) on.delete(address);
  };
  names.on('message', (msg, from) => {
    if (!asksForIt(msg)) return;
    const address = addressFor(from.address), answer = address && answerTo(address);
    if (!answer) return;
    try { names.setMulticastInterface(address); } catch { /* it's gone, or the usual one */ }
    names.send(answer, MDNS.port, MDNS.group, () => {});
    if (from.port !== MDNS.port) names.send(answer, from.port, from.address);
  });
  await new Promise(resolve => {
    names.once('error', err => { log(`Phones can't ask for us by name: ${err.message}`); resolve(); });
    names.bind(MDNS.port, resolve);
  });
  join();
  const again = setInterval(join, AGAIN_MS);
  return { close() { clearInterval(again); front.close(); try { names.close(); } catch { /* it never opened */ } } };
}
