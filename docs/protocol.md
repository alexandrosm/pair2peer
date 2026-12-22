# pair2peer protocol

This document specifies what two pair2peer devices exchange: the pairing flow, the binary code
carried by each QR code (format v3), how the receiver turns it back into an SDP, and the messages
the app sends once connected. The reference implementation is
[`src/codec/sdp-codec-v3.js`](../src/codec/sdp-codec-v3.js) and
[`src/pairing/session.js`](../src/pairing/session.js).

## 1. Pairing flow

Both devices run the same code and start in the same state; there is no "host" or "guest" button.

1. Each device creates an `RTCPeerConnection` with no ICE servers (unless the user enabled public
   STUN), opens a data channel, creates an offer, waits up to 2.5 s for ICE gathering, and shows the
   encoded offer as a QR code. Every connection on a page uses the same generated ECDSA P-256
   certificate, so the device's DTLS fingerprint stays the same across retries.
2. Each device scans the other's screen. When a device reads an **offer**, it compares the two
   SHA-256 fingerprints as byte strings:
   - **smaller fingerprint: answer.** It sets the scanned offer as remote description, creates an
     answer and replaces its QR code with the encoded answer.
   - **larger fingerprint: offer.** It keeps showing its offer and waits to scan an answer.

   Both devices reach the same decision whoever scans first, so two people scanning at the same
   moment cannot both become answerers. QWBP (see [prior art](prior-art.md)) uses the same rule:
   the greater fingerprint offers.
3. The offerer scans the answer and sets it as remote description. ICE connectivity checks, the DTLS
   handshake (which verifies each side's certificate against the fingerprint in the code it
   scanned) and SCTP setup follow. The data channel opens on both sides.

```mermaid
sequenceDiagram
    participant H as Device H (larger fingerprint)
    participant L as Device L (smaller fingerprint)
    Note over H,L: both show an offer code
    L->>L: scans H's offer: smaller fingerprint, so answer
    Note over L: shows its answer code
    H->>H: scans L's offer (if it saw it): larger, so keep waiting
    H->>H: scans L's answer: set remote description
    H-->>L: ICE checks, DTLS (fingerprints from the codes), SCTP
    Note over H,L: data channel open
```

Rules that keep the exchange converging without user action:

- A code carrying one of the device's own fingerprints (its screen seen in a mirror or a window) is
  ignored.
- The same offer scanned twice is answered once.
- A device that is showing an answer, or has already used its offer, and then scans a fresh offer
  from a device with a smaller fingerprint, puts up a fresh offer of its own: what it was showing is
  out of date (the other device restarted).
- An offerer that has already applied an answer and then scans a *different* answer puts up a fresh
  offer: the other device has started a new attempt (it reloaded, or answered a newer offer), and a
  connection can't take a second answer. Without this, a device that reloads mid-pairing could
  apply the stale answer still on the other screen and stall until ICE timed out.
- Answers don't name the offer they answer, so each new offer marks every answer seen so far as
  stale and ignores them: none of them can be for an offer that didn't exist yet. Together with the
  previous rule this stops a livelock where a restarted offerer keeps grabbing the answer to its
  previous offer, which stays on the other screen until that device rescans.
- If a connection attempt fails before the data channel opens (`connectionState` becomes `failed`),
  the device starts over with a fresh offer. The other device is still scanning, so the exchange
  simply repeats.
- After the data channel has opened, a failure or the channel closing ends the session; both devices
  go back to showing offers.

### 1.1 One scan each

On by default in Chromium browsers, where it is tested; elsewhere behind the `one-scan` flag
(Experiments, or a link ending in `?flags=one-scan`; `?flags=none` turns it off). With derived ICE credentials (2.2) a device can build the other
device's answer itself, so each device scans the other once, in either order, and no answer code is
shown. It is used only when all of these hold; otherwise the flow above runs unchanged:

