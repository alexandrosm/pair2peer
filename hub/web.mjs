// What the hub hands out to whoever is in its network, over plain http: the app itself. So a phone that has never seen it needs no internet for it.
//
// Nobody vouches for an address at home, so this can't be https, and then a page may not use the camera. It needs none: the phone's own camera app has read
// the code that leads here. But whoever can meddle with this network could change the page on its way. And since Android 17, Chrome opens no such
// address until somebody has allowed it "Nearby devices". So if there's internet, the code leads to the app on the web instead (hub.mjs).

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const CHECK_MS = 4000, AGAIN_MS = 60000;
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.txt': 'text/plain; charset=utf-8', '.wasm': 'application/wasm',
};

/**
 * The files of a web page: exactly those that are in this folder, read once, so that no path from a request ever touches the disk. Without what would
 * keep an old page alive when there's a new one, the service worker. `change(html)`: of its index.html.
 */
export function filesIn(dir, change = html => html) {
  const files = new Map();
  for (const f of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!f.isFile() || f.name === 'sw.js' || f.name.endsWith('.map')) continue;
    const full = path.join(f.parentPath, f.name), at = `/${path.relative(dir, full).split(path.sep).join('/')}`;
    const file = { body: fs.readFileSync(full), type: TYPES[path.extname(f.name)] ?? 'application/octet-stream' };
    if (at === '/index.html') file.body = Buffer.from(change(file.body.toString()));
    files.set(at, file);
    if (f.name === 'index.html') files.set(at.slice(0, -f.name.length), file);
  }
  return files;
}

/** Answers a request with one of them. */
export function handOut(files, req, res) {
  const file = files.get(req.url.split(/[?#]/)[0]);
  if (!file || (req.method !== 'GET' && req.method !== 'HEAD')) return void res.writeHead(404).end();
  res.writeHead(200, { 'Content-Type': file.type, 'Content-Length': file.body.length, 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' });
  res.end(req.method === 'HEAD' ? undefined : file.body);
}

/** Listens on the first of these ports that nobody else uses. Resolves to { port, close() }. */
export async function openWeb({ ports, answer }) {
  const server = http.createServer(answer);
  for (const [i, port] of ports.entries()) {
    try {
      await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '0.0.0.0', resolve); });
      return { port: server.address().port, close() { server.close(); server.closeAllConnections(); } };
    } catch (err) {
      if (!['EADDRINUSE', 'EACCES'].includes(err.code) || i === ports.length - 1) throw err;
    }
  }
}

/**
 * Can phones get the app at this address on the web? They can if we can. `changed()`: it's another way now. Resolves to { can, version, close() } once it knows.
 * `version`: the one that's there, the last time that we could look.
 */
export async function watchInternet(app, changed) {
  const it = { can: false, version: null, close() { clearInterval(timer); } };
  const look = async () => {
    try {
      const answer = await fetch(new URL('version.json', app), { signal: AbortSignal.timeout(CHECK_MS) });
      if (answer.ok) it.version = (await answer.json().catch(() => null))?.version ?? null;
      return answer.ok;
    } catch { return false; }
  };
  it.can = await look();
  const timer = setInterval(async () => { const { can, version } = it; if ((it.can = await look()) !== can || it.version !== version) changed(); }, AGAIN_MS);
  timer.unref();
  return it;
}
