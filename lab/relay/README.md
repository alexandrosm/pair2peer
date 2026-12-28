# Relay lab

`turn.mjs` is a TURN server in one file, without dependencies: UDP and IPv4 only, with a single name and password. The
tests use it, and it's a way to try the app's relay ([protocol 1.5](../../docs/protocol.md#15-through-a-relay-and-over-the-internet)) at home:

    npm run lab:relay            # or: node lab/relay/turn.mjs --address 192.168.1.20 --port 3478 --user me --password secret

It prints what to enter in pair2peer under *Settings → Relay*. For real use take [coturn](https://github.com/coturn/coturn)
or a provider: this one has no TLS, no TCP and no limits worth the name.

`--open` makes it do as the free relay on the internet that the app uses, [turn.evan-brass.net](https://turn.evan-brass.net)
([its code](https://github.com/evan-brass/swbrd)): it takes any name, lets in whoever calls, and hands out IPv6 addresses only.
Here only its own users can reach those, so your computer needs no IPv6 for it. The tests use that one in place of the real one.

Is the real one still there, and how fast is it? This asks it, so go easy on it:

    npm run build && node lab/relay/public.mjs

From a machine of GitHub's in December 2026: connected after 0.2 to 0.8 s, 16 ms there and back, 59 Mbit/s over UDP, 24 over TCP and TLS.
All nine pairs of Chrome, Firefox and Safari's engine connected through it over UDP, within 0.5 to 0.8 s. Over TLS that engine didn't.

A relay on the home network doesn't help a phone that isn't allowed onto that network, such as one with Android 17 before
*Nearby devices* is allowed. One on the internet does.

[`lab/network`](../network/README.md) puts it out on a simulated internet, behind the home router and a mobile operator's.
`RELAY=coturn` uses coturn there instead.
