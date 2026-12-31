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

And in 3.14.0, after a report from a phone with mobile data on that reached nobody on two Wi-Fi networks:

| | 3.14.0 | now |
|---|---|---|
| mobile data on, and what comes from its address goes out over the Wi-Fi as well | connects at the second scan, 6.5 s | at the first, 0.6 s |
| the same phone calling itself, in the report | never | 0.6 s |
| Android keeps Chrome off the network, on one phone or both | blames the Wi-Fi after 20 s | asks before anyone scans |
| the Wi-Fi has no internet, so Android sends everything over mobile data | blames the Wi-Fi after 20 s | says to turn mobile data off after 10 s |

**Hotspots.** Android has browsers see only networks that lead to the internet. The one that a phone shares itself isn't one of them, so on that phone the
browser goes by mobile data. Imitated with an interface that Chrome ignores, December 2026:

| the phone that shares its hotspot | mobile data on | off |
|---|---|---|
| shows the code | one scan, 0.6 s | never. The app says that the browser sees no network |
| scans | one scan, 0.7 s | never, likewise |
| shows the code, and the other one opens it as a link | by itself, 0.6 s | |
| opens the link | two scans | |

Offline Protocol has seen the same on a real phone: a Samsung with Android 16 and Chrome 154, which couldn't be reached at its own hotspot.

Android 17's block is imitated with a firewall, which refuses packets the way it does. The browser counts
exactly the same as on a Wi-Fi that keeps phones apart: 241 checks sent, none answered, none heard. But it
also refuses to connect, at once, and that's how the app tells. In the scenarios called "Android 17 asks", someone taps
*Continue* and the firewall goes away, as if they had chosen *Allow*. After that:

| | connects |
|---|---|
| both phones blocked | with one scan, 0.2 s |
| the same with mobile data on, and strays | with one scan, 0.6 s |
| only the one that opened a link | by itself, 0.1 s after that |

How phones that have met before find each other again, without a scan
([protocol 1.4](../../docs/protocol.md#14-meeting-again-no-scan)). `AGAIN=20` closes the app on one of
them, waits, and opens it again, twenty times. `KILL=12` kills its browser instead, without a goodbye.
Counted from the code on its screen, Chrome 159, December 2026. The other phone has the app open all the time, and since 4.13 it
has told where it can be called:

| | connected | median | slowest | up to 4.12 |
|---|---|---|---|---|
| plain Wi-Fi | 10 of 10 | 0.03 s | 0.03 s | 0.5 to 1.1 s |
| mobile data on as well | 10 of 10 | 0.03 s | 0.03 s | 1.1 to 1.3 s |
| Wi-Fi that loses 20% | 10 of 10 | 1.3 s | 3.3 s | 1.8 s |
| killed and started again | 12 of 12 | 1.3 s | 1.4 s | 5 to 33 s |
| the same on a Wi-Fi that loses 20% | 8 of 8 | 1.4 s | 2.3 s | |

After a kill it takes the other phone's browser 5 s or more to notice that its link is dead. Up to 4.12 it turned away all calls until then, and half of the time the one that had been killed
had given up by that time. Now a call makes it ask whether the others still react ([protocol 1.4](../../docs/protocol.md#14-meeting-again-no-scan)).

`CAMERA=1` has each phone watch the other one's camera, which goes over a second connection
([protocol 5.3](../../docs/protocol.md#53-using-each-others-parts)). From *Allow* to the first picture, December 2026:

| | A watches B | B watches A |
|---|---|---|
| plain Wi-Fi | 0.2 s | 0.2 s |
| mobile data on as well, or strays | 0.3 s | 0.4 s |
| Wi-Fi that loses 20% | 1.2 s | 0.5 s |
| slow Wi-Fi, 1 Mbit/s | 0.2 s | 0.2 s |
| B came by a link and never allowed the camera, so its addresses are hidden | | 0.3 s |
| through a relay, once both have said to use it | 0.3 to 0.4 s | 0.3 s |

In the scenarios called "relay" there's a router with internet behind it, a mobile network, and a TURN server out there: the
one from [lab/relay](../relay/README.md), or coturn with `RELAY=coturn`. In each, one phone or both have it in their settings
([protocol 1.5](../../docs/protocol.md#15-through-a-relay-and-over-the-internet)). December 2026, the same with both servers:

| | scans | then they say |
|---|---|---|
| plain Wi-Fi, with a relay, or with one that doesn't answer | 1, direct, 0.2 to 0.7 s | |
| the Wi-Fi keeps them apart, and either of them has the relay, or both | 2 | the Wi-Fi keeps them apart |
| Android keeps Chrome off the network, on either of them | 2 | which one it is |
| one of them is on mobile data only | 2 | they aren't on the same network |

After the second scan it takes them 0.1 to 0.9 s to connect. The app stays closed then, as below, and opens by itself once the obstacle is gone.

In the scenarios called "online" and "link to" there is also what the app uses out there: a server that passes letters on
([lab/mail](../mail/README.md)), one that does as Google's STUN server, and one that does as the free relay. Nobody sets up or chooses
anything, and one scan or one link is all there is
([protocol 1.6](../../docs/protocol.md#16-by-mail-one-scan-or-one-link-on-any-network)). December 2026:

| | connected after one scan | both say what's in the way, after so much more | the app opens |
|---|---|---|---|
| plain Wi-Fi, or one where neither phone accepts unexpected calls | 0.3 to 0.4 s, directly | | at once |
| Wi-Fi that loses 20% | 0.4 to 3.9 s, directly | | at once |
| the Wi-Fi keeps them apart | 1.7 s, through the relay | 5.0 s | 3.3 s after it stops doing that |
| Android keeps Chrome off the network, on either of them or on both | 1.6 to 1.7 s, through the relay | 1.4 s | 0.1 s after someone has allowed it |
| one of them is on mobile data only, or on another Wi-Fi | 1.7 to 1.8 s, through the relay | 1.3 s | 0.1 to 1.8 s after it's on the same Wi-Fi |

Of the time that it takes through the relay, 1.2 s are for the direct way to show itself. In the last line the connection breaks when one of
them changes to the other one's Wi-Fi. They find each other again by themselves
([protocol 1.5](../../docs/protocol.md#15-through-a-relay-and-over-the-internet), *Losing each other on the way*). How soon the app opens is also a matter of luck: they
try again every few seconds, and right away when somebody comes back to the app.

With a link the other one is somewhere else, behind a router of its own, on a network that looks the same from inside. Loading the app is
included. `LATE=60000`: the one that sent it has closed the app before they open it, and opens it again so many milliseconds later.

| | connected after they open the link | when the app was closed, after it's opened again |
|---|---|---|
| in another home | 1.2 s, directly | 0.9 s |
| in another home, where the router uses a random port for every address | 1.2 s, through the relay | 0.9 s |
| on mobile data | 1.2 s, through the relay | 1.0 s |
| on the same Wi-Fi after all | 1.3 s, directly | |

`NONE=1` is as if there were no free relay. Then those that need it say that they can't reach each other. (Up to 4.7 one link had to go
there and one had to come back, and the routers forgot the way in meanwhile, after 30 to 120 seconds without traffic. So the app kept it
open, for as long as its page was.)

Chrome's local network rule is in Chrome 159 and 162 but off (December 2026). When it blocks a connection, the
connection doesn't fail: it sends nothing and stays as it is.
