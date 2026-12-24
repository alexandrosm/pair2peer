# Two phones on a real network

Browser tests on one computer can't fail the way a home network does. Here each phone is a Chrome
in a Linux network namespace of its own, joined by a bridge that plays the Wi-Fi, and the people
holding them take a few seconds between scans.

    npm run build && sudo node lab/network/phones.mjs [part of a scenario's name…]

`SWAP=20000` sets the milliseconds between scans, `SCANS=6` when to give up, `V=1` shows both logs,
`DIST=…` tests another build. Needs iproute2, iptables and Chrome.

What it found in 3.12.0, after a report of two phones that kept asking to be scanned in turn:

| | 3.12.0 | now |
|---|---|---|
| neither phone accepts unexpected calls, 8 s swap | connects | connects |
| the same, 17 s or 25 s swap | loops for ever | connects at the second scan |
| the Wi-Fi keeps phones apart | loops for ever | says so |
| different networks | loops for ever | says so |
| Chrome's local network rule applied to WebRTC, not granted | loops for ever | says so |

That last rule is in Chrome 159 and 162 but off (December 2026). When it blocks a connection, the
connection doesn't fail: it sends nothing and stays as it is.
