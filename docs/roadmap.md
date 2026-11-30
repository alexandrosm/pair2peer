# Roadmap

Where pair2peer is, and the order of the next steps. The why is in [design.md](design.md).

## Now: a solid two-phone pairing app (3.2)

- Two QR codes, one on each screen, pair two browsers on the same network with no servers involved
  (public STUN only if the user switches it on).
- The codec is specified, validated, and byte-compatible with 3.0; codes from future formats are
  recognised (see [protocol](protocol.md)).
- Role conflicts can't happen; failed half-finished attempts recover by themselves.
- The app is a set of small modules, bundled into one file, cached for offline use.
- Unit tests and two-device browser tests run on every pull request; master deploys only if they pass.

## Next: "tightly motivated pair2peer"

Done when an iPhone and an Android phone pair with a single scan, reconnect after a reboot without
scanning, receive a signed 1 MB bundle, relay it to each other, and all of it works with the
router's internet connection unplugged.

1. **Hub peer (`hub/`, Go + Pion).** An ICE-lite listener that a browser can connect to from QR data
   alone: the hub's code carries its fingerprint and address, the browser's checks reach the hub as
   peer-reflexive, so no second code is needed. This is the asymmetric "invite" mode. It keeps its
   key across restarts, listens on a fixed UDP port and derives its ICE credentials from its
   fingerprint, so phones can find it again after DHCP moves it.
2. **The iPhone test.** A home-screen web app on iOS connecting to that hub. Everything else depends
   on the answer. Run the rediscovery phone page from `lab/rediscovery` there too.
3. **Finding the hub again.** The phone side of [the search](design.md#finding-the-hub-again):
   last-known address first, then the rest of the /24 over 32 connections with the hub's candidates
   ranked below the phone's own, accepted only once DTLS verifies the fingerprint. Then the NFC
   sticker: a link holding a v3 code that opens the app and starts the search. Measured in Chrome
   (about a second for a whole /24); measure Safari before relying on it. LocalSend's HTTP subnet
   scan is the native precedent.
4. **Local network permission.** Detect a pending or denied "local network" permission
   (`navigator.permissions.query({ name: 'local-network' })`) and explain it, before Chrome turns
   that prompt on for WebRTC; until then pairing would stall without an error.
5. **Persistent identity.** Keep each device's `RTCCertificate` in IndexedDB (the browser report
   checks that it survives) and remember paired peers' fingerprints. Reconnecting then needs no scan
   at all on the same network, or a ~6-byte code otherwise. Mind certificate expiry and storage
   eviction. Borrow ZRTP's key continuity: record whether each peer's check code was compared, and
   if a remembered device comes back with a different fingerprint, warn and ask to compare the check
   code again, saying what probably happened (it was reset). "Forget this device" on phones; revoke
   on the hub. Show a readable device ID (Syncthing-style grouped base32) for comparing without a
   camera.
6. **One scan each in symmetric mode.** On master behind the `one-scan` experiment flag ([protocol
   1.1](protocol.md#11-one-scan-each-experimental)): derived offer credentials, a DTLS-passive
   answerer with its own HKDF-derived credentials, and the offerer finding the answerer as
   peer-reflexive. Works in Chrome in either scan order, including second scans up to 45 s after
   the first. Next: the browser report (`?test`) on an iPhone and in Firefox, because it relies on
   rewriting the local description. Turn it on by default if they support it or fall back cleanly.
7. **`rpc` and `transfer`.** Request/response over the data channel with 64 KB chunks and flow
   control (`bufferedAmountLowThreshold`); bundles as signed manifests plus content-addressed blobs;
   resumable; a phone can serve what it has to another phone. First, behind a `transfer` flag: files
   and photos between two paired phones, PairDrop-style (pick or drop, the other side accepts,
   progress, save or share), each chunk checked against a SHA-256 in the offer. Bundles follow
   TUF-lite rules: a signed manifest with a version that only goes up, an expiry date and every
   file's hash; offline, show how old the signature is rather than refusing it.
8. **Loader and bootstrap rungs.** The frozen loader page and the hub's setup page that picks a rung
   per device (see the ladder in [design.md](design.md)).
9. **Cross-browser verification.** Safari (iOS and macOS) and Firefox for: the base flow, the SHA-1
   and derived-credential tiers, and the rebuilt SDP template. The browser report (`?test`) covers
   most of it from the live site. Add a second browser to CI if a headless one can do WebRTC there.

## Later

- The `plan` API: `env.probe()` reports what this device and network allow, `plan.evaluate()` says
  what each rung would need, and the app decides.
- `media` and `capabilities` for unattended devices (old phones as cameras and sensors), with
  store-and-forward through the hub.
- `reach`: IPv6 pinholes, UPnP/NAT-PMP/PCP mappings, a self-hosted relay, signed address records.
- Long-lived unattended peers that dial out to the hub and survive restarts.

## Housekeeping

- Choose a license (the repository has none yet, so all rights are reserved by default).
- Move CI from GitVersion 5 to 6 (needs a config rewrite; the current setup works).
- Delete the lab experiments that stop teaching anything once their tier ships or is ruled out.
