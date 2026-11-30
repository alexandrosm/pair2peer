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

## Trust bootstrapping with codes

- **Matter commissioning.** A QR or manual code carries a 27-bit passcode; PASE (SPAKE2+) turns it
  into a secure session without a camera-grade channel. Matter 1.5 (November 2025) added cameras over
  WebRTC; 1.6 (June 2026) added NFC commissioning and Joint Fabric.
- **Wi-Fi Easy Connect (DPP).** A QR code carries a device's public key to bootstrap Wi-Fi
  onboarding: the same "scan a key, then talk securely" pattern.
- **Physical Web / Eddystone-URL.** Google's beacon-URL scheme; removed from Chrome in October 2017,
  notifications ended December 2018. A reminder not to depend on discovery features browsers may
  drop.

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
