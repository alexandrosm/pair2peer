# Rolling names

One scan from Chrome to Firefox, offline, for when Chrome stops pages choosing their ICE credentials. How it
works is in [the protocol](../../docs/protocol.md), under "Rolling names"; the code is
[`src/pairing/names.js`](../../src/pairing/names.js). In the app it's an experiment, off by default: turn on *Chrome's
coming change* on both sides, or open both with `?flags=names`. Then today's Chrome behaves like the coming one.

`app.mjs` runs the app itself, Chrome with its announced change on and Firefox, on one computer with 2 cores.
From the scan to connected on both sides:

| | connected | median | under 1 s | under 3 s | slowest |
|---|---|---|---|---|---|
| 5 s of aiming | 20 of 20 | 0.6 s | 19 | 20 | 1.6 s |
| the same, with mobile data on | 30 of 30 | 1.0 s | 20 | 27 | 9.8 s |
| the same, and 20% of packets get lost | 16 of 16 | 2.0 s | 3 | 14 | 5.0 s |
| 2 s of aiming | 20 of 20 | 1.2 s | 8 | 16 | 11.8 s |
| none: the camera app opened the link | 20 of 20 | 4.5 s | 0 | 5 | 10.0 s |

The less time there is to roll names before the scan, the more it's luck when one opens a door. The reply is on
the screen all the while, for the other phone to scan.

Not measured on phones. `--share 0.5` gives each browser half a core, as on a slow one.

What it took, compared with the first version in the lab (median 2.2 s, 19 of 20):

- **Chrome follows.** `leads.mjs`: 40 sockets call, and half a second later Firefox learns whom to expect. If Chrome's connection first
  answered an offer, one that the page made up, Firefox tells of all callers after 2 to 11 ms. If it made
  the first offer itself, that takes 2.4 s in up to half of the runs: both sides lead then, and Firefox turns calls away
  until they've settled it.
- **Firefox starts the encryption.** A handshake that comes before Firefox has the reply is lost, and Chrome repeats it
  after 50, 150, 350, 750 and 1,550 ms.
- **The reply is on its way from the start.** Its 188 sockets knock at the desk while others are still looking for a door,
  so that only the name is left to say.
- **Doors for one socket each.** An audio section takes two, for sound and its statistics, until someone has agreed
  that one is enough. Both answered, but the name spells the port of one, so every other door found was useless. Now they first
  answer an offer that says so, and then make their own.
- **Doors in groups of 25.** 600 connections with a door each took 71% of a core; 300 doors in groups take 21%.
- **Rolling costs nothing but time.** An answer that isn't applied takes no sockets. `rate.mjs`: 6,000 to 12,000 names a
  second, however they are made.

`doors.mjs`: a door that talks to no one hears for 5 s and costs 1.5 ms.
