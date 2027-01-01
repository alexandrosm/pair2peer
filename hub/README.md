# A hub

A computer that is always there for your phones. They connect to it with one scan, find it again by themselves, and meet there. What you draw there is still there when everybody has
left.

```sh
npx https://alexandrosm.github.io/pair2peer/hub.tgz
```

That's all, on any computer with [Node](https://nodejs.org) 20 or newer: Windows, a Mac, Linux, a Raspberry Pi with a 64-bit system (there `sudo apt install npm` gets it). It shows a code. Point a phone's camera at it, and the phone
is in. Add `--name "Kitchen"` to give the hub a name.

The code stays the same for as long as the hub has its folder (`~/.pair2peer-hub`), also if the router gives the computer another address. So it can be printed. Or open
[the app](https://alexandrosm.github.io/pair2peer/) on a phone in the same network: after a second or two the hub is on its screen. And every phone that is in shows the hub's code for the next one.

**It's one code, wherever the phone is.** A visitor who isn't in your Wi-Fi points the camera at the same one and gets here over the internet, straight from phone to hub. See [from elsewhere](#from-elsewhere).
And where there's no Wi-Fi at all, the hub [makes one](#its-own-wi-fi), and that one's code is all there is.

**To keep it on**, add `install`: then it [starts with the computer](#it-stays). And a phone that is in can print its code, for a wall or for the hub itself: tap the hub, and *Print its code*. Everything else is
done from a phone as well: the first one that gets in [owns the hub](#its-owners).

Phones need nothing but the app. Any other app that uses [the package](../docs/package.md) can use the hub as well, and there each device meets only those with the same app.

## It stays

```sh
npx https://alexandrosm.github.io/pair2peer/hub.tgz install
```

Then the hub starts with the computer, and again if it should ever end. That's for a computer without a screen and a keyboard, too: set it up once, print the code, and put it where you want it. Options go with it, such as `install --wifi "Kitchen"`.
`code` shows the code again, and `uninstall` takes all of it away, except for the hub's folder, since printed codes depend on that.

- On **Linux** it's a service of systemd (`pair2peer-hub`), which starts before anybody signs in. Setting that up takes an administrator, once. The hub then runs as you, may write to nothing but its own folder, and has the small part that makes a Wi-Fi
  started as root only when it needs it. `journalctl -u pair2peer-hub` shows what it says.
- On a **Mac** it starts as soon as you sign in, and takes no administrator. The first time, the Mac asks whether “node” may find devices on local networks. Choose *Allow*: without that no phone gets an answer.
- On **Windows** it also starts as soon as you sign in, without an administrator. (If it should end, Windows starts it again only then, too.)

For a newer version, do the same again with its number at the end: `npx https://alexandrosm.github.io/pair2peer/hub.tgz?4.18.0 install`. It remembers the options.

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

Something else? Put your own answers into `policy.json` in the hub's folder, such as `{ "policy": { "code": "guest", "away": "no", "found": "no", "apart": true } }`. They are `member`, `guest`,
`ask` and `no`. If they make no sense, nobody new gets in.

Members are remembered, and get in again without anything. They can let others in. Guests can't, get no code to pass on, and are forgotten when they
leave, with what they have drawn alone with the hub. Whoever was told no is told so for ten more minutes. After three of those, strangers don't find the
hub for a while.

## Its owners

The first phone that gets in owns the hub, since that's the one of whoever has set it up. There's no second code for that. It's best to scan the code yourself before it goes up on a wall, and if that phone prints it, it has been.

In the app, an owner taps the hub and finds there

- **Who gets in**: the policies from above.
- **People**: who has been in, and who is here, guests included. There an owner throws somebody out, who is then gone at once, also from the phones that had it from the hub, or takes that back, or makes somebody else an owner.
- **What it's called**.

Nobody else sees any of it. The same on the hub's computer: `policy`, `people`, `throw-out "Pixel 8"`, `take-back "Pixel 8"`, and `owner "Pixel 8"`, which helps if the owner's phone is gone. A hub from before 4.18 belongs to whoever has been in the
longest. (At an `exhibit` everyone is a guest, and nobody owns it. Get in before you choose that, or use the computer.)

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

## Its own Wi-Fi

```sh
npx https://alexandrosm.github.io/pair2peer/hub.tgz --wifi "Kitchen"
```

For places where there is no Wi-Fi, and for visitors who shouldn't be in yours. Since 4.16 the hub can make one, and then the code for joining it is the only one that there is. A phone's camera joins it, and the phone brings up
the app by itself, because it takes that for the page where one signs in, as in a hotel. So it's one scan, and nothing else has to be there: no app, no address, no internet.

- **Android** says *Sign in to Wi-Fi network*. A tap on that, and the app is there and connected. When somebody has closed that window, Android says it once more, without a sound. So the app is always one tap away.
- **iPhones** show such a page by themselves. That hasn't been tried yet. If nothing comes up, open the address that the hub shows in Safari.
- **Without a camera**, join with the password that the hub shows.

It takes Linux with NetworkManager and nftables, as Raspberry Pi OS, Debian, Ubuntu and Fedora have them, and a radio that can do this. Most can. Only an administrator may make a Wi-Fi, so it asks for your password. What runs with that
is a small program of its own ([`wifi-root.mjs`](wifi-root.mjs)) that does nothing else, and takes everything back when the hub ends.

A computer with one radio can't be in another Wi-Fi at the same time. If it's in one, it has to leave it, and if it should be online, give it a cable.

**If the computer is online, so are the phones in its Wi-Fi**, without doing anything for it. For a member it's a Wi-Fi like any other from the moment that they have closed the page, and the page doesn't come up again. They find the hub with
the app, from the web or at its address. `--offline` keeps the phones off the internet.

**What phones can reach there**: of this computer the hub and nothing else, and nothing of what else is in your network at home.

**Who gets in** is up to the policy as always. Whoever is in that Wi-Fi has its code, and counts as somebody with the code, however they've found the hub there.

Name and password stay the same, also if the hub is off for a while, so the code can be printed. They're in the hub's folder. Another name makes another code.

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
- On a **Mac**, look in System Settings → Privacy & Security → Local Network whether *node* is switched on, or the program that you've typed the command in. (Apple's own Terminal needs nothing there.)
- **Windows** asks once whether Node.js may be reached from the network. If somebody has said no to that, allow it under Windows Security → Firewall → *Allow an app through firewall*.
- A firewall on the computer has to let in UDP on the ports 4434, 4435 and 5353 (that's how phones find the hub by themselves), and TCP on 8080 for the page. For its own Wi-Fi also UDP on 5301 and TCP on 8480. (With firewalld,
  on Fedora, it does that itself.)
- From elsewhere it helps if the router opens ports by itself. Look for UPnP in its settings. (On a FRITZ!Box that's *Permit independent port sharing* for this computer.)
- `--address` and `--port` override what the hub finds out about itself.

## How it's made

| | |
|---|---|
| `cli.mjs`, `stay.mjs` | what one can type, and how it starts with the computer |
| `hub.mjs` | who gets in, what the members have there, and where the code leads |
| `front.mjs` | how phones connect: one UDP port for any number of them ([protocol 1.3](../docs/protocol.md#13-one-scan-between-strangers)). It knows nothing of policies |
| `nameplate.mjs` | how phones find it: UDP port 4435 and mDNS ([protocol 1.8](../docs/protocol.md#18-the-nameplate-finding-a-hub-without-a-code)) |
| `wifi.mjs`, `wifi-root.mjs` | its own Wi-Fi, and the part of it that runs as root |
| `portal.mjs` | how the app comes up by itself there ([protocol 1.11](../docs/protocol.md#111-a-wi-fi-of-its-own-and-its-code-is-the-only-one)) |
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

`npm run test:hub` runs all of these in Chrome, and so does every change on GitHub. With `BROWSER=firefox` or `webkit` most of them also run in those. Real Android has been through the last one. An iPhone hasn't been through any.

- `test/offline.mjs`: one scan where there's no internet, and the phone has the app and is in.
- `test/policies.mjs`: every policy, a hub that has moved, one that throws somebody out, and phones that get there twice at once. (`STRICT=1`: with Chrome's coming ban on changed ICE credentials.)
- `test/join.mjs`: the same phones over and over, several at once, and a hub that starts again. With that ban, too.
- `test/elsewhere.mjs`: a hub at home, and a phone with mobile data. Each is in a network of its own, and the router at home is a real one (miniupnpd). That takes root, and without it nothing happens.
- `test/wifi.mjs`: the hub's own Wi-Fi, and phones that join it, close the page, and come back. Likewise with root. Here there are cables instead of a radio, and a script instead of NetworkManager. On GitHub both are real, with radios that
  Linux pretends (`RADIO=1`).
- `test/stays.mjs`: one command installs it, it comes back after being killed, and another command takes it away. On Linux, Windows and a Mac, where it also says yes when macOS asks. That's for computers that are thrown away
  afterwards, such as GitHub's. The first three run on all of these, too.
- `test/android.mjs`: whole phones in that Wi-Fi, with Google's own Android 16 and 17 in the emulator, and mobile data on. Android brings up the app, somebody closes it, and gets back to it.

`npm run test:browsers` in the project has all three join with one scan. With hub and phone on networks of their own, joined by a switch (December 2026, 6 tries each):

| | sees the hub after opening the page | in after a tap | in with a code that has an old address |
|---|---|---|---|
| Chrome | 1.3 to 1.7 s | 0.3 to 0.4 s | 0.9 s |
| Chrome with its coming ban | 1.3 to 1.5 s | 0.4 s | 0.9 s |
| Firefox | 1.1 to 1.3 s | 0.1 to 0.2 s | 0.6 to 0.7 s |
| WebKit | 2.7 to 2.9 s | 0.5 to 0.6 s | 1.3 to 2.4 s |

Without internet, from the scan to being in, the app included: Chrome 0.6 to 0.9 s, Firefox 1.6 s, WebKit 0.7 s. In the hub's own Wi-Fi, from the moment that the phone has looked whether it's online: Chrome 0.4 to 0.7 s.

From elsewhere, in Chrome, likewise (January 2027, in imitated networks that take no time themselves; over the real internet every step takes some tens of milliseconds more):

| | the router opens a way | it doesn't |
|---|---|---|
| with a code from a screen | 0.4 s | 0.9 s |
| with a printed code, typing in the number included | 1.0 s | 1.0 s |
| somebody who has been in taps the hub in the list | 0.3 s | 1.7 s |
| the mobile network gives every call another port | 0.5 s | only with IPv6 |
