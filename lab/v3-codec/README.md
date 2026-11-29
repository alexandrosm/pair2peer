# pair2peer v3 codec lab

Experiments and measurements behind [`src/codec/sdp-codec-v3.js`](../../src/codec/sdp-codec-v3.js)
(specified in [docs/protocol.md](../../docs/protocol.md)). The app uses the "v3 safe" tier below; the
other tiers are implemented in the codec but not wired into the app yet. The regression tests that
guard the codec live in `test/unit/`; this folder is for questions about browser behaviour.

```js
import { encodeSDP, decodeToSDP, withDerivedCreds, parseSDP } from '../../src/codec/sdp-codec-v3.js';

// sender
const bytes = encodeSDP(pc.localDescription.sdp, 'offer');      // Uint8Array -> binary QR
// receiver
await pc.setRemoteDescription({ type: 'offer', sdp: decodeToSDP(bytes) });
```

## Tiers (all verified connecting in Chrome 153)

| Tier | What it needs | Offer / answer (192.168 LAN host) | QR (EC level L) |
|---|---|---|---|
| v2 (before) | — | 72 / 72 B (85 B with srflx) | v4 (v5) |
| **v3 safe** | nothing, just the new codec | 58 / 58 B (63 B with srflx) | v4 |
| + one-sided candidates | `policy: 'lan'` on one side, `'none'` on the other; same network only | 58 / 54 B | v4 |
| + SHA-1 fingerprint | `RTCPeerConnection` created with a generated certificate; learn its SHA-1 once via `certDer()` loopback (see lab-tests.js); pass `sha1` | 46 / 42 B | v3 |
| + derived ICE creds | munge local SDP with `withDerivedCreds()` before `setLocalDescription`; pass `derived: true` | 38 / 33 B | v3 |
| + both | both of the above | 26 / 21 B | v2 |
| known-peer reconnect | persistent certificates + stored peer SHA-1s; one QR, one direction | ~6 B | v1 |

The SHA-1 and derived-creds tiers rely on browser behaviour (SHA-1 remote fingerprints,
`getRemoteCertificates()`, local ufrag/pwd munging) verified in Chrome only. Test Safari and
Firefox before shipping them.

## Running

From the repository root, after `npm install`:

```bash
npm run lab:sizes                    # payload sizes + QR versions for every tier (node)
npm run lab -- appPath               # the encode -> QR bytes -> decode -> connect path the app uses
npm run lab -- v3Tiers               # end-to-end connections in headless Chrome, every tier
npm run lab -- knownPeerReconnect
npm run lab -- oneSidedCandidates
npm run lab -- mdnsCandidates        # add --mdns to keep Chrome's local-IP hiding on
```

Every exported function in `lab-tests.js` can be run this way. Set `CHROME_PATH` if Chrome isn't
at `/usr/bin/google-chrome`. Sizes printed in a sandbox can be a few bytes larger than the table
above when its address is outside 192.168/16, 10/8 and 172.16/12.

The v2 (ASN.1 UPER) codec these numbers are compared with was removed after v3 shipped; it also
corrupted `.local` (mDNS) candidates, which v3 encodes intact. The v2 codec and the script that
reproduced that bug are still in git history, for example at commit `d3465e6`.

## Answer over the network instead of a second QR (Chrome 153 results)

| Experiment | Result |
|---|---|
| `networkAnswer` — scanner puts its fingerprint in its ICE ufrag; QR shower reads it from `getStats()` | Doesn't work: the prflx remote candidate shows up, but `usernameFragment` (and the address) are hidden |
| `probeCertFromFailure` — handshake with a placeholder fingerprint, then `getRemoteCertificates()` | Returns nothing after the verification failure |
| `probeCertViaStats` — certificate entries in `getStats()` after the failure | Only the local certificate is listed |
| `networkAnswerStranger` — peer without the QR's ICE password | Never appears at all: only someone who saw the QR can even reach the QR shower |
| `knownPeerReconnect` (above) | Works: no return path needed once fingerprints are known |
