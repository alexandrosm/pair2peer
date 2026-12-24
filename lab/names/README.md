# Rolling names

One scan from Chrome to Firefox, offline, for when Chrome stops pages choosing their ICE credentials.

Firefox lists only callers whose ufrag it expects, one per port. Chrome's will be random, 24 bits. But
a page may ask for new ones as often as it likes, and Firefox answers strangers who have the code's
password. So:

1. Firefox opens hundreds of doors and expects at each the ufrag that spells its port.
2. While the person aims, Chrome rolls ufrags and keeps those that spell a port (1 in 512). The first
   two become big sets of sockets.
3. After the scan a stranger per kept ufrag calls that port, every 62 ms. An answer means a match.
4. Under the matching ufrag, Chrome knocks the ufrags of the big sets: 30 bits and a check.
5. The big sets knock the reply itself at two ports in the code, and Firefox connects.

`fast.mjs` does all of it up to an open data channel. The script passes on what was heard in full, so
the coding, that of `src/pairing/knock.js`, isn't part of it yet. 600 doors, both browsers sharing one
computer with 2 cores:

| From scan to open channel | median | under 1 s | under 3 s | under 5 s | connected |
|---|---|---|---|---|---|
| 5 s of aiming | 2.2 s | 6 of 20 | 12 | 15 | 19 |
| none (a link) | 3.9 s | 0 of 20 | 8 | 15 | 18 |

The second row leaves out opening the big sets, which has to happen first. Given a match, the rest
takes 0.7 s. Not measured on phones.

What made it quick:

- **Doors that talk to no one.** A door kept open by a companion costs checks, and Firefox limits
  those. Without one it hears for 5 s, costs 1.5 ms and is replaced. Each new door is a new chance for
  every ufrag kept so far. Data channels take one socket, audio sections two.
- **Name first, then knock.** Firefox lists 166 calls in 48 ms if it knew the ufrag when they came,
  and after up to 2 s if it learnt it later. The outliers above are knocks that came too early.
- **Smaller connections.** Chrome opens 336 sockets in 0.5 s as 7 connections and in 2.4 s as one.

Costs: Firefox uses about a third to two thirds of a core here for as long as it shows its code, and
the code grows by two ports. `rate.mjs`: 6,000 to 12,000 ufrags a second, however they are made.
