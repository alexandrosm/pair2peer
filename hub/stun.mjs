// The messages that browsers send to find each other, and to ask servers: STUN (RFC 8489) and TURN (RFC 8656), just enough of both for what comes to the hub's port (front.mjs).

import { crc32 } from 'node:zlib';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { bytesOf } from './address.mjs';

const attribute = (type, value) => {
  const v = Buffer.from(value);
  const head = Buffer.alloc(4);
  head.writeUInt16BE(type, 0);
  head.writeUInt16BE(v.length, 2);
  return Buffer.concat([head, v, Buffer.alloc((4 - (v.length % 4)) % 4)]);
};

// ---------- STUN ----------

/** A call as { ours, theirs, pwd }: the two names in it, and with which password it's signed. `pwdsFor(ours)`: those that it could be. Null if it's anything else. */
export function readCheck(msg, pwdsFor) {
  if (msg.length < 20 || msg[0] > 1 || msg.readUInt16BE(0) !== 0x0001 || msg.readUInt32BE(4) !== 0x2112a442) return null;
  let username = null;
  for (let i = 20; i + 4 <= msg.length;) {
    const [type, length] = [msg.readUInt16BE(i), msg.readUInt16BE(i + 2)];
    if (i + 4 + length > msg.length) return null;
    const value = msg.subarray(i + 4, i + 4 + length);
    if (type === 0x0006) username = value.toString('utf8');
    if (type === 0x0008) {
      if (length !== 20 || !username) return null;
      const head = Buffer.from(msg.subarray(0, i));
      head.writeUInt16BE(i - 20 + 24, 2);   // the length as if this were the last attribute
      const [ours, theirs] = username.split(':');
      const pwd = pwdsFor(ours).find(p => timingSafeEqual(createHmac('sha1', p).update(head).digest(), value));
      return pwd ? { ours, theirs, pwd } : null;
    }
    i += 4 + length + ((4 - (length % 4)) % 4);
  }
  return null;
}

// Answers to checks tell a phone its own address as the hub saw it. Behind our relay the library sees
// the relay's, and Firefox gives up on being told it's at 127.0.0.1. So put in the real one, and sign again.
export function correctAnswer(msg, { address, port }, pwd) {
  if (msg.length < 20 || msg.readUInt16BE(0) !== 0x0101 || msg.readUInt32BE(4) !== 0x2112a442) return msg;
  const bytes = bytesOf(address), where = Buffer.alloc(4 + bytes.length);
  where.writeUInt16BE(bytes.length > 4 ? 2 : 1, 0);
  where.writeUInt16BE(port ^ 0x2112, 2);
  bytes.forEach((n, k) => { where[4 + k] = n ^ msg[4 + k]; });
  let all = Buffer.from(msg.subarray(0, 20)), numbered = false;
  const add = (type, value) => { all = Buffer.concat([all, attribute(type, value)]); }, until = more => all.writeUInt16BE(all.length - 20 + more, 2);      // the length as if this were the last attribute
  for (let i = 20; i + 4 <= msg.length;) {
    const [type, length] = [msg.readUInt16BE(i), msg.readUInt16BE(i + 2)];
    if (type === 0x0020) add(type, where);
    else if (type === 0x8028) numbered = true;
    else if (type !== 0x0008) add(type, msg.subarray(i + 4, i + 4 + length));
    i += 4 + length + ((4 - (length % 4)) % 4);
  }
  until(24);
  add(0x0008, createHmac('sha1', pwd).update(all).digest());
  if (!numbered) return all;
  until(8);
  const sum = Buffer.alloc(4);
  sum.writeUInt32BE((crc32(all) ^ 0x5354554e) >>> 0);
  add(0x8028, sum);
  return all;
}

/** The question to a server where this comes from. `id`: 12 bytes. */
export const askWhere = id => Buffer.concat([Buffer.from([0, 1, 0, 0, 0x21, 0x12, 0xa4, 0x42]), id]);
/** What a server answers to whoever asks where a call of his comes from, as { id, address, port }, or null if that isn't one. */
export function readWhere(msg) {
  if (msg.length < 20 || msg.readUInt16BE(0) !== 0x0101 || msg.readUInt32BE(4) !== 0x2112a442) return null;
  for (let i = 20; i + 4 <= msg.length;) {
    const [type, length] = [msg.readUInt16BE(i), msg.readUInt16BE(i + 2)];
    if (type === 0x0020 && length === 8) return { id: msg.toString('hex', 8, 20), port: msg.readUInt16BE(i + 6) ^ 0x2112, address: [0, 1, 2, 3].map(k => msg[i + 8 + k] ^ msg[4 + k]).join('.') };
    i += 4 + length + ((4 - (length % 4)) % 4);
  }
  return null;
}

// ---------- TURN: enough to be whispered to (src/pairing/whisper.js) ----------

/** The username of an Allocate request, '' if it has none yet, or null if this is something else. */
export function readAllocate(msg) {
  if (msg.length < 20 || msg.readUInt16BE(0) !== 0x0003 || msg.readUInt32BE(4) !== 0x2112a442) return null;
  for (let i = 20; i + 4 <= msg.length;) {
    const [type, length] = [msg.readUInt16BE(i), msg.readUInt16BE(i + 2)];
    if (type === 0x0006 && i + 4 + length <= msg.length) return msg.toString('utf8', i + 4, i + 4 + length);
    i += 4 + length + ((4 - (length % 4)) % 4);
  }
  return '';
}

/** Turn an Allocate down: 401 asks for the username, 403 says we've had it and that's all. */
export function refuse(msg, code, username = null) {
  const list = [attribute(0x0009, [0, 0, Math.floor(code / 100), code % 100]), ...(username === null ? [attribute(0x0014, 'pair2peer'), attribute(0x0015, 'n')] : [])];
  const body = Buffer.concat(list);
  const head = Buffer.from(msg.subarray(0, 20));
  head.writeUInt16BE(0x0113, 0);
  head.writeUInt16BE(body.length + (username === null ? 0 : 24), 2);
  const all = Buffer.concat([head, body]);
  if (username === null) return all;
  const key = createHash('md5').update(`${username}:pair2peer:pair2peer`).digest();
  return Buffer.concat([all, attribute(0x0008, createHmac('sha1', key).update(all).digest())]);
}
