# A hub

A computer that is always there for your phones. They connect to it with one scan, find it again by themselves, and meet there. What you draw there is still there when everybody has
left.

```sh
npx https://alexandrosm.github.io/pair2peer/hub.tgz
```

That's all, on any computer with [Node](https://nodejs.org) 22 or newer: Windows, a Mac, Linux, a Raspberry Pi with a 64-bit system. It shows a code. Point a phone's camera at it, and the phone
is in. Add `--name "Kitchen"` to give the hub a name.

The code stays the same for as long as the hub has its folder (`~/.pair2peer-hub`), also if the router gives the computer another address. So it can be printed. Or open
[the app](https://alexandrosm.github.io/pair2peer/) on a phone in the same network: after a second or two the hub is on its screen. And every phone that is in shows the hub's code for the next one.

**It's one code, wherever the phone is.** A visitor who isn't in your Wi-Fi points the camera at the same one and gets here over the internet, straight from phone to hub. See [from elsewhere](#from-elsewhere).

Phones need nothing but the app. Any other app that uses [the package](../docs/package.md) can use the hub as well, and there each device meets only those with the same app.

## Who gets in

That's a question of its own, and the [policy](../docs/design.md#connecting-and-getting-in) answers it, however a phone has got here. Add `policy party` to the command, and it's that from now on. If the
hub is running already, that one changes.

| | with the code | with a printed code, from elsewhere | without, found by itself | |
|---|---|---|---|---|
| `home` | in | shows a number. Somebody who is in types that in | shows a number | the default |
| `party` | in | in as a guest | in as a guest | for as long as they stay |
| `exhibit` | in as a guest | in as a guest | in as a guest | everyone on their own: they don't meet |
| `careful` | shows a number | shows a number | shows a number | the first one that has the code is in, so that there's somebody to type |
| `closed` | no | no | doesn't find it | only those that have been in before |

`people` says who has been in, and with `throw-out "Pixel 8"` that one doesn't get in any more, whatever code it has.

Something else? Put your own answers into `policy.json` in the hub's folder, such as `{ "policy": { "code": "guest", "away": "no", "found": "no", "apart": true } }`. They are `member`, `guest`,
`ask` and `no`. If they make no sense, nobody new gets in.

Members are remembered, and get in again without anything. They can let others in. Guests can't, get no code to pass on, and are forgotten when they
leave, with what they have drawn alone with the hub. Whoever was told no is told so for ten more minutes. After three of those, strangers don't find the
hub for a while.

## From elsewhere

Since 4.15 a phone needn't be in the hub's network. The code is the same one, and there's nothing to set up:

- The hub asks the router to let calls through, which many do for any program that asks (UPnP, NAT-PMP or PCP). Then a phone calls it from anywhere as it would at home.
- If the router doesn't do that, the phone writes to the hub by way of public servers, which pass on where the two are, encrypted. Then both call at the same time, and that gets through most
  routers.

Either way the line goes straight from one to the other. There's never a relay in between. If neither works, the phone says so after a quarter of a minute, and has to come into the hub's network. That's so if both networks give
every call another port and one of them has no IPv6.

Whoever has been in finds the hub in the app's list, also when it isn't in the same network, and a tap connects them.

**Old pictures of a code.** A printed code is good for years, and somebody may have taken a picture of it. So from elsewhere it takes a number as well, which somebody who is in has to type in. But the codes on
the screens of those that are in, and the one that the terminal shows when you press Enter, are others every five minutes. Who has one of those has just seen it, and is in.

`--here` turns all of that off. Then the hub is only for its own network, and asks nobody out there.

## Without internet

A phone gets the app from the web once, and then has it. Where there's no internet, the hub hands it out itself: the code then leads to the hub's own address, and so do the codes that the phones
show. Nothing needs to be set up for that. The hub looks every minute whether there is internet. `--offline` is for those who don't want any of it.

Nobody vouches for an address at home, so that page is plain `http`, and browsers hold that against it:

- It may not use the camera, and it isn't there without the hub. To show a code it needs neither.
- Since Android 17, Chrome doesn't open such addresses until somebody has allowed it *Nearby devices*, in Android's settings under Apps → Chrome → Permissions. It doesn't ask. (The app from the web
  does, so this is only about places without internet.)
- Whoever can meddle with the network could change the page on its way.

## A page of your own

```sh
npx https://alexandrosm.github.io/pair2peer/hub.tgz --app ./my-page --link https://example.com/my-page/
```

The hub hands out the files in that folder instead of the demo, and its code leads there. With `--link`, which is where the same page is on the web, it does so only where there's no internet.

## If phones don't get there

- Where there's no internet, they have to be in the same network. Guest Wi-Fi often keeps devices apart.
- A firewall on the computer has to let in UDP on the ports 4434, 4435 and 5353 (that's how phones find the hub by themselves), and TCP on 8080 for the page.
- From elsewhere it helps if the router opens ports by itself. Look for UPnP in its settings. (On a FRITZ!Box that's *Permit independent port sharing* for this computer.)
- `--address` and `--port` override what the hub finds out about itself.

## How it's made

| | |
|---|---|
| `cli.mjs` | what one can type |
| `hub.mjs` | who gets in, what the members have there, and where the code leads |
| `front.mjs` | how phones connect: one UDP port for any number of them ([protocol 1.3](../docs/protocol.md#13-one-scan-between-strangers)). It knows nothing of policies |
| `nameplate.mjs` | how phones find it: UDP port 4435 and mDNS ([protocol 1.8](../docs/protocol.md#18-the-nameplate-finding-a-hub-without-a-code)) |
| `outside.mjs`, `router.mjs` | the same for phones that are elsewhere, and how the router lets them through ([protocol 1.10](../docs/protocol.md#110-from-elsewhere-with-the-same-code)) |
| `stun.mjs` | the messages that browsers send to find each other |
| `web.mjs` | what it hands out, and whether there's internet |
| `address.mjs` | which of the computer's addresses is the one at home |
| `people.mjs` | who has been in, and the policy: `people.json` and `policy.json`, which the hub looks at for everyone who comes |
| `keys.mjs`, `store.mjs`, `print.mjs` | its key and certificate, the drawings, and a code for the terminal |

The hub's folder holds its key and its code. Printed codes depend on it, so keep it, and keep it private.

`npm run build` packs all of that into one file, with the app in it ([`scripts/build-hub.mjs`](../scripts/build-hub.mjs)). Only `node-datachannel` (libdatachannel, MPL 2.0) comes from npm. From a copy of the repository,
`(cd hub && npm install)` once, and then `npm run hub`.

## Tests

`npm run test:hub` runs all of these in Chrome, and so does every change on GitHub. With `BROWSER=firefox` or `webkit` the first two also run in those. Nothing here has run with real phones yet.

- `test/offline.mjs`: one scan where there's no internet, and the phone has the app and is in.
- `test/policies.mjs`: every policy, a hub that has moved, one that throws somebody out, and phones that get there twice at once. (`STRICT=1`: with Chrome's coming ban on changed ICE credentials.)
- `test/join.mjs`: the same phones over and over, several at once, and a hub that starts again. With that ban, too.
- `test/elsewhere.mjs`: a hub at home, and a phone with mobile data. Each is in a network of its own, and the router at home is a real one (miniupnpd). That takes root, so it isn't part of the others.

`npm run test:browsers` in the project has all three join with one scan. With hub and phone on networks of their own, joined by a switch (December 2026, 6 tries each):

| | sees the hub after opening the page | in after a tap | in with a code that has an old address |
|---|---|---|---|
| Chrome | 1.3 to 1.7 s | 0.3 to 0.4 s | 0.9 s |
| Chrome with its coming ban | 1.3 to 1.5 s | 0.4 s | 0.9 s |
| Firefox | 1.1 to 1.3 s | 0.1 to 0.2 s | 0.6 to 0.7 s |
| WebKit | 2.7 to 2.9 s | 0.5 to 0.6 s | 1.3 to 2.4 s |

Without internet, from the scan to being in, the app included: Chrome 0.6 to 0.9 s, Firefox 1.6 s, WebKit 0.7 s.

From elsewhere, in Chrome, likewise (January 2027, in imitated networks that take no time themselves; over the real internet every step takes some tens of milliseconds more):

| | the router opens a way | it doesn't |
|---|---|---|
| with a code from a screen | 0.4 s | 0.9 s |
| with a printed code, typing in the number included | 1.0 s | 1.0 s |
| somebody who has been in taps the hub in the list | 0.3 s | 1.7 s |
| the mobile network gives every call another port | 0.5 s | only with IPv6 |
