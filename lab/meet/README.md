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

- **One connection for each waiting port.** Audio sections of a shared connection are cheaper, but only
  the first could go on to a data channel. Bundling another one onto it crashed Chrome.
- **The caller should answer, not offer.** When both sides have made an offer, both want to lead. A random
  draw decides, and when Firefox loses it, that hit is lost: one call in seven found nobody in 10 s.
- **Make them all first, then let them call.** A new connection waits for whatever the others are doing.
  Making and calling in turn took 6 s of a slow phone's time, one after the other 1.3 s.
- **Safari's engine up to 26 must not call.** Once a few dozen connections are opened after the one behind
  its code, that one hears nothing any more, and nobody could scan it. The current engine is fine.
- **Firefox needs fresh connections.** It limits its checks to 16 kB a second, and after 3 s most of
  them are repeats. So there each wave replaces the last.
- **Chrome counts closed connections.** From the 500th on it makes no more until the memory is tidied up,
  which can take minutes. Dropping a buffer of 64 MB makes it do that at once. (That did it until Chrome 159. In 162
  it takes 128 MB, and with less than that two devices needed 13 seconds to get back to each other after a goodbye.)
- **Pages can be frozen instead of closed**, connections and all, and then the other side notices nothing.
  So leaving a page says goodbye even if the browser might bring it back.

How well it works in the app, with a network between them, is in [lab/network](../network/README.md).