- both offers carry derived credentials (`10`), meaning both browsers accepted a rewritten local
  description;
- no ICE servers are configured: one scan each is for the local network;
- no attempt has failed since the page loaded or last connected;
- the scanning device doesn't remember the other one (1.3);
- the page is a secure context. One-scan answers need `crypto.subtle`, which plain `http://` from a
  LAN address doesn't have, so there a device shows full credentials and pairs with two codes.

**Answerer** (smaller fingerprint), on scanning an offer: answers on a new connection as in step 2,
but rewrites its local answer before `setLocalDescription`: `a=setup:passive`, and the one-scan
answer credentials below. It doesn't show the answer; its offer code stays on screen.

**Offerer** (larger fingerprint), on scanning the answerer's *offer*: sets as remote description an
answer built from that offer, with the answerer's fingerprint and candidates, the one-scan answer
credentials computed from that fingerprint, and `a=setup:passive`. Those candidates belong to the
answerer's offer connection, which closes when it answers; the offerer finds the answering
connection when its checks arrive, as a peer-reflexive candidate.

```mermaid
sequenceDiagram
    participant H as Device H (larger fingerprint)
    participant L as Device L (smaller fingerprint)
    Note over H,L: both show an offer code with derived credentials
    H->>H: scans L's offer: builds L's answer, sets it
    Note over H: waiting (checks to L's offer connection go unanswered)
    L->>L: scans H's offer: answers on a new connection, keeps its offer on screen
    L-->>H: ICE checks: H finds L as peer-reflexive
    Note over H: ICE connected: connecting
    H-->>L: DTLS (H starts it), SCTP
    Note over H,L: data channel open
```

