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

1. Networks with client isolation (most guest Wi-Fi) or blocked UDP keep devices apart. So does Android 17
   until Chrome may use nearby devices, and Android with mobile data on if the Wi-Fi has no internet.
2. Two browsers need a reply step: the answer has to travel back, as a
   second QR code the first time two devices meet. A device that has been remembered skips it
   (protocol 1.2).
3. Each device needs a camera or a screen, except a headless device, which carries a printed code
   instead (copy and paste is the fallback).
4. Browser support varies. Automated tests run in Chrome, and pairing in Firefox and WebKit too; real iPhones
   are not yet verified.
5. A browser peer is reachable only while the page is open.
6. Clearing site data breaks remembered pairings (once pairings are remembered).
7. Addresses change, so a remembered peer may need finding again. For the hub, a phone searches
   the subnet in about a second (see [Finding the hub again](#finding-the-hub-again)).
8. iPhones need the internet once to install the app: iOS has no way to trust a LAN-served page.

## Design constraints

- **Usable by a novice.** A must-have, not a nice-to-have. Several stronger designs (custom
  certificate authorities, browser flags, native helper apps) are possible only if this is dropped,
  so they appear below as fallbacks rather than defaults.
- **Outside services may help, but nothing may need them.** Two devices on the same network connect directly, with no internet, and no
  service vouches for who is who or hosts anything at runtime. Where that fails, or someone is somewhere else, the app uses public
  servers by itself (letters, STUN, a relay), because asking people about networks is no help to them. These see addresses,
  never what is said, any of them can be replaced, and one switch turns them all off. (Until 4.7 the user had to choose each of them first.)
- **Nothing in between.** What two devices do together goes directly from one to the other. A relay is a tool for troubleshooting: it lets
  two that can't reach each other find out why. It carries more than that only if someone on both wants it to, and then nobody can overlook it: there's a red
  margin around everything. (In 4.8 the app used it like any other connection, with a line of small print.)
- **Internet at bootstrap time only.** Loading the app once is acceptable; needing the internet
  again later is a major limitation.
- **Standard browsers first.** Native code goes on the hub side, where it is installed once by the
  person who runs the house, not on every phone.
- **Small, inspectable payloads.** Every byte in a QR code is accounted for (see the protocol).

## The constraints that shape everything

| Fact | Consequence |
|---|---|
| Camera, service workers, `crypto.subtle` and installable web apps need a secure context (HTTPS or localhost). | A page served over plain HTTP from the hub can't scan, cache itself or install. It can pair, though, by the link that a phone's own camera app opens: WebRTC works there, and since 4.10 the app brings the hashes that it takes to need only one scan. |
| A public certificate for a LAN device needs a public name and renewal; public certificate lifetimes are falling to 47 days by 2029. | HTTPS on the hub is a maintenance job, not a one-off. |
| Shared-key services (local-ip.sh publishes its private key) give every user the same key. | Not acceptable for anything private. |
| WebRTC authenticates peers by certificate fingerprint, with no CA involved, and is allowed from any secure page to any address. Chrome has prototyped putting LAN addresses behind the Local Network Access prompt for WebRTC too (off by default in Chrome 153). | An HTTPS-loaded page can talk to a plain LAN device over an encrypted channel that the QR code authenticates. This is pair2peer's foundation; if Chrome turns the prompt on, each phone grants "local network" once. |
| Since Android 17 (2026) an app that is built for it reaches the local network, in or out, only with the *Nearby devices* permission, which is off until someone allows it. That includes Chrome. | A page isn't told: checks count as sent, nobody answers, and Chrome's own permission for the page may say "granted". The app finds out by itself, before anyone scans, and has Chrome and Android ask (see "Android 17" below). |
| Android sends everything over one network. If the Wi-Fi has no internet, that is mobile data, where it is on. | A phone with an address on a hub's own Wi-Fi may not reach the hub. `navigator.connection.type` says which network it is; the app then asks to turn mobile data off. |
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
  device, so the hub doesn't have to be in the room. Because bundles are signed, the path doesn't
  matter: a file from a USB stick, or one received over AirDrop or Quick Share, is as good as the
  hub.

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

On every rung, a short approval code shown on the phone lets a person admit it: "Pixel 8 wants to
join. Enter the code it shows." Scanning the hub's code is a one-way visual channel, which on its own only proves
the phone reached the hub; entering that code is what lets the hub trust the phone (see
Seeing-Is-Believing in [prior art](prior-art.md#pairing-research)). Approving should mean typing
that code rather than tapping Allow: a bare Allow gets tapped by reflex
(see number matching in [prior art](prior-art.md#approving-devices)). The prompt runs on the hub's
screen if it has one, otherwise on an owner's phone. That is the *verified* model; a headless hub
can also admit phones with no prompt at all, from its printed code, under the *printed* model with
its own limits (see [Two security models](#two-security-models)).

**The decisive open test** is rung 1 on an iPhone: a home-screen web app connecting to an ICE-lite
hub using only data from a QR code.

**Android without the internet.** A candidate rung: a small APK whose WebView serves the loader from
the APK's own files at `https://appassets.androidplatform.net` (Jetpack's WebViewAssetLoader), a
secure context with no internet at all. As Briar and F-Droid do with their apps, one phone could
pass it to the next over a hotspot. iPhones have no equivalent, so rung 1 stays the iPhone path.

### Phones as hubs

A group needs somebody to let others in, connect them and bring newcomers up to date. None of that
takes special hardware, so in pair2peer every member can do it, and a hub is a member that can do
more. (`src/group/`)

| Ability | Who | What |
|---|---|---|
| `invite` | everyone, while the page is open | shows a code that lets others in; stays on screen for the next one |
| `introduce` | everyone | connects the members it is linked to with each other |
| `state` | everyone | gives newcomers the current drawing |
| `reachable` | hub only | one code that always works: printed, or shown by any member |
| `store` | hub only | keeps things when everyone has left |
| `serve`, `run` | hub only, not built yet | hands out the app without internet; runs programs and models |

**One rule makes the group.** Every member tells its links who else it is linked to, whenever that
changes. Two devices that hear of each other and aren't linked connect directly, passing ordinary
codes through whoever told them; the larger fingerprint starts. Joining, merging two groups and
repairing a lost link all follow. Nobody is in charge, and the group outlives whoever started it. Two who
have parted on purpose aren't introduced again: only a scan brings them back together.

**Rooms.** With everyone linked to everyone, "whom is this for?" is a question of whom to send it to. So there are rooms:
one with each device, one with everyone, and any with some of them. A room has its own chat, its own drawing and so on,
and nobody hosts it ([protocol 5.4](protocol.md#54-rooms)). That also gives the app its shape: first whom, then what.

**A hub speaks the phones' protocol.** Its code is an ordinary offer that never goes stale, answered
like any other; phones [whisper](protocol.md#13-one-scan-between-strangers) their reply to it. What a browser can't do is keep a port and a password for good and
take many callers on them; that is all `reachable` is. So a phone with a hub in its group shows the
hub's code instead of its own, which works in one scan even where knocking doesn't. A member who hears of a hub from another uses its code directly.

**Who believes what.** Anyone can claim to be a hub, so hub abilities count only from a device whose
own code was used to reach it. An introduction is one member's word: the code that comes through it
must carry the fingerprint it named, but whether that device belongs is for the members to trust each
other on. Every member can add others, so a group is as careful as its least careful member. The
hub's code is of the *printed* kind (below): whoever has seen it and is on the network can join.

**Limits.** Eight devices, because everyone links to everyone. Beyond that messages should go through
a hub, which would be another hub-only ability. *Both phones must scan* is about who scans you, so it
doesn't apply to a hub you scan yourself.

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
   that to 0.3–0.6 s. Then the phone's own /24 if it differs (its address shows in its host
   candidates once the camera permission is granted), so a new router with a new subnet doesn't
   strand a printed code.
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

Since 3.14 the app takes the first step: it remembers the hub's code, and replies to it whenever it is
opened with the address it had there. The search isn't in the app yet. (Two phones find each other
[another way](protocol.md#14-meeting-again-no-scan): they have no fixed port, but a hundred open ones.)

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
the sticker keeps working after DHCP moves the hub, and searching the phone's own /24 covers a new
router. It goes stale only if the hub's key changes.

**Android 17.** What it keeps from an app without the permission is, on each network, the whole private range
that the phone's own address is in (all of 192.168.0.0/16 for 192.168.1.20), its own IPv6 prefixes, and
multicast: in both directions, whatever the protocol. Only the phone itself and port 53 of the network's DNS server are free
([Android's source](https://android.googlesource.com/platform/packages/modules/Connectivity/+/refs/heads/main/service/src/com/android/server/ConnectivityService.java),
`updateLocalNetworkAddresses`). So on a home Wi-Fi there is no way around asking.

- *Noticing it.* A page can have the browser contact any address by naming it as a STUN or TURN server, and
  nobody is asked or shown anything. The app names three where there's likely nobody. Android refuses at once:
  Chrome then closes the socket it wanted to send from, and says so. And a connection there fails within a few
  milliseconds, where it normally takes 3 seconds to find out that nobody has the address. Without
  camera permission Chrome only tells the first (`tryNetwork` in [`src/net/trouble.js`](../src/net/trouble.js)).
- *Asking.* When a page fetches something from a local address, Chrome asks whether the site may, and then has
  Android ask whether Chrome may (since about version 156, from Chromium's source). If the site was allowed
  before, Chrome shows a message at the top of the screen with a *Continue* button instead. The app looks again until
  it gets through, so it also notices when someone changes the setting by hand. Then it starts over with new
  connections, because Chrome closes a socket for good once Android has refused to send from it.
- *On a hub's own Wi-Fi* the hub chooses the addresses, and only private ranges are blocked. One from another
  reserved range, such as 198.18.0.0/15, would need no permission. But then every app on the phones can
  reach the hub without asking, and Android may close that gap. Not tried.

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
| `verify` | check code done | the [two security models](#two-security-models): check codes and approval by typing a code (verified), printed-code proofs and policy (printed); delegated approval; devices signed by the hub and a second signer |
| `identity` | next | persistent certificates and remembered peers, each with the model that admitted it |
| `rpc` | next | request/response over the data channel: 64 KB chunks, flow control |
| `transfer` | next | signed manifests and content-addressed blobs |
| `peer` | next | the ICE-lite listener in Go; also a "pocket hub" on Android via Termux |
| `bootstrap` | later | the loader and the rung logic above |
| `plan` | later | `env.probe()`, `plan.connect()`, `plan.evaluate(rungs, env)`: report what each rung would need, let the app choose |
| `parts` | with someone there | [using another device's](protocol.md#53-using-each-others-parts) camera, sound, light and sensors once its holder allows it; unattended devices later |
| `reach` | later | being reachable from outside the home (below) |

## Two security models

A device joins in one of two ways, with different requirements and different guarantees.
**Verified** is for devices with screens and a person at hand: a live code, checked by a person.
**Printed** is for headless devices: a code on a sticker that works whenever someone scans it.
pair2peer records which model admitted each device, and apps decide what each one may do.

| | Verified | Printed |
|---|---|---|
| For | two phones; a hub with a screen; any device an owner checks in person | a device with no screen, keyboard or button, such as a hub on a shelf |
| The code | live on a screen; a hub's is used once and expires | printed on a sticker or NFC tag, valid until an owner rotates it |
| The device needs | a screen for its code, or a camera | a long-lived key and certificate, backed up; a 128-bit link secret; a fixed UDP port; the sticker, and an owner card kept apart |
| People | someone at each device, or an owner standing with the new one | nobody at the device; an owner's phone somewhere, to set the policy and receive notices |
| The phone trusts the device because | DTLS matches the fingerprint in the code | the same |
| The device trusts the phone because | a person scanned its code, or typed the phone's approval code on a screen the device trusts: its own, or an owner's phone | the phone proved it knows the printed secret, with an HMAC over both fingerprints |
| Guarantees | these two devices, both ways; a fresh code; a person's deliberate approval | the device is the one on the sticker; whoever linked has seen the sticker and is on the network; owners are told and can undo it |
| Does not guarantee | anything without a person at hand | freshness (a photo works until rotation), who holds the phone, or that anyone approved it |
| May grant | any role: owner, signer, approver of others | member only: never owner, signer or approver |
| Undo | remove the device | remove the device; rotate the sticker if it leaked |

Both models assume the phone is on the same network (pairing is LAN-only by default) and runs the
app in a secure context, which the camera and WebCrypto need.

### The verified model

This is what the app does between two browsers when *Both phones must scan* is on: each phone scans
the other's code. By default one scan is enough, which verifies one side only: whoever scanned knows
the other, and the other knows just that its code was read ([protocol 1.3](protocol.md#13-one-scan-between-strangers)). A hub with a screen works the same way if it has a camera;
without one, someone types the phone's approval code on it. A headless hub gets it through an owner: the new phone scans the sticker, and an owner standing next to it approves on
their own phone by typing the new phone's approval code. Approving never means tapping
Allow on its own (see number matching in [prior art](prior-art.md#approving-devices)).

**The approval code is not the check code.** Between two phones that scanned each other, DTLS has
already authenticated both ends, and the check code (30 bits of a hash over both fingerprints) only
confirms it. A hub that was scanned one way knows nothing about the phone, so there the code *is*
the authentication, and a hash of public values is forgeable: someone on the LAN who has seen the
phone's code can make certificates until one gives the same code with theirs, then connect first.
That takes about 2^30 tries: a few minutes on a two-core machine (at its measured 10 million
SHA-256 hashes a second), and far less on a graphics card. So the hub makes up a fresh random code
for each connection and sends it over the data channel. The phone trusts that channel, because it
checked the hub's fingerprint, and shows the code; the person types it on the hub or an owner's
phone. An impostor's connection has a different random code. Each code works once, for one
connection, for a few minutes, and wrong entries are limited. Typing beats picking from three,
where a careless tap is right a third of the time; if a prompt does offer choices, it needs "none
of these".

**Expiry matters for the hub, not for two phones.** A hub admits whoever scanned it, so its
on-screen code should expire. So does a phone by default, but each code
admits one device and is on screen only while its owner is pairing. When both phones must scan, a
photo of one code gets nobody in. What does go stale is the address: a code is redrawn when
the phone changes networks.

### The printed model

- **The code doesn't expire.** It holds the device's fingerprint, the address it had when the code
  was printed (only where the search starts) and a 16-byte link secret. The device's key has to
  last as long as the sticker: a long-lived certificate, kept across restarts and backed up,
  because a new key means new stickers and every phone linking again.
- **Knowing the secret is the approval.** The phone checks the device by its fingerprint (DTLS
  completes only with the right key), then proves it has seen the code: an HMAC-SHA-256 over both
  fingerprints, keyed with the link secret, sent over the data channel. WebCrypto has HMAC, and a
  128-bit secret needs no PAKE. This is the model of Matter's printed setup code and of the Wi-Fi
  password on a router's label. A linked phone doesn't keep the secret, because the device knows it
  by its own key from then on, so only the sticker admits new phones. A printed short number for
  typing would be guessable, and would need a PAKE and an attempt limit.
- **What a scan grants is the device's policy**, set by an owner. *Open*, the default: anyone who
  scans the sticker links as a member, and every owner's phone is told ("Pixel 8 linked with the
  sticker": keep or remove). *Ask*: each new phone waits until an owner approves it in person,
  which admits it as verified. *Closed*: the sticker does nothing until an owner opens it for a
  while.
- **Ownership never comes from the sticker.** It comes from the owner card, a second printed code
  kept in a drawer, or from an existing owner verifying a phone in person. Whoever sets up a
  headless device scans the owner card first; the card also reclaims the device if every owner's
  phone is lost. The hub's setup command writes the sticker and the owner card as one printable
  page.
- **Recovery needs no screen.** If a photo of the sticker gets around, an owner rotates the link
  secret and prints a new sticker; linked phones are unaffected.

A printed code should link to the loader (the HTTPS host, with the device's code in the URL
fragment, which browsers never send to that host; the loader should take it out of the address bar
at once, since history can sync to other devices), not to `http://<hub>:8080`, whose address can
change; the setup-page link suits a code the hub shows on a screen. On an NFC sticker the secret
adds 16 bytes (21 more characters, about 117 in all), and the link still fits an NTAG213.
Optionally, the device can derive the ICE password for sticker scans from the link secret and give
each linked phone its own credentials (an ICE-lite listener can tell them apart by username): a
stranger who knows only the fingerprint then gets no answer at all, and rotating the sticker
doesn't affect how linked phones find the hub.

### Moving between the models

An owner can verify a printed device in person at any time, which makes it a verified one. *Ask*
makes every sticker scan wait for exactly that, and *closed* turns printed admissions off while the
verified path keeps working. Apps read the model from the device record: a household app might let
printed members use the shared apps and the assistant, and keep device management and data export
for verified devices.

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
3. **R3, a relay you own** (or a friend's, or a free one): a small TURN or relay box. Phones can use one already, any TURN server
   ([protocol 1.5](protocol.md#15-through-a-relay-and-over-the-internet)), but only once someone on both sides has agreed to that.
4. **R4, a commercial overlay** network, as a last resort.

The hub publishes its current addresses as signed records on any dumb storage; phones verify them
with the hub's key, so the storage needs no trust. Or it answers letters, as two phones do
([protocol 1.6](protocol.md#16-by-mail-one-scan-or-one-link-on-any-network)).

### Old phones as smart-home devices

- A browser *device agent* page (Screen Wake Lock, and iOS Guided Access to keep it in front), or on
  Android, Termux with Termux:API for more access.
- Their parts used as phones use each other's today ([protocol 5.3](protocol.md#53-using-each-others-parts)), with
  permission given once, at home, instead of a tap each time.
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
