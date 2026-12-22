# Knock lab: replying without a second scan

A page can see the port each connectivity check to its offer comes from before it has scanned
anything. These scripts use that to send the reply itself. Each needs root (it makes two network
namespaces), Chrome, and `npm run build` first. Scans are simulated, and nothing here has run on
real phones or in Safari yet.

| Script | Code | Sockets | Works once Chrome refuses changed credentials |
| --- | --- | --- | --- |
| `app.mjs`: the app with `?flags=knock` ([protocol 1.3](../../docs/protocol.md#13-experiment-one-scan-between-strangers)) | 58–61 bytes | 188, or 356 once Chrome refuses changed credentials; on the scanning side | **yes** |
| `knock.mjs`: the first version, one way | 37 bytes or more | 292, on the scanning side | no |
| `tiny.mjs`: the shortest code, knocking both ways and searching the /24 for the address | 18 bytes | about 310 on each side | no |
| `mesh.mjs`: the same code; which *listening* port is knocked on carries bits too | 18 bytes | 60–90 on each side | no |

Time from the scan to a connection, median, Chrome 153, December 2026:

| | Clean | 5% of packets lost | Same, processors 6× slower |
| --- | --- | --- | --- |
| `app.mjs --today`, whole app, sockets opened beforehand | 0.23 s (8/8) | 0.36 s (8/8) | 1.5 s (4/4) |
| `app.mjs`, the same once changed credentials are refused | 0.41 s (8/8) | 0.48 s (8/8) | 2.0 s (4/4) |
| the same in 3.6.0 | 1.2 s (10/10) | 1.2 s (10/10) | 7.7 s (5/5) |
| `mesh.mjs --shapes 13x2` | 0.8 s (14/14) | 2.1 s (14/14) | 7.6 s (5/5) |

What we learned:

- **Subsets beat timing.** Which ports knock survives lost packets, because browsers repeat checks.
  Encoding in *when* they knock did not.
- **One bit per socket is the limit**, so the message is what to shorten: leave out whatever both
  sides can work out from the code.
- **The time was in the page, not the network.** Adding addresses one at a time made Chrome rebuild a
  large description 170 times; full audio sections and a slow equation solver did the rest.
- **Knockers must stay quiet.** One that starts its own DTLS handshake is taken for the real one.
- **Changing credentials is on its way out.** `--force-fieldtrials=WebRTC-NoSdpMangleUfrag/Enabled/`
  shows it today: only the app's version, which just reads them, survives.
- **The certificate can't be learnt from a failed handshake**: Chrome doesn't list it, so its
  fingerprint has to be knocked too. SHA-1 keeps that short; the HMAC proof is what security rests on.
