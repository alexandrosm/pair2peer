#!/usr/bin/env node
// Serves the app to phones on this network, with no internet involved. A phone that has never seen
// pair2peer opens a code from another screen with its ordinary camera, and the page comes from here.
//
//   npm run serve                    port 8080, on the address phones are most likely to reach
//   npm run serve -- --port 9000 --address 192.168.1.20
//
// Plain http, so in the page itself the camera, offline storage and the check code don't work;
// a phone that came in through a link needs none of them. Anyone who can tamper with your network
// could change the page on its way, so use this at home, not on a public network.

import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { root } from './build-config.mjs';
import { makeQR } from '../src/qr/render.js';
import { lanBase } from '../src/codec/link.js';

const APP = 'https://alexandrosm.github.io/pair2peer/';
const arg = name => { const i = process.argv.indexOf(`--${name}`); return i < 0 ? null : process.argv[i + 1]; };
const port = Number(arg('port') ?? 8080);
const dist = path.join(root, 'dist');

const found = Object.values(os.networkInterfaces()).flat()
  .filter(i => i.family === 'IPv4' && !i.internal && lanBase(i.address)).map(i => i.address)
  .sort((a, b) => b.startsWith('192.168.') - a.startsWith('192.168.'));   // home routers' favourite first
const address = arg('address') ?? found[0];
if (!lanBase(`${address}:${port}`)) {
  console.error(address ? `${address}:${port} isn't an address on a home network.` : 'This computer has no home network address. Is it on the Wi-Fi?');
  process.exit(1);
}
if (!fs.existsSync(path.join(dist, 'index.html'))) execFileSync(process.execPath, [path.join(root, 'scripts/build.mjs')], { stdio: 'inherit' });

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.txt': 'text/plain; charset=utf-8', '.map': 'application/json',
};
// Exactly the built files, read once: no path from a request ever touches the disk.
const files = new Map();
for (const f of fs.readdirSync(dist, { recursive: true, withFileTypes: true })) {
  if (!f.isFile() || f.name === 'sw.js') continue;   // no service worker: the page is always this one
  const full = path.join(f.parentPath, f.name);
  const at = `/${path.relative(dist, full).split(path.sep).join('/')}`, file = { body: fs.readFileSync(full), type: TYPES[path.extname(f.name)] ?? 'application/octet-stream' };
  files.set(at, file);
  if (f.name === 'index.html') files.set(at.slice(0, -f.name.length), file);
}
const page = files.get('/index.html');
page.body = Buffer.from(page.body.toString().replace('<head>', `<head>\n  <meta name="pair2peer-lan" content="${address}:${port}">`));
files.set('/', page);

const server = http.createServer((req, res) => {
  const file = files.get(req.url.split(/[?#]/)[0]);
  if (!file || (req.method !== 'GET' && req.method !== 'HEAD')) { res.writeHead(404).end(); return; }
  res.writeHead(200, { 'Content-Type': file.type, 'Content-Length': file.body.length, 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' });
  res.end(req.method === 'HEAD' ? undefined : file.body);
});
server.on('error', err => {
  console.error(err.code === 'EADDRINUSE' ? `Port ${port} is taken. Try: npm run serve -- --port ${port + 1}` : err.message);
  process.exit(1);
});

function print(text) {
  const qr = makeQR(text);
  const pad = 2;
  for (let y = -pad; y < qr.size + pad; y += 2) {
    let line = '';
    for (let x = -pad; x < qr.size + pad; x++) line += ' ▄▀█'[(qr.get(x, y) ? 0 : 2) + (qr.get(x, y + 1) ? 0 : 1)];
    console.log(`\x1b[97;40m${line}\x1b[0m`);
  }
}

server.listen(port, '0.0.0.0', () => {
  const link = `${APP}?via=${address}:${port}`;
  console.log(`Serving pair2peer at http://${address}:${port}/ (Ctrl+C stops it)\n`);
  console.log(`To pair a phone with this computer: open http://localhost:${port}/ here and`);
  console.log("point the phone's normal camera at the code on the page.\n");
  console.log('To pair two phones without internet: on the one that already has the app, scan this');
  console.log(`(or open ${link}). Its codes then open the app from here.\n`);
  print(link);
  if (found.length > 1 && !arg('address')) console.log(`\nOther addresses of this computer: ${found.slice(1).join(', ')} (choose one with --address)`);
});
