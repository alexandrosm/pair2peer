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

## Pairing research

**Seeing-Is-Believing** (McCune, Perrig and Reiter, [IEEE S&P 2005](https://doi.org/10.1109/SP.2005.19))
is the founding paper for what pair2peer does: one device shows the hash of its public key as a 2D
barcode, another reads it with a camera, and that visual channel authenticates a key exchange with
no shared context and no authority. Mutual authentication takes two one-way steps, one per
direction: pair2peer's two-code flow, or one scan each. With a one-way channel only, SiB gets a
weaker property it calls *presence*; [Saxena et al.
(2006)](https://eprint.iacr.org/2006/050) showed how a short comparison upgrades a one-way visual
channel to mutual authentication. That is the hub case: the phone authenticates the hub from its
code or sticker, and the check code shown on both screens, doubling as device approval, lets the
hub authenticate the phone.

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

## Worth borrowing

- **HKDF with domain separation** for derived credentials (QWBP). Adopted for the one-scan answer
  credentials (one scan each, behind its flag). The offer's derived tier still slices the fingerprint: every 3.x
  decoder already rebuilds offers that way, so changing it would need a new format.
- **A session timeout** for unanswered codes (QWBP uses 30 s), so a stale code on screen can't be
  used much later.
- **PAKE for camera-less pairing** (Matter's SPAKE2+): a short numeric code typed on the other device
  could replace copy and paste of the full code, securely.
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
