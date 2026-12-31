# Roadmap

Where pair2peer is, and the order of the next steps. The why is in [design.md](design.md).

## Now: a solid pairing app for up to eight devices

- One scan pairs two browsers, on the same network with no servers involved. A hub needs none: the app finds it
  ([protocol 1.8](protocol.md#18-the-nameplate-finding-a-hub-without-a-code)).
- Connecting and getting in are [two parts](design.md#connecting-and-getting-in) that don't know of each other. So there can be a policy for every use: a household,
  a party, an exhibit, one where every device is checked, and one that lets nobody new in.
- Where they can't reach each other, and with a link to someone somewhere else, one is enough, too, and nobody has to choose
  anything: they write to each other through public servers and connect over the internet
  ([protocol 1.6](protocol.md#16-by-mail-one-scan-or-one-link-on-any-network)). Two homes mostly need no relay for that.
- The app runs over direct connections. Where there is none, the two meet at a free relay to find out what's in the way, and the app opens once
  that's gone, or if someone on both wants to use the relay all the same. Then it has a red margin
  ([protocol 1.5](protocol.md#15-through-a-relay-and-over-the-internet)).
- The codec is specified, validated, and byte-compatible with 3.0; codes from future formats are
  recognised (see [protocol](protocol.md)).
- Role conflicts can't happen; failed half-finished attempts recover by themselves.
- The app is a set of small modules, bundled into one file, cached for offline use.
- Codes are links, so the second phone starts from its ordinary camera and needs no camera
  permission; one rule covers every case (whoever scans a code replies to it); remembered devices reconnect with
  one scan in total ([protocol 1](protocol.md#1-pairing-flow)); `npm run serve` hands out the app
  without internet.
- The first screen lists the devices, with the code for the next one. Behind each, behind some and behind everyone are
  the apps to use together ([rooms](design.md#phones-as-hubs)).
- Connected devices use each other's camera, microphone, speaker, screen, light, vibration, sensors, location, scanner
  and NFC reader, each once its holder has allowed it ([protocol
  5.3](protocol.md#53-using-each-others-parts)). Tried on two Android phones; iPhones still to come.
- Calls ([5.8](protocol.md#58-calls)), files of any size ([5.7](protocol.md#57-files)), table games
  ([5.5](protocol.md#55-games)) and distance by sound ([5.6](protocol.md#56-distance-by-sound)).
- Unfinished features ship on master behind flags, and the browser report (`?test`) checks any browser from the live site.
- Unit tests and two-device browser tests run on every pull request; master deploys only if they pass.

## Next: "tightly motivated pair2peer"

Done when an iPhone and an Android phone pair with a single scan, reconnect after a reboot without
scanning, receive a signed 1 MB bundle, relay it to each other, and all of it works with the
router's internet connection unplugged.

1. **Hub peer.** A version in JavaScript is in [lab/super-hub](../lab/super-hub/README.md): a
   permanent code that survives a new address, found without a code, a [policy](design.md#connecting-and-getting-in) for who gets in, members who let
   others in by a number, guests, and it keeps the shared drawing. Still to do: *owners*, who can change the policy, throw someone out and see who has joined, all from
   their phone. Ownership comes from the owner
   card printed at setup or from another owner, never from the sticker. The hub's key is backed up, since the
   stickers depend on it. Then the hub hands out the app itself, for phones without internet, and passes on projects (7). Whether it's better rewritten
   in Go with Pion, with an ICE-lite listener, is open.
2. **The iPhone test.** A home-screen web app on iOS connecting to that hub. Everything else depends
   on the answer. Run the rediscovery phone page from `lab/rediscovery` there too.
3. **Finding the hub again.** Done with [nameplates](design.md#finding-a-hub-and-finding-it-again), in all three browser engines on imitated networks. To do: real phones and routers,
   above all Safari on an iPhone, which may have the one way or the other, and Firefox for Android. Where a network doesn't pass on multicast, the search of its /24 is what's left. Then the NFC
   sticker: the hub's link, written by the app in Chrome on Android.
4. **Local network permission.** Detect a pending or denied "local network" permission
   (`navigator.permissions.query({ name: 'local-network' })`) and explain it, before Chrome turns
   that prompt on for WebRTC; until then pairing would stall without an error.
5. **Persistent identity.** Done: the certificate and paired fingerprints are kept, and known devices
   [connect without a scan](protocol.md#14-meeting-again-no-scan) if one of them is Chrome, a hub too.
   That ends when Chrome stops pages choosing ICE credentials, except with a hub, so keep an eye on
   raw transports (RtcTransport). Mind certificate expiry and storage
   eviction. Borrow ZRTP's key continuity: record whether each peer's check code was compared, and
   if a remembered device comes back with a different fingerprint, warn and ask to compare the check
   code again, saying what probably happened (it was reset). "Forget this device" on phones; revoke
   on the hub. Show a readable device ID (Syncthing-style grouped base32) for comparing without a
   camera. Compute the check code from the live session's fingerprints, never a stored one (KDE
   Connect once showed a stale code after a peer's key changed). Each remembered device records the
   [security model](design.md#two-security-models) that admitted it (verified or printed, and who
   verified it), so apps can require a verified device for sensitive actions and an owner can
   verify a printed one later.
6. **iPhones recognising devices.** Meeting again with one scan needs derived credentials, used only in
   Chromium so far. The browser report (`?test`) on an iPhone decides. Check there too that Safari
   reports the new address when the phone changes networks
   ([lab](../lab/network-switch/switch.mjs)).
7. **`rpc` and `transfer`.** Request/response over the data channel with 64 KB chunks and flow
   control (`bufferedAmountLowThreshold`); bundles as signed manifests plus content-addressed blobs;
   resumable; a phone can serve what it has to another phone. First, behind a `transfer` flag: files
   and photos between two paired phones, PairDrop-style (pick or drop, the other side accepts,
   progress, save or share), each chunk checked against a SHA-256 in the offer. Bundles follow
   TUF-lite rules: a signed manifest with a version that only goes up, an expiry date and every
   file's hash; offline, show how old the signature is rather than refusing it. Bundles can also
   arrive as files (a USB stick, an SD card, AirDrop or Quick Share): the signature decides, not the
   path.
8. **Loader and bootstrap rungs.** The frozen loader page and the hub's setup page that picks a rung
   per device (see the ladder in [design.md](design.md)). A candidate Android rung: a small APK that
   serves the loader through WebViewAssetLoader, shareable phone to phone offline as Briar and
   F-Droid share theirs.
9. **One scan everywhere.** Works between all browser engines on a computer, through
   [doors](protocol.md#13-one-scan-between-strangers). To do: confirm it on real iPhones and in Firefox
   for Android; "Pairing with one scan" in the browser report (`?test`) checks both roles on one phone.
10. **Cross-browser verification.** Safari (iOS and macOS) and Firefox for: the base flow, the SHA-1
   and derived-credential tiers, and the rebuilt SDP template. The browser report (`?test`) covers
   most of it from the live site. Add a second browser to CI if a headless one can do WebRTC there.

## Later

- The `plan` API: `env.probe()` reports what this device and network allow, `plan.evaluate()` says
  what each rung would need, and the app decides.
- The parts of unattended devices (old phones as cameras and sensors): permission that lasts, and store-and-forward
  through the hub.
- `reach`: IPv6 pinholes, UPnP/NAT-PMP/PCP mappings, a relay that comes with the hub, and a hub that answers letters.
- Long-lived unattended peers that dial out to the hub and survive restarts.
- Camera-less pairing with the hub: a PAKE over a short typed code, inside the data channel; a
  printed short code also needs an attempt limit, since it doesn't change.
- Animated QR codes (fountain codes) for small payloads between devices that share no network.
- Watch: the Local Peer-to-Peer API, Isolated Web Apps beyond managed ChromeOS, and Wi-Fi Aware for
  a native shell.

## Housekeeping

- Choose a license (the repository has none yet, so all rights are reserved by default).
- Move CI from GitVersion 5 to 6 (needs a config rewrite; the current setup works).
- Delete the lab experiments that stop teaching anything once their tier ships or is ruled out.
