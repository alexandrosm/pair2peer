# Relay lab

`turn.mjs` is a TURN server in one file, without dependencies: UDP and IPv4 only, with a single name and password. The
tests use it, and it's a way to try the app's relay ([protocol 1.5](../../docs/protocol.md#15-through-a-relay-and-over-the-internet)) at home:

    npm run lab:relay            # or: node lab/relay/turn.mjs --address 192.168.1.20 --port 3478 --user me --password secret

It prints what to enter in pair2peer under *Settings → Relay*. For real use take [coturn](https://github.com/coturn/coturn)
or a provider: this one has no TLS, no TCP and no limits worth the name.

A relay on the home network doesn't help a phone that isn't allowed onto that network, such as one with Android 17 before
*Nearby devices* is allowed. One on the internet does.

[`lab/network`](../network/README.md) puts it out on a simulated internet, behind the home router and a mobile operator's.
`RELAY=coturn` uses coturn there instead.
