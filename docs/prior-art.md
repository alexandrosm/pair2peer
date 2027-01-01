# Prior art and related work

pair2peer is not the first attempt to set up WebRTC without a signaling server, or to bootstrap
trust with a QR code. This is what exists, how pair2peer differs, and what is worth borrowing.

## Closest relatives

### serverless-webrtc (2013) and its QR forks

Chris Ball's [serverless-webrtc](https://github.com/cjb/serverless-webrtc) (May 2013) had users copy
the offer and answer between browsers by hand, over IM or email. Forks such as
[serverless-webrtc-qrcode](https://github.com/fta2012/serverless-webrtc-qrcode) put an lz-string
compressed SDP into QR codes. These established the idea; their payloads were whole SDPs, hundreds of
bytes, and the roles were chosen by the users.

### QWBP: QR-WebRTC Bootstrap Protocol (2026)

[QWBP draft-01](https://magarcia.github.io/qwbp/spec.html) (M. Garcia Monterde, independent,
19 January 2026) specifies a binary QR payload for WebRTC data channels: a magic byte and a version
byte, the raw SHA-256 fingerprint, ICE credentials *derived* from the fingerprint with HKDF-SHA256
instead of transmitted, and candidates at 7 bytes for IPv4 or 19 for IPv6 and mDNS. A single IPv4
candidate gives 41 bytes; its typical case (three host candidates and one srflx) is 62 bytes, QR
version 4. Both devices scan each other ("QR tango"), and roles come from comparing fingerprints:
the greater one offers. It is a specification without a reference implementation, and does not
cover reconnecting to a known peer.

| | pair2peer v3 | QWBP draft-01 |
|---|---|---|
| typical LAN payload | 58 B (one 192.168 host candidate) | 41 B (one IPv4 candidate) |
| ICE credentials | sent (168 bits); derived tier available (38 B) | always derived (HKDF) |
| addresses | 16/20/24/32-bit forms for private ranges, ports shared when equal | 4 bytes + port per IPv4 candidate |
| fingerprint | SHA-256; SHA-1 tier available | SHA-256 |
| roles | greater fingerprint offers | greater fingerprint offers |
| scans per device | offer, then the answerer shows an answer | one each (credentials are derived) |
| versioning | no header; reserved escape code | magic byte + 3-bit version |
| reconnect to a known peer | ~6 B code (lab) | not specified |
| status | deployed app, tests | specification |

Since 4.10 the code on pair2peer's screen has another format ([protocol 2.7](protocol.md#27-the-code-on-screen-since-410)): 42 bytes with one address, which then
also name the three doors that make one scan enough, and say when the code was made. With the link around them that's a QR code of version 4. It sends the SHA-1 and as much of
the SHA-256 as there's room for, and a random number of 64 bits for the ICE password to follow from. (QWBP's follows from the fingerprint alone. That works
where both scan each other. With one scan the password is all that shows that someone has seen the screen.)

Timeline: pair2peer's compact binary QR format dates from June 2025 (repository created 16 June,
binary encoding 17 June, ASN.1 UPER 21 June 2025), before QWBP draft-01. Neither cites the other;
they reached similar conclusions independently, which is some evidence the conclusions are right.

### libp2p WebRTC Direct

