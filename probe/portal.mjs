// Stand-in: every page leads to one that says what this window can do.
import http from 'node:http';
const AT = '198.18.7.1';
http.createServer((req, res) => {
  const own = (req.headers.host ?? '').split(':')[0] === AT;
  console.log(new Date().toISOString().slice(11, 23), req.socket.remoteAddress, req.method, req.headers.host, req.url.slice(0, 2000), own ? '' : `UA: ${req.headers['user-agent']}`);
  if (!own) return res.writeHead(302, { Location: `http://${AT}/#hello`, 'Cache-Control': 'no-store' }).end();
  if (req.url.startsWith('/log')) return res.writeHead(204).end();
  res.writeHead(200, { 'Content-Type': 'text/html' });
  res.end(`<!doctype html><meta name=viewport content="width=device-width"><h1>Hello</h1><script>
  const log = o => fetch('/log?' + encodeURIComponent(JSON.stringify(o)));
  (async () => {
    log({ hash: location.hash, ua: navigator.userAgent, secure: isSecureContext, rtc: typeof RTCPeerConnection, idb: typeof indexedDB, subtle: !!crypto.subtle, media: !!navigator.mediaDevices, w: innerWidth, h: innerHeight, dpr: devicePixelRatio, online: navigator.onLine, before: localStorage.getItem('x') });
    localStorage.setItem('x', Date.now());
    try {
      const pc = new RTCPeerConnection(); pc.createDataChannel('x'); pc.onicecandidate = e => log({ cand: e.candidate && e.candidate.candidate });
      await pc.setLocalDescription(await pc.createOffer());
    } catch (e) { log({ err: String(e) }); }
  })();
  </script>`);
}).listen(80, AT);
