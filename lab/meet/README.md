# Meeting lab: two devices that know each other, and no scan

Can a page find another one on the same network when it knows everything about it except the port? The
app does it that way since 3.14 ([protocol 1.4](../../docs/protocol.md#14-meeting-again-no-scan)). These
scripts are the experiments before it. They need the browsers of `test/browsers`.

**Who can wait, and who can call** (`node lab/meet/browsers.mjs`): a hundred offers nobody has answered, and
2,048 random ports called. December 2026, on one computer:

| waits ↓ calls → | Chrome | Firefox | Safari's engine |
|---|---|---|---|
| **Chrome** | found after 0.7 s | 1.3 s | 0.5 s |
| **Firefox** | it answers, but its page isn't told | same | same |
| **Safari's engine** | no answer | no answer | no answer |

**How many ports a second** (`node lab/meet/rate.mjs chrome 32 64`), counted by a socket on each of them:

| 32 connections, 64 ports each | 1st second | 2nd | 3rd | 4th | after that |
|---|---|---|---|---|---|
| Chrome | 513 | 511 | 512 | 511 | all tried |
| Safari's engine | 545 | 543 | 478 | 457 | all tried |
| Firefox: new ports | 287 | 97 | 95 | 47 | 62 more in 6 s |
| Firefox: all checks | 351 | 175 | 155 | 198 | |

What we learned:

- **Many ports in one connection.** At first we had one for each port, because only the first of several audio sections
  could go on to a data channel, and bundling another one with it crashed Chrome. That was the wrong way to go about it. It works
  if the answer, which the page writes itself, bundles the section that has been called with that of the data channel, and rejects all others; and if
  the caller does the same with a second offer. (900 connections in a row in Chrome 125, 159 and 162, each from one random port to another, and not one failed.) Safari's engine
  can call that way, too. Firefox can't.
- **The caller should answer, not offer.** When both sides have made an offer, both want to lead. A random
  draw decides, and when Firefox loses it, that hit is lost: one call in seven found nobody in 10 s.
- **Make them all first, then let them call.** A new connection waits for whatever the others are doing.
  Making and calling in turn took 6 s of a slow phone's time, one after the other 1.3 s. (That was with 64 ports to try from
  each connection. With 12 from each section, making one and having it call at once is just as good, and it finds somebody sooner.)
- **Safari's engine up to 26 must not call.** Once a few dozen connections are opened after the one behind
  its code, that one hears nothing any more, and nobody could scan it. The current engine is fine.
- **Firefox needs fresh connections.** It limits its checks to 16 kB a second, and after 3 s most of
  them are repeats. So there each wave replaces the last.
- **Chrome counts closed connections.** From the 500th on it makes no more until the memory is tidied up,
  which can take minutes. Dropping a buffer of 64 MB makes it do that at once. (That did it until Chrome 159. In 162
  it takes 128 MB, and with less than that two devices needed 13 seconds to get back to each other after a goodbye.)
- **Pages can be frozen instead of closed**, connections and all, and then the other side notices nothing.
  So leaving a page says goodbye even if the browser might bring it back.
- **One port calls one port.** If two connections of the other device answer the same port of ours, the encryption gets mixed up
  between them, and neither gets through. The same goes for two ports of ours that call the same one.
  Random ports hardly ever do that, but ten ports that the other device had told us did it every other time, all from
  one connection. It also went on calling the other nine when it was connected.

**What a port costs** (`node lab/meet/ports.mjs 6`), with a processor six times slower, in Chrome 159:

| 100 ports that wait | open after | page busy for | | 64 ports that call, 12 to try each | at it after | page busy for |
|---|---|---|---|---|---|---|
| 1 in a connection | 1.12 s | 0.96 s | | 1 in a connection | 0.93 s | 0.83 s |
| 5 in a connection | 0.89 s | 0.87 s | | 4 in a connection | 0.81 s | 0.75 s |
| 10 in a connection | 0.89 s | 0.89 s | | 8 in a connection | 0.65 s | 0.67 s |
| 20 in a connection | 0.82 s | 0.88 s | | 16 in a connection | 0.56 s | 0.66 s |
| 50 in a connection | 0.76 s | 1.00 s | | 64 in a connection | 0.35 s | 1.53 s |

So it hardly matters for the time, but a lot for the number of connections. For every port that it opens Chrome writes the description of the
whole connection anew, so more than a few dozen in one make it slower again. The app has 10 in those that wait, and 8 in those that call.

**Which mix is best** (`node lab/meet/mix.mjs 6`) is a simulation with these costs. Mostly the other device has been open for a while, and then it's best to call and do
nothing else. If both are opened at the same moment, somebody also has to wait. Four connections that call, and then taking turns, is close to the best in both cases.

How well it works in the app, with a network between them, is in [lab/network](../network/README.md).
