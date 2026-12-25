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

And how phones that have met before find each other again, without a scan
([protocol 1.4](../../docs/protocol.md#14-meeting-again-no-scan)). `AGAIN=20` closes the app on one of
them, waits, and opens it again, twenty times. `KILL=12` kills its browser instead, without a goodbye.
Counted from the code on its screen, Chrome 159, December 2026:

| | connected | median | slowest |
|---|---|---|---|
| plain Wi-Fi | 20 of 20 | 1.1 s | 1.9 s |
| mobile data on as well | 20 of 20 | 1.1 s | 2.6 s |
| Wi-Fi that loses 20% | 20 of 20 | 1.8 s | 6.1 s |
| killed and started again | 12 of 12 | 4.9 s | 5.7 s |

After a kill it takes the other phone about 5 s to notice that its link is dead. Then it calls.

Chrome's local network rule is in Chrome 159 and 162 but off (December 2026). When it blocks a connection, the
connection doesn't fail: it sends nothing and stays as it is.
