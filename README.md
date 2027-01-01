# pair2peer

Connect two devices by letting one's camera see the other's screen, or with a link. They end up with a
direct, encrypted WebRTC connection: no accounts, no certificate authorities, and on the same Wi-Fi no servers and no
internet beyond loading the page once.

- **[For your own app](docs/package.md)**: a file to put next to your page. It finds the other device, decides who gets in, and gives you the line between the two.
- **[The demo](https://alexandrosm.github.io/pair2peer/)** shows what such a line is good for. It runs on the same file.

```js
const p = new Pair2Peer({ app: 'Chess', policy: 'careful' });
mountPanel(p, document.querySelector('#connect'));      // the code, the camera, and all that people have to be told
p.on('device', device => device.send({ hello: 'there' }));
p.on('message', ({ device, data }) => console.log(device.name, 'says', data));
p.start();
```

That's all it takes. Here is [a whole app](https://alexandrosm.github.io/pair2peer/example/) with it, a note that is the same on all devices, in [20 lines](example/index.html).

## The demo

Open <https://alexandrosm.github.io/pair2peer/> on a phone, with another one at hand or far away.

1. Point the second phone's normal camera at the code and open the link. With the app open on both,
   point either one at the other's code.
2. A moment later both screens flash green (you'll see it on the other phone), and each lists the other one with the same
   check code (like `7KQ-M2D`).
3. Tap it to see what you can do together. **Peripherals** has its camera, microphone, speaker, screen, flashlight,
   vibration, motion, location, scanner and NFC reader, to use from yours once someone allows it there. Or call each other,
   chat, send photos and files of any size, draw together, play four in a row, sea battle, dice or air hockey, and measure
   how far apart you are, by sound. Everything goes straight from one device to the other.
4. More devices? The code for the next one is below the list. Whoever scans it is linked to everyone. Open one device,
   everyone, or just some of them: each of these has a chat and a drawing of its own.

One scan is enough on any network. If the two can't reach each other over the Wi-Fi, they connect over the internet, directly from one to the
other. And if there's no direct way at all, the app says what's in the way and what to do about it, and opens by itself once that's done.

Someone isn't there, or has no camera? *Can't scan? Send a link*. They open it, wherever they are, and that's all.

Next time, opening the app on both where they met is enough: they connect by themselves (one of them
needs Chrome, or another browser built on it; not yet with Safari up to 26).

After the first visit the app works with no internet at all, for devices on the same Wi-Fi. If nothing happens then within a few
seconds after scanning just one, let the first phone scan the second one's screen too.

## Why

> pair2peer lets any two devices that can reach each other on a local network connect in person, and from then on find each other by
> themselves. Each of them decides who gets in. They use only what they already have: no external servers, accounts or certificate
> authorities, and no internet beyond loading the page once.

Everybody who wants two devices to work together has to solve this first, and mostly does it with a server, an account or a bare *Allow*. pair2peer is that part, and
nothing else: what the devices do then is up to the app. [docs/design.md](docs/design.md) has the constraints behind it, and the honest asterisks on the sentences above.
Being **usable by a novice** is a hard requirement: no flags, certificates or apps to install.

## What works today

- Two browsers connect with one scan, and talk over a WebRTC data channel. On the same network they connect directly, and no internet
  is needed.
- Where there's no direct way, because one of them is on mobile data, say, or on a Wi-Fi that keeps its guests apart, or because Android
  hasn't been told to let Chrome onto the Wi-Fi, one scan is enough all the same. The two then write to each other through public
  servers that pass on short messages, encrypted, and connect over the internet, directly if there's any way to do that
  ([protocol 1.6](docs/protocol.md#16-by-mail-one-scan-or-one-link-on-any-network)).
- What you do together takes a direct connection. If there is none, the two meet at a free relay, but only to find out together what's in the
  way ([protocol 1.5](docs/protocol.md#15-through-a-relay-and-over-the-internet)). Both say what it is, mostly within a few seconds, and what to
  do about it on which of the two. Once that's done the app opens by itself, also if one of them had to change to another Wi-Fi.
- Can't wait for that? *Use non-private connection*, tapped on both, sends everything through the relay all the same. Then it all has a red
  margin, and a bar at the top that says why, until there's a direct way.
- One link does the same for someone somewhere else. It stays good for a week, also when the app has been closed meanwhile, and lets in
  one device.
- All around a table can scan the same code at once.
- To be quick, the app has a line to four of those servers as long as a code is on the screen. They learn the device's IP address and
  who it writes to, but never what. *Settings → Use the internet where it helps* switches all of that off. Then nothing but the two
  devices takes part.
- A code is also a link: the second phone needs no app open and no camera permission.
- Connecting is one thing, and who gets in is another ([design](docs/design.md#connecting-and-getting-in)). With *Settings → Check new devices*
  on, whoever has your code connects as always, but has to show a number that you type in before anything else happens. An app of your own can choose among five
  policies, make one, or decide by itself.
- Up to eight devices. One scan links a newcomer to everyone, any of them can add the next, and it goes on when the first
  one leaves. A [hub](hub/README.md) is a computer with one code that always works, wherever the router puts it and wherever the phone is. One command starts it:
  `npx https://alexandrosm.github.io/pair2peer/hub.tgz`. With `install` after that it starts with the computer, and any phone that is in can print its code.
- The app finds hubs on its network by itself, without any code. Who gets into one is up to its policy: a household, a party, an exhibit and more.
  In a household, somebody who is in types the number of the new phone.
- What you do together, you do with one device, with some or with everyone ([protocol
  5.4](docs/protocol.md#54-rooms)).
- Calls with sound and picture, between two or among everyone, with nothing in between ([protocol
  5.8](docs/protocol.md#58-calls)). A computer can show its screen.
- Games without anyone in charge: every device has all the moves ([protocol
  5.5](docs/protocol.md#55-games)). Ships stay secret until the end, and dice can't be cheated.
- Distance by sound: phones chirp and listen, and with three or more it's a map ([protocol
  5.6](docs/protocol.md#56-distance-by-sound)). In a simulated room it's right to a centimetre; not yet measured on phones.
- Connected devices can use each other's parts, from a screen that shows what the other one has. Whoever
  holds that one is asked first, for each part or for everything at once, sees what is in use and can stop it
  ([protocol 5.3](docs/protocol.md#53-using-each-others-parts)).
- Devices that have paired connect again without a scan, about a second after the app is open on both, and at once if one of them has had it open all along.
- Ready for a change that Chrome plans: pages will no longer choose their connection's name and password. One scan goes on
  working, and to Firefox it takes [another way](lab/names/README.md) that turns itself on when it's needed.
- *Settings → Relay* takes a relay of your own (a TURN server), and only one of the two needs it. It's good for the same things as the free
  one, and not private either.
- With no internet at all, the hub hands the app to phones as well: one scan, and a phone that has never seen it is in. And where there isn't even a Wi-Fi, it [makes one](hub/README.md#its-own-wi-fi). Then that one's code is the only one: the phone's
  camera joins it, and the app comes up by itself.
- The connection is encrypted with DTLS, keyed to the fingerprints exchanged in the codes. Both
  screens show a check code derived from those fingerprints.
- The app caches itself and starts offline. Updates install in the background and never interrupt a
  connection.

Limits, for now:

- **The same network, or the internet.** Guest Wi-Fi and other networks with client isolation keep devices apart, and many
  mobile networks let nobody in. Two devices with nothing better can only use a relay. The free one that the app knows is one developer's
  experiment, in the west of the USA: it may be slow, or gone one day. *Settings → Relay* takes the address, name and password of any other TURN
  server, such as your own coturn or one from a provider. The servers that pass on the letters are run by volunteers and companies, for
  everybody. The app knows 13 and needs one.
- **Whoever has your code gets in**, once, and that can now be from anywhere, as long as it's on your screen. They show up in the list of
  devices, and can do no more than ask. *Check new devices* keeps out those who have only seen it.
- **Android 17 and later.** Chrome may only reach other devices once *Nearby devices* is allowed, for Chrome as
  a whole. Until then the app says so on both phones, and has Chrome and Android ask. It's also
  under Settings → Apps → Chrome → Permissions.
- **Browsers.** Automated tests run in Chrome, and pairing is also tested in Firefox and WebKit,
  Safari's engine (`npm run test:browsers`), also in older versions (`npm run test:versions`), and so are the apps that
  use the other device (`npm run test:parts`). Real iPhones have not been verified for this version.
- **Meeting again without a scan** takes Chrome on one side, anything but Safari up to 26 on the other, the
  same network, and the same addresses as last time. Otherwise it takes one scan. It relies on something Chrome plans to take away
  ([protocol 1.4](docs/protocol.md#14-meeting-again-no-scan)).
- **Secure page.** Browsers allow the camera only on HTTPS or localhost pages.
- **Lending parts.** What a device can lend depends on its browser: pages can't make an iPhone vibrate or use its NFC
  reader. It takes the app being open and in front there. Tested with make-believe hardware in headless browsers, not
  yet on phones.

## How it works

Each device shows an offer as a link in a QR code. On a phone that has 33 squares a side, so that it can be read from far away, and says as much as fits
into those: 42 bytes. Whoever scans it
shows a reply and also sends it over the network, hidden in the ports it connects from, and by mail, through servers that pass on
encrypted letters. If neither gets through, the first device scans it. Then WebRTC connects. It works in either order, and if
both scan at once they agree on one of the two connections. The format is specified in [docs/protocol.md](docs/protocol.md), with sizes, validation
rules and its history.

```
src/
  pair2peer.js         the package: holds everything together that it takes to connect, and knows nothing of any screen
  codec/               what the codes say, in two formats (compact.js: the one on screen), links, text form for copy/paste
  pairing/             the code-and-reply session, meeting again, hubs, remembered devices, check code
  net/                 data channel messages, letters, the relay, finding out why a connection fails
  access/              who gets in, and as what, however they've got connected
  group/               groups: links between everyone, which way they go, and who can do what
  qr/                  QR rendering (lean-qr) and camera scanning (ZXing-C++, as WebAssembly)
  words.js, panel.js   what to tell people, and a screen for apps that don't want to make one
  types/               the package's types

  main.js              the demo: its screen, and everything from here on
  parts/               lending a phone's camera and the like: what there is, asking, sound and picture
  apps/                the screens: devices, what to do with them, and the apps (index.js lists them)
  rooms/               whom an app is open with: one device, some or everyone
  games/               the rules and boards of the games, and what keeps everyone at the same move
  ranging/             distance by sound: chirps, what the microphone hears, and the map
  files/               sending files: who has what, fetching it, and going on where it stopped
  call/                calls: who is in one, and what goes to whom
  debug/               log capture and the in-app self-test
  pwa.js               service worker registration and update policy
sw.js                  service worker: precaches the build
scripts/               build, dev server, icon rendering
test/unit/             Node tests: codec (with golden vectors from 3.0), QR, pairing rules
test/e2e/              two browser contexts pairing in headless Chrome
test/stress/           randomized pairing rounds (npm run test:stress), and impatient fingers (npm run test:fingers)
lab/v3-codec/          browser experiments behind the codec's design
example/               a small app that uses the package
hub/                   the hub: a computer with a permanent code, found by itself, with a policy for who gets in
lab/knock/             replying through the ports of connectivity checks
lab/network/           two phones on simulated networks: guest Wi-Fi, mobile data, Android's permission, a relay
lab/relay/             a small TURN server, for tests and to try the relay at home
lab/mail/              a stand-in for the servers that pass letters on, and a look at the real ones
lab/rediscovery/       another way to find a hub again, by searching its network: stand-in hub, search, phone page
docs/                  the package's guide, protocol, design, roadmap, prior art
```

## Development

Requires Node 22 and, for the browser tests, Google Chrome or Chromium.

```bash
npm install
npm run dev          # http://localhost:8000/ with on-the-fly bundling, no service worker
npm test             # unit tests, then build + end-to-end tests in headless Chrome
npm run build        # dist/: hashed bundle, static files, precaching service worker, and the package in dist/lib/
npm run build:lib    # lib/: only the package
npm run test:stress  # randomized pairing rounds: scan lag, reloads mid-pairing (not in CI)
npm run test:fingers # three phones, tapped at random: whatever happens, nothing is left on (not in CI)
```

Set `CHROME_PATH` if Chrome isn't at `/usr/bin/google-chrome`, or to see what a coming version will do. The app has a debug API in the
console (`pair2peer.code`, `pair2peer.accept(bytes)`, `pair2peer.selfTest()`); add `?debug` to the
URL to open the debug panel with the log and the self-test.

**The hub.** `(cd hub && npm install)` once, and then `npm run hub` starts one with the app as it is in this folder, and `npm run test:hub` runs its tests. With `npm run hub -- --offline` phones get
that app from this computer, over plain http.

**Trying changes on phones.** Phones only allow the camera on secure pages, so a dev server on your
LAN address won't scan. Options: a pull request merged to master (it deploys), an HTTPS tunnel to
`npm run dev`, Chrome on Android with `chrome://flags/#unsafely-treat-insecure-origin-as-secure` set
to your dev address, or the copy/paste path, which needs no camera.

**Experiments and the browser report.** Unfinished features go to master behind a flag, so they can be
tried on the live site rather than on a branch. Turn one on in Experiments or with a link such as `…/pair2peer/?flags=<name>` (`?flags=none` turns them all off);
the choice is kept per device, and a home-screen app keeps its own. Settings → Test this phone (or
`…/pair2peer/?test`) runs the browser report: pairing, recognising a device, hub-search timing, whether a
certificate can be stored, permissions, cameras. It takes a few seconds and produces text to copy
or share, with the log of what happened before it. While two devices are connected, the one that's tested also asks the
other one for its report, so one person can send both. If they can't connect, *Show as codes* puts the report on the
screen, and pair2peer's camera on the other phone reads it. Flags live in [`src/flags.js`](src/flags.js).

**A relay for everyone.** A TURN server passes on all the traffic of those who use it, so hardly anybody offers one for free
without an account. In December 2026 only one that says so did answer: [turn.evan-brass.net](https://turn.evan-brass.net), an
experiment by Evan Brass that anyone's app may use. This one does, but only for connections over the internet, and only for
what doesn't get through directly. Nobody promises that it stays. `node lab/relay/public.mjs` tells whether it's there,
and without it all else works as before. Likewise `node lab/mail/public.mjs` for the servers that pass on letters.

To put another one into your copy of the app, set `RELAY` when you build it to what your provider shows (address, name and
password, in any form), or to `none`. On GitHub add it under *Settings → Secrets and variables → Actions → Variables*. Its password
is in the page for all to see, so take an account that can't cost you anything.

**Releases.** Every pull request runs the unit and browser tests. A push to master that passes
builds and deploys to GitHub Pages. The version comes from GitVersion: commit messages follow
[Conventional Commits](https://www.conventionalcommits.org/), and `+semver: minor` or
`+semver: major` in a message bumps that part. To check messages locally:
`ln -s ../../scripts/validate-commit.sh .git/hooks/commit-msg`.

**Other scripts.** `npm run lab -- <experiment>` runs a browser experiment from
`lab/v3-codec/lab-tests.js`, `npm run lab:sizes` prints payload sizes per codec tier,
`npm run lab:rediscovery` measures finding the hub in a test LAN (Linux, root) and `npm run lab:hub`
runs a stand-in hub for phone tests (see [its README](lab/rediscovery/README.md)), and
`npm run icons` re-renders the icons from `icons/icon.svg`.

## Documentation

- [Package](docs/package.md): how to use it in your own app
- [Protocol](docs/protocol.md): the pairing flow, the QR code format, messages, security properties
- [Design](docs/design.md): the mission, the constraints, connecting and getting in, and how the parts fit together
- [Roadmap](docs/roadmap.md): what there is, and what comes next
- [Hub](hub/README.md): a computer that is always there, how to start one, and who gets into it
- [Prior art](docs/prior-art.md): who else does something like it, and what we learned from them
- [Ideas](docs/ideas.md): what could be built on top. Not part of this
- [Codec lab](lab/v3-codec/README.md): measurements and browser-behaviour experiments
- [Knock lab](lab/knock/README.md): replying without a second scan
- [Mail lab](lab/mail/README.md): the public servers that pass letters on, and how quickly two devices find each other through them
- [Rediscovery lab](lab/rediscovery/README.md): how fast a phone finds the hub after its address changes
