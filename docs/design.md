# Design: what pair2peer is for

pair2peer started as a way to do a WebRTC handshake without a signaling server. It is now the first
building block of a larger goal: a home setup where a local hub (a laptop today, a local AI box
later) serves apps and data to the household's phones and tablets, and keeps working through long
internet outages. This document records that direction. Only the pairing app described in the
[README](../README.md) and [protocol](protocol.md) exists today; the [roadmap](roadmap.md) says what
comes next.

## Mission

> pair2peer lets any\* two devices that can reach each other on a local network pair in person and
> keep a trusted, encrypted channel for ongoing exchange of verifiable data, using only what they
> already have. No external servers, accounts or certificate authorities, and no internet beyond
> loading the code once before first pairing.

\*The honest asterisks:

1. Networks with client isolation (most guest Wi-Fi) or blocked UDP keep devices apart.
2. Two browsers need a reply step: the answer has to travel back, today as a second QR code. One
   scan each (an experiment, protocol 1.1) removes it where browsers allow rewriting their own
   ICE credentials.
3. Each device needs a camera or a screen (copy and paste is the fallback).
4. Browser support varies. Automated tests run in Chrome; Safari and Firefox are not yet verified.
5. A browser peer is reachable only while the page is open.
6. Clearing site data breaks remembered pairings (once pairings are remembered).
7. Addresses change, so a remembered peer may need finding again. For the hub, a phone searches
   the subnet in about a second (see [Finding the hub again](#finding-the-hub-again)).
8. iPhones need the internet once to install the app: iOS has no way to trust a LAN-served page.

## Design constraints

- **Usable by a novice.** A must-have, not a nice-to-have. Several stronger designs (custom
  certificate authorities, browser flags, native helper apps) are possible only if this is dropped,
  so they appear below as fallbacks rather than defaults.
- **No outside services by default.** Not for connections (no STUN or TURN unless the user opts in),
  not for hosting at runtime, not for identity.
- **Internet at bootstrap time only.** Loading the app once is acceptable; needing the internet
  again later is a major limitation.
- **Standard browsers first.** Native code goes on the hub side, where it is installed once by the
  person who runs the house, not on every phone.
- **Small, inspectable payloads.** Every byte in a QR code is accounted for (see the protocol).

## The constraints that shape everything

| Fact | Consequence |
|---|---|
| Camera, service workers, `crypto.subtle` and installable web apps need a secure context (HTTPS or localhost). | A page served over plain HTTP from the hub can't scan, cache itself or install. |
| A public certificate for a LAN device needs a public name and renewal; public certificate lifetimes are falling to 47 days by 2029. | HTTPS on the hub is a maintenance job, not a one-off. |
| Shared-key services (local-ip.sh publishes its private key) give every user the same key. | Not acceptable for anything private. |
| WebRTC authenticates peers by certificate fingerprint, with no CA involved, and is allowed from any secure page to any address. Chrome has prototyped putting LAN addresses behind the Local Network Access prompt for WebRTC too (off by default in Chrome 153). | An HTTPS-loaded page can talk to a plain LAN device over an encrypted channel that the QR code authenticates. This is pair2peer's foundation; if Chrome turns the prompt on, each phone grants "local network" once. |
| Chrome's Local Network Access lets HTTPS pages fetch private addresses after a permission prompt (Chrome 141, including Android). Safari has no equivalent. | Plain fetches to the hub are a Chrome-only shortcut. |
| iOS home-screen web apps don't run Safari extensions, and Safari tabs (not home-screen apps) cap script-writable storage at 7 days without a visit. | iPhone strategies differ from Android ones. |

## Architecture

```
            ┌──────────────────────── hub (laptop / AI box) ────────────────────────┐
            │  signed content store: app manifests + content-addressed blobs        │
            │  publisher CLI (an agent publishes an app with one command)           │
            │  devices, data, logs                                                  │
            │  front doors sharing one API: WebRTC (ICE-lite peer), HTTP, HTTPS opt.│
            └───────────────▲───────────────────────────────────▲───────────────────┘
                            │ pair once (QR), then reconnect    │
      ┌─────────────────────┴──────┐                 ┌──────────┴─────────────────┐
      │ phone: frozen loader        │ ◄── relay ───► │ phone: same                 │
      │ sync engine + service worker│   (phones help │ apps keep working away from │
      │ serving /apps/<id>/ locally │   phones)      │ home, from the local cache  │
      └─────────────────────────────┘                └─────────────────────────────┘
```

- **Hub.** Holds signed app bundles (a manifest plus hashed blobs; the launcher is itself one of
  these apps), a publishing command for the laptop-side agent, the device list and data. It speaks
  WebRTC as an ICE-lite peer (Go and Pion are the likely implementation), so a browser can connect
  to it from QR data alone.
- **Phone.** A small, rarely changing *loader* page, installed once. After pairing it syncs signed
  bundles from the hub, and its service worker serves them locally, so apps keep working when the
  phone leaves the network.
- **Phones helping phones.** A paired phone can show the hub's invite or relay bundles to a new
  device, so the hub doesn't have to be in the room.

### How the app reaches a phone: a ladder of fallbacks

The first QR code a new phone scans is a URL for the hub's setup page (`http://<hub>:8080/#invite`),
which picks the best rung for that phone:

| Rung | For | How | Internet |
|---|---|---|---|
| 1 | Android and iPhone | Installed web app: a frozen loader served once from an outside HTTPS host; WebRTC to the hub's ICE-lite peer | once |
| 2A | Android | The Chrome flag `unsafely-treat-insecure-origin-as-secure` for the hub's address; the hub serves the loader over HTTP. The setup page guides the user through it | none |
| 2B | iPhone | A userscript manager (Userscripts) bridging a Safari tab to the hub | once |
| 3 | either | A name-constrained private CA installed on the phone | none |
| 4 | any browser, guests | A plain HTTP session: works, but no camera, offline cache or install | none |

On every rung, the short code shown on both screens doubles as device approval: "Pixel 8 wants to
join, code 4F7Q". Scanning the hub's code is a one-way visual channel, which on its own only proves
the phone reached the hub; comparing the short code is what lets the hub trust the phone (see
Seeing-Is-Believing in [prior art](prior-art.md#pairing-research)).

**The decisive open test** is rung 1 on an iPhone: a home-screen web app connecting to an ICE-lite
hub using only data from a QR code.

### Finding the hub again

DHCP can give the hub a new address, and a phone that remembers the old one then finds nothing. The
hub therefore keeps its key across restarts, listens on a fixed UDP port, and derives its ICE
credentials from its fingerprint the way derived-credential codes do (protocol 2.2). A phone that
knows the fingerprint can reach the hub at any address without a new code, so finding it is a
search, done entirely with WebRTC:

1. **Last-known address**, on a connection of its own: under 0.2 s when it is still right (about
   20 ms from a phone using one network interface).
2. **The rest of that /24**, nearest the old address first (DHCP tends to hand out nearby
   addresses), as remote host candidates spread over 32 connections. Chrome checks about one
   address every 55–60 ms per connection and per network interface, so even when the hub is the
   last address tried, the search takes 0.5 s (one interface) to 1 s (two); 64 connections bring
   that to 0.3–0.6 s.
3. **The hub's candidates rank below the phone's own.** ICE orders candidate pairs by the lower of
   the two priorities. At ordinary host priority Chrome checks every address from one interface
   before the next, and when that interface can't reach the LAN (cellular, a VPN), even the right
   address waits for the whole search: 15.8 s instead of 20 ms in the lab. Ranked low, each
   address is tried from every interface in turn.
4. **DTLS decides, not ICE.** The ICE password follows from a public fingerprint, so any device on
   the LAN could answer the checks. The phone accepts the hub only when the DTLS handshake verifies
   the stored fingerprint, and otherwise keeps searching.
5. **Nothing found** means the hub is off or this isn't the same network: fall back to the hub's
   code. The search assumes a /24, which almost every home router uses.

It needs no mDNS (often filtered), no DHCP reservation and no camera permission. LocalSend, a
native app, falls back to the same kind of subnet scan over HTTP when its multicast discovery fails. With camera
permission (the app has it, for scanning) Chrome sends from every interface, cellular included,
which is why the times above come in pairs. Each search sends one STUN request to every address of
the /24 on the hub's port, and nothing but the hub answers. Measurements and a phone test page are
in [lab/rediscovery](../lab/rediscovery/).

**NFC.** The same idea makes a sticker on the hub work without a camera: a link holding an ordinary
v3 code, the hub's fingerprint and its address when the sticker was written (the port is fixed).
That is about 38 bytes, a link of roughly 96 characters, which fits a cheap NTAG213 tag; iPhones
and Android phones open NFC links natively. Because the address is only where the search starts,
the sticker keeps working after DHCP moves the hub. It goes stale only if the hub's key changes or
a new router hands out a different subnet.

**Local Network Access.** Chrome asks before a public site reaches LAN addresses, and has
prototyped the same prompt for WebRTC. With it on, LAN candidates wait for the "local network"
permission and pairing stalls silently; once granted, pairing and the search run at full speed. The
app should check `navigator.permissions.query({ name: 'local-network' })` and explain the prompt
rather than sit on "waiting". A page served by the hub itself isn't affected (local to local).

Not yet measured: Safari on iPhone (pacing, how many connections a page may open), phones with
Wi-Fi and cellular both up, and real routers answering 253 ARP lookups at once.

### pair2peer's modules

pair2peer should stay application-agnostic: mechanism here, policy in the app that uses it.

| Module | Status | Role |
|---|---|---|
| `codec` | done | QR payload format (header, kinds, versions) |
| `qr` | done | render and scan |
| `connect` | symmetric done | symmetric (two QRs), invite (one QR to a hub), known (remembered peer) |
| `verify` | check code done | comparison codes, approval tokens, delegated approval |
| `identity` | next | persistent certificates and remembered peers |
| `rpc` | next | request/response over the data channel: 64 KB chunks, flow control |
| `transfer` | next | signed manifests and content-addressed blobs |
| `peer` | next | the ICE-lite listener in Go; also a "pocket hub" on Android via Termux |
| `bootstrap` | later | the loader and the rung logic above |
| `plan` | later | `env.probe()`, `plan.connect()`, `plan.evaluate(rungs, env)`: report what each rung would need, let the app choose |
| `media`, `capabilities` | later | cameras and sensors of unattended devices as RPC targets |
| `reach` | later | being reachable from outside the home (below) |

## Away from home, and devices with nobody holding them

Two axes describe every connection: in or out of the home network, and attended (a person is
using the device) or unattended (an old phone on a shelf acting as a camera or sensor).

| | attended | unattended |
|---|---|---|
| **in home** | pair here, in person | dials out to the hub; reachable through it |
| **out of home** | reaches the hub through the reach ladder | still dials the hub; the hub stores and forwards |

- Pairing always happens at home and in person.
- Unattended devices always connect out to the hub, never the other way round.
- Store-and-forward on the hub makes the unattended column dependable.
- A remote site (a second home) gets its own hub, paired once to the first.
- Internet up or down is a third axis. It only affects the out-of-home row.

Reaching the hub from outside, in order of preference:

1. **R1, IPv6 direct**, through a pinhole in the router's firewall.
2. **R2, IPv4 port mapping** with UPnP, NAT-PMP or PCP.
3. **R3, a relay you own** (or a friend's): a small TURN or relay box.
4. **R4, a commercial overlay** network, as a last resort.

The hub publishes its current addresses as signed records on any dumb storage; phones verify them
with the hub's key, so the storage needs no trust.

### Old phones as smart-home devices

- A browser *device agent* page (Screen Wake Lock, and iOS Guided Access to keep it in front), or on
  Android, Termux with Termux:API for more access.
- Capabilities exposed as RPC calls (`camera.snapshot`, `motion.subscribe`); live video over WebRTC
  media.
- A local AI harness on the hub (for example Hermes Agent with a local model) orchestrates them.
- Battery safety: a hub-controlled smart plug keeps each phone between 20% and 80%.

## Beyond pairing: the hub as the household's internet

The longer-term hub is a local AI machine (an NVIDIA DGX Spark or two: 128 GB of unified memory
each, models up to about 200B parameters, or 405B across a linked pair) running an agent harness
such as Hermes Agent against a self-hosted model. Two ideas build on it:

- **Survivability.** Everything the household relies on (apps, data, the assistant itself) is served
  from the hub, so a long internet outage changes little.
- **LLM as web server.** The request is the prompt: the hub answers requests for pages from a local
  model plus local corpora, making limited clones of parts of the internet. Kiwix archives are the
  obvious starting corpus (English Wikipedia is about 111 GB with images, 43 GB without; Zimit builds
  archives of other sites).

pair2peer is the trust and transport layer underneath: how a phone first meets the hub, how it
knows it is talking to the real one, and how bundles and requests travel afterwards.
