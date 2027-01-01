# Roadmap

What pair2peer can do, and the order of the next steps. The why is in [design.md](design.md).

pair2peer connects devices, and decides who gets in. What they do then is up to the app, so nothing of that is planned here ([ideas](ideas.md)). The demo app is there to show it and to try it out.

## Now

- **One scan** connects two browsers, on the same network with no servers involved. Elsewhere one is enough, too, and so is a link: they write to each other through public servers and connect over the
  internet ([protocol 1.6](protocol.md#16-by-mail-one-scan-or-one-link-on-any-network)).
- **No scan** for those that know each other ([1.4](protocol.md#14-meeting-again-no-scan)) and for hubs in the network ([1.8](protocol.md#18-the-nameplate-finding-a-hub-without-a-code)).
- **Who gets in** is a part of its own ([design](design.md#connecting-and-getting-in)): five policies, an app's own, or a function. Whoever isn't in yet waits at the door, and a number settles it.
- **Up to eight**, everyone linked to everyone, and nobody in charge.
- **It says why** when it doesn't work, and what to do about that on which of the two. Where there's no direct way, a relay helps to find out, and carries more only if somebody on both wants that.
- **A package** for any app ([guide](package.md)): one file, a screen for those who want one, types, an example. The demo runs on it.
- **A hub**: one command makes one of any computer ([how](../hub/README.md)). A code that always works, also for a phone that is somewhere else ([1.10](protocol.md#110-from-elsewhere-with-the-same-code)), all policies, members who let others in from their phones, and where there's no internet, the app itself. Where there's no Wi-Fi either, it makes one, and that one's code is then the only one
  ([1.11](protocol.md#111-a-wi-fi-of-its-own-and-its-code-is-the-only-one)). Tried with whole Android phones, 16 and 17, in the emulator. One more word and it starts with the computer, on
  Linux, a Mac and Windows, and any phone that is in prints its code.
- Tests in Chrome on every change, and pairing in Firefox and WebKit, also in older versions.

## Next

1. **Real phones.** iPhones above all: Safari, and the page on the Home Screen. Do they find a hub, and does one scan do? Then Firefox for Android, and real routers, which may not pass on what a hub says to
   everybody. The demo's report (*Settings → Test this phone*) checks most of it.
2. **Chrome's coming permission** ([what it does](../lab/rediscovery/README.md#local-network-access)). Ask for it at the right moment, before somebody tries in vain, and say what the question means. On Android 17 that
   works already.
3. **More of the hub, and never a second code.** A large code on the screen of its computer, or of anything that is in. A newer version of itself without anybody typing. The page that comes up by itself on a router that the hub can manage, or
   with nothing but the hub as the router's DNS server. And *owners*, who can change the policy, throw someone out and see who has joined, from their phone. Ownership comes from a card printed at setup
   or from another owner, never from the sticker. The hub's key is backed up, since stickers depend on it.
4. **The package on npm**, once there's a license and the names in it have settled. Until then it installs from GitHub.

## Later

- **Key continuity.** If a device that we know comes back with another key, say so and ask to make sure again (ZRTP). A device ID that can be read out and compared, as Syncthing has.
- **The record of how sure we are.** Each remembered device has it (*checked* or not). An owner could make sure of a printed one later ([two models](design.md#two-security-models)).
- **Without a camera, from afar.** A short code that is said over the phone, with a PAKE behind it.
- **NFC.** The hub's link on a sticker, written by the app in Chrome on Android.
- **When Chrome stops pages choosing the names of their connections**, meeting again without a scan ends, except with a hub. One scan goes on working ([names](../lab/names/README.md)). Keep an eye on raw transports.
- **WebTransport** as a second way to a hub: a page may trust a certificate by its hash, in all three engines since 2026. It needs an address, and a new certificate every two weeks.
- Watch: the Local Peer-to-Peer API, which would do much of this inside the browser.

## Housekeeping

- Choose a license. The repository has none yet, so nobody else may use it, strictly speaking.
- Run the end-to-end tests with Chrome's coming versions as well, every month or so. In December 2026 that showed that connecting again would have taken 13 seconds in Chrome 162, months before anyone has it.
- Move CI from GitVersion 5 to 6 (needs a config rewrite; the current setup works).
- Delete the lab experiments that stop teaching anything once what they were about is in use or ruled out.