**One-scan answer credentials.** HKDF-SHA-256 ([RFC 5869](https://www.rfc-editor.org/rfc/rfc5869))
with the answerer's fingerprint bytes as input keying material, an empty salt, info
`pair2peer v3 one-scan answer` (ASCII) and 20 bytes of output, cut into ufrag and pwd exactly as
2.2 cuts the fingerprint. Test vector: fingerprint `00 01 02 … 1f` gives output
`d9471710abc63172c27fc5552b1e673648508c44`, ufrag `2UcX`, pwd `EKvGMXLCf8VVKx5nNkhQjEQ`.

- They differ from the offer's credentials because an offerer that scans first sends its checks to
  the answerer's offer connection, which is still open. With the offer's credentials that connection
  would answer, and the offerer could settle on a connection about to close: in tests, half of the
  offerer-first pairings took longer than 3 s, up to about 7 s. With separate credentials it ignores
  those checks.
- The offer keeps the 2.2 formula because deployed 3.x decoders rebuild offer credentials that way.
  Answer credentials are never sent, so they can use HKDF with a label of their own (domain
  separation, as QWBP does). Both devices compute them, so changing them needs a new code format.

**Why the answerer is DTLS-passive.** The offerer starts the handshake once it has the answer and ICE
has connected, that is, after both scans. An active answerer would send handshake messages before
the offerer had an answer; after a reload, that left pairings hanging.

**Status and timeouts.**

- Each device shows `waiting` after its own scan. The offerer moves to `connecting` when ICE connects:
  its checks can only succeed against the connection the other device makes when it scans.
  `checking` says nothing, since browsers enter it a few milliseconds after `setRemoteDescription`.
- The answerer can't tell when it has been scanned: the offerer's connection answers its checks
  before the offerer has scanned anything, so the answerer's ICE connects at once. It stays
  `waiting` until the data channel opens.
- Until its ICE connects, an offerer ignores ICE failure, for up to 60 s after its scan. Its checks
  go unanswered until the other device scans, Chrome declares ICE failed after about 15 s, and the
  other device's checks bring it back. Restarting instead would change its code under the other
  device's camera. Tested with second scans up to 45 s after the first. After 60 s it starts over
  with two codes, so checks that never get through (devices computing different answer
  credentials, say) can't leave both devices waiting.
- After 15 s in `waiting`, the app suggests checking that the other camera can see the code and that
  both devices are on the same Wi-Fi.
- Once the offerer's ICE has connected, DTLS must finish within 5 s. If it doesn't, the offerer starts
  over with fresh random credentials, which means two codes, as do later attempts until one connects.

**Fallback.** A browser that refuses the rewritten local description (throws, keeps its own
credentials, or ignores `a=setup:passive`) shows non-derived offers from then on, so the other device
uses two codes with it. One case costs extra scans: if the answerer's browser accepts rewritten
credentials but refuses a passive answer and the offerer scans first, pairing takes five codes
instead of two (simulated in Chrome). The self-test (Debug → Run self-test) runs a one-scan pairing
between two connections on the device and reports the rewritten credentials, the passive answer and
the connection without an answer code separately, so one tap shows which path a browser takes.

**Compatibility.** Offers keep the 3.x format, so devices without one scan each pair with these
devices through the two-code flow.

### 1.2 Opening a code as a link

An offer is shown as a link: the app's address, `#`, and the code's bytes as decimal digits.

- The bytes are read as one big-endian number and padded with zeros to `ceil(8n · log10 2)` digits
  for `n` bytes. Each length belongs to one byte count, so leading zeros survive; a digit count or
  a value that fits no byte count is rejected.
- The scheme and host are in capitals. QR codes store capitals and digits compactly, so a link
  costs one QR version (four modules a side) more than the bare bytes. Answers are only read by the
  app and stay as bytes.
- Scanners accept both. 3.3 and earlier read only bytes and reject links until they update.

**The device that opens a link answers at once**, whatever the fingerprint rule says: the one
showing the offer hasn't seen it, and takes an answer from anyone. So the second phone needs no
camera permission and no secure context. If its attempt fails, it goes back to the normal flow.

### 1.3 Remembered devices: one scan in total

Devices keep their certificate in IndexedDB. `hello` says so (`keeps: true`), and each then stores
the other's fingerprint, up to 12 of them.

An answer with derived credentials (2.2) and no addresses contains nothing but the answerer's
fingerprint, so a device that remembers the fingerprint can write that answer itself:

1. A shows its offer. B scans it or opens the link, and answers with derived credentials,
   `a=setup:active`. If B remembers A, it does this instead of one scan each.
2. B's checks reach A, which has no remote description yet. A sees them as a remote candidate in
   `getStats()`. If it is offering one scan each, it first waits 0.7 s for a newcomer to be scanned.
3. A sets the answer of each remembered device in turn as a provisional answer (`pranswer`), 150 ms
   each. With the right one ICE connects, and DTLS verifies the certificate; with a wrong one
   nothing does. A then sets it as the final answer.

If nobody matches, A's offer stays valid and it takes a scanned answer as usual. A provisional
answer fixes A's DTLS role, so if one scan each is needed after all (a newcomer, or a device that
has forgotten A), A puts up a fresh offer. B must use derived answers, which today means a Chromium
browser. Measured in Chrome on one machine: about 50 ms after the scan for the most recent device,
about 2 s for the last of 12, plus the wait in step 2.

## 2. Code format v3

A code is a bit string packed most-significant-bit first, padded with zero bits to a whole number
of bytes. Every field is a prefix code; nothing is byte-aligned except the end.

| Field | Code | Payload |
|---|---|---|
| type | `0` offer, `1` answer | implies `a=setup:actpass` (offer) or `a=setup:active` (answer) |
| ICE credentials | `0` libwebrtc | 4-char ufrag + 24-char pwd, each char of `A-Za-z0-9+/` in 6 bits (168 bits) |
| | `10` derived | none: both derived from the fingerprint, see 2.2 |
| | `110` hex | 8-char ufrag + 32-char pwd of lowercase hex, 4 bits per char (160 bits), Firefox's shape |
| | `111` generic | 8-bit ufrag length (4-255), 8-bit pwd length (22-255), then 7-bit ASCII chars |
| fingerprint | `0` | 256-bit SHA-256 |
| | `1` | 160-bit SHA-1 (not used by the app yet, see 2.3) |
| candidates | `1` + candidate, repeated, then `0` | |
| &nbsp;&nbsp;kind | `0` host, `10` srflx, `11` relay | prflx is sent as srflx |
| &nbsp;&nbsp;address | `00` + 16 bits | 192.168.x.x |
| | `01` + 24 bits | 10.x.x.x |
| | `100` + 20 bits | 172.16.0.0/12 |
| | `101` + 32 bits | any other IPv4 |
| | `110` + 128 bits | mDNS name `xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx.local` (the UUID) |
| | `111` + 128 bits | IPv6 |
| &nbsp;&nbsp;port | first candidate: 16 bits | later candidates: `1` = same port as the previous one, `0` + 16 bits |
| padding | zero bits to the byte boundary | |

### 2.1 What the encoder sends

- UDP candidates only. TCP candidates (Chrome's `tcptype active` port 9 placeholders) add nothing.
- IPv4 and mDNS candidates; IPv6 only on request (`includeIPv6`). A real IPv4 host candidate makes
  any mDNS candidate redundant, so mDNS names (16 bytes each) are dropped when one exists.
- Hosts first, then srflx, then relay.
- Candidate policies: `all` (default), `lan` (hosts only), `none` (no candidates: valid only when the
  other side sends candidates and both are on one network; the peer then shows up as
  peer-reflexive).

The app calls `getUserMedia` before creating its offer. Browsers hide host addresses behind mDNS
names until a page has camera access, so camera-first puts a 2-byte 192.168 address in the code
instead of a 16-byte name, and avoids depending on multicast DNS, which many routers filter.

### 2.2 Derived ICE credentials (`10`)

`ufrag = base64(fp[0..3))` (4 chars), `pwd = base64(fp[3..20))` (23 chars), using the alphabet
`A-Za-z0-9+/` without padding. The sender must munge its local description with these values
before `setLocalDescription` (`withDerivedCreds()`); Chrome accepts munged ICE credentials of at
least 22 password characters. Saves 168 bits. Used by one scan each (1.1, experimental); the app on
master doesn't send it yet, but every 3.x decoder accepts it.

### 2.3 SHA-1 fingerprints (`1`)

A certificate's SHA-1 fingerprint is 96 bits shorter. Chrome accepts and enforces `sha-1` remote
fingerprints (MD5 is rejected). Practical attacks on SHA-1 are collision attacks, which need the
attacker to control both inputs; impersonating a peer requires a second preimage of the honest
certificate's fingerprint, which remains infeasible. The sender has to learn its own certificate's
SHA-1 (browsers only report SHA-256), which the lab does with a loopback connection and
`getRemoteCertificates()`. Not used by the app yet.

### 2.4 Validation

A decoder must reject, as not a pair2peer code:

- input that ends before the last field (truncated),
- bytes after the byte that holds the final bit,
- non-zero padding bits,
- a candidate port of 0,
- generic credentials shorter than RFC 8839 allows (ufrag under 4, pwd under 22 characters), or
  containing anything but printable ASCII (0x21-0x7e): a space or line break would let a crafted
  code add lines to the rebuilt SDP.

With these checks, about 1 in 450 random byte strings still decodes (measured over a million
inputs); those would fail at `setRemoteDescription` or ICE. Ordinary QR contents (URLs, Wi-Fi
credentials, text) are rejected.

### 2.5 Reserved escape for future formats

`111` (generic credentials) followed by a ufrag length of `00000000` never occurs in a v3 code,
because ICE ufrags are at least 4 characters. It is reserved as an escape: it is followed by a 4-bit
format number, and everything after that belongs to the new format. A v3 decoder reports
"made by a newer version" instead of misreading the code. This leaves v3 codes unchanged and costs
nothing until a new format is needed.

### 2.6 Sizes

For a Chrome peer with one 192.168 host candidate (QR byte mode, error correction L):

| Variant | Offer | Answer | QR version |
|---|---|---|---|
| v2, ASN.1 UPER (before v3) | 72 B (85 B with srflx) | 72 B | 4 (5) |
| **v3, what the app sends** | **58 B** (63 B with srflx) | **58 B** | **4** |
| + one-sided candidates | 58 B | 54 B | 4 |
| + SHA-1 fingerprint | 46 B | 42 B | 3 |
| + derived credentials | 38 B | 33 B | 3 |
| + both | 26 B | 21 B | 2 |
| known-peer reconnect (both sides already hold each other's fingerprint) | ~6 B | | 1 |

All rows were measured connecting in headless Chrome (`npm run lab -- v3Tiers`,
`npm run lab:sizes`).

## 3. Rebuilding the SDP

The receiver turns a decoded code into this SDP (CRLF line endings, trailing CRLF):

```
v=0
o=- <timestamp> 2 IN IP4 127.0.0.1
s=-
t=0 0
a=group:BUNDLE 0
a=extmap-allow-mixed
a=msid-semantic: WMS
m=application 9 UDP/DTLS/SCTP webrtc-datachannel
c=IN IP4 0.0.0.0
a=ice-ufrag:<ufrag>
a=ice-pwd:<pwd>
a=ice-options:trickle
a=fingerprint:<sha-256|sha-1> <AA:BB:...>
a=setup:<actpass for an offer, active for an answer>
a=mid:0
a=sctp-port:5000
a=max-message-size:262144
a=candidate:<i> 1 udp <priority> <address> <port> typ <kind>[ raddr 0.0.0.0 rport 0] generation 0
```

Priorities are 2122260223 (host), 1686052607 (srflx) and 41885439 (relay), minus the candidate's
index. Chrome also accepts a smaller SDP (v, o, s, t, m, ice-ufrag, ice-pwd, fingerprint and
candidates only), but the fuller template has been the one exercised against real devices.

## 4. QR codes and the text form

- Byte mode, error correction level L, the smallest version that fits, a 4-module quiet zone, dark
  modules on a light background. A 58-byte offer is version 4 (33×33 modules).
- Scanners must use the code's raw bytes (jsQR's `binaryData`). Do not round-trip through text:
  values 0x80-0xFF are not valid UTF-8.
- pair2peer 3.0 drew light modules on dark. The app's scanner inverts every other camera frame, so
  it reads both.
- Text form, for copy and paste: `pair2peer:` followed by the code bytes in base64url without
  padding. Same bytes, same validation.

## 5. After connecting

### 5.1 Data channel messages

One reliable, ordered data channel (created by the offerer, label `pair2peer`). Each message is a
JSON object with a string `type`:

| type | fields | |
|---|---|---|
| `hello` | `app: "pair2peer"`, `version` | both sides, on open |
| `chat` | `text` | rendered as text, never HTML |
| `add-stroke` | `stroke: { color: "#rrggbb", points: [{x, y}] }` | canvas coordinates are 400×300 whatever the screen size |
| `clear-canvas` | | |
| `request-state` | | sent by the answerer on open |
| `state-sync` | `state: { canvas: { strokes } }` | reply to `request-state` |

A message that is not a JSON object with a `type` is treated as `chat` text, which is how pair2peer
3.0 sent chat. Unknown types are ignored. Messages over 256 KiB (measured in UTF-8 bytes) are refused
by the sender and dropped by the receiver; a canvas `state-sync` that wouldn't fit keeps the newest
strokes.

### 5.2 Check code

Both screens show a six-character code once connected:

```
input  = min(fpA, fpB) || max(fpA, fpB)       raw SHA-256 fingerprints, compared as byte strings
digest = SHA-256(input)
code   = first 30 bits of digest as 6 characters of 0123456789ABCDEFGHJKMNPQRSTVWXYZ, shown XXX-XXX
```

Each device computes it from its own fingerprint and the one in the code it scanned. Because DTLS
only completes if the certificates match those fingerprints, equal codes confirm that the two
devices in your hands are the two ends of the connection.

## 6. Security properties

These are the properties of pairing two browsers, the *verified* model in
[design](design.md#two-security-models). Headless devices with printed codes use the *printed*
model, which gives up freshness and a person's approval to work without a screen, and so may only
admit members.

- **Authentication by presence.** The QR code is the authenticated channel: you scanned the screen
  in front of you. It carries the peer's DTLS fingerprint, so the encrypted channel can only
  terminate at that device. No certificate authority is involved.
- **Encryption.** DTLS 1.2 or 1.3 (browser-dependent) under SCTP; Chrome 153 negotiates DTLS 1.3 with
  `TLS_AES_128_GCM_SHA256`.
- **Reachability.** The ICE password travels only inside the QR code. ICE checks without it fail,
  and in the lab a peer without the password never even appeared in the other side's stats: only
  someone who saw the code can start a connection to it. With derived credentials (one scan each)
  the password follows from the fingerprint, which isn't secret (DTLS 1.2 sends the certificate in
  the clear), so a check proves less. DTLS still authenticates both ends.
- **Proximity.** A QR code can be photographed and shown somewhere else. With default settings the
  copy is only usable from the same network, because pairing is LAN-only; with public STUN on, it
  works from wherever NAT allows. FIDO's cross-device sign-in adds a Bluetooth proximity check for
  this reason; pair2peer relies on the network boundary and the check code.
- **Network exposure.** With default settings no ICE servers are configured: the browser contacts
  nothing but the other device. With public STUN enabled, Google's STUN server learns each device's
  public IP address.
- **Not covered yet.** Someone who photographs both screens
  learns fingerprints and ICE credentials, but cannot complete DTLS without the private keys, which
  never leave the browser.

- **The check code** is a 30-bit hash of both fingerprints. It confirms a pairing in which both
  devices scanned each other. It must not be the only thing that authenticates a device: with one
  side unscanned, a certificate giving the same code can be found in about 2^30 tries.

- **Lasting identity.** A device keeps its certificate for up to a year, so that others can
  recognise it. The browser never reveals the private key. The cost is that anyone who scans two of
  its codes can tell they come from the same device. *Settings → Remember devices* turns this off
  and *Forget all* replaces the identity.
- **Links.** The code in a link comes after `#`, which browsers don't send to the server, and the
  page removes it from the address at once. Whoever controls the page a link opens controls the
  app on that phone: that is GitHub Pages normally, or a computer running `npm run serve`, over
  plain http that others on the network could tamper with. An app only points its codes at such a
  computer after asking, only at private addresses, and forgets it when closed.

## 7. Format history

| Version | Date | Encoding | Typical offer |
|---|---|---|---|
| v1 | June 2025 | compact binary + CRC + Base45 (alphanumeric QR) | 89 B (638 QR bits) |
| v2 | June 2025 | ASN.1 UPER, binary QR, no CRC (QR error correction suffices) | 72 B |
| v3 | November 2026 | bit-packed prefix codes (this document) | 58 B |

Generic compression never helped: DEFLATE, zstd and Brotli made an 89-byte payload 107 bytes, LZ4
added a byte, a shared dictionary gave 93-103 bytes and protobuf about 110. About 80% of the payload
is random by construction (ICE password and fingerprint), so the savings had to come from not
sending fields at all, or sending them in fewer bits, which is what v3 does. v2 also corrupted mDNS
candidates; v3 encodes them intact. v3 is not compatible with v2. The experiments are in git
history (see commit `6afcf10`).
