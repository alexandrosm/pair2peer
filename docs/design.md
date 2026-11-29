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
2. Two browsers need a reply step: the answer has to travel back, today as a second QR code.
3. Each device needs a camera or a screen (copy and paste is the fallback).
4. Browser support varies. Automated tests run in Chrome; Safari and Firefox are not yet verified.
5. A browser peer is reachable only while the page is open.
6. Clearing site data breaks remembered pairings (once pairings are remembered).
7. Addresses change, so a remembered peer may need finding again.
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
| WebRTC authenticates peers by certificate fingerprint, with no CA involved, and is allowed from any secure page to any address. | An HTTPS-loaded page can talk to a plain LAN device over an encrypted channel that the QR code authenticates. This is pair2peer's foundation. |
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
join, code 4F7Q".

**The decisive open test** is rung 1 on an iPhone: a home-screen web app connecting to an ICE-lite
hub using only data from a QR code.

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
