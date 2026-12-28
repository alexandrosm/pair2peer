// A stand-in for the public servers that pass letters on (src/net/mail.js): a Nostr relay and an MQTT broker in one, as far as
// the app needs them. For the tests and the lab, so that neither bothers the real ones.
//
//   node lab/mail/server.mjs [--port 4848] [--address 127.0.0.1]      ws://…/ speaks Nostr, ws://…/mqtt MQTT
//
import { createHash } from 'node:crypto';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { schnorr } from '@noble/secp256k1';

const OLD_S = 60, EARLY_S = 900, KEPT_S = 300;      // as strfry has it, which most relays run

// ---------- WebSocket, RFC 6455 ----------

const frame = (type, data) => {
  const size = data.length < 126 ? [data.length] : data.length < 65536 ? [126, data.length >> 8, data.length & 255] : [127, 0, 0, 0, 0, ...[24, 16, 8, 0].map(n => (data.length >>> n) & 255)];
  return Buffer.concat([Buffer.from([0x80 | type, ...size]), data]);
};

function accept(req, socket, head, onMessage) {
  const key = createHash('sha1').update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64'), protocol = req.headers['sec-websocket-protocol'];
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${key}\r\n${protocol ? `Sec-WebSocket-Protocol: ${protocol.split(',')[0]}\r\n` : ''}\r\n`);
  const send = data => { if (!socket.destroyed) socket.write(typeof data === 'string' ? frame(1, Buffer.from(data)) : frame(2, Buffer.from(data))); };
  let bytes = head, parts = [];
  const read = () => {
    while (bytes.length >= 2) {
      let size = bytes[1] & 127, at = 2;
      if (size === 126) { if (bytes.length < 4) return; size = bytes.readUInt16BE(2); at = 4; } else if (size === 127) { if (bytes.length < 10) return; size = Number(bytes.readBigUInt64BE(2)); at = 10; }
      if (bytes.length < at + 4 + size) return;
      const mask = bytes.subarray(at, at + 4), data = Buffer.from(bytes.subarray(at + 4, at + 4 + size)), [last, type] = [bytes[0] & 0x80, bytes[0] & 15];
      for (let i = 0; i < size; i++) data[i] ^= mask[i & 3];
      bytes = bytes.subarray(at + 4 + size);
      if (type === 8) { socket.end(frame(8, data)); return; }
      if (type === 9) { socket.write(frame(10, data)); continue; }
      if (type === 10) continue;
      parts.push(data);
      if (last) onMessage(Buffer.concat(parts.splice(0)));
    }
  };
  socket.on('data', more => { bytes = Buffer.concat([bytes, more]); read(); });
  socket.on('error', () => {});
  read();
  return { send, close: () => socket.destroy() };
}

// ---------- the two kinds ----------

async function isGood(event) {
  const { pubkey, created_at, kind, tags, content, id, sig } = event, digest = createHash('sha256').update(JSON.stringify([0, pubkey, created_at, kind, tags, content])).digest(), now = Date.now() / 1000;
  if (digest.toString('hex') !== id) return 'invalid: bad event id';
  if (created_at < now - OLD_S) return 'invalid: ephemeral event expired';
  if (created_at > now + EARLY_S) return 'invalid: created_at too late';
  const [s, p] = [sig, pubkey].map(h => Uint8Array.from(Buffer.from(h, 'hex')));
  return await schnorr.verifyAsync(s, Uint8Array.from(digest), p) ? null : 'invalid: bad signature';
}

/**
 * Resolves to { port, url(kind), letters, clients, dead, deaf, forget(), close() }. `letters`: all that went through, as { by, topic, text }.
 * `dead = true`: it lets nobody in and hangs up on everyone. `deaf = true`: it takes letters, and keeps them for itself. `forget()`: nothing
 * gets through any more on the lines that are up, and nobody is told. That's how a phone finds them when it has been asleep.
 */
export async function startMail({ port = 0, address = '127.0.0.1' } = {}) {
  const clients = new Set(), letters = [], kept = [];
  const mail = { letters, get clients() { return clients.size; }, deaf: false };
  let dead = false;
  const pass = (by, topic, text, event = null) => {
    letters.push({ by, topic, text });
    if (mail.deaf) return;
    for (const c of clients) c.hear(topic, text, event);
  };

  const nostr = (send, client) => {
    const wants = new Map();
    const tell = (id, event) => send(JSON.stringify(['EVENT', id, event]));
    const fits = ({ kinds, '#x': topics }, event) => kinds.includes(event.kind) && topics.includes(event.tags.find(t => t[0] === 'x')?.[1]);
    client.hear = (topic, text, event) => { if (event) for (const [id, want] of wants) if (fits(want, event)) tell(id, event); };
    return async data => {
      const [type, ...rest] = JSON.parse(data);
      if (type === 'REQ') {
        const [id, want] = rest;
        wants.set(id, want);
        for (const { event, at } of kept) if (Date.now() - at < KEPT_S * 1000 && fits(want, event)) tell(id, event);
        send(JSON.stringify(['EOSE', id]));
      } else if (type === 'CLOSE') wants.delete(rest[0]);
      else if (type === 'EVENT') {
        const [event] = rest, no = await isGood(event);
        send(JSON.stringify(['OK', event.id, !no, no ?? '']));
        if (no) return void (mail.refused = no);
        kept.push({ event, at: Date.now() });
        pass('nostr', event.tags.find(t => t[0] === 'x')[1], event.content, event);
      }
    };
  };

  const mqtt = (send, client) => {
    const topics = new Set(), text = bytes => bytes.toString('utf8');
    let bytes = Buffer.alloc(0);
    const packet = (type, body) => { const size = []; let n = body.length; do { size.push((n & 127) | (n > 127 ? 128 : 0)); n >>= 7; } while (n); return Buffer.concat([Buffer.from([type, ...size]), body]); };
    const field = s => { const b = Buffer.from(s); return Buffer.concat([Buffer.from([b.length >> 8, b.length & 255]), b]); };
    client.hear = (topic, letter) => { if (topics.has(topic)) send(packet(0x30, Buffer.concat([field(topic), Buffer.from(letter)]))); };
    return data => {
      bytes = Buffer.concat([bytes, data]);
      for (;;) {
        let size = 0, at = 1;
        for (let more = 128; more; at++) { if (at >= bytes.length) return; size |= (bytes[at] & 127) << (7 * (at - 1)); more = bytes[at] & 128; }
        if (bytes.length < at + size) return;
        const type = bytes[0] >> 4, body = bytes.subarray(at, at + size);
        bytes = bytes.subarray(at + size);
        const fields = (from, step) => { const all = []; for (let i = from; i < body.length; i += step) { const n = body.readUInt16BE(i); all.push(text(body.subarray(i + 2, i += 2 + n))); } return all; };
        if (type === 1) send(Buffer.from([0x20, 2, 0, 0]));
        else if (type === 8) { const all = fields(2, 1); for (const t of all) topics.add(t); send(packet(0x90, Buffer.from([body[0], body[1], ...all.map(() => 0)]))); }
        else if (type === 10) { for (const t of fields(2, 0)) topics.delete(t); send(Buffer.from([0xb0, 2, body[0], body[1]])); }
        else if (type === 3) { const n = body.readUInt16BE(0); pass('mqtt', text(body.subarray(2, 2 + n)), text(body.subarray(2 + n))); }
        else if (type === 12) send(Buffer.from([0xd0, 0]));
      }
    };
  };

  const server = http.createServer((q, r) => r.writeHead(426).end());
  server.on('upgrade', (req, socket, head) => {
    if (dead) return socket.destroy();
    const client = { hear() {}, gone: false }, kind = /^\/mqtt/.test(req.url) ? mqtt : nostr;
    let read = () => {};
    const { send, close } = accept(req, socket, head, data => { if (!client.gone) try { Promise.resolve(read(data)).catch(() => {}); } catch { /* nonsense */ } });
    read = kind(data => { if (!client.gone) send(data); }, client);
    client.close = close;
    clients.add(client);
    socket.on('close', () => clients.delete(client));
  });
  await new Promise(resolve => server.listen(port, address, resolve));
  mail.port = server.address().port;
  mail.url = kind => `ws://${address}:${mail.port}/${kind === 'mqtt' ? 'mqtt' : ''}`;
  Object.defineProperty(mail, 'dead', { get: () => dead, set(is) { dead = is; if (is) for (const c of clients) c.close(); } });
  mail.forget = () => { for (const c of clients) c.gone = true; };
  mail.close = () => new Promise(resolve => { server.close(resolve); for (const c of clients) c.close(); server.closeAllConnections(); });
  return mail;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const arg = (name, usual) => { const i = process.argv.indexOf(`--${name}`); return i < 0 ? usual : process.argv[i + 1]; };
  const mail = await startMail({ port: Number(arg('port', 4848)), address: arg('address', '127.0.0.1') });
  console.log(`Passing letters on: ${mail.url('nostr')} and ${mail.url('mqtt')} (Ctrl+C stops it)`);
}
