# Finding the hub again (rediscovery lab)

How fast can a phone find the hub after DHCP has given the hub a new address, using nothing but
WebRTC? The design is in [docs/design.md](../../docs/design.md#finding-a-hub-and-finding-it-again); this folder
holds the measurements and the means to repeat them on real phones.

The hub listens on a fixed UDP port with ICE credentials derived from its fingerprint (as
derived-credential codes do, [protocol](../../docs/protocol.md) 2.2), so a phone that knows the
fingerprint can reach it at any address. The phone tries its last-known address on a connection of
its own, and every other address of that /24 as remote host candidates spread over many
`RTCPeerConnection`s ([`src/net/find-hub.js`](../../src/net/find-hub.js), shared with the app's
browser report). The stand-in hub
([`stand-in-hub.mjs`](stand-in-hub.mjs)) is an ICE-lite STUN responder, as the Go/Pion hub would be;
it never completes DTLS, so these numbers are for finding the hub, not for using it.

## Results (headless Chrome 153, test LAN where the 252 other addresses are empty)

| Case | No camera permission (1 interface) | Camera granted (2 interfaces) |
|---|---|---|
| Last-known address still right: its own connection, the full search started alongside | 60–85 ms | 95–120 ms |
| Right address first in a single connection (hub candidates ranked low) | 15–65 ms | 80–180 ms |
| Hub moved 5 addresses (32 connections) | 75–105 ms | 105–145 ms |
| Hub tried last of 253, 8 connections | 2.0 s | 4.0 s |
| Hub tried last of 253, 32 connections | 0.5 s | 1.0 s |
| Hub tried last of 253, 64 connections | 0.3 s | 0.6 s |
| Right address first in a single connection, hub candidates at **host rank** | 20 ms | **15.8 s** |

- **Pacing.** Chrome sends about one check every 55–60 ms per connection, one per candidate pair
  (interface × address), so time divides by the number of connections and multiplies by the number
  of interfaces.
- **Interfaces.** Without camera or microphone permission Chrome sends from its default interface
  only. With it (the app has camera permission, for scanning) it sends from every interface, so a
  phone on Wi-Fi also sends from cellular.
- **Ranking.** ICE orders pairs by the lower of the two candidates' priorities. At ordinary host
  priority the hub's candidates outrank the phone's own, so Chrome checks every address from its
  top interface before the next. When that interface can't reach the LAN (here a second adapter;
  on a phone, cellular or a VPN), even the right address waits for the whole search: the 15.8 s
  above. Ranked below the phone's own candidates, each address is tried from every interface in
  turn (`npm run lab:rediscovery -- --order` prints both orders), which costs at most one check per
  interface per address.
- **Connection limit.** Chrome refuses more than about 500 `RTCPeerConnection`s per page, and
  closed ones count until garbage-collected. One search of 64 is fine; Safari's limit is untested.

## Local Network Access

Chrome asks before a page from the internet reaches addresses at home. It has the same for WebRTC, off by default in Chrome 159 (stable) and 162 (canary), December 2026. In July 2026 Chromium got a
way for sites to put it off for a while (`LocalNetworkAccessForWebRTCOptOut`), which suggests that it's coming. To try it:

```bash
google-chrome --enable-features=LocalNetworkAccessChecks,LocalNetworkAccessChecksWebRTC \
  --ip-address-space-overrides=127.0.0.1:8000=public    # and serve the page at port 8000: it then counts as one from the internet
```

The other device needs an address that is private to Chrome, too. 192.0.2.x, which test networks like to use, is public.

| With it on | Result |
|---|---|
| nobody has answered, or somebody has said no | the page's own calls to addresses at home are held back: nothing is sent, ICE stays `new`, and there's no error. `navigator.permissions.query({ name: 'local-network' })` says `prompt` or `denied` |
| somebody has allowed it (CDP `Browser.setPermission`) | as before, 4 ms; a search of 253 addresses takes the same 0.53 s |
| not allowed, and the other device is our [hub](../super-hub/README.md) | connects all the same, because the hub calls the phone: found by itself in 1.5 s and connected 0.3 s later, or 1.0 to 1.2 s after scanning its code, instead of 0.5 s |
| not allowed, two phones without a hub | they don't connect. The app says that the browser is blocking this |

A page that a computer at home serves (as the stand-in hub serves the phone page) isn't affected: from home to home is free.

## Running

Headless, on Linux, as root (it needs a network namespace and `iproute2`):

```bash
sudo lab/rediscovery/setup-netns.sh       # test LAN: this machine 10.77.0.2, hub 10.77.0.77
sudo npm run lab:rediscovery              # the table above; add -- --order for the check order
sudo lab/rediscovery/setup-netns.sh down
```

On a real phone: run the stand-in hub on a laptop on the same Wi-Fi and open the link it prints.
Or open the app's browser report (`…/pair2peer/?test`) and enter the laptop's address under "Hub
search"; that runs the same search from the live HTTPS site.

```bash
npm run lab:hub -- --page 8080            # UDP 4433 for ICE, HTTP 8080 for the page
```

The page runs the same cases and has a copy button for the results. Each search sends one STUN
request to every other address of the /24 on UDP 4433; only the stand-in hub answers. Over plain
HTTP the page can't ask for the camera, so it measures the one-interface case. A laptop firewall
may need to allow UDP 4433 and TCP 8080.

Still unknown: Safari on iPhone (pacing, connection limit, plain-HTTP WebRTC), phones with Wi-Fi
and cellular both up, and how real routers handle 253 ARP lookups at once.
