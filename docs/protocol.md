# pair2peer protocol

This document specifies what two pair2peer devices exchange: the pairing flow, the binary code
carried by each QR code (format v3, and since 4.10 a denser one for the code on screen, 2.7), how the receiver turns it back into an SDP, and the messages
the app sends once connected. The reference implementation is
[`src/codec/sdp-codec-v3.js`](../src/codec/sdp-codec-v3.js), [`src/codec/compact.js`](../src/codec/compact.js) and
[`src/pairing/session.js`](../src/pairing/session.js).

## 1. Pairing flow

One phone shows a code; whoever scans it shows a reply; the first phone gets that over the network
(1.3), or by mail if there is no direct way (1.6), or else scans it. So one scan is enough on any network, or a link instead of
it. It takes a second one only where neither gets through. There is no "host" or "guest" button. Phones that have met before
often need no scan (1.4).

1. Every unpaired device keeps one **offer** connection open: an `RTCPeerConnection` with no ICE
   servers and a data channel. It waits up to 2.5 s for its own addresses and shows the encoded offer as a QR code. (With the
   internet switched off in Settings and a relay entered, the relay's address is added when it comes, see 1.5.) All
   of a device's connections use the same ECDSA P-256 certificate, so its DTLS fingerprint is always the same.
2. A device that scans an offer answers it on a **second** connection and shows the encoded reply.
   Its own offer connection stays open behind it.
3. A device that scans a reply sets it as the remote description of its offer connection. ICE, the
   DTLS handshake (which checks each side's certificate against the fingerprint in the code) and
   SCTP follow, and the data channel opens on both sides.

```mermaid
sequenceDiagram
    participant A as First phone
    participant B as Second phone
    Note over A: shows its offer
    B->>B: scans the offer, answers it
    Note over B: shows its reply
    B-->>A: ICE checks: A sees that someone has scanned its code
    A->>A: scans the reply
    A-->>B: ICE, DTLS (fingerprints from the codes), SCTP
    Note over A,B: data channel open
```

**Both scan at once.** Then both show a reply, both may scan it, and a connection can form each way.
Both devices prefer the one whose offer came from the larger fingerprint (compared as byte strings, as the two codes say them: that's what
both have read).
A device whose other connection opens first waits 350 ms for the preferred one before using it.

**Replies name their offer.** A reply carries the first candidate port of the offer it answers. A
device ignores replies to an offer it no longer has, such as one still on the other screen after a
reload. Replies from 3.4 and earlier don't carry it and are always tried.

Other rules:

- A code with one of the device's own fingerprints is ignored, and the same code scanned twice counts
  once.
- A second, different reply to the same offer means the other device started over (or a third one
  joined in). A connection takes one answer, so the device puts up a fresh offer.
- If the offer connection fails after a reply was applied, or has no path 10 s after both scans (a
  browser that blocks the local network never reports a failure), or the path works but the channel
  doesn't open within 10 s, the device puts up a fresh offer. If both codes were scanned, the app
  also says why: see `src/net/trouble.js`.
- A browser gives up on a reply after about 15 s, less than people take to swap phones. The device
  then replies again to the same offer and keeps that on screen, for up to 3 minutes. Up to 3.12 it
  went back to its own offer, so the roles flipped and two slow people never finished. After those
  3 minutes its own offer, which is still good, comes back.
- If the device changes networks, the offer on screen is redrawn with the new address. Connection
  and credentials stay the same, so the earlier code still works.
- The code says when it was made (2.7), and one on a screen is redrawn every five minutes to say so again. So whoever scans one that is a quarter of
  an hour old or more has a picture of a screen in front of them, probably, sent by someone or taken earlier. The app tries it all the same. If nobody
  has reacted after 3 s, it says how old the code is, and shows its own again. Before 4.10 it asked for a second scan then, which can't work. (Where it
  can't knock, it goes on showing its reply: nobody would have reacted yet, and it may be the other device's clock that is wrong.)
- After the channel has opened, a failure or a close ends the session and pairing starts again.

**Noticing a scan.** The second device's checks reach the offer connection before it has a remote
description. Chrome lists the sender as a remote candidate in `getStats()`, so the first device can
say "your turn". A browser that doesn't show it only loses the hint.

### 1.1 Opening a code as a link

An offer is shown as a link: the app's address, `#`, and the code's bytes as decimal digits.

- The bytes are read as one big-endian number and padded with zeros to `ceil(8n · log10 2)` digits
  for `n` bytes. Each length belongs to one byte count, so leading zeros survive; a digit count or
  a value that fits no byte count is rejected.
- An `r` before the digits says that it takes 4.7 or later: the code names a relay at an IPv6 address (1.5), which made earlier
  versions fail. To them such a link says nothing. So a phone with one of those stored shows its own code, updates itself
  within seconds, and the new version finds the link still there. Likewise a `k`, from 4.10 on: then the code has the format in 2.7, less its first two
  bytes, which say no more than that. And `#i` and the bytes in base64url, from 4.8 on: that's an
  invitation (1.6), a link to send to someone rather than to show.
- The scheme and host are in capitals. QR codes store capitals and digits compactly, so a link
  costs one QR version (four modules a side) more than the bare bytes. Replies are only read by the
  app and stay as bytes.
- Scanners accept both. 3.3 and earlier read only bytes and reject links until they update.

The page answers the offer in the link, exactly as if it had scanned it. So the second phone needs
no camera permission and no secure context. Since 4.10 one scan is enough there, too (1.3): browsers keep `crypto.subtle` from pages over plain http, such as
those that a hub on this network hands out, so the app brings hashes of its own for them (`src/codec/hash.js`). Only letters (1.6) still need https.

### 1.2 Remembered devices: one scan in total

Since 3.8 this matters only where 1.3 can't be used, as in some browsers: a device you
already know still connects with one scan. Often it needs none (1.4).

Devices keep their certificate in IndexedDB. `hello` says so (`keeps: true`), and each then stores
the other's fingerprint, up to 12 of them.

A reply with derived credentials (2.2) says nothing its fingerprint doesn't, apart from addresses,
which the first device doesn't need because the second one connects to it. So a device that
remembers the fingerprint can write the reply itself. When it notices a scan, it sets the reply of
each remembered device in turn as a provisional answer (`pranswer`), 150 ms each, up to three times
over. With the right one ICE connects and DTLS verifies the certificate; a wrong one does nothing.
If nobody matches, it waits for a scanned reply as usual.

The second device needs no part in this beyond using derived credentials, which today means a
Chromium browser, and a code that is good at home only (1.5). It doesn't matter whether it remembers the first. Measured in Chrome on one
machine: 40 to 60 ms for the most recent device, about 2 s for the last of 12, plus up to 250 ms to
notice the scan.

### 1.3 One scan between strangers

The default since 3.8. The device that scans shows its reply as always, and also
*knocks*: it sends the same reply over the network, before the other side can be connected to.

A device that shows an offer also opens three *doors*: connections of their own, with the same ICE
credentials as the offer, whose ports are in the code too. A page can see the port of whoever sends
connectivity checks to a door, through `getStats()`; the address is hidden. So:

1. After scanning, the device writes its reply as a message. *Short*, 22 bytes: SHA-1 of its
   certificate (20) and a check (2), the start of SHA-256(the rest), or the same with every bit flipped (see *Who starts the
   encryption* in 1.5). *Long*, 43 bytes: the same with
   its ICE ufrag (3) and password (18) in front. Short is for browsers that let a page choose its
   ICE credentials: they are then the first 21 bytes of HMAC-SHA-256(`pair2peer reply`), keyed with
   the ICE password from the code, which both sides can work out.
2. A socket calls one of the doors or none, so it can say two bits. A device whose camera is on
   therefore opens one for every two bits in advance (idle, they cost next to nothing), and 12 to
   spare: 100 for a short message, 188 for a long one. In Chrome ten of them share a connection
   ([`src/pairing/ports.js`](../src/pairing/ports.js)): a data channel, and nine audio sections that
   never send anything. Each has a port of its own for as long as nobody has agreed to bundle them. In
   other browsers each is a connection. They stay open from one code to the next, and only
   connections that have been used are replaced, because they have a second job meanwhile (1.4).
3. The message is cut into two halves, the first longer by a byte if need be. Each port stands for
   the first 43 bytes of SHA-256(port, 0) ‖ SHA-256(port, 1), cut to the length of a half. For each
   half it picks the sockets whose values XOR to it. A socket picked for the first half only calls
   door 1, for the second only door 2, for both door 3. Lost checks are repeated by the browser.
   With sockets to spare many choices say the same, and `src/pairing/calls.js` looks for one with few
   calls: about 50 for a short message, where the first one found takes 66. The other side needs to
   know nothing about it.
4. The device showing the offer XORs the values of the ports seen at doors 1 and 3, and at 2 and 3.
   Once the check of either kind of message fits, it has the reply, and applies it as a provisional
   answer. With mobile data on, a socket has a port on each network, and Android may send what comes from
   either over the Wi-Fi, so twice as many call as should. A check carries a priority that depends on
   the network it comes from, and `getStats()` shows it. So callers of each priority are also XORed by
   themselves. The scanner makes sure that all its sockets count the port on the same network.
5. The knocker's first message is `{"type":"knock-proof","mac":…,"cert":…}`: HMAC-SHA-256 over
   `pair2peer knock`, the offer's fingerprint as the code says it, and the SHA-256 of the replying side's certificate, keyed with the ICE password
   from the code. The offer's side doesn't treat
   the connection as open until it has it. It is sent twice, 0.4 s apart, because Chrome sometimes
   loses the first message on a new channel; receivers ignore a proof they don't need. Without this, anyone on the network
   could repeat checks they overheard from ports of their own choosing. For the same reason the password of such an
   offer is always a new random one: the browser's own, or one that follows from the random number in the code (2.7). It never follows from
   the fingerprint, which is no secret and always the same.
6. Whoever showed the code sends its certificate, too, `{"type":"knock-proof","cert":…}`, if the code says no more than its SHA-1. See 2.7.

If nothing usable arrives within 2 seconds, the second scan is still there and works the same. If both
scan at once, only the one with the larger fingerprint listens. Knocking goes to IPv4 host addresses only. It is
skipped when the code has none, and where the offer itself listens but can also be reached from outside, since checks
could then come from unexpected ports.

A long message only reads the browser's credentials, so knocking also works with Chrome's announced
ban on changing them (field trial `WebRTC-NoSdpMangleUfrag`); devices switch to it by themselves. Under that ban a code has to say the whole password and
takes a picture one size larger (2.7), and remembered devices (1.2) need the second scan again, unless they knock. Measurements are in
[lab/knock](../lab/knock/README.md).

**What it means for security.** The one who scans knows whom it is talking to: the fingerprint is in
the code. The one showing the code knows only that the other side has read it, so anyone who can see
the screen, or a photo of it, and is on the network can get in, until someone else does. Each code
is good for one device. Comparing the check code settles any doubt. Whether having read the code is enough to get in is a question of its own, and up to the policy
([design](design.md#connecting-and-getting-in)): with *Check new devices* on, a photo of a code gets nobody in, because whoever comes has to show
a number as well (5.2). (From 3.8 to 4.10 there was *Both phones must scan* instead, which kept devices from knocking.)

**Doors.** In the code a door is another host candidate with the address of an earlier one: the first
time an address comes up is the offer, the second door 1, and so on. That costs 37 bits each on
192.168 networks, and 16 bits in the denser format (2.7). The scanner connects to the offer, which is untouched
by all this. A code has three doors, one or none, so that both sides know how to read it:

- *One*, in Safari's engine up to 26, which stopped hearing with three, or if the browser couldn't
  open three. Then a socket says one bit, calling or not, and the
  message takes 188 or 356 of them. Codes from 3.11 are like that. (Scanners with 3.11 call all three
  doors of a newer code with the whole message. Browsers mostly stop at the first that answers, so
  the first is also read on its own.)
- *None*, in Chrome once pages can't choose credentials, because a door needs the offer's. Chrome
  lists callers at an unanswered offer too, so there the scanner knocks at the offer, again one bit
  each, and counts the port of the reply connection itself.

Calling several doors from one socket doesn't work: once one answers, browsers mostly leave the others
alone. Seven doors would take 63 sockets, but the code would grow by more than that saves. See
[lab/doors](../lab/doors/README.md).

- The door answers a companion connection on the same page. Without one, Firefox gives up after 5
  seconds. Both think the other starts the encryption, so nothing more happens between them. Chrome
  needs none. There the three doors are sections of one connection, which has answered an offer that
  the page wrote itself.
- The door must be the side that answers. Those who knock have made an offer, so they lead (ICE
  controlling). If the door did too, a random draw would decide, and when Firefox loses it a whole
  connection goes quiet after its first knock. An offer without a door does contest it, so Firefox
  knocks with one socket per connection.
- Firefox hears only callers whose ICE ufrag it expects. Sockets that knock therefore all go by
  `knck`. Under Chrome's ban on changing credentials Chrome can't, so scanning a Firefox code with
  Chrome will then take the second scan again, which the screen asks for right away. All other pairs
  keep one, including Firefox scanning Chrome. Firefox answers callers it doesn't expect, but no
  statistic or event tells the page. *Rolling names*, below, are a way around that. A hub still makes it one step.
- Checks that reach a Firefox offer before the reply does slow it down for seconds, so the scanner
  connects 0.3 s after knocking. It takes a code for Firefox's by the form of its credentials, or in the denser format by a bit that says so.
- Firefox doesn't tell a page the SHA-1 of its own certificate. The page connects to itself and reads
  it from the other end.

3.8 and 3.9 knocked from every browser without doors, and pairing with iPhones broke. Two reasons, both
measured in Safari's engine on Linux. It takes 3 s to say it has all its addresses; 0.3 s without a new
one is enough now. And up to version 26, connections go quiet once a dozen or two sockets are opened
after them. So there a phone that shows its code opens none, and one that scans opens them first and
the connection it replies with last, which costs it about 0.5 s.

Older browsers, tested with `npm run test:versions`:

| | Shows the code | Scans it |
|---|---|---|
| Chrome 125 to 162 | one scan | one scan |
| Safari's engine, current | one scan | one scan |
| Safari's engine 18.0 to 26.0, on Linux | one scan | two: most knocks aren't sent |
| Firefox, current | one scan | one scan |
| Firefox 128 to 146 | one scan | two: it shows pages no certificate, so it can't tell its SHA-1 |

Those Firefoxes also have no provisional answers, so there a knocked reply is final at once, and can't
see who connected. So the knocker's proof carries its certificate too. It counts if it has the SHA-1
that the browser checked during the handshake; the SHA-256 is then worked out from it.

Measured on one computer (`npm run test:browsers`): one scan for every pair of current Chrome, Firefox
and WebKit, 0.1 to 1.2 s. Not yet measured on phones. The knocks go out before the reply is drawn: on
a slow phone, drawing takes longer than sending.

Lost knocks need no error correction. On a Wi-Fi that loses 20% of all packets, all of them had
arrived within 0.3 s, because browsers repeat their checks; what takes time there is the encryption
handshake (`lab/network`).

**Rolling names.** One scan to Firefox from a Chrome that can't choose its credentials
([`src/pairing/names.js`](../src/pairing/names.js)). There is no such Chrome yet, and it costs Firefox some battery while its
code is on screen. So it turns itself on: in Chrome when it finds that it can't choose any more, and in Firefox once it has
met a Chrome that says so (`rolls: true` in its `hello`). Only that first time takes a second scan. `?flags=names` on both
tries it today. Chrome's ufrags
are then 24 random bits. But a page may have as many made as it likes, and Firefox answers anyone who has
the code's password, expected or not. So:

1. Firefox opens three more connections, the *desk*, with the credentials in the code. Their ports come
   after those of the doors in the code. They don't expect anyone yet.
2. It also keeps some 300 more sockets open and expects at each the ufrag that *spells its port*: the port
   minus 32768 as 24 bits, in base64, so `AAAA` is 32768 and `AH//` is 65535. One ufrag in 512 spells a
   port. Firefox closes these sockets after 5 seconds, so it keeps opening new ones.
3. While the person aims, Chrome rolls ufrags and keeps up to 300 that spell a port. `createAnswer()` to
   an offer with eight audio sections makes eight at once, and as long as the answer isn't applied it takes no
   sockets. The first good one gets 188 sockets, the *set*.
4. After the scan the set knocks the long message at the desk, as above. The sockets that have nothing to say
   call the ports that the other ufrags spell. When one gets an answer, that port is open.
5. Under the ufrag that is expected there, 40 sockets knock a 4-byte word at it: the port that the ufrag of the
   set spells, and the first 2 bytes of its SHA-256.
6. Now Firefox expects the set at the desk. It has kept the calls from before, so the page hears the reply
   within milliseconds.

Two things that would cost seconds otherwise:

- *Who leads.* In ICE the side with the first offer does. Firefox has to make one, since it must know its
  ports before it can say whom it expects. If Chrome makes one as well, Firefox turns its calls away every
  other time and hears them 2 seconds later. So Chrome's connections first answer an offer from nobody.
- *Who starts the encryption.* The side that scans, normally. But a handshake that arrives before the reply
  does is repeated after 50, 150, 350, 750 and 1,550 ms. That is why a scanner otherwise doesn't call a Firefox
  offer for 0.3 s. A reply that names the first port of the desk as its offer (see *offer id* in 2) comes from someone who has been
  there, and leaves the start to Firefox (`a=setup:passive`).

If it doesn't get through, the second scan works as always. The code gets three more ports, 6 bytes, and takes a picture one size larger. Measured with both browsers on one computer with 2 cores: see [lab/names](../lab/names/README.md). Not yet
measured on phones. Chrome's new rule leaves *meeting again* (1.4) without a way to work; this doesn't change that.

**Face to face doesn't need any of this.** With both front cameras on, two phones held screen to
screen scan each other: the second scan happens by itself, in every browser, and whichever way gets
through first wins. The rear camera is the default, since that is easier to aim. Safari's engine up
to 26 skips knocking when its front camera is on, because opening the sockets stalled it for some 10 s.

**Whispering to a hub.** With a hub it takes one scan by other means. Its code is an ordinary offer with a fixed port, password and certificate,
and the ICE ufrag `hub1`. Browsers' are random, so that tells it apart. The phone names the hub's port
as a TURN server, and the browser sends it the username the page chose: `p2p1.` and, in base64url, the
reply's ufrag and password (each with its length), the SHA-256 of its certificate, the ports it will
connect from, and an HMAC-SHA-256 over `pair2peer whisper`, the hub's fingerprint and all that, keyed
with the password from the code. The hub answers 403, which ends the TURN side. One request, any
browser, no changed credentials; and DTLS checks the certificate as usual, so no proof is needed later.
The password also tells the hub which of its codes the phone goes by: the one that is printed on it, or its card, which anyone can have (1.8).

### 1.4 Meeting again: no scan

Since 3.14, two devices that have paired connect by themselves when both have the app open where they
met. (Not without *Remember devices I pair with*.) A
fingerprint is all it takes to recognise the other one, and both have that. What they lack is where the
other one is now. At home its address rarely changes, but its port is new every time.

So one waits and the other calls ([`src/pairing/meet.js`](../src/pairing/meet.js)):

- **Waiting.** The hundred ports that a device has ready for knocking (1.3) belong to connections that
  have made an offer, and nobody has answered it. When a check with the right password arrives at one of them, Chrome
  answers it and tells the page (`iceConnectionState` turns to `checking`, and so does the ICE transport of
  that section). Firefox answers but doesn't tell; Safari's
  engine does neither. So one of the two has to be Chrome, or another browser built on it. The other
  can be anything but Safari up to 26. There, calling makes the page deaf to anyone who scans its
  code (measured in its engine on Linux), so it doesn't call.
- **Calling.** A connection that answers an offer the page wrote itself, with ports of the other device's
  last address as candidates. The caller answers rather than offers because an offer would make both sides think they lead. That
  conflict is settled by a random draw, and when Firefox loses it, the connection goes quiet.

Which ports?

1. The three that the other device has told, since 4.13. They stay open for as long as its app does, so if it's still there, a
   call to one of them is all it takes. They are called one after the other, and each from a connection of its own. If two of theirs answered the same port of ours, the encryption
   would get mixed up between them, and once connected we would go on calling the others.
2. If there's no answer within 0.1 s, it has probably been opened anew as well, and nobody knows its ports. But
   any one of the hundred will do. So of 28,232
   possible ports 282 calls find one on average, and 3,072 miss them all with a probability of
   e^(−3072 · 100 / 28232), once in 50,000 times. It is the birthday paradox, and how hole punchers get through
   routers that give every connection another port. Four connections with eight audio sections each begin, and each section
   tries twelve random ports, one about every 60 ms and then all over again. Then there are more, up to 16 at the same time, while the device opens its own
   ports in turns with that: mostly the other one has been open for a while, but both may just have been opened. After 1.6 s
   the oldest make room for others that try other ports. The last ones go on for 5 s.

Firefox can't call from several sections. It also sends at most 170 checks a second, and
repeats most of them. There it is 32 connections with 64 ports each, which are replaced every 3 s, and it takes 2 to 4 s on
average.

**From many ports to one.** A connection with many ports goes on with the one that has found somebody. The page that was called
answers for the caller, provisionally at first: the section that was called gets the caller's credentials, and the others get those of
nobody. Once ICE connects, it answers for good. `a=group:BUNDLE` has this section and the data channel, and all the others are rejected
(port 0). The caller writes itself a second offer that says the same, with the data channel as a new
section. It may have hit two ports at the same moment, as one in ten do. Browsers answer all calls by themselves, but the encryption begins only where the other page wants to go on. So the
caller waits for that. Neither side can see whether the other one has one port or many, so all of this works with
versions from 3.14 on, which have a connection for each.

**Names and passwords.** They follow from the fingerprint of the device they belong to, so only those
who know it can call it or be called:

| | ICE ufrag | ICE password |
|---|---|---|
| one that waits | `knck` | bytes 3 to 20 of HMAC-SHA-256(`pair2peer waits`), base64 |
| one that calls | bytes 0 to 2 of HMAC-SHA-256(`pair2peer calls`), base64 | bytes 3 to 20 of the same |

The key is the device's own SHA-256 fingerprint. The page that is called isn't told by whom. It tries
the devices it knows in turn as provisional answers, 0.15 s each and then 0.4 s, until ICE connects; a wrong guess does
no harm, since Chrome uses a password only for the ufrag that came with it. As far as possible it has told every device
other ports, so it begins with the one that knows the port. Then DTLS checks both
certificates, as always.

**Where.** `hello` carries `place: { at, ports, open }`: the device's own IPv4 addresses, the range its
ports come from, and for each of the addresses up to three ports that are open there (since 4.13). Without `ports` and `open` if it can only call. When
fewer than two of those that it has told are left, because somebody has scanned a code, say, a `way` message names others.
The other one stores it with its own address at
that moment, and calls only

- from that same address, because many homes and cafés use the same few networks, and
- at an address in the same /24 as its own, whatever the other one says.

It calls when the app opens or comes back to the front, for 7 s or so. If the other
one comes after that, it is the one to call. A browser that can't be called itself does that ten
times over. Whoever scans a code meanwhile comes first: the calls stop. And while nobody can see the page, it
has none of these ports open and calls nobody, as phones may stop it at any moment.

**In this order**, because a slow phone does one thing at a time: calls at ports that it knows, as soon as it knows its own address; the code
on screen; calls at random ports, and ports of its own. Once somebody answers, everything else waits.

**Which connection.** Each may call the other at the same time, and a call may hit twice. The device with
the larger fingerprint takes the first channel that opens and sends `{"type":"meet"}` on it, twice, 0.4 s
apart. The other one keeps all that have opened until it gets that on one of them.

**Leaving.** `bye` says whether it was on purpose. After *Disconnect* the device where it was pressed
neither calls nor answers the other one until someone taps *Reconnect* or the app is opened anew. The other
one answers, but it doesn't call either, unless it can't be called itself.
After anything else they find each other again. While a link is interrupted, the device that is left
lets that one, and only that one, back in; in a group, everyone it knows, as long as there is room.

**Gone without a goodbye.** When a browser crashes, or a phone throws a page away in the background, the other side doesn't hear of it. Browsers take five seconds
or more to say that a line is interrupted. The one that has started over calls much sooner, and the page that is called sees a call, but nobody whom it misses. So
since 4.13 it holds the call for up to 3 s, and says `{"type":"meet"}` on all its lines, which means nothing any more once they're connected.
The other browser confirms that by itself, even if its page is asleep. Whoever doesn't react within 0.6 s may be the one that calls. (If somebody has the app open twice, the first one does react, and stays.)

**A hub** needs none of this. Its code always works, so the phone remembers it, and next time replies to
it by itself, under the same rule: only from the address it had there.

**Limits.** Chrome lets a page have 500 connections, and closed ones count until its memory is tidied up.
Since 4.13 a device that waits has 12 of them open, and looking for one that isn't there takes 40 more. (It was 107 and 200 before, and what was left was barely
enough at times.) The page still counts them, and drops a big buffer should it ever get tight, which makes V8 tidy up. How big depends on
the version (64 MB in Chrome 159, 128 in 162), so if one does nothing, the next one is bigger. All of this
ends when Chrome stops pages choosing credentials; then it takes one scan again.

Measured between two Chromes on one computer that has two processors:

| | normally | with processors six times slower |
|---|---|---|
| tapping *Reconnect*, when the other one is still open | 0.03 s (up to 4.12: 0.7 s) | 0.13 s (1.7 s) |
| both open the app at the same moment, from opening the page | 0.8 s (1.0 to 1.4 s) | 2.5 s (4.9 s) |

See [lab/meet](../lab/meet/README.md) and [lab/network](../lab/network/README.md). Not yet measured on phones.

### 1.5 Through a relay, and over the internet

Since 4.3, for devices that can't reach each other directly, or aren't in the same place. The relay is a TURN server, the one that
someone has entered (*Settings → Relay*; only one of the two needs one), or else one for everyone. How two devices agree on such a
connection is in 1.6. This is about what it takes to connect through a relay or from outside, also with nothing but codes. It's in
[`src/net/relay.js`](../src/net/relay.js), and [lab/relay](../lab/relay/README.md) has a small server to try it with.

**What it's for.** Since 4.9 the app is for direct connections only, on the same network or over the internet: these are private. Through a
relay two devices find out what's in the way, and do nothing else ([`src/access/gate.js`](../src/access/gate.js)). Neither sends anything for
the app, and what arrives for it waits, 200 messages at most. The app opens when the connection is a direct one, or when someone on *both* wants
to use the relay all the same: each device says so with `way { use: true }`, and can take it back with `use: false`. That goes for this
connection, also after an interruption, but not for one that comes after a direct one. As long as something goes through a relay
there's a red margin around it, and a bar that says so. Two exceptions: the test reports (5.3), which help to find out more, and versions
before 4.9. These don't ask anyone (no `asks` in their `hello`), so for them it's as if someone there had agreed.

Whether there's a relay in between is what the browser says about the path that it uses. The other one may see nothing but an address
that it doesn't know, so each tells the other what it sees: `way { relay }`. If neither has found out after 5 seconds, it counts as a relay.

**In the code.** The offer then has two more addresses: where its device is seen from outside (srflx), and where the relay
takes calls for it (relay). That's 14 bytes, or 26 if the relay has an IPv6 address. It says nothing about the relay's name or password. The code is first
shown without them, so pairing at home is as quick as ever: one scan, by the same knocks to the same host addresses.

**Being let in.** A relay passes on only what comes from addresses that its user has named (RFC 8656, permissions), and
the offer's side doesn't know who is going to call. There are three ways to that:

- The reply says where the other one is seen from. It asks a STUN server for that, which a device does only when a code
  has addresses outside its network: the relay itself at port 3478, or else Google's. So this takes the second scan, and works from any
  network: the ports may change, only the address counts.
- Both are behind the same router. Then both are seen from the same address, so the device with the relay names its own. It
  does that by adding a remote candidate at that address, at port 65535, where nobody answers.
- Both use the same relay: likewise with the relay's own address.

The last two also let the relay be on the side that scans.

**Keeping it up.** It may take a while until the reply gets back, but browsers give up on a connection after 5 to 15 seconds. So
the replying side adds the outside addresses to it again every 2 seconds, for up to 20 minutes, each time with another
`foundation`: Chrome and Safari take no notice of one that they have given up on. That has the browser go on calling, on the same
connection with the same credentials, and lets it come back from `failed`. It also keeps a way in open in the router there, which
otherwise closes after half a minute or two.

**Which addresses.** Two homes mostly need no relay, only each other's address as seen from outside: both call the other one's, so
both routers let them in. That fails where a router or a mobile network uses another port for every address it sends to. But many of
those have IPv6, which knows no such routers. So a code that is to work from outside also names a device's IPv6 addresses (19 bytes
each, two at most), and where both have one that is enough. Otherwise it takes a relay.

Such codes are what members of a group exchange about someone who isn't on the same network (`far` in `members`). And one is on
screen if a relay has been entered and the internet is switched off: then the two may meet at a relay in the house.

**A relay for everyone.** The app knows a free one that asks for no account, [turn.evan-brass.net](https://turn.evan-brass.net), or
the one that it was built with (`RELAY`, see the README). It is asked only for connections that go over the internet, and used by the
browser only if nothing else works. The free one does two things differently from what is said above:

- It lets in whoever calls, so nobody has to be named.
- It takes calls at IPv6 addresses only, and passes on to such addresses only. Most devices have none. But two that both use this
  relay reach each other there all the same. So whoever gets a code that names a relay at an IPv6 address uses this one as well.

**Who starts the encryption.** Normally the one who replies. But where the relay lets in whoever calls, the browser that made the code
answers those calls long before it has the reply. The other one then takes the path for good, starts the handshake, and nobody goes on
with it. Browsers give up on that after about 160 seconds, for ever, and a reply may take longer to come back. So a reply to a code
that names a relay at an IPv6 address leaves the start to the other side (`a=setup:passive`), which goes ahead once it has the reply.
It says so without taking more room: in the offer id (2), or in the check when it's knocked (1.3). With that, replies that came
back after 5, 10 and 19 minutes connected within 0.1 s in Chrome, Firefox and WebKit. Without it, after 5 minutes only Firefox did.

**Credentials of their own.** At home a reply's ICE credentials follow from the code (1.3) or from the device (2.2). A code that works
from outside can be answered from anywhere, for as long as the connection lasts: someone taps the link once more to get back to
the app, say, and a second tab answers. With the same credentials the first device's browser takes that for the same peer, finds
its address better (a peer-reflexive one ranks above one from a server), and sends everything there from then on: the
second tab can't read it, and the first one hears nothing any more. So replies to codes with an address outside the network always have
credentials that nobody else has. That makes the reply 21 bytes longer, and it's knocked as a long message (1.3). Nor does 1.2 work
with such codes. (Tabs of one browser ask each other as well, over the `BroadcastChannel`: the second one then says that the link is
open already.)

**Finding a direct way.** Two devices that are connected through a relay look for a direct way as well: right away, and then again
every few seconds as long as the app waits for it. If it's in use all the same, that's after 6, 12, 25 and 50 seconds and every two minutes from
then on. And whenever someone returns to the app or the network changes, on either of them (`way { ask }`).
The one with the larger fingerprint sends a `signal` with `direct: true` over the link they have, and both use a connection without
ICE servers for it.

- If it opens, the link moves there. Each side sends `moved` as its last message the old way, and holds back what arrives the
  new way until it has seen the other's. So nothing gets lost and nothing overtakes anything. The old connection is closed 2
  seconds later.
- If it doesn't within 5 seconds, or 8 at later tries, each tells the other what it saw: `way { saw }`, with its addresses, how many of its checks
  went out and were answered, how many it heard, whether its system or browser keeps the page off the network, and
  whether the other device itself answers. From both together `compare()` in
  [`src/net/trouble.js`](../src/net/trouble.js) concludes where it fails, which neither could tell alone. Some of it takes no try, so each
  tells that right away (`early: true`). Where it's enough, as in the first and the fourth case, both say what's in the way about a second
  after they have connected:

| what they saw | |
|---|---|
| one is kept off the network by its system, its browser, or because it sends everything over mobile data | that device |
| one hears the other, and nothing the other way | the one that isn't heard can't send |
| neither hears anything, but one device's system answers | its browser is blocked there |
| neither hears anything, on different networks | the networks |
| neither hears anything, on the same network, and nothing answers | the Wi-Fi keeps them apart |

Both show the same conclusion, each from its own side, with what to do about it.

**Losing each other on the way.** That may be to change to another Wi-Fi, which ends the connection. So the one with the larger fingerprint
makes an invitation (1.6) that is good for the other one only, and tells it the code: `way { back }`. When the connection is
interrupted for 1.5 seconds, or ends without a goodbye, the other one comes back with it by mail, and goes on trying for 10
minutes. If its page is loaded again meanwhile, that one goes on. Until there's a direct way the code stays the same, however often they are
connected, so both always know one that is good. After a goodbye or once there's a direct way it's worth nothing.

### 1.6 By mail: one scan or one link, on any network

Since 4.8. A code says where a device is, and that helps only those who can get there. But it also has a secret, the ICE password,
which both devices know once it has been scanned. So they can write to each other, wherever they are
([`src/net/mail.js`](../src/net/mail.js), [`src/pairing/afar.js`](../src/pairing/afar.js)). *Settings → Use the internet where it
helps* switches all of it off.

**Letters** go through public servers that pass on short messages to whoever asks for them: MQTT brokers and Nostr relays. They take
no account, and none of them has to be trusted:

- The *topic*, where a letter goes, is the first 16 bytes of HMAC-SHA-256(`pair2peer letters: place`), in hex, keyed with the ICE
  password.
- A letter is JSON, encrypted with AES-256-GCM under HMAC-SHA-256(`pair2peer letters: key`), keyed likewise: base64 of a random
  12-byte IV and the rest. `from` in it is a random name for this page, and one with a `to` is for that one only.
- On MQTT (3.1.1 over WebSocket) that is the payload, sent with QoS 0. On Nostr it's the `content` of an event with the tag
  `["x", topic]`, of a kind from 20000 to 29999 that follows from the topic: relays pass those on and don't store them for long. The
  signature that Nostr demands is made with a key that the page has made up. Events are dated 5 minutes ahead, because relays turn
  away what's older than a minute, but take what's a quarter of an hour early: so a clock may be wrong.

A device uses the first four servers in its list that work, and the first copy of a letter counts. Each server has to give back a
letter of our own first. One that doesn't within 5.5 seconds, or can't be reached, is replaced by the next in the list.
([lab/mail](../lab/mail/README.md) has the measurements, and a stand-in for tests.)

**Who writes what.** Whoever shows a code is the *host*, those who have scanned it are *guests*. Letters are `{ type, from, to, … }`:

| | type | |
|---|---|---|
| guest | `hi { code }` | I've read your code, and this is my reply to it. Again after 1.5, 3, 6, 12, 25 and then every 50 seconds, until someone answers |
| host | `ok { now, cert }` | I'm here and have it. `now: true`: that reply is of no use, so go on right away. `cert`: my certificate, since 4.10. The guest needs it if the code says only its SHA-1 (2.7) |
| | `here` | I'm here: whenever a line to a server comes up, or the page comes back to the front. Whoever has been waiting says `hi` again |
| guest | `sdp { no, sdp }`, `ice { no, ice }` | the offer of a new connection, the `no`th, and addresses that turned up later |
| host | the same two | the answer, and its addresses |
| | `wait` | someone else was quicker. It's your turn in a moment, when I'm `here` again |
| | `gone` | that code isn't good any more |

**After a scan.** The scanner knocks as ever (1.3), and says `hi`, with its reply. If the knocks don't get through, the host uses the
one that came by mail. That alone makes one scan enough for browsers that can't knock. If there's a direct way, they are connected
before anything else happens, and no STUN or TURN server hears of it. If there's no sign of one 1.2 s after the knocks went out (none
was answered), or 4 s after `ok` where some were, the scanner gives up on that connection and sends an offer for a new one, with
Google's STUN server and the relay (1.5). From there on it's ordinary WebRTC: both browsers know all addresses of both sides and take
the best way that works, which may still be a direct one. Whoever is connected through a relay goes on looking for a direct way, and uses the
relay for nothing else (1.5).

**A link** (*Can't scan? Send a link*) is an *invitation* ([`src/pairing/invitations.js`](../src/pairing/invitations.js)): a code of
its own, 54 bytes, with a random password, the device's fingerprint and no address. So all of it goes by mail. The device remembers
the last five for a week, also when the page has been closed, and is the host of each whenever the app is open. Whoever opens one waits
until it is, for as long as the page there stays open. It lets in one device: the first whose connection opens, and from then on only
the one with that fingerprint, as often as it comes back.

**Several at once.** All those around a table may scan the same code. The host connects to whoever is first. Those who come within 20
seconds after that get in as well, one after the other, about 3 seconds each. Where several connections may open at the same time, the
host has the say: it sends `{"type":"meet"}` on the one it takes (twice, 0.4 s apart), and a guest that has heard from it by mail waits
for that before it believes to be connected. If two devices have scanned each other, the one with the larger fingerprint is the host.

**What it means for security.** The guest checks that the answer has the fingerprint in the code, so nobody can pass for the host, not
even someone else who has the code. The host knows only that the guest has read its code, as with knocking. But now that can be done
from anywhere: see *Proximity* in 6.

### 1.7 Earlier: one scan each

3.4 had a separate mode in which each phone wrote the other's answer from its offer. It took the
same two scans, and needed its own credentials, DTLS role, timeouts and fallback. The rule above
replaced it.

### 1.8 The nameplate: finding a hub without a code

Since 4.11 ([`src/pairing/nameplate.js`](../src/pairing/nameplate.js), [`nearby.js`](../src/pairing/nearby.js), and the hub's side in
[hub/nameplate.mjs](../hub/nameplate.mjs)). A page can't look around in a network. But it may call another device, and what it calls can also be
"whoever is listening here":

- an address that every hub listens at, 239.255.42.99, port 4435. Addresses like this one (multicast) stay within a network. Chrome and WebKit call it.
- a name that every hub answers to over mDNS, `c21c0c48-67b5-4505-9e29-8e28195396f5.local`. Browsers look up only names of the kind that they give
  themselves to hide their address, a UUID. Chrome and Firefox do.

The phone takes both for the addresses of one device, whose certificate it knows: all nameplates have the same, and its key is published. It goes by the ICE ufrag
`hub0` and the password `pair2peerNameplateForAll`.

*The call.* The hub has to know how to reach the phone. The phone says that in the name by which it calls the hub, on a second connection: every
ICE check has it. That is a ufrag of up to 256 characters: `p2n1`, and in base64

| | |
|---|---|
| 1 byte | 1: only hubs that I know. 0: any |
| 1 byte, and 6 for each | hubs that I know, 5 at most. These answer even if they hide from strangers |
| 1 byte, and 6 for each | hubs that I've heard of already, 5 at most. These don't answer |
| the rest | the reply, as in a whisper (1.3): ufrag, password, SHA-256 of the certificate, ports |
| 16 bytes | the start of HMAC-SHA-256 over all that, with the password above: only to tell a call from anything else |

A hub is named by the first 6 bytes of SHA-256(`pair2peer nameplate`, the phone's fingerprint, the hub's fingerprint). The phone's certificate is one for this
call only. So who listens in learns that somebody has the app open here, but neither who, nor which hubs they know.

*The answer.* The hub connects to the phone, sends `{"type":"nameplate", name, code, found, serves}` and closes. `code` is its *card*: a code like the one that is printed on it, with its current address
and with a password that follows from its fingerprint, the first 18 bytes of SHA-256(`pair2peer card`, fingerprint) in base64. `found` says what its policy means for a stranger: `guest`, `ask` or
`no`. The phone calls again until nobody else answers, for 1.2 s each time. (Where only the name works, one of several hubs answers.)

`serves`, since 4.14, is where it hands out the app itself (1.9), or null.

With the card it's as if the hub's code had been scanned (1.3), and what comes next is up to the hub's policy. In Chrome, Firefox and WebKit, on an imitated home
network, a hub is on the screen 1.1 to 1.7 s after the page has been opened (WebKit: 2.7 s), and a tap connects within half a second.

**Moved hubs.** If a hub doesn't answer within 0.4 s at the address in its code, the phone asks for that hub (`only`) and tries again at the address on its card, with the password
from the code. So a printed code stays good when the router gives the hub another address: 0.7 to 0.9 s with the page, 1.3 to 2.4 s in WebKit.

**What it means for security.** Anybody could put up a nameplate, and say that they are any hub. It's a hint where to go, like every name in a local network. A hub that the
phone has a code of, or has met, is recognised by its fingerprint. For one that it has only found, the number at the door (5.2) shows both sides at once that nobody is in between.

### 1.9 Without internet: a hub that hands out the app

Since 4.14 ([`hub/web.mjs`](../hub/web.mjs)). A phone needs the app before it can connect to anything. Normally the code is a link to the app on the web. A hub looks every minute whether phones can get it
there, which they can if the hub can. If not, its code is the same with another beginning: `http://`, its own address and port, where it hands out the app. What comes after the `#` doesn't change.

- **Everybody's codes.** The hub's `hello` has `serves: { app, at }`, and a `way` message says so when that changes (null: to the web again). The members' phones then show the hub's code with that beginning, if
  they run the same `app`. They take only an address of the kind that there is at home, so nobody can have them point at a website.
- **A page that knows where it's from.** Such a page looks for a nameplate (1.8) at its own address as well. If the hub there says that it hands out just this page, the phone joins it without being told: whoever has
  opened that address wants in. What becomes of that is up to the policy, as always.
- **Coming back.** The page isn't from a secure origin, so there's no service worker and no camera, and hashes are the app's own ([`src/codec/hash.js`](../src/codec/hash.js)). It does keep its certificate and the hubs that it knows, per address.
  So a phone that comes back is the same one for the hub.
- **Android 17** keeps Chrome from opening addresses at home until somebody has allowed it *Nearby devices*, and Chrome doesn't ask when somebody opens one. That's why the code leads to the web wherever there's internet.

Somebody who can change what goes over this network can change that page, and with it whatever it does. The Wi-Fi's own encryption is all there is against that.

### 1.10 From elsewhere, with the same code

Since 4.15 ([`hub/outside.mjs`](../hub/outside.mjs), [`hub/router.mjs`](../hub/router.mjs)). A hub's code is also good for a phone that isn't in its network, such as a visitor's with mobile data. There
are two ways, and the phone tries both.

**The router passes calls on.** The hub asks it to, for its one port, by PCP (RFC 6887), NAT-PMP (RFC 6886) and UPnP (`AddPortMapping`), all at once. The first that says yes counts, if the address is one of the public
internet. It asks again every half an hour, and takes it back when it stops. Then the code has a second address, as one that is *seen from outside* (`srflx`, section 2), and the phone whispers there as well (1.3). Since such a code can be
answered from anywhere, the reply has an ICE ufrag and a password of its own, and by those the hub knows the phone again, whatever port its router gives it.

**Letters.** If that fails, or the code has no such address, the phone writes `hi` as in 1.6, with the password in the code. The hub listens wherever it gets through, all the time. It waits for 0.3 s whether the
phone calls it directly, too, and otherwise says `ok { now: true }`. Then the phone makes its offer, and the hub answers with the addresses of its one port: at home, as the router or a STUN server sees it, and in IPv6.
It calls the phone at all the addresses that this one names, from that port, so the routers on both sides let the other one in. There's no relay in this: the phone names none, and the hub has none.

At home a phone may reach the hub in both ways at once, directly and around by the router. To the hub these are two paths of one connection.

**Which code.** Whoever shows the hub's code to others, which every member can, gets one for that with a password that is good for five to ten minutes: `shows`, in `hello` and in a `way` message whenever there's a new one.
`code`, the one that the member itself comes back with, is for good, like the one that is printed on the hub. Both open the same doors, but not from elsewhere: who calls from there with the permanent one may have it from an old picture. That's the
fact `away` ([design](design.md#connecting-and-getting-in)), and the policy says what it means. Members who are asked about such a phone are told (`door { away: true }`, 5.2).

**Coming back.** `hello { away: true }` says that a hub can be reached like this. A phone that has been in shows it in its list (`nearby`, with `found: 'away'`) when it can't find it in its network. It doesn't connect by itself: who
is out with friends and opens the app may not want to have them all at home.

**What the servers learn.** Those that pass letters on learn the hub's address, for as long as it's on, and that of whoever writes, but not what. The STUN server learns the hub's address. `--here` turns all of it off.

### 1.11 A Wi-Fi of its own, and its code is the only one

Since 4.16 ([`hub/wifi.mjs`](../hub/wifi.mjs), [`hub/portal.mjs`](../hub/portal.mjs)). A hub can make a Wi-Fi. Then it has no other code than the one for joining that, `WIFI:T:WPA;S:Kitchen;P:…;;`, which the camera app of every phone
understands. That code can't say anything about an app. The network can: a phone that has joined one looks whether there's a page where it has to sign in first, and if there is, it shows that. Here that page is the app, and its address has
the hub's code in it.

**How the page comes up.** Android asks for `http://connectivitycheck.gstatic.com/generate_204`, an iPhone for `http://captive.apple.com/hotspot-detect.html`. The hub answers all questions for names (DNS) in there, with its own address, and
any request for a page that isn't on that address with a redirect (302) to `http://198.18.x.1/#` and the code that is always good. What comes then is 1.9. The phone is at the hub's address already, so it connects at once.

**If the hub is online**, so are the phones, as soon as they have the page. Two things have to be held back for that, or Android closes its window within seconds, since nobody has to sign in:

- the name that the phone has asked for the page with goes on leading to the hub.
- Android asks `https://www.google.com/generate_204` at the same time, where nobody can answer in its place, and believes what it hears first. So as long as the window is open, the answer to where that is takes 0.7 s longer, and says that it's
  only good for now (TTL 0).

iPhones and everything that isn't Android's window let the page stay. They're told the truth as soon as they're in.

**When the window is closed**, Android doesn't mention the page any more, also not if somebody scans the code once more, and doesn't look by itself whether it's online now. So 5 s after the page has gone the hub ends that phone's connection to
the Wi-Fi. It comes back within seconds, by itself, and looks again. For a member, if the hub is online, that's the end of it: from now on that device (known by its MAC address) gets true answers, and the Wi-Fi is one like any other. Otherwise
Android says again that there's a page, this time without a sound.

**Who is in there has the code**, and counts as such (`code`, 1.3), also with nothing but the hub's card (1.8) or its bare address. Nobody gets into that Wi-Fi without its password, and that's the code.

**What others see of it.** The hub's `hello` has `wifi`, the text of that code, for everybody who isn't somewhere else, and their phones show that one and no other. A page can't join a Wi-Fi. So if somebody reads such a code with the app, the app says
whose job that is: the phone's own camera's.

**The address** is from 198.18.0.0/15, which is meant for tests between networks (RFC 2544), so nobody has it at home or on the internet. Each hub has picked one for itself, so that a page from one isn't taken for a page from another. And it isn't
one of the private ones, which Android 17 keeps apps away from until somebody allows it.

**What's safe there.** WPA2 with a password of 59 random bits. Phones reach the hub's ports on that computer and no others, and of the rest of the world what isn't a private address, so nothing at home. Whoever has the code could put up a Wi-Fi
of the same name with a page of their own, as with every password that is on a wall. The connection to the hub goes by its fingerprint all the same, for everyone who has been there before.

## 2. Code format v3

A code is a bit string packed most-significant-bit first, padded with zero bits to a whole number
of bytes. Every field is a prefix code; nothing is byte-aligned except the end.

| Field | Code | Payload |
|---|---|---|
| type | `0` offer, `1` answer | implies `a=setup:actpass` (offer) or `a=setup:active` (answer) |
| ICE credentials | `0` libwebrtc | 4-char ufrag + 24-char pwd, each char of `A-Za-z0-9+/` in 6 bits (168 bits) |
| | `10` derived | none: both derived from the fingerprint, see 2.2 |
| | `110` hex | 8-char ufrag + 32-char pwd of lowercase hex, 4 bits per char (160 bits), Firefox's shape |
| | `111` generic | 8-bit ufrag length (4-255), 8-bit pwd length (22-255), then 7-bit ASCII chars |
| fingerprint | `0` | 256-bit SHA-256 |
| | `1` | 160-bit SHA-1, see 2.3 |
| candidates | `1` + candidate, repeated, then `0` | |
| &nbsp;&nbsp;kind | `0` host, `10` srflx, `11` relay | prflx is sent as srflx |
| &nbsp;&nbsp;address | `00` + 16 bits | 192.168.x.x |
| | `01` + 24 bits | 10.x.x.x |
| | `100` + 20 bits | 172.16.0.0/12 |
| | `101` + 32 bits | any other IPv4 |
| | `110` + 128 bits | mDNS name `xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx.local` (the UUID) |
| | `111` + 128 bits | IPv6 |
| &nbsp;&nbsp;port | first candidate: 16 bits | later candidates: `1` = same port as the previous one, `0` + 16 bits |
| offer id | 16 bits, answers only, since 3.5 | first candidate port of the offer being answered, 0 if it had none. With every bit flipped it says `a=setup:passive` instead (since 4.7, see 1.5) |
| padding | zero bits to the byte boundary | |

### 2.1 What the encoder sends

- UDP candidates only. TCP candidates (Chrome's `tcptype active` port 9 placeholders) add nothing.
- IPv4 and mDNS candidates. IPv6 only in codes that are to work from outside (1.5): up to two global addresses, as srflx. A
  real IPv4 host candidate makes any mDNS candidate redundant, so mDNS names (16 bytes each) are dropped when one exists.
- Hosts first, then srflx, then relay.
- Candidate policies: `all` (default), `lan` (hosts only), `none` (no candidates: valid only when the
  other side sends candidates and both are on one network; the peer then shows up as
  peer-reflexive).

The app calls `getUserMedia` before creating its offer. Browsers hide host addresses behind mDNS
names until a page has camera access, so camera-first puts a 2-byte 192.168 address in the code
instead of a 16-byte name, and avoids depending on multicast DNS, which many routers filter.

### 2.2 Derived ICE credentials (`10`)

`ufrag = base64(fp[0..3))` (4 chars), `pwd = base64(fp[3..20))` (23 chars), using the alphabet
`A-Za-z0-9+/` without padding. The sender must munge its local description with these values
before `setLocalDescription` (`withDerivedCreds()`); Chrome accepts munged ICE credentials of at
least 22 password characters. Saves 168 bits. The app sends it from Chromium browsers, where it is tested; every 3.x decoder accepts
it.

### 2.3 SHA-1 fingerprints (`1`)

Replies to codes in the format of 2.7 have one, as those codes do, and so have knocks (1.3).

A certificate's SHA-1 fingerprint is 96 bits shorter. Chrome, Firefox and Safari's engine accept and enforce `sha-1` remote
fingerprints (Chrome rejects MD5). Practical attacks on SHA-1 are collision attacks, which need the
attacker to control both inputs; impersonating a peer requires a second preimage of the honest
certificate's fingerprint, which remains infeasible. The sender has to learn its own certificate's
SHA-1. Browsers only report the SHA-256, but some list the certificate itself in `getStats()`, and in the others the page connects to itself and
looks at it from the other end, with `getRemoteCertificates()`. (Firefox 128 to 146 have neither, and stay with SHA-256.)

### 2.4 Validation

A decoder must reject, as not a pair2peer code:

- input that ends before the last field (truncated),
- bytes after the byte that holds the final bit (an answer may end before the offer id),
- non-zero padding bits,
- a candidate port of 0,
- generic credentials shorter than RFC 8839 allows (ufrag under 4, pwd under 22 characters), or
  containing anything but printable ASCII (0x21-0x7e): a space or line break would let a crafted
  code add lines to the rebuilt SDP.

With these checks, about 1 in 450 random byte strings still decodes (measured over a million
inputs); those would fail at `setRemoteDescription` or ICE. Ordinary QR contents (URLs, Wi-Fi
credentials, text) are rejected.

### 2.5 Reserved escape for future formats

`111` (generic credentials) followed by a ufrag length of `00000000` never occurs in a v3 code,
because ICE ufrags are at least 4 characters. It is reserved as an escape: it is followed by a 4-bit
format number, and everything after that belongs to the new format. A v3 decoder reports
"made by a newer version" instead of misreading the code. This leaves v3 codes unchanged. With the type in front that makes two bytes. Format 1 is
the one in 2.7.

### 2.6 Sizes

For a Chrome peer with one 192.168 host candidate (QR byte mode, error correction L):

| Variant | Offer | Answer | QR version |
|---|---|---|---|
| v2, ASN.1 UPER (before v3) | 72 B (85 B with srflx) | 72 B | 4 (5) |
| **v3, iPhones and Firefox** | **58 B** (63 B with srflx) | **60 B** | **4** |
| + one-sided candidates | 58 B | 54 B | 4 |
| + SHA-1 fingerprint | 46 B | 42 B | 3 |
| **+ derived credentials (Chromium)** | **38 B** | **40 B** | **3** |
| + both | 26 B | 21 B | 2 |
| known-peer reconnect (both sides already hold each other's fingerprint) | ~6 B | | 1 |

All rows were measured connecting in headless Chrome (`npm run lab -- v3Tiers`,
`npm run lab:sizes`). For one scan an offer also needs the ports of three doors and a password that isn't derived. That made it 72 bytes, or as a link a QR
code of version 6. With the format that follows it's version 4.

### 2.7 The code on screen, since 4.10

A code has to say more if one scan is to be enough, and be read from as far away as possible. How far depends on how big the modules of the QR code are, and
so on how many there are. That number grows in steps of four a side. So what fits below the next step is free. A code in this format therefore says first what the
other phone can't do without, and then goes down a list, the most useful first, until the picture is full:

| Field | Bits | |
|---|---|---|
| own | 1 | `0`: the credentials follow from the random number. `1`: they are the browser's own |
| doors | 2 | how many: none, one, three, or three and a desk (1.3) |
| quiet | 1 | `1`: don't call before you've been called (Firefox) |
| extras | 2 | how far down the list: `1` up to the time, `2` with a name. `0` and `3` are reserved, and reported as a newer version's |
| random number | 64 | or if `own` is `1`, ufrag and password as in v3's `0`: 168 bits |
| SHA-1 | 160 | of the certificate. It goes into the SDP, so the browser checks it |
| made | 11 | when: the number of five-minute steps since 1970, modulo 2048. That starts over after a week |
| addresses | 82 and more | for each: the address as in v3, and 16 bits for the port of the offer, of each door and of the desk. Then `1` if there's another one, `0` if not |
| name | 4 + 6 a letter | what to call the device: its length less one, then letters out of space, `A-Za-z0-9` and `-` |
| SHA-256 | up to 256 | the start of it, as much as there's room for. The rest of the last byte is zero if there's nothing left to say |

After that the QR code itself uses what is left for more error correction.

| Picture (modules a side) | 33 | 37 | 41 |
|---|---|---|---|
| Room for the code, in a link to `alexandrosm.github.io/pair2peer` | 42 bytes | 70 | 97 |
| A phone on 192.168 or 10.x | all but the name, and 12 or 4 bits of the SHA-256 | also the name, and 166 or 158 bits | everything |
| Two networks, a desk, a hidden address, or a Chrome that insists on its own password | – | all but part of the SHA-256 | everything |

Phones show 33, or the next one if they have more to say. Where the code is drawn larger, on tablets and computers, it's 37 or 41 (`src/qr/room.js`): there the modules
are as big all the same. So the same code has another length on another screen, or in a link to another address, and says more or less at its end.

- **The password.** ICE ufrag (3 bytes) and password (18) in base64 are the first 168 bits of PBKDF2-HMAC-SHA-256 of the random number, with
  `pair2peer code` ‖ SHA-1 as the salt and 2^14 rounds. That takes a phone some milliseconds. Someone who overhears the checks, or a letter (1.6), would have to go
  through 2^63 numbers on average, 2^15 hashes for each, and all over again for every phone.
- **The fingerprint.** The browser checks the SHA-1 (2.3). Once connected, the side that scanned looks at the certificate itself, works out its SHA-256, by which it
  remembers a device, and compares that with what the code says of it. Where the browser doesn't show it (Firefox up to 146), the certificate that the other side
  sends counts if it has the right SHA-1. So does the one in the letter `ok` (1.6).
- **What it can't say.** Addresses outside, a relay, an invitation, a code that both have to scan, or a browser that doesn't tell the SHA-1 of its certificate. All
  those use v3, and so do replies. Every version reads both.
- **What may come next.** With most of the SHA-1 left out, and sent over the network instead, the first part fits into 21 to 27 bytes. The value `0` of *extras* is
  for that. It works between all three engines (the side that shows the code knocks as well, at doors of the one that scanned), but it's no smaller a picture as long
  as the link takes 35 bytes, and a second scan wouldn't be enough any more if knocking fails.

## 3. Rebuilding the SDP

The receiver turns a decoded code into this SDP (CRLF line endings, trailing CRLF):

```
v=0
o=- <timestamp> 2 IN IP4 127.0.0.1
s=-
t=0 0
a=group:BUNDLE 0
a=extmap-allow-mixed
a=msid-semantic: WMS
m=application 9 UDP/DTLS/SCTP webrtc-datachannel
c=IN IP4 0.0.0.0
a=ice-ufrag:<ufrag>
a=ice-pwd:<pwd>
a=ice-options:trickle
a=fingerprint:<sha-256|sha-1> <AA:BB:...>
a=setup:<actpass for an offer, active for an answer>
a=mid:0
a=sctp-port:5000
a=max-message-size:262144
a=candidate:<i> 1 udp <priority> <address> <port> typ <kind>[ raddr 0.0.0.0 rport 0] generation 0
```

Priorities are 2122260223 (host), 1686052607 (srflx) and 41885439 (relay), minus the candidate's
index. Chrome also accepts a smaller SDP (v, o, s, t, m, ice-ufrag, ice-pwd, fingerprint and
candidates only), but the fuller template has been the one exercised against real devices.

## 4. QR codes and the text form

- Byte mode for bytes, capitals and digits in their own modes for a link. The smallest version that fits at error correction level L, and then the highest level
  that still fits. Dark modules on a light background, with a quiet zone of 2 modules. The standard asks for 4, but that takes a tenth of the modules' size, and the
  readers that were tried do as well with 2 ([lab/scan](../lab/scan/README.md)).
- Scanners must use the code's raw bytes. Do not round-trip through text: values 0x80-0xFF are not
  valid UTF-8.
- pair2peer 3.0 drew light modules on dark. The app's scanner looks for that in every fourth camera
  frame, so it reads both.
- The app reads codes with ZXing-C++, compiled to WebAssembly without anything else
  ([`src/qr/zxing`](../src/qr/zxing/build.sh)). Up to 3.13 it was jsQR. Measurements are in
  [lab/scan](../lab/scan/README.md).
- Text form, for copy and paste: `pair2peer:` followed by the code bytes in base64url without
  padding. Same bytes, same validation.

## 5. After connecting

### 5.1 Data channel messages

One reliable, ordered data channel (created by the offerer, label `pair2peer`). Each message is a
JSON object with a string `type`, or bytes. These are about the connection itself:

| type | fields | |
|---|---|---|
| `hello` | `app`, `version`, `device` | both sides, on open. What they run: only two that say the same `app` go on, the others say goodbye. The demo is `pair2peer`. For a hub it doesn't matter |
| | `keeps` | it will have the same certificate next time, so it can be remembered |
| | `place: { at, ports, open }` | where it can be called next time (1.4) |
| | `relay` | does it have a relay in its settings? Then nobody needs to offer it one |
| | `asks: true` | it uses a relay for the app only if someone on both wants that (1.5); missing before 4.9 |
| | `door: true` | it can show a number at the door (5.2); missing before 4.11 |
| | `owns: true` | it knows what a hub says to its owners, and about those that it has thrown out (5.9); missing before 4.18 |
| | `as: "guest"` | you're only a guest here |
| | `rolls: true` | a Chrome that can't choose its connections' names any more (1.3, *Rolling names*) |
| | `kind: "browser"` or `"hub"`, `can`, `code` | what it can do; a hub's code |
| | anything else | what the app says about this device |
| `bye` | `closing`, `only` | goodbye; `closing: true` if only the page is closing, `only: true` if it's for you alone: then neither calls the other when a third one mentions it |
| `meet`, `knock-proof` | | about how they connected (1.4, 1.3) |
| `door` | `promise`, `mine`, `value`, `in`, … | somebody has to make sure who this is, before anything else (5.2) |
| | `owner`, `out` | between a hub and those that own it (5.9) |
| `members`, `signal` | `members: [{ fp, name, hub, code, far }]`, … | how a group forms (`src/group/group.js`) |
| `moved` | | the last message over this connection; the rest comes over a direct one (1.5) |
| `way` | `relay`, `ask`, `saw`, `use`, `back`, `place`, `serves`, `shows`, `wifi`, `name` | about a connection through a relay (1.5): is there one; look for a direct way now; what this device saw when there was none; someone here wants to use the relay; a code to come back with. And where it can be called from now on (1.4), since 4.13. From a hub: where codes should lead from now on (1.9), since 4.14, which code to show (1.10), since 4.15, the code of its own Wi-Fi, if there is one (1.11), since 4.16, and what it's called from now on, since 4.18 |
| `app` | `data` | something from the app |

Everything else belongs to the app, and arrives there as it was sent: bytes, and objects that have a `type` of their own, as long as it isn't one of these. Whatever else an app sends goes inside an `app` message. That list
won't get any longer, since by then an app might have a message of the same name. What's new goes inside one of these.

The demo's own messages:

| type | fields | |
|---|---|---|
| `hello` | `has` | the parts others can ask to use (5.3); missing from versions before 3.17 |
| | `apps` | what one can do with it in a room (5.4); missing before 4.0, which have `parts`, `chat` and `draw` |
| `relay`, `has-relay` | `relay: { urls, username, credential }` | someone offers their relay to this device; it has one now |
| `room` | `id`, `members` | some of us have a room now (5.4) |
| `files`, `file-…` | `id`, … | files for others (5.7) |
| `call`, `call-…` | `on`, … | calls (5.8) |
| `use`, `use-…` | `id`, … | using each other's parts (5.3) |
| `chat` | `text` | rendered as text, never HTML |
| `stroke-part` | `number`, `color`, `points` | what someone has drawn since the last one, while they still draw; from 3.18 on |
| `add-stroke` | `stroke: { color: "#rrggbb", points: [{x, y}] }`, `number` | a whole stroke. The canvas is 400 wide and 540 high whatever the screen size; 300 high before 3.18 |
| `clear-canvas` | | |
| `request-state` | | what is on the drawing? Asked by whoever has nothing there, of each device that joins the room |
| `state-sync` | `state: { canvas: { strokes } }` | reply to `request-state`; ignored if there is something by now |

Text that is not a JSON object with a `type` is treated as `chat`, which is how pair2peer
3.0 sent chat. Unknown types are ignored. Messages over 256 KiB (measured in bytes) are refused
by the sender and dropped by the receiver; a canvas `state-sync` that wouldn't fit keeps the newest
strokes.

A hub counts a connection from the first message on it, and then drops any other one to the same device. So a phone
that has got there in two ways at once says `hello` only on the one that it keeps, and closes the other.

### 5.2 Check code, and the number at the door

Both screens show a six-character code once connected:

```
input  = min(fpA, fpB) || max(fpA, fpB)       raw SHA-256 fingerprints, compared as byte strings
digest = SHA-256(input)
code   = first 30 bits of digest as 6 characters of 0123456789ABCDEFGHJKMNPQRSTVWXYZ, shown XXX-XXX
```

Each device computes it from its own fingerprint and the one in the code it scanned. Because DTLS
only completes if the certificates match those fingerprints, equal codes confirm that the two
devices in your hands are the two ends of the connection.

**The number at the door.** Where the policy wants somebody to make sure of a device before it gets in ([design](design.md#connecting-and-getting-in)), the one that has come shows four digits, and
somebody where it wants to go types them in ([`src/access/door.js`](../src/access/door.js), [`number.js`](../src/access/number.js)). These messages come right after the channel has
opened, before the `hello` of the one that asks. A is the one that asks, B the one that has come:

| | `door` | |
|---|---|---|
| A → B | `wait: true` | wait, an app is thinking about it. There may be a number later on. Since 4.12 |
| A → B | `promise` | wait. SHA-256(`pair2peer number`, 1, *a*) in base64, with *a* 16 random bytes |
| B → A | `mine` | *b*, 16 random bytes. Only the first one counts |
| A → B | `value` | *a*. B checks that it's what A has promised |
| A → B | `asked: n` | from a hub: so many people have been asked. 0: nobody is there |
| A → B | `in: "member"` or `"guest"` | you're in |
| A → B | `in: false`, `why` | you aren't. `no`: somebody said so. `number`: three wrong ones. `closed`: nobody new gets in here |

```
number = first 6 bytes of SHA-256("pair2peer number", 2, fpA, fpB, a, b), big-endian, mod 10000, as 4 digits
```

It doesn't matter what the two know about each other. Somebody in between has another certificate towards each side, so the two get different numbers, and can't do anything
about that: whoever says its value first doesn't know the other one's yet, and has promised its own. One attempt in 10,000 gets lucky, and each takes a person who types in a number. This is how
short authentication strings work in ZRTP ([RFC 6189](https://www.rfc-editor.org/rfc/rfc6189), 4.4.1.1). The number itself is never sent.

A hub has nobody who could type anything in, so it asks its members: `door { who, name }` goes to everyone who is in and can show such a question. The answer is `door { who, number }` or
`door { who, no: true }`. If the number was wrong the hub says how many tries are `left`, and once it's settled, or the one at the door has left, `gone: true`. Whoever is first lets them in.

As long as someone is at the door, neither side uses the connection for anything else, and nobody in the group hears of them. What arrives for the app meanwhile waits. Any `door` message at all means that there is one, so an older
version waits, too, when it gets one that it doesn't know.

### 5.3 Using each other's parts

A connected device can use parts of the other one, if whoever holds that one allows it. The parts are `camera`,
`microphone`, `speaker`, `screen`, `flashlight`, `vibration`, `motion`, `location`, `scanner` and `nfc`. Each says in its
`hello` which of them it has, as far as its browser tells without asking anyone. The device that asks makes up an
`id` of up to 40 characters for every use, and all messages about it carry that:

| type | fields | |
|---|---|---|
| `use` | `part` | may I? |
| `use-ok` | `can` | it's running, and what is special about this one |
| `use-no` | `why` | `refused`, `silent` (nobody answered for a minute), `busy`, `missing`, `blocked` (by the browser) or `failed` |
| `use-do` | an order | for the part |
| `use-data` | a reading | from the part. Or `can`, when that changes, `asked: true` once someone has the question on screen, or `away: true` while the page there isn't in front |
| `use-file` | `no`, `of`, `data`; the first one also `about`, `mime` | a piece of a file, both ways: an order or a reading (`about`) that comes with one. 194 kB in base64, up to 200 of them |
| `use-media` | `sdp` or `ice` | sets up sound and picture, both ways |
| `use-end` | `why` | it's over, both ways |

| part | orders | readings |
|---|---|---|
| `camera` | `turn: true` for the other camera, `light` on or off, `photo: true` | the picture; `can: { light, lit }`; `photo: true` with a file, or `false` if there is none |
| `microphone` | | the sound |
| `speaker` | `say` with `lang`, `ring` on or off; sound to play | `said`, `ring`; `howl` when it hears itself |
| `screen` | `text`, `color`, a picture as a file, `clear`; a video to show, and `live: true` for it again | |
| `flashlight` | `on` or off, `sos: true` | `on` or off, as it changes |
| `vibration` | `buzz`: milliseconds, or a pattern of them | |
| `motion` | | `turn: [alpha, beta, gamma]`, 30 times a second |
| `location` | | `at: [latitude, longitude]`, `within` metres, `when`; or `lost: true` |
| `scanner` | | `code`: what it says |
| `nfc` | | `tag`: its number, `says`: its records as text |
| `report` | | `done` and `total` while the device tests itself; then `report: true` with the text as a file, or `false` if someone there stopped it. Not among the parts one can tap: *Test this phone* asks for it |

- **Being asked.** One question at a time, and a tap in its first 0.6 seconds doesn't count: it may have been meant for
  something else. After three refusals in a row, or ten questions, nobody there is asked about anything by the same
  device until it has been quiet for a minute. Allowing a part lasts until the two disconnect or someone presses *Stop*
  there.
- **Everything at once.** Whoever is asked can allow all parts together. That device says so for as long as it holds, and
  *Stop*, for any part or for none, takes it all back. If a browser wants a tap for one of them, as iPhones do for motion,
  someone is asked for that one after all.
- **Sound and picture** go over a second WebRTC connection, which the two set up through the first. So the first one
  is never touched, and since it's authenticated the second one is too. Whoever sends makes the offer. Browsers may
  hide addresses behind `.local` names once the camera is off, so each side puts in those it knows from pairing.
- **One at a time.** The camera, the scanner and the flashlight are one piece of hardware. If the same device goes on
  to another of them, the first use ends. Anyone else hears `busy`.
- **The end.** It takes nothing more than closing the app that uses it, *Stop* on the device that lends, or losing the
  connection. Whatever was on is off then.

### 5.4 Rooms

What people do together, they do in a room: one with each device, one with everyone who is connected, and those that
someone has opened with some of them. All in a room are linked to each other, so whoever has something for it sends it to
each of them, and nobody relays or hosts anything. Messages for a room (`chat`, `stroke-part`, `add-stroke`,
`clear-canvas`, `request-state`, `state-sync`) say in `room` which one it is:

| `room` | |
|---|---|
| missing | the one with just the two of us. Versions before 4.0 know no other, so what everyone writes shows up there too |
| `"all"` | everyone who is connected |
| an id | some of us. `room` with `id` and `members` (fingerprints in hex, the sender's included) went ahead of the first message |

- **Who is in it** doesn't change. A `room` message counts only if both its sender and its receiver are among the
  `members` and the id is new. Messages from anyone else for that room are ignored.
- **Coming back.** Rooms outlast a lost connection, and a closed page on the other side: whoever stayed sends `room`
  again when they return, and they ask with `request-state` for what is on the drawing. Chat isn't repeated.

### 5.5 Games

A game goes on between devices of a room, and nobody hosts it. Every device has the list of all moves, applies the same rules
to them, and so knows how it stands, also those who only watch ([`src/games/match.js`](../src/games/match.js)).

| type | fields | |
|---|---|---|
| `play` | `game`, `id`, `round`, `players`, `log` | this is what we are playing: the players' fingerprints in the order of their turns, and all moves so far as `[player, move]`. Starts a match, and brings others up to date |
| `play-move` | `game`, `id`, `no`, `move` | the sender has moved; `no`: how many moves it had made before |
| `play-live` | `game`, `id`, … | something that only counts now, such as where the puck is |
| `play-ask` | | what is being played here? Everyone answers with `play` |

- **Order.** What one device sends arrives in order, but moves of two others may not. A move that isn't possible yet waits
  until it is, and if `no` shows that one is missing, the device asks. Moves that may be made at the same time have to lead to
  the same state in any order.
- **Two at once.** Of two matches of the same game the one with the higher `round` counts, and else the one with the smaller
  `id`.
- **Secrets.** In sea battle, `ready` carries the SHA-256 of where the ships are, with something random. When it's over both
  `open` that, and everyone can check it against the answers they got. Until then the answers come from the device itself, without
  its holder.
- **Dice.** Whoever rolls sends the SHA-256 of 16 random bytes, and so does every other phone in the match by itself. Once all are
  there, each sends the bytes. The dice follow from the SHA-256 of all of them, so they are random if a single phone is
  honest. Someone who doesn't like the result can still keep the last piece to themselves, but then there is none, and
  everybody sees who hasn't answered.

### 5.6 Distance by sound

Every phone that takes part chirps, in turns, and all listen ([`src/ranging`](../src/ranging)). A chirp takes 50 ms and rises from
2.5 to 8 kHz, or falls, in every second turn. It's [BeepBeep](https://www.cs.purdue.edu/homes/chunyi/pubs/sensys106-beepbeep.pdf) (Peng et
al., 2007): A counts the samples between its own chirp and B's, and B does the same. The two counts differ by twice the time
that sound takes between them, however late each of them played its chirp, and whatever their clocks say:

    distance = c / 2 · ((B's chirp − A's chirp, as A heard them) + (A's chirp − B's chirp, as B heard them)) + 4 cm

with c = 344 m/s, and 4 cm for how far apart speaker and microphone of a phone usually are. If they touch, someone can say so,
and that becomes the new zero.

| type | fields | |
|---|---|---|
| `range` | `on`, `lag` | we take part, or not any more; `lag`: seconds from telling our speaker to play until our microphone hears it |
| | `zero: { who, at }` | these two touch, and we measure `at` metres |
| `range-go` | `no`, `who`, `lead` | a round starts: they chirp in this order, 0.24 s each, the first one in `lead` seconds. From the device with the smallest fingerprint |
| `range-heard` | `no`, `gaps` | seconds from our own chirp to that of each of the others |

- **The first path.** Correlated with a chirp, a recording has a peak for each way that the sound has come. The earliest that has
  a third of the height of the largest counts: echoes come later, and may be louder.
- **How exact.** In a simulated room with echoes and noise, 0.1 cm up to 5 m; with two real Chromes whose sound goes through such
  a room, 1 cm. Real speakers and microphones add to that, up to a few cm in the literature. Not yet measured on phones.
- **The map** comes from the distances alone ([`map.js`](../src/ranging/map.js)), so it may be turned or mirrored.
- **What leaves the phone** is the four numbers above. Nobody gets to hear what the microphone does.

### 5.7 Files

Whoever has files for a room says so, and each of the others fetches what it wants, when it wants it
([`src/files/transfer.js`](../src/files/transfer.js)). Nothing goes out before that, and nothing goes anywhere else.

| type | fields | |
|---|---|---|
| `files` | `id`, `list: [{ name, size, mime }]` | we have these for you, up to 200 of any size |
| `file-get` | `id`, `no`, `from`, `channel` | send us that one, from this byte on, over the data channel with this number |
| `file-got` | `id`, `no` | we have all of it |
| `file-stop` | `id`, `no`, `why` | it isn't there any more |

- **The bytes** go over a data channel of their own on the same connection, in messages of 64 KB, so that everything else goes on
  meanwhile. Both ends create it with the number in `file-get` (`negotiated`), from 300 on; the device with the smaller
  fingerprint uses the even ones. The receiver closes it once everything is there. At most 4 MB wait to go out.
- **Stopping and going on.** The receiver keeps what it has. When the connection is lost or moves (1.5), or someone presses *Stop*, it asks
  for the rest later on, `from` where it was. Whoever offers them says so again to everyone who (re)joins, with the same `id`.
- **One after the other** from each device; from several devices at the same time.
- **What arrives is only a file.** Its name is cleaned of paths and control characters, and unless it's an image, a video, sound, a PDF or
  plain text, its type becomes `application/octet-stream`: nothing that someone sends can run as part of the page.
- Between the browsers on one computer that makes 130 to 290 Mbit/s. (Two pages of the same Chrome: 70.)

### 5.8 Calls

A call goes on among those of a room who are in it, and nobody hosts it: everyone sends sound and picture straight to each of
the others ([`src/call/call.js`](../src/call/call.js)).

| type | fields | |
|---|---|---|
| `call` | `on`, `audio`, `video`, `screen` | I'm in the call, with my microphone and camera on or off; `on: false`: not any more. `screen`: the picture is of my screen |
| `call-no` | | not now |
| `call-media` | `id`, `sdp` or `ice` | sets up one connection with sound and picture |

- **Joining.** Whoever joins sends `call` to everyone in the room, and those who are in it answer with theirs. It rings where
  nobody was in a call and someone is now. The microphone and the camera start only when a person there answers.
- **Sound and picture** go over connections of their own, as with parts (5.3): one from each to each of the others. Whoever sends
  makes the offer and picks the `id`. It has a place for both sound and picture from the start, so a camera can be turned on
  or changed without new descriptions.
- **How much.** 4 Mbit/s of video to one, 1.5 to each of up to three, 0.7 to each of more, in smaller pictures; at most 0.9 to anyone
  behind a relay. A shared screen stays sharp instead.
- **Moving.** When there is a direct way to a device at last (1.5), its sound and picture get a new connection, and the old one goes
  on until that one is there. The picture stands still for about a tenth of a second.
- **Coming back.** Whoever is connected again hears of the call again.

### 5.9 A hub and its owners

Since 4.18 ([`src/access/owner.js`](../src/access/owner.js), [`hub/people.mjs`](../hub/people.mjs)). The first one that has got into a hub with its code owns it, and can make others owners, too. So that takes no second code. All of this goes
inside `door` messages, since it's about who gets in.

| | `door` | |
|---|---|---|
| hub → owner | `owner: { name, policy, about, policies, people }` | whenever something about that has changed, by whomever. `policy` is the name of one in `policies`, or null if it's one of somebody's own, and `about` says it in words. `people`: the guests that are here, `{ id, name, guest, here }`, and those that have been here last, up to 200, `{ id, name, since, seen, by, own, here, out }` |
| hub → a device that was one | `owner: null` | it isn't any more |
| owner → hub | `owner: { policy }`, `{ name }`, `{ out: id }`, `{ back: id }`, `{ own: id, yes }` | what it wants: another policy; another name; throw this one out, or take that back; make this one an owner, or not any more |
| hub → members | `who`, `out: true` | it has thrown this one out. Whoever has it only from the hub, drops it as well |

The hub does what it's told only if the one that says so is an owner at that moment. What comes of it goes to all owners, and that's the answer. Somebody always owns it: the last one can't stop being one, and if there's none any more, it's
the one that has been in the longest. Devices that don't say `owns` in their `hello` hear nothing of any of this.

## 6. Security properties

These are the properties of pairing two browsers, the *verified* model in
[design](design.md#two-security-models). Headless devices with printed codes use the *printed*
model, which gives up freshness and a person's approval to work without a screen, and so may only
admit members.

- **Authentication by presence.** The QR code is the authenticated channel: you scanned the screen
  in front of you. It carries the peer's DTLS fingerprint, so the encrypted channel can only
  terminate at that device. No certificate authority is involved.
- **Encryption.** DTLS 1.2 or 1.3 (browser-dependent) under SCTP; Chrome 153 negotiates DTLS 1.3 with
  `TLS_AES_128_GCM_SHA256`.
- **Reachability.** The ICE password travels only inside the QR code, or follows from a random number in it (2.7). ICE checks without it fail,
  and in the lab a peer without the password never even appeared in the other side's stats: only
  someone who saw the code can start a connection to it. With derived credentials (2.2) the password follows from the fingerprint, which isn't secret (DTLS 1.2 sends the certificate in
  the clear), so a check proves less. DTLS still authenticates both ends.
- **A shorter fingerprint.** The code on screen says the SHA-1 of the certificate and only the start of its SHA-256 (2.7), and knocks say the SHA-1 (1.3). Passing for a
  device would take another certificate with the same SHA-1. What is broken about SHA-1 is that someone can make two inputs that share one, and both of those would be
  their own. Finding one for somebody else's SHA-1 would take about 2^160 tries. If that ever changes, the part of the SHA-256 that a larger picture
  has room for still counts. And whoever sees a code no longer learns the whole SHA-256, by which devices find each other again (see *Meeting again*).
- **Proximity.** A QR code can be photographed and shown somewhere else. Since 4.8 the copy is good there, too, for as long as the
  code is on screen and 20 seconds longer: whoever has it can get in by mail (1.6). A link that was sent is good for a week, for one
  device. Everyone who gets in shows up in the list of devices, and can do no more than ask. *Check new devices* keeps out those
  who have only seen the screen, or have a link that wasn't meant for them (5.2), and with *Use the internet where it helps* off a copy is only usable from the same network. (A relay
  in a code, 1.5, lets nobody in with a single scan either: doors are at home, and an offer without them doesn't listen for knocks
  while it can be reached from outside.) FIDO's cross-device sign-in adds a Bluetooth proximity check for
  this reason; pair2peer relies on people seeing who has joined, and on the check code.
- **Network exposure.** While a device shows its code, or waits for someone who got a link, it's connected to four public servers
  that pass letters on (1.6). They learn its IP address and which other one it writes to, but not what, nor what app this is. Google's
  STUN server and the relay for everyone are asked only when there's no direct way (1.5). Whoever runs a relay learns the addresses
  of both, when they are connected through it and
  how much they send. It can't read or change any of that: DTLS goes from one device to the other. Still, the app sends nothing of its own that
  way before someone on both devices has agreed to it, and shows a red margin as long as it does. The relay's name and password stay on
  the device where they were entered, unless someone there offers them to a connected device and someone here accepts. With *Use the
  internet where it helps* off the browser contacts nothing but the other device, and a relay if one has been entered.
- **What others on the network hear.** While a device shows its code it asks every few seconds, then less and less often, which hubs are here (1.8). From that anyone there
  can tell that somebody has the app open, but not who. A hub answers with its name and its fingerprint unless its policy is `closed`.
- **Not covered yet.** Someone who photographs both screens
  learns fingerprints and ICE credentials, but cannot complete DTLS without the private keys, which
  never leave the browser.

- **The check code** is a 30-bit hash of both fingerprints. It confirms a pairing in which both
  devices scanned each other. It must not be the only thing that authenticates a device: with one
  side unscanned, a certificate giving the same code can be found in about 2^30 tries. The number at the door is for that. It's shorter, but nobody can
  look for a certificate to go with it, because it also follows from random values that come later.

- **Lending parts** (5.3) takes a tap on the device that lends, for every part and every connection. Being called (5.8) takes
  one, too. In the app nothing else starts a camera or a microphone for someone else. The question names the other device as that one calls itself,
  so what counts is that you know who is connected. What arrives is checked, shown as text and never run.
- **Lasting identity.** A device keeps its certificate for up to a year, so that others can
  recognise it. The browser never reveals the private key. The cost is that anyone who scans two of
  its codes can tell they come from the same device. *Settings → Remember devices* turns this off
  and *Forget all* replaces the identity.
- **Meeting again** (1.4) relies on DTLS alone. Whoever knows a device's fingerprint, because they have
  seen one of its codes, can find out whether it has the app open on the same network, and make it try
  the devices it knows. To get in they would need the private key of one of those. Nobody can send a
  device calling beyond its own network, and it calls only where it has met the other one.
- **Links.** A link lets in whoever has it, so it's as private as the way it was sent. The code in it comes after `#`, which browsers don't send to the server, and the
  page removes it from the address at once. Whoever controls the page a link opens controls the
  app on that phone: that is GitHub Pages normally, or where there's no internet a hub (1.9), over
  plain http that others on the network could tamper with. An app only points its codes at such a
  computer after asking, only at private addresses, and forgets it when closed.

## 7. Format history

| Version | Date | Encoding | Typical offer |
|---|---|---|---|
| v1 | June 2025 | compact binary + CRC + Base45 (alphanumeric QR) | 89 B (638 QR bits) |
| v2 | June 2025 | ASN.1 UPER, binary QR, no CRC (QR error correction suffices) | 72 B |
| v3 | November 2026 | bit-packed prefix codes (this document) | 58 B; 72 B with what one scan takes, a link of 41×41 modules |
| v3, format 1 | December 2026 | the code on screen: what can't be left out, then a list of extras until the picture is full (2.7) | 42 B with all of that, 33×33 modules |

Generic compression never helped: DEFLATE, zstd and Brotli made an 89-byte payload 107 bytes, LZ4
added a byte, a shared dictionary gave 93-103 bytes and protobuf about 110. About 80% of the payload
is random by construction (ICE password and fingerprint), so the savings had to come from not
sending fields at all, or sending them in fewer bits, which is what v3 does. v2 also corrupted mDNS
candidates; v3 encodes them intact. v3 is not compatible with v2. The experiments are in git
history (see commit `6afcf10`).