libp2p's browser-to-server transport ([overview](https://connectivity.libp2p.io/docs/webrtc/),
[specs](https://github.com/libp2p/specs)) removes signaling entirely for one case: the server
publishes its address and certificate hash in its multiaddr, the browser synthesizes the server's
answer, and the server (ICE-lite) learns the browser's credentials from the STUN username, then both
run a Noise handshake for libp2p identity. This is the model for pair2peer's planned hub peer: a
browser connecting to a fixed device from one QR code. It doesn't cover browser-to-browser.

## Same problem, other stacks

### Briar's QR code protocol (BQP)

[Briar](https://briarproject.org/) adds contacts only in person, by scanning QR codes from each
other's screens. In [BQP](https://code.briarproject.org/briar/briar-spec/-/blob/master/protocols/BQP.md)
each phone's code holds a hash of a fresh public key and the details for reaching the phone over
short-range transports (Bluetooth, the LAN); the phones scan each other, connect over whatever
works, exchange the keys and check them against the hashes. Structurally that is pair2peer's
symmetric flow, a key hash plus addresses in each code, with native transports instead of WebRTC.
Two things from its history are worth knowing. Its author went back to a compact encoding of the
transport details and called the switch to a generic one a mistake. And an early usability test
failed because three testers scanned in a ring, A scanned B, B scanned C and C scanned A
([issue 348](https://code.briarproject.org/briar/briar/issues/348)): mutual scanning has to say
plainly that it happens between two phones.

### KDE Connect

[KDE Connect](https://userbase.kde.org/KDEConnect) (and GNOME's GSConnect) links phones and
computers with native apps. Each device keeps a long-lived self-signed certificate named after its
device ID, and pairing shows a verification key, a SHA-256 over both devices' public keys, for the
users to compare: the same construction as pair2peer's check code. Its discovery is the cautionary
part. Devices announce themselves by UDP broadcast, which [many networks
block](https://tharjun.github.io/2019/07/27/kde_connect_mdns_nuremberg_megaspring_part_2.html); mDNS
came later, [funded by NLnet](https://planet.kde.org/albert-vaca-cintora-2023-04-11-the-road-to-kde-connect-2-0);
and a [recent regression](https://bugs.kde.org/show_bug.cgi?id=516214) left discovery working only
on a phone's hotspot. The announcements aren't authenticated, and that has been exploited: a
[spoofed device name](https://dbugs.ptsecurity.com/vulnerability/PT-2020-22816) to confuse users
into accepting a pairing, and a [crafted broadcast](https://dbugs.ptsecurity.com/vulnerability/PT-2025-49196)
that unpaired paired devices (fixed in 1.33.0). One more bug shows the cost of cached identity:
after a peer changed its certificate, the verification key shown was computed from the old one
([bug 501352](https://bugs.kde.org/show_bug.cgi?id=501352)).

### Open Screen Protocol, and the Local Peer-to-Peer API

The W3C Second Screen Working Group's [Open Screen Network
Protocol](https://www.w3.org/TR/openscreen-network/) (a Working Draft) is the standards-track cousin
of pair2peer's hub design, written for browsers, TVs and speakers. Devices announce themselves over
mDNS with the SHA-256 fingerprint of their certificate's public key in the TXT record, connect over
QUIC with self-signed certificates checked against that fingerprint, then authenticate with SPAKE2
and a short one-time code: 20 bits by default, as digits or a QR code, shown by whichever device
finds typing harder and entered on the other. Trust comes from the fingerprint plus the code, never
from a CA, and devices may remember whom they have authenticated. A random token in the TXT record
stops anyone off the LAN from starting authentication, failures back off, and the user has to enter
the code, so it can't be clicked through.

The WICG's [Local Peer-to-Peer API](https://wicg.github.io/local-peer-to-peer/) would expose this to
web pages: Open Screen's mutual authentication underneath, data channels and WebTransport on top. It
is a Community Group draft; its TAG review (February 2024) mentioned prototyping in Chromium. A W3C
session on HTTPS for local networks (September 2024) noted that the community group on that subject
had closed the year before for lack of browser involvement. Until one of these ships, QR codes
carrying DTLS fingerprints are how a web page gets an authenticated LAN connection.

### WebWormhole: Magic Wormhole over WebRTC

[WebWormhole](https://github.com/saljam/webwormhole) applies Magic Wormhole's model to WebRTC. One
side gets a short one-time code such as `east-pep-aloe`; both run a PAKE (CPace) with it through a
signalling server, and the resulting key protects the offer and answer, which carry the DTLS
fingerprints, so the server can't swap them. That is the camera-less pairing pair2peer lacks: a
short typed code is safe because every guess costs a live exchange. Its README is also frank about
the web's weak spot: the server never sees the data, but a compromised webwormhole.io could serve
malicious client code, so the project also ships a command-line tool and a browser extension that
loads no remote code. A page with pair2peer has the same weak spot. All that helps is to load it once and keep it, which
the demo's service worker does until there's a new version.

### At a glance

| | finding the other device | first trust | transport | runs as | infrastructure |
|---|---|---|---|---|---|
| pair2peer | the code carries addresses; later, random ports at the last address (birthday paradox); hubs tell everyone in their network | fingerprints in QR codes, or a number that somebody types in | WebRTC data channel | web app | an HTTPS host, once per phone |
| KDE Connect | UDP broadcast, mDNS | verification key, compared | TLS over TCP | native apps | none |
| LocalSend | multicast UDP, HTTP subnet scan | certificate fingerprint | HTTPS | native apps | none |
| Briar (BQP) | the code carries Bluetooth and LAN details | key hashes in mutual QR scans | Bluetooth, Wi-Fi, Tor | native apps | none; the app can be shared offline |
| Open Screen | mDNS, fingerprint in TXT | SPAKE2 with a short code | QUIC, TLS 1.3 | browsers and devices | none |
| WebWormhole | signalling server | PAKE over a short code | WebRTC | web, CLI | signalling server, optional relay |
| PairDrop | its server groups devices by public IP | 6-digit code or QR, remembered | WebRTC, TURN, WebSocket fallback | web app | signalling server, TURN |

## Who else separates connecting from getting in

Looked at in December 2026, for the [package](package.md). The question to each: once two devices have an encrypted line, who decides whether the app gets to use it, and how?

| | what it connects | who decides, and when | finds others | without internet |
|---|---|---|---|---|
| **pair2peer** | browsers, and a hub | a [policy](design.md#connecting-and-getting-in) by name, one's own, or a function; at the door, with a number to make sure | code, link, memory, hubs in the network | yes |
| [Trystero](https://github.com/dmotz/trystero) | browsers, Node | `onPeerHandshake` (0.23, March 2026): both sides exchange what they like before the app sees the other one; 10 s at most, then it's refused. Also a password, a maximum of users, roles | a room's name, through public servers (BitTorrent, Nostr, MQTT, …) or one's own | with a server of one's own there |
| [iroh](https://docs.iroh.computer/connecting/endpoint-hooks) | programs | hooks before connecting and after the handshake: accept, or refuse with a code and a reason | keys, looked up in DNS, a DHT or the local network | in the local network |
| [Ditto](https://docs.ditto.live/key-concepts/authentication-and-authorization) | native apps | a handler for each new connection that gets what the other one says about itself: allow or deny. The documentation warns that one that never answers blocks others | Bluetooth, the local network, Wi-Fi Aware and others, by itself | yes |
| [Nearby Connections](https://developers.google.com/nearby/connections/android/manage-connections) | native apps, mostly Android | connect first, then both sides accept or refuse. Both show the same digits meanwhile | Bluetooth and Wi-Fi, by itself | yes |
| [js-libp2p](https://libp2p.github.io/js-libp2p/interfaces/_libp2p_interface.ConnectionGater.html) | browsers, programs | a *connection gater* with a function for each stage of a connection: true is a no | addresses, a DHT, relays; mDNS for programs | for programs |
| [blind-pairing](https://github.com/holepunchto/blind-pairing) (Holepunch) | programs | a member hears of each candidate that comes with an invitation, and lets it in or doesn't | a DHT | no |
| [Home Assistant](https://www.home-assistant.io/docs/authentication/providers/) | browsers and apps to a server | *providers*: a password, a trusted network, or any command, which says yes by its exit code | its app finds the server by itself | yes |
| [Matter](https://developer.amazon.com/en-US/docs/alexa/smarthome/best-practices-commission-matter.html) | things at home | whoever is in already opens a window of 3 to 15 minutes, with a code for this once | Bluetooth, mDNS | yes |

What we've taken from them: a function as policy, asked with what the other device says about itself, a limit to how long that takes, and that the other device knows that it's waiting. Codes for every way it can go wrong, so that an app can
have its own words (Trystero, iroh). An identity that stays, or one for this visit only.

What they don't have: none of them connects two browsers on a network where there's neither the internet nor a server, and we found none that says on both devices what's in the way when it doesn't work. With most, the decision is a bare
yes or no by whoever holds the device, whereas a number proves that the line really ends at the device in front of you.

**A window of a few minutes**, as with Matter, is something for hubs with a printed code. Amazon's own advice to makers says that people often miss it. On a phone the code changes every few minutes anyway.

**Phishing with codes.** In August 2026 the IETF published [RFC 10027](https://datatracker.ietf.org/doc/rfc10027/) on attacks where somebody is made to approve a stranger's device. What it recommends is what the number at the door does: be sure that both are
in the same place, codes that are good once and not for long, few tries, and something that has to be carried from one screen to the other.

### Browsers and codes

- **Codes both ways.** [webrtc-serverless-pairing](https://github.com/realJanWeiss/webrtc-serverless-pairing) (MIT, a package like ours) and others such as qr-p2p and libp2p-webrtc-qr put offer and answer into QR codes. Each needs a scan in both
  directions, and leaves who gets in to the app.
- **By hand.** In half a dozen unrelated projects on GitHub somebody was just building pairing by code into their app: a code that works once and for five minutes, *Allow* or *Deny*, six digits to compare. Some let in anybody on the
  network. That's whom a package is for.
- **The nearest to our hub** is [LMdecktools](https://github.com/Lordmzn/LMdecktools/issues/11): a program on a Mac that an iPhone's browser reaches after one scan, from Safari, Chrome and the Home Screen, tried on real devices in December 2026.
  It confirms two things that we could only try with WebKit on Linux: Safari takes a `.local` name in a code only if it looks like those that browsers make, a UUID, as ours do; and it forgets what a page has kept after a week without a visit, unless
  it's on the Home Screen.

### Inside the browser, or beside it

- **[WebTransport](https://webtransport.day/browser-support/) with a certificate's hash** lets a page reach a program at an address without any certificate authority: in Chrome since 100, in Firefox since 125, and in Safari since 26.4. The
  certificate may be 14 days old at most, so the hash has to be renewed all the time, and there's no way through a router and no way to find the address. A second way to a hub, perhaps.
- **The [Local Peer-to-Peer API](https://wicg.github.io/local-peer-to-peer/)** would do much of what pair2peer does. The draft was last changed in October 2026, and no browser has it.
- **Apple's** own ways (AccessorySetupKit, DeviceDiscoveryUI, Wi-Fi Aware since iOS 26) are for native apps only.

## Pairing research

**Seeing-Is-Believing** (McCune, Perrig and Reiter, [IEEE S&P 2005](https://doi.org/10.1109/SP.2005.19))
is the founding paper for what pair2peer does: one device shows the hash of its public key as a 2D
barcode, another reads it with a camera, and that visual channel authenticates a key exchange with
no shared context and no authority. Mutual authentication takes two one-way steps, one per
direction: pair2peer's code and reply. With a one-way channel only, SiB gets a
weaker property it calls *presence*; [Saxena et al.
(2006)](https://eprint.iacr.org/2006/050) showed how a short comparison upgrades a one-way visual
channel to mutual authentication. That is the hub case: the phone authenticates the hub from its
code or sticker, and a random approval code, shown by the phone and typed
on the hub, lets the hub authenticate the phone. A headless hub has no screen for that, so its printed code carries a
secret as well, and proving knowledge of it is what lets the hub accept the phone: the model of
Matter's printed setup code (the printed model in [design](design.md#the-printed-model)).

## Research put to use in December 2026

What a search for recent and older work gave, what became of it, and what didn't. (The papers were
read in summary, not in full.)

- **Birthday paradox against unknown ports.** To get through routers that give every connection
  another port, Tailscale opens 256 ports on one side and probes random ones from the other: 1,024
  probes find one 98% of the time ([how NAT traversal
  works](https://blog.apnic.net/2022/04/26/how-nat-traversal-works-nat-notes-for-nerds/)). The same
  sums let radio nodes find each other without a clock (McGlynn and Borbash,
  [2001](https://doi.org/10.1145/501416.501435)). Used on a local network, between pages that cannot
  listen, for [meeting again](protocol.md#14-meeting-again-no-scan): the hundred ports are open anyway.
- **Wet paper codes** (Fridrich, Goljan and Soukal, [2006](https://doi.org/10.1109/TIFS.2005.863487)).
  Steganography hides a message in a picture of which only the sender knows the parts that may
  change. Knocking has the same problem: only the caller knows which ports it has. The paper also asks
  for the fewest changes, and that question was new to us. With 100 sockets it's settled by a short
  simulated annealing: 50 calls instead of 66. Syndrome-trellis codes (Filler, Judas and Fridrich,
  [2011](https://doi.org/10.1109/TIFS.2011.2134094)) come close to the limit for long messages; ours
  has 88 bits a half.
- **Set reconciliation** (PinSketch; Dodis et al., [2008](https://doi.org/10.1137/060651380)) could
  recover a reply although some knocks are lost, for 16 more bits each. Not used: measured with 20% of
  packets lost, browsers' repeats deliver them all within 0.3 s.
- **QR readers.** Two public benchmarks put ZXing-C++ first among open source readers
  ([go-qr](https://github.com/piglig/go-qr/pull/131), and
  [Dynamsoft](https://www.dynamsoft.com/codepool/qr-code-reading-benchmark-and-comparison.html), who
  sell one). Confirmed with [our own code and distances](../lab/scan/README.md), and adopted.
- **What browsers plan.** Chrome will [refuse changed ICE
  credentials](https://groups.google.com/g/discuss-webrtc/c/PIJZN5MTZF4), no date given: then knocking
  takes the longer message, and meeting again a scan. A draft for [raw
  transports](https://w3c.github.io/webrtc-rtptransport/) might bring it back without tricks. Chrome's
  permission for the local network doesn't cover WebRTC yet.

## Trust bootstrapping with codes

- **Matter commissioning.** A QR or manual code carries a 27-bit passcode; PASE (SPAKE2+) turns it
  into a secure session without a camera-grade channel. Matter 1.5 (November 2025) added cameras over
  WebRTC; 1.6 (June 2026) added NFC commissioning and Joint Fabric.
- **Wi-Fi Easy Connect (DPP).** A QR code carries a device's public key to bootstrap Wi-Fi
  onboarding: the same "scan a key, then talk securely" pattern.
- **ZRTP** ([RFC 6189](https://www.rfc-editor.org/rfc/rfc6189), 2011). Voice calls verified by a
  short authentication string read aloud, then *key continuity*: the devices cache a secret, record
  whether the string was ever compared (a "SAS verified" flag), and treat a cache mismatch on a later
  call as a possible attack that the user must be told about. The model for what pair2peer should do
  once identities persist. A caution from [PETS
  2017](https://www.petsymposium.org/2017/slides/pets/SchuermannKHW.pdf): several clients skipped the
  mismatch warning, and one raised it wrongly for new peers, so the warning has to be both present
  and precise.
- **FIDO cross-device sign-in** (CTAP 2.2's hybrid transport, once called caBLE; since July 2026 the
  [Proximity Exchange Protocol](https://fidoalliance.org/specs/hybrid/proximity-exchange-protocol-v1.0-wd-20260717.html)
  draft). A QR code starts the exchange, a Bluetooth advertisement proves the phone is physically
  near, and data goes through an internet tunnel service, or over Bluetooth since
  [CTAP 2.3](https://developers.yubico.com/CTAP/CTAP2.3.html). Linked devices later connect without a
  QR code ("state-assisted"), and NFC can start an exchange. The lesson for pair2peer is proximity: a
  photographed QR code can be shown anywhere, and FIDO checks Bluetooth for that reason. pair2peer's
  LAN-only default gives a weaker version (the other device must be on the same network), which
  public STUN gives up.
- **Physical Web / Eddystone-URL.** Google's beacon-URL scheme; removed from Chrome in October 2017,
  notifications ended December 2018. A reminder not to depend on discovery features browsers may
  drop.

## Approving devices

- **[Tailnet Lock](https://tailscale.com/kb/1226/tailnet-lock)** (Tailscale). A new device's key
  must be signed by a trusted signing device, and every peer checks that signature before it
  connects, so even Tailscale's coordination server can't slip a device in. Enabling it requires at
  least two signing devices and prints disablement secrets once; a phone can sign by scanning a QR
  code. The household version for pair2peer: the hub and one more device sign each approved phone's
  fingerprint, phones accept each other on that signature, and losing the hub doesn't lock everyone
  out.
- **[Number matching](https://learn.microsoft.com/entra/identity/authentication/how-to-mfa-number-match)**
  (Microsoft Authenticator). Attackers holding stolen passwords sent floods of push requests until
  people tapped Approve to make them stop ("MFA fatigue"), so since May 2023 every Authenticator
  push approval requires typing the number shown on the sign-in screen. Open Screen requires the same:
  the user enters the code rather than confirming it. A prompt saying "Pixel 8 wants to join, code
  4F7Q: Allow?" invites the same reflex, on the hub's screen or on an owner's phone approving for a
  headless hub; typing the code doesn't.
- **Apple's Quick Start.** People set up a new iPhone by holding the old one over it and centering
  an animation in the camera view, with an "Authenticate Manually" path when the camera can't be
  used. Evidence that "point this phone at the other screen" works for anyone, and that a manual
  path is expected.

## Local sharing and peer identity

- **[PairDrop](https://github.com/schlagmichdoch/PairDrop)** (browser, WebRTC, no install). The UX
  benchmark for sending files and text: pick or drop, the other side accepts, progress, save. It
  needs its WebSocket signaling server: devices on one network find each other because the server
  groups them by public IP, devices elsewhere go through its TURN server, and an optional WebSocket
  fallback relays data the server can read. Pairing by 6-digit code or QR is persistent (a secret in
  IndexedDB), and paired devices can auto-accept files. pair2peer does without the server, so it
  works with the internet down.
- **[LocalSend](https://github.com/localsend/protocol)** (native apps, no servers). Devices announce
  themselves over multicast UDP and fall back to an HTTP scan of the subnet; transfers are HTTPS
  between devices identified by the SHA-256 of their certificate. Not mDNS, as sometimes described.
  Its subnet scan is the native counterpart of pair2peer's ICE search for the hub. It also shows the
  cost of native: instant discovery, but an install on every device.
- **[Syncthing device IDs](https://docs.syncthing.net/dev/device-ids.html).** A device is the SHA-256
  of its certificate, written in base32 with check characters and grouped with dashes, which is
  pair2peer's fingerprint model. Its [local
  discovery](https://docs.syncthing.net/specs/localdisco-v4.html) announcements aren't
  authenticated, so they are only hints and TLS decides; that is the same rule as "DTLS decides, not
  ICE" in pair2peer's hub search.
- **[Iroh](https://iroh.computer/blog/v1)** (1.0 in June 2026). "Dial keys, not IPs": endpoints are
  Ed25519 keys, connections are QUIC with hole punching and relay fallback, and
  [iroh-blobs](https://github.com/n0-computer/iroh-blobs) transfers content-addressed data with
  BLAKE3 verified streaming. The model for pair2peer's `transfer` (content-addressed bundles,
  verified as they arrive) and `reach` (away from home). Browsers' WebCrypto has SHA-256, not
  BLAKE3, so pair2peer would hash per chunk.

## Getting the app onto a phone without the internet

- **Briar's "Share this app offline"** ([1.4](https://briarproject.org/news/2021-briar-1.4-released/),
  November 2021). One phone opens a local hotspot and serves a small web page from which another
  phone downloads the app. Briar can also carry messages on SD cards and USB sticks.
- **[F-Droid Nearby](https://f-droid.org/en/2019/06/20/two-new-ways-to-get-apps-nearby-without-internet.html)**
  (v1.7, 2019). Swap apps over a hotspot one phone opens, or install from repositories on SD cards
  and USB drives. Repositories are verified by their signing key, and a repository link can carry
  that key's fingerprint (`…/repo?fingerprint=…`): the address and the trust travel together, as in
  pair2peer's codes.
- **[Kolibri](https://www.learningequality.org/kolibri/)** (Learning Equality). Download content
  once onto a "seeded" device where there is internet, then spread it and its updates peer to peer
  over a local network, or carry it on USB drives. Its sync engine,
  [Morango](https://morango.readthedocs.io/en/latest/overview/index.html), syncs subsets of data
  directly between devices with integrity protection: the closest deployed model for hubs syncing
  with each other and phones relaying bundles.
- **Kiwix Hotspot and Internet-in-a-Box.** A Raspberry Pi opens its own Wi-Fi with a captive portal
  and serves offline Wikipedia over plain HTTP (`http://goto.kiwix.hotspot`, `http://box.lan`), and
  Kiwix's FAQ has to tell people to type `http://` rather than `https`. Fine for reading; in
  pair2peer's terms it is rung 4 (no camera, offline cache or install).
- **[Isolated Web Apps](https://developer.chrome.com/docs/iwa/introduction)** (Chrome). The app is a
  signed web bundle, its origin (`isolated-app://…`) belongs to the signing key rather than a
  domain, the key can stay offline, and bundles can be shared and installed offline: the web
  platform's own answer to rung 1. For now only on Chrome Enterprise managed ChromeOS and for select
  partners.

The native apps above can be handed from phone to phone with no internet because an APK can be
sideloaded. A web app can't be, because its origin must be HTTPS, which is why rung 1 needs the
internet once per phone. On Android, a small APK that serves the loader from its own files at
`https://appassets.androidplatform.net` (Jetpack's
[WebViewAssetLoader](https://developer.android.com/reference/androidx/webkit/WebViewAssetLoader))
would be a secure context with no internet at all, and could itself be shared over a hotspot the way
Briar and F-Droid do it. iPhones have no equivalent. Content is easier: once bundles are signed, any
path will do.

## HTTPS on the LAN: the roads not taken

- **Plex's `plex.direct`** ([secure connections](https://support.plex.tv/articles/206225077-how-to-use-secure-server-connections/)).
  Each server gets a certificate for its own subdomain, and clients reach it through a public name
  that resolves to the server's LAN address. Routers with DNS rebinding protection block exactly
  that (an outside name pointing inside), so users must add an exception for `plex.direct`, or go
  without secure local connections when the router has no such setting.
- **Shrinking certificate lifetimes.** CA/Browser Forum ballot
  [SC-081v3](https://cabforum.org/2025/04/11/ballot-sc081v3-introduce-schedule-of-reducing-validity-and-data-reuse-periods/)
  (April 2025) caps publicly trusted certificates at 200 days from 15 March 2026, 100 days from
  15 March 2027 and 47 days from 15 March 2029, by which time domain validation can be reused for
  only 10 days. A hub meant to work through weeks without internet can't keep a public certificate
  valid.
- **Start9's own CA** ([StartOS](https://docs.start9.com/start-os/trust-ca.html)). The server signs
  its own certificates, and every client device must trust its root, one by one: on an iPhone that
  is a profile download, three Install taps and a full-trust switch, and Firefox keeps a store of
  its own. A [forum thread](https://community.start9.com/t/enable-trusted-certificate-on-iphone-ios-version-26-5-2/5411)
  about iOS 26.5 shows how brittle the flow is (the certificate was rejected during install, which
  turned out to be Safari's download flow). This is pair2peer's rung 3, priced.
- **Home Assistant over plain HTTP.** Browsers block the microphone on an insecure origin, even on
  the home network, so its voice assistant doesn't work in a browser until users [set up
  HTTPS](https://community.home-assistant.io/t/beginners-guide-to-https-on-haos/596597), for example
  with a public domain that a local DNS server points at the hub.

## Native peer-to-peer, for comparison

- **Quick Share and AirDrop** ([November 2025](https://blog.google/security/android-quick-share-support-for-airdrop-security/)).
  Pixel 10 phones send to and receive from iPhones, iPads and Macs directly, while the Apple device
  is in AirDrop's "Everyone for 10 minutes" mode; Google wrote the interoperability layer in Rust.
  Discoverability that switches itself off after a few minutes is now the norm, and cross-platform
  phone-to-phone files are becoming an operating-system feature: one more path for signed bundles.
- **Wi-Fi Aware on iPhone** ([iOS 26](https://developer.apple.com/documentation/wifiaware)). The
  standard counterpart of the link behind AirDrop, open to App Store apps on iPhone 12 and later:
  direct connections with no access point, internet or server, including to Android devices.
  Apple added it under the EU's interoperability requirements, and apps need an entitlement. A
  native pair2peer could connect phones that share no network at all; a web page can't, unless
  something like the Local Peer-to-Peer API ships.

## Two more channels

- **[Trystero](https://github.com/dmotz/trystero)** matches WebRTC peers through networks that
  already exist (Nostr relays by default; also BitTorrent trackers, MQTT brokers, IPFS, Supabase,
  Firebase or a self-hosted relay); only the session descriptions pass through them, and app data
  goes directly between peers. pair2peer needs nothing like it at home, but for `reach` it shows
  where the hub's signed address records could live: on public relays, which need no trust because
  phones check the hub's signature.
- **[Animated QR codes](https://developer.blockchaincommons.com/animated-qrs/)** (Blockchain Commons
  UR). Airgapped Bitcoin wallets move transactions too big for one QR code (version 40 tops out at
  2,953 bytes) as a loop of frames built with fountain codes, so a reader can start anywhere and
  miss frames; wallet makers adopted it widely. For pair2peer it is the fallback when two devices
  share no network at all: a key, a signed manifest or a small file can still cross by camera.

## Signed updates

**[The Update Framework](https://theupdateframework.io/specification)** is the blueprint for shipping
software over transports you don't trust. Signed metadata in separate roles (root, targets,
snapshot, timestamp), version numbers and expiry dates defend against
[arbitrary installation, rollback, freeze and mix-and-match attacks](https://theupdateframework.io/security/).
When phones relay the hub's bundles to each other, a phone is exactly such an untrusted transport.
One thing doesn't carry over: TUF's timestamp role proves freshness through an online signer, and an
offline household has none, so a phone can tell how old a signature is but not whether a newer one
exists.

## Patents

[US 10,069,872 B2](https://patents.google.com/patent/US10069872), "Architecture to establish
serverless WebRTC connections" (Verizon; filed 18 July 2014, granted 4 September 2018). Worth reading
before building anything commercial on this approach; this note is not legal advice.

## What the comparisons confirm

- **No CA, no public certificate.** Others' routes to HTTPS on the LAN need the internet to issue
  and renew (Plex, with 47-day certificates coming) or a root installed on every device (Start9),
  and plain HTTP loses the camera and microphone (Home Assistant, Kiwix). pair2peer loads its app
  once from a public HTTPS origin and then trusts DTLS fingerprints from QR codes, which avoids all
  three.
- **Discovery is a hint.** Open Screen puts the fingerprint in its mDNS record and checks it in the
  handshake; KDE Connect's broadcasts are filtered by many networks, and acting on them
  unauthenticated has been exploited. pair2peer's hub search takes an answer only once DTLS
  verifies the fingerprint.
- **Small codes.** Briar went back to a compact encoding after trying a generic one; pair2peer's
  codec and the NFC sticker depend on staying small.
- **A hash of both keys.** KDE Connect's verification key is pair2peer's check code. Open Screen,
  Matter and WebWormhole authenticate with a PAKE over a short code instead, which works without a
  camera.
- **Pairing by camera is mainstream.** Apple's Quick Start, Briar, Matter and Wi-Fi Easy Connect all
  start from a code one device shows and another scans.

## Worth borrowing

- **HKDF with domain separation** for derived credentials (QWBP). Adopted for one scan each in 3.4 and dropped with it. The derived tier still slices the fingerprint: every 3.x
  decoder already rebuilds offers that way, so changing it would need a new format.
- **A session timeout** for unanswered codes on screens (QWBP uses 30 s), so a stale code can't be
  used much later, and where a hub has a screen or button, an optional pairing window like AirDrop's
  "Everyone for 10 minutes". A printed code on a headless device is the exception: it stays valid,
  and the device's policy decides what it grants.
- **PAKE for camera-less pairing** (Matter's SPAKE2+, Open Screen's SPAKE2, WebWormhole's CPace): a
  short code typed on the other device instead of copying the full code. For the hub it fits after
  the ICE search: connect, then run the PAKE inside the data channel with both DTLS fingerprints
  bound into it, so a device in the middle of the not-yet-verified DTLS session is caught. Open
  Screen's choices carry over: a one-time code of 20 bits by default, shown by the device that finds
  typing harder, and backoff after failures; a short code printed on a headless device isn't
  one-time, so it also needs an attempt limit. WebCrypto has neither SPAKE2 nor CPace, so this
  needs a small library on top of an audited curve implementation.
- **Identity on top of DTLS** (libp2p's Noise handshake): once identities persist, bind the long-term
  device key to each session explicitly rather than relying on certificate continuity.
- **Key continuity** (ZRTP): remember each peer's fingerprint and whether its check code was
  compared; a remembered device that comes back with a different fingerprint gets an explicit
  warning to compare the check code again. Say what probably happened (the other phone was reset or
  its storage cleared), so the warning isn't ignored.
- **A readable device ID** (Syncthing): the fingerprint in grouped base32 with check characters, for
  comparing or typing when a camera isn't an option.
- **TUF-lite for bundles**: a manifest signed by a release key that an offline root key vouches for,
  with a version number phones accept only going up, an expiry date, and the hash and size of every
  file, so files from different releases can't be mixed. Offline, show the signature's age instead
  of refusing an expired one outright.
- **PairDrop's transfer UX** as pair2peer's first real utility, with per-chunk SHA-256 so the
  receiver verifies as it goes (Iroh's idea, in WebCrypto terms), and auto-accept only between
  remembered devices.
- **Approval by typing or choosing the code** (number matching, Open Screen): wherever a person
  approves (the hub's screen, or an owner's phone for a headless hub), the prompt asks for the new
  phone's code; never a bare Allow. The code has to be random per connection, not a hash of public
  keys, which can be forged when only one side has scanned
  ([design](design.md#the-verified-model)).
- **Printed codes as credentials** (Matter's setup code, the Wi-Fi password on a router's label): a
  headless device's sticker carries a long secret, so reading it is the approval; the phone proves
  it with an HMAC over both DTLS fingerprints, and the device's policy decides what that grants. In
  pair2peer this is the printed model. Only the first one that gets in becomes an owner by it, which is
  whoever sets the device up ([design](design.md#two-security-models)).
- **Two signers and recovery secrets** (Tailnet Lock): the hub and one more device can approve and
  sign new devices, and a recovery secret is printed once at setup, so neither a
  dead hub nor lost owner phones strand the household. (We have no such card: a second code is one too many. Whoever
  can type something on the hub's computer says who owns it.)
- **Check codes from the live session** (KDE Connect bug 501352): compute the check code from the
  fingerprints of the connection being verified, never from a stored one, so a changed key always
  shows a new code.
- **Unverified until DTLS** (KDE Connect, Open Screen): show device names from codes or
  announcements as unverified until the handshake and approval are done, and let nothing
  unauthenticated change pairing state.
- **Say "two phones"** (Briar's ring test): the screens should make clear that scanning
  happens between two phones, and explain what happened when a third phone joins in.
- **Signed bundles, any path** (Briar, F-Droid, Kolibri): accept bundles from the hub, another phone,
  a file (a USB stick, an SD card, or something received over AirDrop or Quick Share) or animated
  QR; the signature decides, not the path. The hub's code can carry the release key's fingerprint,
  the way F-Droid links carry `?fingerprint=`.
